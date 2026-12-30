//! Girar el iOS del simulador. No hay `simctl` para esto, y el Xcode 27 ya no trae la app Simulator: el
//! giro va como un `GSEvent` de orientación (tipo 50) a la `PurpleWorkspacePort` de adentro del aparato,
//! que `-[SimDevice lookup:error:]` devuelve como un puerto mach del lado de la Mac. El `backboardd` lee el
//! evento ("Got an orientation event from a GSEvent"), cambia la orientación del aparato y les avisa a las
//! apps, como en el giro de verdad. El formato del mensaje está en `model::orientation_message` (medido
//! contra iOS 27).

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::sel;

use super::device;
use super::objc::{call, ns_string};
use crate::ios::simulator::model;

#[link(name = "System", kind = "dylib")]
unsafe extern "C" {
    fn mach_msg(msg: *mut u8, option: i32, send_size: u32, rcv_size: u32, rcv_name: u32, timeout: u32, notify: u32) -> i32;
    fn mach_port_deallocate(task: u32, name: u32) -> i32;
    static mach_task_self_: u32;
}

const MACH_SEND_MSG: i32 = 0x0000_0001;
const MACH_SEND_TIMEOUT: i32 = 0x0000_0010;
/// Cuánto esperar a que la cola del puerto acepte el mensaje (ms): el `backboardd` lee enseguida.
const SEND_TIMEOUT_MS: u32 = 1000;

/// Pone el simulador en la orientación `orientation` (`UIDeviceOrientation`: 1 a 4).
pub fn orient(udid: &str, orientation: u32) -> Result<(), String> {
    let dev = device::find(udid)?;
    if device::state(&dev) != model::STATE_BOOTED {
        return Err("El simulador está apagado: prendelo primero.".into());
    }
    let name = ns_string("PurpleWorkspacePort");
    let mut error: *mut AnyObject = std::ptr::null_mut();
    // SAFETY: `lookup:error:` de SimDevice, tipo "I32@0:8@16^@24" (el mismo de `dtu.rs`); devuelve un
    // derecho de envío al puerto, que se suelta abajo.
    let port = unsafe {
        call!(dev.ptr(), sel!(lookup:error:), Retained::as_ptr(&name) as *mut AnyObject => *mut AnyObject, &mut error => *mut *mut AnyObject; -> u32)
    };
    if port == 0 || port == u32::MAX {
        return Err("El simulador no abrió el puerto de eventos de iOS (PurpleWorkspacePort).".into());
    }
    let mut msg = model::orientation_message(port, orientation);
    // SAFETY: `msg` es un mensaje mach completo y simple (sin descriptores), del tamaño declarado en el
    // encabezado; solo envío, con plazo. El puerto es nuestro (vino del lookup) y se suelta después, haya
    // salido bien o no.
    let kr = unsafe {
        let kr = mach_msg(msg.as_mut_ptr(), MACH_SEND_MSG | MACH_SEND_TIMEOUT, msg.len() as u32, 0, 0, SEND_TIMEOUT_MS, 0);
        mach_port_deallocate(mach_task_self_, port);
        kr
    };
    if kr != 0 {
        return Err(format!("iOS no recibió el giro (mach_msg {kr:#x})."));
    }
    Ok(())
}
