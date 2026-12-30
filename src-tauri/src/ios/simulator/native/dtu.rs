//! El HID nuevo del simulador (Xcode 27, CoreSimulator ≥ 1155.4): el `dtuhidd`, que CoreSimulator pone
//! adentro de iOS, por XPC. En esas versiones iOS descarta los botones y el teclado del Indigo viejo, y el
//! toque por él queda intermitente (lo observó idb, de Meta, que usa este camino sin vuelta atrás).
//!
//! La conexión: `-[SimDevice lookup:error:]` devuelve el puerto mach del servicio del digitizer adentro del
//! aparato; `xpc_endpoint_create_mach_port_4sim` lo envuelve y `xpc_connection_enable_sim2host_4sim` (antes
//! del resume) deja que el contenido pase de la Mac al simulador. Cada evento es un diccionario XPC:
//! `{messageType, isBarrier, featureIdentifier, payload}`. Toque, botones y teclado van por la misma
//! conexión. Los nombres se comprobaron en el `CoreDeviceUtilities.framework` inyectado; el sobre viene de
//! idb y de Siniulator.
//!
//! El `dtuhidd` sube a pedido y puede salir solo (`EnablePressuredExit`): con la conexión muerta, el
//! próximo evento abre otra. Todo corre en la cola serial del HID, nunca en el hilo de la interfaz.

use std::ffi::{c_char, c_void, CString};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::sel;

use super::objc::{call, ns_string, Shared};

type Xpc = *mut c_void;

#[link(name = "System", kind = "dylib")]
unsafe extern "C" {
    fn xpc_connection_create_from_endpoint(endpoint: Xpc) -> Xpc;
    fn xpc_connection_set_target_queue(connection: Xpc, queue: *mut c_void);
    fn xpc_connection_set_event_handler(connection: Xpc, handler: *mut c_void);
    fn xpc_connection_resume(connection: Xpc);
    fn xpc_connection_cancel(connection: Xpc);
    fn xpc_connection_send_message(connection: Xpc, message: Xpc);
    fn xpc_connection_send_message_with_reply(connection: Xpc, message: Xpc, queue: *mut c_void, handler: *mut c_void);
    fn xpc_dictionary_create(keys: *const *const c_char, values: *const Xpc, count: usize) -> Xpc;
    fn xpc_dictionary_set_string(dict: Xpc, key: *const c_char, value: *const c_char);
    fn xpc_dictionary_set_bool(dict: Xpc, key: *const c_char, value: bool);
    fn xpc_dictionary_set_uint64(dict: Xpc, key: *const c_char, value: u64);
    fn xpc_dictionary_set_double(dict: Xpc, key: *const c_char, value: f64);
    fn xpc_dictionary_set_value(dict: Xpc, key: *const c_char, value: Xpc);
    fn xpc_get_type(object: Xpc) -> *const c_void;
    fn xpc_release(object: Xpc);
    static _xpc_type_error: u8;
}

/// Las dos funciones privadas de libxpc que hacen falta. Se buscan con `dlsym` y no se enlazan: en un macOS que
/// no las tenga, enlazarlas haría que la app entera no arranque.
struct Sim {
    endpoint: unsafe extern "C" fn(u32) -> Xpc,
    enable: unsafe extern "C" fn(Xpc),
}

fn sim() -> Result<&'static Sim, String> {
    static SIM: OnceLock<Option<Sim>> = OnceLock::new();
    SIM.get_or_init(|| {
        // SAFETY: nombres terminados en cero; las firmas son las que usa el idb.
        unsafe {
            let endpoint = libc::dlsym(libc::RTLD_DEFAULT, c"xpc_endpoint_create_mach_port_4sim".as_ptr());
            let enable = libc::dlsym(libc::RTLD_DEFAULT, c"xpc_connection_enable_sim2host_4sim".as_ptr());
            if endpoint.is_null() || enable.is_null() {
                return None;
            }
            Some(Sim {
                endpoint: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(u32) -> Xpc>(endpoint),
                enable: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(Xpc)>(enable),
            })
        }
    })
    .as_ref()
    .ok_or_else(|| "Este macOS no tiene la conexión XPC con el simulador.".to_string())
}

const DIGITIZER: &str = "com.apple.coredevice.feature.remote.hid.digitizer";
/// Cuánto esperar a que responda el `dtuhidd` al abrir (puede estar subiendo, justo después del arranque).
const LIVENESS_WAIT: Duration = Duration::from_secs(4);
const LIVENESS_TRIES: usize = 3;

/// Fases del digitizer: empieza, se mueve, termina.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Touch {
    Start = 0,
    Position = 1,
    End = 2,
}

