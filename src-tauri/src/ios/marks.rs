//! El gesto de un agente dibujado encima de la pantalla, con su color.
//!
//! La pantalla es una capa nativa por encima del webview: lo que dibuje el DOM queda
//! debajo. Por eso la marca también es nativa: unos círculos que se desvanecen solos.

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::sel;

use dispatch2::{DispatchQueue, DispatchTime};

use super::simulator::native::objc::{call, class, ns_string, retain, Shared};
use super::simulator::native::view::{cg_rect, transaction, CGRect};

/// Cuánto tarda en desvanecerse.
const FADE_S: f64 = 1.6;

/// Un toque o un arrastre, en proporción de la pantalla como se ve (0..1, origen arriba).
#[derive(Debug, Clone)]
pub struct Mark {
    pub from: (f64, f64),
    /// Hasta dónde llegó el dedo, si fue un arrastre.
    pub to: Option<(f64, f64)>,
    /// El color del agente (rojo, verde, azul; 0..1).
    pub color: (f64, f64, f64),
}

/// Los círculos a dibujar, en proporción: `(x, y, radio en puntos)`. Un arrastre es un rastro
/// que crece hacia donde terminó el dedo.
fn dots(mark: &Mark) -> Vec<(f64, f64, f64)> {
    const STEPS: u32 = 7;
    let Some(to) = mark.to else {
        return vec![(mark.from.0, mark.from.1, 22.0)];
    };
    (0..=STEPS)
        .map(|i| {
            let t = f64::from(i) / f64::from(STEPS);
            (mark.from.0 + (to.0 - mark.from.0) * t, mark.from.1 + (to.1 - mark.from.1) * t, 6.0 + 12.0 * t)
        })
        .collect()
}

/// Dibuja la marca sobre `layer`, la capa de una pantalla de `width` por `height`.
///
/// # Safety
/// `layer` es la capa viva de la vista, en el hilo de la interfaz.
pub unsafe fn draw(layer: *mut AnyObject, width: f64, height: f64, mark: &Mark) {
    let (Some(layer_class), Some(color_class), Some(animation_class)) =
        (class(c"CALayer"), class(c"NSColor"), class(c"CABasicAnimation"))
    else {
        return;
    };
    let (r, g, b) = mark.color;
    let mut drawn = Vec::new();
    // SAFETY: CALayer, NSColor y CABasicAnimation, públicos, en el hilo de la interfaz y en una transacción
    // sin animación implícita.
    unsafe {
        let color = |alpha: f64| {
            let color = call!(color_class, sel!(colorWithSRGBRed:green:blue:alpha:), r => f64, g => f64, b => f64, alpha => f64; -> *mut AnyObject);
            call!(color, sel!(CGColor); -> *mut std::ffi::c_void)
        };
        transaction(|| {
            for (x, y, radius) in dots(mark) {
                let dot = call!(layer_class, sel!(layer); -> *mut AnyObject);
                let frame = cg_rect(x * width - radius, y * height - radius, radius * 2.0, radius * 2.0);
                call!(dot, sel!(setFrame:), frame => CGRect; -> ());
                call!(dot, sel!(setCornerRadius:), radius => f64; -> ());
                call!(dot, sel!(setBackgroundColor:), color(0.35) => *mut std::ffi::c_void; -> ());
                call!(dot, sel!(setBorderColor:), color(1.0) => *mut std::ffi::c_void; -> ());
                call!(dot, sel!(setBorderWidth:), 2.0 => f64; -> ());
                call!(dot, sel!(setOpacity:), 0.0 => f32; -> ());
                call!(layer, sel!(addSublayer:), dot => *mut AnyObject; -> ());

                let key = ns_string("opacity");
                let key = Retained::as_ptr(&key) as *mut AnyObject;
                let fade = call!(animation_class, sel!(animationWithKeyPath:), key => *mut AnyObject; -> *mut AnyObject);
                let number = class(c"NSNumber").expect("Foundation");
                let one = call!(number, sel!(numberWithDouble:), 1.0 => f64; -> *mut AnyObject);
                let zero = call!(number, sel!(numberWithDouble:), 0.0 => f64; -> *mut AnyObject);
                call!(fade, sel!(setFromValue:), one => *mut AnyObject; -> ());
                call!(fade, sel!(setToValue:), zero => *mut AnyObject; -> ());
                call!(fade, sel!(setDuration:), FADE_S => f64; -> ());
                call!(dot, sel!(addAnimation:forKey:), fade => *mut AnyObject, key => *mut AnyObject; -> ());
                drawn.extend(retain(dot).map(Shared));
            }
        });
    }
    // Ya transparentes, se sacan de la pantalla.
    let when = DispatchTime::NOW.time((FADE_S * 1e9) as i64);
    let _ = DispatchQueue::main().after(when, move || {
        for dot in &drawn {
            // SAFETY: la capa está retenida, y la cola principal es el hilo de la interfaz.
            unsafe { call!(dot.ptr(), sel!(removeFromSuperlayer); -> ()) };
        }
    });
}
