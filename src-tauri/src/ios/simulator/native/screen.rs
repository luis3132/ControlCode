//! La pantalla principal del simulador: el puerto de IO que es un `SimScreen` de tipo LCD. De ella salen la
//! `IOSurface` que dibuja iOS (la misma memoria de la GPU, sin copia) y los avisos de cuadro nuevo, solo
//! cuando algo cambia en la pantalla.

use std::time::{Duration, Instant};

use objc2::rc::autoreleasepool;
use objc2::runtime::AnyObject;
use objc2::sel;

use super::objc::{call, responds, retain, Shared};
use super::kit::CGSize;

/// El tipo de la pantalla principal en las propiedades (`screenType`): las otras son TV-out, AirPlay y la
/// redimensionable.
const LCD: i64 = 0;

pub struct Screen {
    pub obj: Shared,
    /// Tamaño en píxeles (`pixelSize`).
    pub pixels: (f64, f64),
    /// Píxeles por punto de iOS (`mainScreenScale` del tipo de aparato: 2 o 3).
    pub scale: f64,
}

/// # Safety
/// `device` es un SimDevice vivo.
unsafe fn find_lcd(device: *mut AnyObject) -> Option<Screen> {
    unsafe {
        let io = call!(device, sel!(io); -> *mut AnyObject);
        if io.is_null() {
            return None;
        }
        let ports = call!(io, sel!(ioPorts); -> *mut AnyObject);
        let count = if ports.is_null() { 0 } else { call!(ports, sel!(count); -> usize) };
        for i in 0..count {
            let port = call!(ports, sel!(objectAtIndex:), i => usize; -> *mut AnyObject);
            let descriptor = call!(port, sel!(descriptor); -> *mut AnyObject);
            if descriptor.is_null()
                || !responds(descriptor, sel!(registerScreenCallbacksWithUUID:callbackQueue:frameCallback:surfacesChangedCallback:propertiesChangedCallback:))
            {
                continue;
            }
            let props = call!(descriptor, sel!(screenProperties); -> *mut AnyObject);
            if props.is_null() || call!(props, sel!(screenType); -> i64) != LCD {
                continue;
            }
            let size = call!(props, sel!(pixelSize); -> CGSize);
            let kind = call!(device, sel!(deviceType); -> *mut AnyObject);
            let scale = if kind.is_null() { 0.0 } else { f64::from(call!(kind, sel!(mainScreenScale); -> f32)) };
            let scale = if scale >= 1.0 { scale } else { 3.0 };
            return retain(descriptor).map(|obj| Screen { obj: Shared(obj), pixels: (size.width, size.height), scale });
        }
        None
    }
}

/// La pantalla LCD de un simulador prendido. Justo después del arranque los puertos todavía están
/// apareciendo: espera hasta `wait`.
pub fn lcd(device: &Shared, wait: Duration) -> Result<Screen, String> {
    let until = Instant::now() + wait;
    loop {
        // SAFETY: `device` es un SimDevice retenido.
        if let Some(screen) = autoreleasepool(|_| unsafe { find_lcd(device.ptr()) }) {
            return Ok(screen);
        }
        if Instant::now() >= until {
            return Err("La pantalla del simulador no apareció. ¿Terminó de prender?".into());
        }
        // No hay a qué suscribirse: es el puerto de IO de CoreSimulator, que no avisa cuando aparece.
        std::thread::park_timeout(Duration::from_millis(150));
    }
}

impl Screen {
    /// El tamaño en puntos de iOS (lo que usan los agentes).
    pub fn points(&self) -> (f64, f64) {
        (self.pixels.0 / self.scale, self.pixels.1 / self.scale)
    }
}

#[link(name = "IOSurface", kind = "framework")]
unsafe extern "C" {
    fn IOSurfaceLock(buffer: *const std::ffi::c_void, options: u32, seed: *mut u32) -> i32;
    fn IOSurfaceUnlock(buffer: *const std::ffi::c_void, options: u32, seed: *mut u32) -> i32;
    fn IOSurfaceGetBaseAddress(buffer: *const std::ffi::c_void) -> *const u8;
    fn IOSurfaceGetBytesPerRow(buffer: *const std::ffi::c_void) -> usize;
    fn IOSurfaceGetWidth(buffer: *const std::ffi::c_void) -> usize;
    fn IOSurfaceGetHeight(buffer: *const std::ffi::c_void) -> usize;
    fn IOSurfaceGetPixelFormat(buffer: *const std::ffi::c_void) -> u32;
    fn IOSurfaceGetSeed(buffer: *const std::ffi::c_void) -> u32;
}

