//! Leer la pantalla de un dispositivo Apple: qué texto hay y dónde.
//!
//! iOS no tiene un equivalente a `uiautomator`: su árbol de accesibilidad solo se lee desde
//! adentro, con un test de XCUITest instalado en el aparato. Así que la pantalla se lee como
//! la lee una persona, mirándola: OCR con Vision, el de macOS, sin que nada salga de la Mac.
//! Lo que no tiene texto (un ícono, una foto) no aparece: para eso está la captura.

use serde::Deserialize;

/// Una línea de texto de la pantalla, con sus bordes en proporción (0..1, origen arriba).
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Label {
    pub text: String,
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

/// Un texto de la pantalla sobre el que se puede actuar, en puntos de iOS.
#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    /// `i1`, `i2`…
    pub reference: String,
    pub text: String,
    /// Izquierda, arriba, derecha, abajo.
    pub bounds: [f64; 4],
}

/// Las líneas en el orden en que se leen, con su ref y sus bordes en puntos.
pub fn targets(mut labels: Vec<Label>, points: (f64, f64)) -> Vec<Target> {
    let middle = |l: &Label| (l.top + l.bottom) / 2.0;
    labels.retain(|l| !l.text.trim().is_empty());
    labels.sort_by(|a, b| middle(a).total_cmp(&middle(b)));
    // Lo que está a la misma altura es un renglón, y un renglón se lee de izquierda a derecha.
    let mut rows: Vec<Vec<Label>> = Vec::new();
    for label in labels {
        match rows.last_mut() {
            Some(row) if middle(&label) < row[0].bottom => row.push(label),
            _ => rows.push(vec![label]),
        }
    }
    for row in &mut rows {
        row.sort_by(|a, b| a.left.total_cmp(&b.left));
    }
    let (w, h) = points;
    rows.into_iter()
        .flatten()
        .enumerate()
        .map(|(i, l)| Target {
            reference: format!("i{}", i + 1),
            text: l.text.trim().to_string(),
            bounds: [l.left * w, l.top * h, l.right * w, l.bottom * h],
        })
        .collect()
}

/// Una línea por texto: `i3 "Ajustes" @195,320`.
pub fn render(targets: &[Target]) -> String {
    let lines: Vec<String> = targets
        .iter()
        .map(|t| {
            let (x, y) = center(t.bounds);
            format!("{} \"{}\" @{x:.0},{y:.0}", t.reference, t.text)
        })
        .collect();
    lines.join("\n")
}

pub fn center(bounds: [f64; 4]) -> (f64, f64) {
    ((bounds[0] + bounds[2]) / 2.0, (bounds[1] + bounds[3]) / 2.0)
}

/// El texto que dice eso: igual primero, que lo contenga después (sin distinguir mayúsculas).
pub fn find<'a>(targets: &'a [Target], wanted: &str) -> Option<&'a Target> {
    let wanted = wanted.trim().to_lowercase();
    let says = |t: &&Target| t.text.to_lowercase() == wanted;
    targets.iter().find(says).or_else(|| targets.iter().find(|t| t.text.to_lowercase().contains(&wanted)))
}

#[cfg(target_os = "macos")]
pub use mac::read;

#[cfg(not(target_os = "macos"))]
pub fn read(_: &image::RgbImage) -> Result<Vec<Label>, String> {
    Err(super::ONLY_MAC.into())
}

#[cfg(target_os = "macos")]
mod mac {
    use std::path::Path;
    use std::time::Duration;

    use super::Label;

    /// El texto de la imagen.
    pub fn read(image: &image::RgbImage) -> Result<Vec<Label>, String> {
        let path = crate::ios::temp_file("ocr", "png");
        image.save(&path).map_err(|e| format!("No se pudo guardar la captura para leerla: {e}"))?;
        let labels = read_file(&path);
        let _ = std::fs::remove_file(&path);
        labels
    }

    #[cfg(not(target_arch = "aarch64"))]
    use swift as read_file;

