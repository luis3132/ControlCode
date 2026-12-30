//! Los simuladores del Xcode por CoreSimulator: listar, prender y apagar, sin la app Simulator.

use std::ptr::null_mut;

use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::AnyObject;
use objc2::sel;

use super::kit;
use super::objc::{call, class, ns_string, retain, string, Shared};
use crate::ios::simulator::model::{self, Device};

/// `SimServiceContext` del Xcode elegido → el conjunto de aparatos por defecto (el mismo de `simctl`).
fn device_set() -> Result<*mut AnyObject, String> {
    let kit = kit::kit()?;
    let ctx_class = class(c"SimServiceContext").ok_or("CoreSimulator no tiene SimServiceContext.")?;
    let dir = ns_string(&kit.developer_dir.to_string_lossy());
    let mut error: *mut AnyObject = null_mut();
    // SAFETY: firmas públicas de CoreSimulator (las mismas que usa simctl); objetos +0.
    unsafe {
        let ctx = call!(ctx_class, sel!(sharedServiceContextForDeveloperDir:error:),
            Retained::as_ptr(&dir) as *mut AnyObject => *mut AnyObject, &mut error => *mut *mut AnyObject; -> *mut AnyObject);
        if ctx.is_null() {
            return Err("El servicio de CoreSimulator no respondió.".into());
        }
        let set = call!(ctx, sel!(defaultDeviceSetWithError:), &mut error => *mut *mut AnyObject; -> *mut AnyObject);
        if set.is_null() { Err("No se pudieron leer los simuladores del Xcode.".into()) } else { Ok(set) }
    }
}

/// La pantalla del tipo de aparato en puntos. `mainScreenSize` viene en píxeles.
///
/// # Safety
/// `kind` es nulo o un `SimDeviceType` vivo.
unsafe fn screen_points(kind: *mut AnyObject) -> (f64, f64) {
    if kind.is_null() {
        return (0.0, 0.0);
    }
    unsafe {
        let size = call!(kind, sel!(mainScreenSize); -> kit::CGSize);
        let scale = f64::from(call!(kind, sel!(mainScreenScale); -> f32));
        if scale < 1.0 { (0.0, 0.0) } else { (size.width / scale, size.height / scale) }
    }
}

/// # Safety
/// `device` es un `SimDevice` vivo.
unsafe fn describe(device: *mut AnyObject) -> Option<Device> {
    unsafe {
        let name = string(call!(device, sel!(name); -> *mut AnyObject));
        let uuid = call!(device, sel!(UDID); -> *mut AnyObject);
        let udid = string(call!(uuid, sel!(UUIDString); -> *mut AnyObject));
        let runtime_obj = call!(device, sel!(runtime); -> *mut AnyObject);
        let runtime = if runtime_obj.is_null() { String::new() } else { string(call!(runtime_obj, sel!(name); -> *mut AnyObject)) };
        let family = model::family_of(&name, &runtime)?;
        let state = call!(device, sel!(state); -> u64);
        let (width, height) = screen_points(call!(device, sel!(deviceType); -> *mut AnyObject));
        Some(Device { udid, name, runtime, family: family.into(), state: model::state_name(state).into(), width, height })
    }
}

/// Los iPhone y iPad instalados, en el orden del selector.
pub fn list() -> Result<Vec<Device>, String> {
    autoreleasepool(|_| {
        let set = device_set()?;
        let mut out = Vec::new();
        // SAFETY: `devices` es un NSArray de SimDevice.
        unsafe {
            let devices = call!(set, sel!(devices); -> *mut AnyObject);
            let count = call!(devices, sel!(count); -> usize);
            for i in 0..count {
                let device = call!(devices, sel!(objectAtIndex:), i => usize; -> *mut AnyObject);
                out.extend(describe(device));
            }
        }
        model::sort_devices(&mut out);
        Ok(out)
    })
}

/// El `SimDevice` de un UDID, retenido para usarlo fuera del pool.
pub fn find(udid: &str) -> Result<Shared, String> {
    autoreleasepool(|_| {
        let set = device_set()?;
        // SAFETY: `devices` es un NSArray de SimDevice; el encontrado queda retenido.
        unsafe {
            let devices = call!(set, sel!(devices); -> *mut AnyObject);
            let count = call!(devices, sel!(count); -> usize);
            for i in 0..count {
                let device = call!(devices, sel!(objectAtIndex:), i => usize; -> *mut AnyObject);
                let uuid = call!(device, sel!(UDID); -> *mut AnyObject);
                if string(call!(uuid, sel!(UUIDString); -> *mut AnyObject)).eq_ignore_ascii_case(udid) {
                    return retain(device).map(Shared).ok_or_else(|| "El simulador desapareció.".to_string());
                }
            }
        }
        Err(format!("El simulador {udid} ya no existe en el Xcode."))
    })
}

pub fn state(device: &Shared) -> u64 {
    // SAFETY: `device` es un SimDevice retenido.
    unsafe { call!(device.ptr(), sel!(state); -> u64) }
}

fn error_text(error: *mut AnyObject) -> String {
    if error.is_null() {
        return "CoreSimulator no dijo por qué".into();
    }
    // SAFETY: es un NSError.
    unsafe { string(call!(error, sel!(localizedDescription); -> *mut AnyObject)) }
}

/// Prende sin `persist`: el simulador queda atado a este proceso y se apaga junto con Control Code, incluso
/// si la app se cae (nada de simuladores huérfanos gastando memoria). Bloquea hasta que sube el launchd del
/// aparato (iOS todavía termina de arrancar después); llamar fuera del hilo de la interfaz.
pub fn boot(device: &Shared) -> Result<(), String> {
    if state(device) == model::STATE_BOOTED {
        return Ok(());
    }
    autoreleasepool(|_| {
        let dict_class = class(c"NSMutableDictionary").ok_or("Falta Foundation.")?;
        let number_class = class(c"NSNumber").ok_or("Falta Foundation.")?;
        // SAFETY: Foundation, pública; `bootWithOptions:error:` es la llamada de simctl.
        unsafe {
            let options = call!(dict_class, sel!(dictionary); -> *mut AnyObject);
            let no = call!(number_class, sel!(numberWithBool:), false => bool; -> *mut AnyObject);
            let persist = ns_string("persist");
            call!(options, sel!(setObject:forKey:), no => *mut AnyObject, Retained::as_ptr(&persist) as *mut AnyObject => *mut AnyObject; -> ());
            let mut error: *mut AnyObject = null_mut();
            let ok = call!(device.ptr(), sel!(bootWithOptions:error:), options => *mut AnyObject, &mut error => *mut *mut AnyObject; -> bool);
            if ok { Ok(()) } else { Err(format!("No se pudo prender el simulador: {}.", error_text(error))) }
        }
    })
}

pub fn shutdown(device: &Shared) -> Result<(), String> {
    if state(device) == model::STATE_SHUTDOWN {
        return Ok(());
    }
    autoreleasepool(|_| {
        let mut error: *mut AnyObject = null_mut();
        // SAFETY: `shutdownWithError:` es la llamada de simctl.
        let ok = unsafe { call!(device.ptr(), sel!(shutdownWithError:), &mut error => *mut *mut AnyObject; -> bool) };
        if ok { Ok(()) } else { Err(format!("No se pudo apagar el simulador: {}.", error_text(error))) }
    })
}
