//! Toque, botones y teclado del simulador. Primero por el `dtuhidd` (el HID nuevo del Xcode 27, ver
//! `dtu.rs`); sin él, por el `SimDeviceLegacyHIDClient` con los mensajes de Indigo.
//! `CC_SIMULATOR_HID=legacy` fuerza el viejo (para comparar). Un cliente por simulador, guardado para la
//! pantalla y para los agentes.

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchRetained, DispatchTime};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::sel;

use super::dtu::{self, Dtu, Touch};
use crate::ios::simulator::model;
use super::kit::{self, CGPoint, CGSize};
use super::objc::{blocks, call, class, Shared};

/// El destino del toque en la pantalla y el de los botones físicos (los mismos de SimulatorKit).
const TARGET_SCREEN: u32 = 0x32;
const TARGET_HARDWARE: i32 = 0x33;
const DOWN: i32 = 1;
const UP: i32 = 2;

/// Las fases del toque, como los tipos de NSEvent que espera Indigo.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Phase {
    Down = 1,
    Up = 2,
    Move = 6,
}

/// Cuánto esperar para mandar de nuevo un arrastre que Indigo rechazó.
const RETRY_MS: i64 = 4;

pub struct Hid {
    dtu: Option<Arc<Dtu>>,
    /// El cliente viejo: solo sin el `dtuhidd`.
    client: Option<Shared>,
    queue: DispatchRetained<DispatchQueue>,
    /// El último arrastre que Indigo rechazó (descarta por encima de 60 por segundo). Va en cuanto se
    /// pueda, para que el dedo no quede atrás; un toque que baja o sube lo descarta. El candado también
    /// pone en fila los envíos de toque, para que un arrastre atrasado nunca salga después de que el dedo
    /// subió.
    pending: Mutex<Option<(f64, f64)>>,
    retrying: AtomicBool,
    /// El borde del gesto en curso (`model::touch_edge`).
    edge: AtomicU64,
}

// SAFETY: el cliente de HID manda por un puerto mach y el propio SimulatorKit lo llama desde cualquier
// cola.
unsafe impl Send for Hid {}
unsafe impl Sync for Hid {}

impl Hid {
    fn new(device: &Shared) -> Result<Hid, String> {
        let legacy_only = std::env::var("CC_SIMULATOR_HID").is_ok_and(|v| v == "legacy");
        let dtu = if legacy_only {
            None
        } else {
            match Dtu::open(device) {
                Ok(dtu) => Some(Arc::new(dtu)),
                Err(e) => {
                    eprintln!("[ios] sin el HID nuevo, se usa el viejo: {e}");
                    None
                }
            }
        };
        let client = if dtu.is_some() { None } else { Some(Self::legacy(device)?) };
        Ok(Hid { dtu, client, queue: DispatchQueue::new("controlcode.simulator.hid", None), pending: Mutex::new(None), retrying: AtomicBool::new(false), edge: AtomicU64::new(0) })
    }

    fn legacy(device: &Shared) -> Result<Shared, String> {
        kit::kit()?;
        let cls = class(c"_TtC12SimulatorKit24SimDeviceLegacyHIDClient").ok_or("Esta versión del Xcode no tiene el cliente de HID.")?;
        let mut error: *mut AnyObject = std::ptr::null_mut();
        // SAFETY: `initWithDevice:error:` es el inicializador expuesto a Objective-C; devuelve +1.
        let client = unsafe {
            let obj = call!(cls, sel!(alloc); -> *mut AnyObject);
            let obj = call!(obj, sel!(initWithDevice:error:), device.ptr() => *mut AnyObject, &mut error => *mut *mut AnyObject; -> *mut AnyObject);
            Retained::from_raw(obj)
        }
        .ok_or("El HID del simulador no respondió. ¿Está prendido?")?;
        Ok(Shared(client))
    }

    /// Manda un mensaje de Indigo; el cliente lo libera (`freeWhenDone`). Un mensaje nulo (arrastre por
    /// encima de 60/s, que descarta el propio Indigo) no va.
    fn send(&self, message: *mut c_void) {
        let Some(client) = self.client.as_ref() else { return };
        if message.is_null() {
            return;
        }
        let done = RcBlock::with_encoding::<_, _, _, blocks::Done>(|_error: *mut AnyObject| {});
        let queue = &*self.queue as *const DispatchQueue as *mut AnyObject;
        // SAFETY: firma de `sendWithMessage:freeWhenDone:completionQueue:completion:` comprobada en el
        // binario.
        unsafe {
            call!(client.ptr(), sel!(sendWithMessage:freeWhenDone:completionQueue:completion:),
                message => *mut c_void, true => bool, queue => *mut AnyObject, &*done as *const _ as *mut c_void => *mut c_void; -> ());
        }
    }