    /// Vision adentro de la app si ya está lista, y si no en un proceso aparte.
    #[cfg(target_arch = "aarch64")]
    fn read_file(path: &Path) -> Result<Vec<Label>, String> {
        if vision::ready(path) {
            if let Ok(labels) = vision::read(path) {
                return Ok(labels);
            }
        }
        swift(path)
    }

    /// El mismo Vision, por el Swift del Xcode. Tarda un par de segundos, pero anda siempre.
    fn swift(path: &Path) -> Result<Vec<Label>, String> {
        let script = include_str!("ocr.swift");
        let out = crate::ios::output("/usr/bin/swift", &["-e", script, &path.to_string_lossy()], Duration::from_secs(30))
            .map_err(|_| "No se pudo leer el texto de la pantalla.".to_string())?;
        serde_json::from_slice(&out.stdout).map_err(|_| "No se pudo leer el texto de la pantalla.".into())
    }

    /// Vision en este mismo proceso. Solo en Apple Silicon: ahí `objc_msgSend` devuelve el rectángulo de cada
    /// línea; en Intel esa llamada necesita otra variante, y queda el camino del Swift.
    #[cfg(target_arch = "aarch64")]
    mod vision {
        use std::path::Path;
        use std::sync::atomic::{AtomicU8, Ordering};

        use objc2::rc::{autoreleasepool, Retained};
        use objc2::runtime::AnyObject;
        use objc2::sel;
        use objc2_foundation::NSRect;

        use super::Label;
        use crate::ios::simulator::native::objc::{call, class, ns_string, string};

        const COLD: u8 = 0;
        const WARMING: u8 = 1;
        const READY: u8 = 2;
        const FAILED: u8 = 3;
        static STATE: AtomicU8 = AtomicU8::new(COLD);

        /// Si Vision ya se puede usar. La primera lectura de un ejecutable nuevo prepara el modelo de texto para
        /// él y tardó de 44 a 70 s (medido); las siguientes, 0,1 a 0,25 s. Recién actualizada la app, eso sería la
        /// primera lectura de un agente clavada más de un minuto: entonces la hace un hilo aparte, con una copia
        /// de la primera pantalla, y mientras tanto lee el Swift, cuyo ejecutable no cambia.
        pub fn ready(sample: &Path) -> bool {
            if STATE.compare_exchange(COLD, WARMING, Ordering::AcqRel, Ordering::Acquire).is_ok() {
                let copy = crate::ios::temp_file("ocr-warm", "png");
                let copied = std::fs::copy(sample, &copy).is_ok();
                let spawned = std::thread::Builder::new().name("cc-ocr-warm".into()).spawn(move || {
                    let ok = copied && read(&copy).is_ok();
                    let _ = std::fs::remove_file(&copy);
                    STATE.store(if ok { READY } else { FAILED }, Ordering::Release);
                });
                if spawned.is_err() {
                    STATE.store(FAILED, Ordering::Release);
                }
            }
            STATE.load(Ordering::Acquire) == READY
        }

        const MISSING: &str = "Vision no está disponible.";

