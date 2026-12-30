//! El lado macOS del simulador: CoreSimulator (los aparatos), la pantalla (IOSurface), el HID (toque,
//! botones, teclado) y la vista que muestra la pantalla en la ventana. Las funciones de acá bloquean (XPC
//! con el servicio de CoreSimulator): se llaman fuera del hilo de la interfaz, salvo las de `view`.

pub(crate) mod objc;
mod device;
mod dtu;
pub mod hid;
mod kit;
mod purple;
pub mod screen;
mod slim;
pub mod view;

use std::sync::Arc;
use std::time::Duration;

use crate::ios::simulator::model::{self, Device};
use crate::ios::simulator::ops::orientation;

pub use purple::orient;

/// Cuánto esperar a que aparezca la pantalla después del arranque (el launchd sube antes que su puerto de
/// IO).
const SCREEN_WAIT: Duration = Duration::from_secs(60);

pub fn devices() -> Result<Vec<Device>, String> {
    static SWEPT: std::sync::Once = std::sync::Once::new();
    SWEPT.call_once(slim::restore_leftovers);
    device::list()
}

/// Prende y espera a que exista la pantalla. En modo liviano (`light`), con el simulador apagado, arranca
/// sin los servicios pesados de iOS (`simulator::slim`: el archivo original vuelve en cuanto existe la
/// pantalla).
pub fn boot(udid: &str, light: bool) -> Result<(), String> {
    let dev = device::find(udid)?;
    let slimmed = light && device::state(&dev) == model::STATE_SHUTDOWN && match slim::apply(udid) {
        Ok(_) => true,
        Err(e) => {
            eprintln!("[ios] modo liviano sin la lista de servicios: {e}");
            false
        }
    };
    let ready = device::boot(&dev).and_then(|()| screen::lcd(&dev, SCREEN_WAIT).map(|_| ()));
    if slimmed {
        // El puerto de la pantalla es del lado de la Mac y puede aparecer antes de que el `launchd_sim` lea
        // el archivo. Lo lee antes de abrir el primer servicio: si ya tiene hijos, ya lo leyó.
        if ready.is_ok() {
            launchd_started(udid, Duration::from_secs(30));
        }
        slim::restore(udid);
    }
    ready
}

pub fn shutdown(udid: &str) -> Result<(), String> {
    let dev = device::find(udid)?;
    hid::forget(udid);
    device::shutdown(&dev)
}

/// La pantalla y el HID de un simulador prendido, para mostrarlo o para que lo toque un agente.
pub fn connect(udid: &str) -> Result<(screen::Screen, Arc<hid::Hid>), String> {
    let dev = device::find(udid)?;
    if device::state(&dev) != model::STATE_BOOTED {
        return Err("El simulador está apagado: prendelo primero.".into());
    }
    let screen = screen::lcd(&dev, SCREEN_WAIT)?;
    let hid = hid::for_device(udid, &dev)?;
    Ok((screen, hid))
}

/// La pantalla de un simulador ya prendido, sin esperar ni abrir el HID: para fotografiarla por la
/// `IOSurface`.
pub fn screen(udid: &str) -> Result<screen::Screen, String> {
    let dev = device::find(udid)?;
    if device::state(&dev) != model::STATE_BOOTED {
        return Err("El simulador está apagado: prendelo primero.".into());
    }
    screen::lcd(&dev, Duration::ZERO)
}

/// El tamaño de la pantalla como se ve, en puntos de iOS.
pub fn points(udid: &str) -> Result<(f64, f64), String> {
    Ok(model::oriented_size(screen(udid)?.points(), orientation(udid)))
}

/// Un toque en (x, y) puntos de iOS: baja, se queda `ms` y sube.
pub fn tap(udid: &str, x: f64, y: f64, ms: u64) -> Result<(), String> {
    let (screen, hid) = connect(udid)?;
    // Los puntos son los de la pantalla como se ve (la de la captura, que ya sale derecha): apaisada,
    // vuelven a la superficie vertical, que es la del HID.
    let turned = orientation(udid);
    let ratio = model::point_ratio(x, y, model::oriented_size(screen.points(), turned))?;
    let ratio = model::native_ratio(ratio, turned);
    hid.touch(ratio, hid::Phase::Down)?;
    std::thread::sleep(Duration::from_millis(ms));
    hid.touch(ratio, hid::Phase::Up)
}