/// Un diccionario XPC en armado; se libera al final.
struct Dict(Xpc);

impl Dict {
    fn new() -> Dict {
        // SAFETY: diccionario vacío, +1.
        Dict(unsafe { xpc_dictionary_create(std::ptr::null(), std::ptr::null(), 0) })
    }
    fn key(k: &str) -> CString {
        CString::new(k).expect("clave sin ceros")
    }
    fn string(self, k: &str, v: &str) -> Dict {
        let v = CString::new(v).expect("texto sin ceros");
        // SAFETY: diccionario vivo, textos terminados en cero (XPC los copia).
        unsafe { xpc_dictionary_set_string(self.0, Self::key(k).as_ptr(), v.as_ptr()) };
        self
    }
    fn bool(self, k: &str, v: bool) -> Dict {
        // SAFETY: ídem.
        unsafe { xpc_dictionary_set_bool(self.0, Self::key(k).as_ptr(), v) };
        self
    }
    fn u64(self, k: &str, v: u64) -> Dict {
        // SAFETY: ídem.
        unsafe { xpc_dictionary_set_uint64(self.0, Self::key(k).as_ptr(), v) };
        self
    }
    fn f64(self, k: &str, v: f64) -> Dict {
        // SAFETY: ídem.
        unsafe { xpc_dictionary_set_double(self.0, Self::key(k).as_ptr(), v) };
        self
    }
    fn dict(self, k: &str, v: Dict) -> Dict {
        // SAFETY: ídem; el diccionario de afuera retiene al de adentro, y `v` suelta el suyo al salir.
        unsafe { xpc_dictionary_set_value(self.0, Self::key(k).as_ptr(), v.0) };
        self
    }
}

impl Drop for Dict {
    fn drop(&mut self) {
        // SAFETY: +1 de `xpc_dictionary_create`.
        unsafe { xpc_release(self.0) };
    }
}

fn message(kind: &str, barrier: bool, payload: Dict) -> Dict {
    Dict::new().string("messageType", kind).bool("isBarrier", barrier).string("featureIdentifier", DIGITIZER).dict("payload", payload)
}

struct Connection {
    xpc: Xpc,
    dead: Arc<AtomicBool>,
}

impl Drop for Connection {
    fn drop(&mut self) {
        // SAFETY: la conexión es nuestra (+1); se cancela antes de soltarla.
        unsafe {
            xpc_connection_cancel(self.xpc);
            xpc_release(self.xpc);
        }
    }
}

pub struct Dtu {
    device: Shared,
    queue: DispatchRetained<DispatchQueue>,
    connection: Mutex<Option<Connection>>,
}

// SAFETY: la conexión XPC acepta mensajes de cualquier hilo; lo demás está retenido y con candado.
unsafe impl Send for Dtu {}
unsafe impl Sync for Dtu {}