        /// Igual que `ocr.swift`: nivel preciso, sin corrección de idioma y hasta 200 líneas.
        pub fn read(path: &Path) -> Result<Vec<Label>, String> {
            // SAFETY: un framework del sistema, que nunca se cierra; cargarlo de nuevo no hace nada.
            if unsafe { libc::dlopen(c"/System/Library/Frameworks/Vision.framework/Vision".as_ptr(), libc::RTLD_NOW) }.is_null() {
                return Err(MISSING.into());
            }
            autoreleasepool(|_| {
                let file = ns_string(&path.to_string_lossy());
                // SAFETY: API pública de Vision con las firmas del SDK; `alloc`/`init` dan +1 y quedan en un
                // `Retained`, lo demás es +0 dentro del pool.
                unsafe {
                    let url = call!(class(c"NSURL").ok_or(MISSING)?, sel!(fileURLWithPath:), Retained::as_ptr(&file) as *mut AnyObject => *mut AnyObject; -> *mut AnyObject);
                    let options = call!(class(c"NSDictionary").ok_or(MISSING)?, sel!(dictionary); -> *mut AnyObject);
                    let handler = call!(class(c"VNImageRequestHandler").ok_or(MISSING)?, sel!(alloc); -> *mut AnyObject);
                    let handler = call!(handler, sel!(initWithURL:options:), url => *mut AnyObject, options => *mut AnyObject; -> *mut AnyObject);
                    let handler = Retained::from_raw(handler).ok_or(MISSING)?;
                    let request = call!(class(c"VNRecognizeTextRequest").ok_or(MISSING)?, sel!(alloc); -> *mut AnyObject);
                    let request = Retained::from_raw(call!(request, sel!(init); -> *mut AnyObject)).ok_or(MISSING)?;
                    let request = Retained::as_ptr(&request) as *mut AnyObject;
                    // VNRequestTextRecognitionLevelAccurate = 0.
                    call!(request, sel!(setRecognitionLevel:), 0isize => isize; -> ());
                    call!(request, sel!(setUsesLanguageCorrection:), false => bool; -> ());
                    let requests = call!(class(c"NSArray").ok_or(MISSING)?, sel!(arrayWithObject:), request => *mut AnyObject; -> *mut AnyObject);
                    let mut error: *mut AnyObject = std::ptr::null_mut();
                    let ok = call!(Retained::as_ptr(&handler) as *mut AnyObject, sel!(performRequests:error:), requests => *mut AnyObject, &mut error as *mut *mut AnyObject => *mut *mut AnyObject; -> bool);
                    if !ok {
                        return Err("Vision no pudo leer la pantalla.".into());
                    }
                    let results = call!(request, sel!(results); -> *mut AnyObject);
                    let count = if results.is_null() { 0 } else { call!(results, sel!(count); -> usize) };
                    let mut lines = Vec::new();
                    for i in 0..count.min(200) {
                        let found = call!(results, sel!(objectAtIndex:), i => usize; -> *mut AnyObject);
                        let candidates = call!(found, sel!(topCandidates:), 1usize => usize; -> *mut AnyObject);
                        let first = if candidates.is_null() { std::ptr::null_mut() } else { call!(candidates, sel!(firstObject); -> *mut AnyObject) };
                        if first.is_null() {
                            continue;
                        }
                        let text = string(call!(first, sel!(string); -> *mut AnyObject));
                        let r = call!(found, sel!(boundingBox); -> NSRect);
                        lines.push(Label {
                            text,
                            left: r.origin.x,
                            right: r.origin.x + r.size.width,
                            top: 1.0 - (r.origin.y + r.size.height),
                            bottom: 1.0 - r.origin.y,
                        });
                    }
                    Ok(lines)
                }
            })
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn label(text: &str, left: f64, top: f64) -> Label {
        Label { text: text.into(), left, top, right: left + 0.2, bottom: top + 0.03 }
    }

    #[test]
    fn se_lee_por_renglones_y_en_puntos() {
        let list = targets(
            vec![label("Wi-Fi", 0.1, 0.20), label(">", 0.8, 0.199), label("Ajustes", 0.1, 0.05), label("  ", 0.5, 0.5), label("Bluetooth", 0.1, 0.30)],
            (400.0, 800.0),
        );
        let seen: Vec<(&str, &str)> = list.iter().map(|t| (t.reference.as_str(), t.text.as_str())).collect();
        assert_eq!(seen, [("i1", "Ajustes"), ("i2", "Wi-Fi"), ("i3", ">"), ("i4", "Bluetooth")]);
        assert_eq!(list[0].bounds.map(f64::round), [40.0, 40.0, 120.0, 64.0]);
        assert!(render(&list).starts_with("i1 \"Ajustes\" @80,52\ni2 "), "{}", render(&list));
    }

    #[test]
    fn el_texto_igual_le_gana_al_que_lo_contiene() {
        let list = targets(vec![label("Iniciar sesión con Apple", 0.1, 0.1), label("Iniciar sesión", 0.1, 0.3)], (100.0, 100.0));
        assert_eq!(find(&list, "iniciar sesión").unwrap().reference, "i2");
        assert_eq!(find(&list, "apple").unwrap().reference, "i1");
        assert!(find(&list, "salir").is_none());
    }
}