/// Desliza de un punto a otro en `ms` milisegundos (puntos de iOS).
pub fn swipe(udid: &str, from: (f64, f64), to: (f64, f64), ms: u64) -> Result<(), String> {
    let (screen, hid) = connect(udid)?;
    // Como en `tap`: puntos de la pantalla derecha → proporción en la superficie vertical (la cuenta es
    // lineal, así que los pasos intermedios también caen donde deben).
    let turned = orientation(udid);
    let size = model::oriented_size(screen.points(), turned);
    let a = model::native_ratio(model::point_ratio(from.0, from.1, size)?, turned);
    let b = model::native_ratio(model::point_ratio(to.0, to.1, size)?, turned);
    // Pasos de ~16 ms: Indigo descarta los arrastres por encima de 60 por segundo.
    let steps = (ms / 16).clamp(4, 120) as u32;
    let points = model::swipe_points(a, b, steps);
    hid.touch(points[0], hid::Phase::Down)?;
    for p in &points[1..] {
        std::thread::sleep(Duration::from_millis(16));
        hid.touch(*p, hid::Phase::Move)?;
    }
    hid.touch(*points.last().unwrap_or(&b), hid::Phase::Up)
}

pub fn type_text(udid: &str, text: &str) -> Result<(), String> {
    let keys = model::text_keys(text)?;
    let (_, hid) = connect(udid)?;
    for (usage, shift) in keys {
        if shift {
            hid.key(0xe1, true)?;
        }
        hid.key(usage, true)?;
        hid.key(usage, false)?;
        if shift {
            hid.key(0xe1, false)?;
        }
    }
    Ok(())
}

pub fn key(udid: &str, name: &str) -> Result<(), String> {
    let usage = model::key_usage(name)?;
    let (_, hid) = connect(udid)?;
    hid.key(usage, true)?;
    hid.key(usage, false)
}

/// ⌘A: selecciona todo en el campo con foco.
pub fn select_all(udid: &str) -> Result<(), String> {
    const COMMAND: u32 = 0xe3;
    let (_, hid) = connect(udid)?;
    hid.key(COMMAND, true)?;
    hid.key(0x04, true)?;
    hid.key(0x04, false)?;
    hid.key(COMMAND, false)
}

pub fn button(udid: &str, name: &str) -> Result<(), String> {
    let source = model::button_source(name)?;
    let (screen, hid) = connect(udid)?;
    // El botón de inicio espera un posible segundo clic (~400 ms hasta el primer cuadro). Sin botón físico,
    // el gesto de la barra reacciona enseguida. Apaisado, la barra queda en otro borde: sigue el botón.
    if source == model::button_source("home")?
        && hid.has_edge_touch()
        && orientation(udid) == 1
        && model::has_home_indicator(screen.points())
    {
        let points = model::home_gesture_points();
        hid.touch(points[0], hid::Phase::Down)?;
        for p in &points[1..] {
            std::thread::sleep(Duration::from_millis(16));
            hid.touch(*p, hid::Phase::Move)?;
        }
        return hid.touch(*points.last().unwrap_or(&points[0]), hid::Phase::Up);
    }
    hid.button(source, true)?;
    std::thread::sleep(Duration::from_millis(80));
    hid.button(source, false)
}

/// Los procesos de iOS de un simulador: su `launchd_sim` (la ruta tiene el UDID) y toda la descendencia.
fn ios_processes(udid: &str) -> Result<Vec<u32>, String> {
    let out = crate::ios::output("/bin/ps", &["-axo", "pid=,ppid=,command="], Duration::from_secs(5))?;
    Ok(model::process_tree(&String::from_utf8_lossy(&out.stdout), udid))
}

/// Espera a que el `launchd_sim` del simulador abra los primeros servicios (hasta `wait`).
fn launchd_started(udid: &str, wait: Duration) {
    let until = std::time::Instant::now() + wait;
    while std::time::Instant::now() < until {
        if ios_processes(udid).map(|p| p.len() > 5).unwrap_or(false) {
            return;
        }
        // El `launchd_sim` no avisa cuando sube: es el mismo caso del puerto de la pantalla en
        // `screen::lcd`.
        std::thread::park_timeout(Duration::from_millis(150));
    }
}