impl Dtu {
    /// Abre la conexión y comprueba que el `dtuhidd` responda. Bloquea (hasta ~12 s): llamar fuera de la
    /// interfaz.
    pub fn open(device: &Shared) -> Result<Dtu, String> {
        // SAFETY: retiene el SimDevice para reabrir la conexión después.
        let device = Shared(unsafe { Retained::retain(device.ptr()) }.ok_or("aparato nulo")?);
        let dtu = Dtu { device, queue: DispatchQueue::new("controlcode.simulator.dtuhid", None), connection: Mutex::new(None) };
        let mut last = String::new();
        for _ in 0..LIVENESS_TRIES {
            match dtu.connect().and_then(|c| dtu.alive(&c).map(|()| c)) {
                Ok(c) => {
                    *dtu.connection.lock().map_err(|e| e.to_string())? = Some(c);
                    return Ok(dtu);
                }
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    fn connect(&self) -> Result<Connection, String> {
        let sim = sim()?;
        let name = ns_string(DIGITIZER);
        let mut error: *mut AnyObject = std::ptr::null_mut();
        // SAFETY: `lookup:error:` de SimDevice, tipo "I32@0:8@16^@24" comprobado en el binario.
        let port = unsafe {
            call!(self.device.ptr(), sel!(lookup:error:), Retained::as_ptr(&name) as *mut AnyObject => *mut AnyObject, &mut error => *mut *mut AnyObject; -> u32)
        };
        if port == 0 || port == u32::MAX {
            return Err("El simulador no tiene el servicio de toque nuevo (dtuhidd).".into());
        }
        let dead = Arc::new(AtomicBool::new(false));
        let on_event = dead.clone();
        // Error en la conexión (el servicio salió): el próximo evento abre otra.
        let handler = RcBlock::new(move |event: Xpc| {
            // SAFETY: XPC entrega un objeto vivo durante el bloque.
            if unsafe { xpc_get_type(event) } == unsafe { &_xpc_type_error } as *const u8 as *const c_void {
                on_event.store(true, Ordering::Release);
            }
        });
        // SAFETY: el orden de idb; `enable_sim2host` antes del resume. El endpoint consume el derecho de
        // envío del puerto; endpoint y conexión vienen +1 (el endpoint se suelta después de crear la
        // conexión).
        let xpc = unsafe {
            let endpoint = (sim.endpoint)(port);
            let xpc = xpc_connection_create_from_endpoint(endpoint);
            xpc_release(endpoint);
            if xpc.is_null() {
                return Err("No se abrió la conexión con el dtuhidd.".into());
            }
            (sim.enable)(xpc);
            xpc_connection_set_target_queue(xpc, &*self.queue as *const DispatchQueue as *mut c_void);
            xpc_connection_set_event_handler(xpc, &*handler as *const _ as *mut c_void);
            xpc_connection_resume(xpc);
            xpc
        };
        Ok(Connection { xpc, dead })
    }

    /// ¿Responde el `dtuhidd`? Una tecla 0 suelta, con respuesta (la misma prueba de idb).
    fn alive(&self, connection: &Connection) -> Result<(), String> {
        let probe = message("IndigoKeyboardButtonEvent", true, Dict::new().u64("usageCode", 0).u64("state", 2));
        let (tx, rx) = mpsc::channel::<bool>();
        let reply = RcBlock::new(move |answer: Xpc| {
            // SAFETY: objeto vivo durante el bloque.
            let error = unsafe { xpc_get_type(answer) } == unsafe { &_xpc_type_error } as *const u8 as *const c_void;
            let _ = tx.send(!error);
        });
        // SAFETY: conexión activa; XPC copia el bloque.
        unsafe {
            xpc_connection_send_message_with_reply(connection.xpc, probe.0, &*self.queue as *const DispatchQueue as *mut c_void, &*reply as *const _ as *mut c_void);
        }
        match rx.recv_timeout(LIVENESS_WAIT) {
            Ok(true) => Ok(()),
            Ok(false) => Err("El dtuhidd rechazó la conexión.".into()),
            Err(_) => Err("El dtuhidd no respondió.".into()),
        }
    }

    /// Manda por la cola del HID (el orden es el de llegada; la interfaz no espera nada).
    fn send(self: &Arc<Self>, event: Dict) {
        struct Pending(Dict);
        // SAFETY: el diccionario solo lo lee la cola después de esto.
        unsafe impl Send for Pending {}
        let event = Pending(event);
        let this = self.clone();
        self.queue.exec_async(move || {
            let event = event;
            let Ok(mut current) = this.connection.lock() else { return };
            if current.as_ref().is_none_or(|c| c.dead.load(Ordering::Acquire)) {
                *current = this.connect().ok();
            }
            if let Some(c) = current.as_ref() {
                // SAFETY: conexión activa; XPC copia el mensaje.
                unsafe { xpc_connection_send_message(c.xpc, event.0 .0) };
            }
        });
    }

    /// Un dedo en `ratio` (0..1, origen arriba).
    pub fn touch(self: &Arc<Self>, ratio: (f64, f64), phase: Touch, edge: u64) {
        let point = Dict::new().f64("x", ratio.0).f64("y", ratio.1);
        let payload = Dict::new().dict("pointOne", point).u64("eventType", phase as u64).u64("edge", edge).u64("target", 0);
        self.send(message("IndigoDigitizerEvent", false, payload));
    }

    /// Un botón por su uso HID de la página de consumo (0x0C).
    pub fn button(self: &Arc<Self>, usage: u64, down: bool) {
        let payload = Dict::new().u64("usagePage", 0x0C).u64("usageCode", usage).u64("state", if down { 1 } else { 2 });
        self.send(message("IndigoButtonEvent", false, payload));
    }

    pub fn key(self: &Arc<Self>, usage: u32, down: bool) {
        let payload = Dict::new().u64("usageCode", u64::from(usage)).u64("state", if down { 1 } else { 2 });
        self.send(message("IndigoKeyboardButtonEvent", false, payload));
    }
}

/// Los botones del Indigo viejo (`model::button_source`) en el uso HID que espera el `dtuhidd`.
pub fn button_usage(source: i32) -> Option<u64> {
    match source {
        0 => Some(0x40),             // home
        1 | 0xbb8 => Some(0x30),     // lock, side
        0x400002 => Some(0xCF),      // siri
        _ => None,
    }
}