    /// Un toque en `ratio` (0..1 de la pantalla). El arrastre de más no se pierde: el último queda guardado
    /// y va enseguida.
    pub fn touch(self: &Arc<Self>, ratio: (f64, f64), phase: Phase) -> Result<(), String> {
        if let Some(dtu) = &self.dtu {
            // El borde vale para todo el gesto: se decide cuando el dedo baja y recién se va cuando sube.
            if phase == Phase::Down {
                self.edge.store(model::touch_edge(ratio), Ordering::Relaxed);
            }
            dtu.touch(ratio, match phase {
                Phase::Down => Touch::Start,
                Phase::Move => Touch::Position,
                Phase::Up => Touch::End,
            }, self.edge.load(Ordering::Relaxed));
            if phase == Phase::Up {
                self.edge.store(0, Ordering::Relaxed);
            }
            return Ok(());
        }
        let kit = kit::kit()?;
        let mut pending = self.pending.lock().map_err(|e| e.to_string())?;
        let point = CGPoint { x: ratio.0, y: ratio.1 };
        // SAFETY: ver `kit::MouseFn`.
        let message = unsafe { (kit.mouse)(&point, std::ptr::null(), TARGET_SCREEN, phase as u64, CGSize { width: 1.0, height: 1.0 }, 0) };
        if message.is_null() && phase == Phase::Move {
            *pending = Some(ratio);
            drop(pending);
            self.retry();
            return Ok(());
        }
        *pending = None;
        self.send(message);
        Ok(())
    }

    fn retry(self: &Arc<Self>) {
        if self.retrying.swap(true, Ordering::AcqRel) {
            return;
        }
        let this = self.clone();
        let _ = self.queue.after(DispatchTime::NOW.time(RETRY_MS * 1_000_000), move || {
            this.retrying.store(false, Ordering::Release);
            let next = this.pending.lock().ok().and_then(|mut p| p.take());
            if let Some(ratio) = next {
                let _ = this.touch(ratio, Phase::Move);
            }
        });
    }

    /// El HID nuevo es el único que lleva el borde del toque, que necesita el gesto de inicio.
    pub fn has_edge_touch(&self) -> bool {
        self.dtu.is_some()
    }

    pub fn button(&self, source: i32, down: bool) -> Result<(), String> {
        if let Some(dtu) = &self.dtu {
            dtu.button(dtu::button_usage(source).ok_or("Ese botón no existe en el HID nuevo.")?, down);
            return Ok(());
        }
        let kit = kit::kit()?;
        // SAFETY: ver `kit::ButtonFn`.
        self.send(unsafe { (kit.button)(source, if down { DOWN } else { UP }, TARGET_HARDWARE) });
        Ok(())
    }

    pub fn key(&self, usage: u32, down: bool) -> Result<(), String> {
        if let Some(dtu) = &self.dtu {
            dtu.key(usage, down);
            return Ok(());
        }
        let kit = kit::kit()?;
        // SAFETY: ver `kit::KeyFn`.
        self.send(unsafe { (kit.key)(usage, if down { DOWN as u32 } else { UP as u32 }) });
        Ok(())
    }
}

fn clients() -> &'static Mutex<HashMap<String, Arc<Hid>>> {
    static CLIENTS: OnceLock<Mutex<HashMap<String, Arc<Hid>>>> = OnceLock::new();
    CLIENTS.get_or_init(Default::default)
}

/// El cliente de HID del simulador (se crea la primera vez).
pub fn for_device(udid: &str, device: &Shared) -> Result<Arc<Hid>, String> {
    let mut map = clients().lock().map_err(|e| e.to_string())?;
    if let Some(hid) = map.get(udid) {
        return Ok(hid.clone());
    }
    let hid = Arc::new(Hid::new(device)?);
    map.insert(udid.to_string(), hid.clone());
    Ok(hid)
}

/// Olvida el cliente (el simulador se apagó: el próximo arranque necesita otro).
pub fn forget(udid: &str) {
    if let Ok(mut map) = clients().lock() {
        map.remove(udid);
    }
}