/// `kIOSurfaceLockReadOnly`: leer sin marcar la superficie como escrita (el seed no avanza por nuestra
/// culpa).
const LOCK_READ_ONLY: u32 = 1;
/// `'BGRA'`: 8 bits por canal, azul primero en la memoria. El único formato que entiende `Pixels`.
pub const BGRA: u32 = 0x4247_5241;

/// La superficie que iOS dibuja ahora, retenida. Su seed avanza con cada cuadro que escribe iOS.
pub struct Surface(Shared);

/// Una copia coherente de los píxeles: el seed fue el mismo antes y después de copiar, así que no agarró
/// medio cuadro.
pub struct Pixels {
    pub width: usize,
    pub height: usize,
    /// Filas de `width * 4` bytes, BGRA, sin el relleno del final de fila de la superficie.
    pub data: Vec<u8>,
}

impl Screen {
    /// La superficie actual de la pantalla (ida y vuelta XPC al servicio de CoreSimulator, ~ms). No
    /// guardarla mucho tiempo: al girar, iOS pasa a dibujar en otra y la vieja deja de cambiar.
    pub fn surface(&self) -> Option<Surface> {
        // SAFETY: `framebufferSurface` es del protocolo SimDisplayIOSurfaceRenderable, que la pantalla
        // implementa (el mismo que usa `view.rs`); el retorno es +0 y queda retenido acá.
        unsafe {
            let s = call!(self.obj.ptr(), sel!(framebufferSurface); -> *mut AnyObject);
            let s = if s.is_null() { call!(self.obj.ptr(), sel!(maskedFramebufferSurface); -> *mut AnyObject) } else { s };
            retain(s).map(|s| Surface(Shared(s)))
        }
    }
}

impl Surface {
    fn raw(&self) -> *const std::ffi::c_void {
        self.0.ptr() as *const std::ffi::c_void
    }

    /// Copia los píxeles. Si iOS escribió durante la copia (el seed cambió), prueba de nuevo; después de 4
    /// veces desiste, para no devolver nunca una mezcla de dos cuadros.
    pub fn pixels(&self) -> Result<Pixels, String> {
        let raw = self.raw();
        // SAFETY: IOSurface retenida; la memoria solo se lee entre Lock y Unlock, dentro de `height *
        // bytes_per_row`.
        unsafe {
            let format = IOSurfaceGetPixelFormat(raw);
            if format != BGRA {
                return Err(format!("Formato de pantalla {format:#x} no soportado."));
            }
            let (width, height, row) = (IOSurfaceGetWidth(raw), IOSurfaceGetHeight(raw), IOSurfaceGetBytesPerRow(raw));
            if width == 0 || height == 0 || row < width * 4 {
                return Err("Pantalla sin píxeles.".into());
            }
            for _ in 0..4 {
                let mut before = 0u32;
                if IOSurfaceLock(raw, LOCK_READ_ONLY, &mut before) != 0 {
                    return Err("No se pudo leer la pantalla.".into());
                }
                let base = IOSurfaceGetBaseAddress(raw);
                let mut data = Vec::with_capacity(width * height * 4);
                if !base.is_null() {
                    for y in 0..height {
                        data.extend_from_slice(std::slice::from_raw_parts(base.add(y * row), width * 4));
                    }
                }
                let mut after = 0u32;
                IOSurfaceUnlock(raw, LOCK_READ_ONLY, &mut after);
                if base.is_null() {
                    return Err("La pantalla no está en memoria.".into());
                }
                if before == after && IOSurfaceGetSeed(raw) == before {
                    return Ok(Pixels { width, height, data });
                }
            }
            Err("La pantalla no dejó de cambiar durante la lectura.".into())
        }
    }
}
