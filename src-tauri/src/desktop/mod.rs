//! Lo que la app le pide al escritorio en las tres plataformas: avisos del sistema que se
//! tocan para volver a la tab, y el color de acento.
//!
//! Cada sistema lo hace con lo suyo: macOS con sus frameworks (ver `mac`), Linux con los
//! avisos de freedesktop y el portal de configuración, y Windows con los avisos de WinRT.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod windows;

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Cuántas claves se recuerdan para no repetir un aviso.
const REMEMBERED: usize = 200;
static SENT: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

/// Lo que vuelve cuando tocan un aviso: la ventana que lo mandó y adónde llevar ahí.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Opened {
    pub key: String,
    pub label: String,
    pub target: String,
}

/// Al arrancar. En macOS además se registra quién atiende los avisos tocados: si la app se
/// abrió tocando uno, ya tiene que estar.
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    #[cfg(target_os = "macos")]
    crate::mac::notify::init(app);
}

/// Un aviso del sistema. `key` identifica lo que pasó: si dos ventanas avisan lo mismo, sale
/// una sola vez. `target` vuelve a `window` si la persona lo toca.
#[tauri::command]
pub fn system_notify(key: String, title: String, body: String, window: String, target: String) {
    if !first_time(&mut SENT.lock().unwrap_or_else(|e| e.into_inner()), &key) {
        return;
    }
    let opened = Opened { key, label: window, target };
    #[cfg(target_os = "macos")]
    crate::mac::notify::send(title, body, opened);
    #[cfg(target_os = "linux")]
    linux::notify(title, body, opened);
    #[cfg(windows)]
    windows::notify(title, body, opened);
}

/// El color de acento del sistema, como `#rrggbb`. `None` si no hay uno o no se puede leer:
/// la app se queda con el suyo.
#[tauri::command]
pub fn system_accent_color() -> Option<String> {
    #[cfg(target_os = "macos")]
    return crate::mac::accent::hex();
    #[cfg(target_os = "linux")]
    return linux::accent();
    #[cfg(windows)]
    return windows::accent();
    #[allow(unreachable_code)]
    None
}

/// Tocaron un aviso: se trae su ventana al frente y ella sabe adónde ir.
pub fn open(opened: Opened) {
    let Some(app) = APP.get() else { return };
    if let Some(window) = app.get_webview_window(&opened.label) {
        crate::window::raise(&window);
    }
    let _ = app.emit("cc-notification-open", opened);
}

fn first_time(sent: &mut VecDeque<String>, key: &str) -> bool {
    if sent.iter().any(|k| k == key) {
        return false;
    }
    if sent.len() == REMEMBERED {
        sent.pop_front();
    }
    sent.push_back(key.to_string());
    true
}

/// `#rrggbb` de tres canales entre 0 y 1. Fuera de rango no hay color: así dice el portal de
/// freedesktop que no hay acento elegido.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn hex_from_unit(r: f64, g: f64, b: f64) -> Option<String> {
    let byte = |c: f64| (0.0..=1.0).contains(&c).then(|| (c * 255.0).round() as u8);
    Some(format!("#{:02x}{:02x}{:02x}", byte(r)?, byte(g)?, byte(b)?))
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn el_mismo_aviso_desde_dos_ventanas_sale_una_vez() {
        let mut sent = VecDeque::new();
        assert!(first_time(&mut sent, "permiso:1"));
        assert!(!first_time(&mut sent, "permiso:1"));
        assert!(first_time(&mut sent, "permiso:2"));
        for i in 0..REMEMBERED {
            first_time(&mut sent, &format!("otro:{i}"));
        }
        assert_eq!(sent.len(), REMEMBERED);
    }

    #[test]
    fn el_acento_del_portal_se_lee_como_color() {
        assert_eq!(hex_from_unit(0.129, 0.565, 0.643).as_deref(), Some("#2190a4"));
        assert_eq!(hex_from_unit(1.0, 1.0, 1.0).as_deref(), Some("#ffffff"));
        // Sin acento elegido el portal manda valores fuera de rango.
        assert_eq!(hex_from_unit(-1.0, -1.0, -1.0), None);
        assert_eq!(hex_from_unit(0.5, 1.2, 0.5), None);
    }

    #[test]
    fn lo_que_vuelve_de_un_aviso_viaja_como_texto_y_vuelve_igual() {
        let opened = Opened { key: "k".into(), label: "main".into(), target: r#"{"tabId":"t1"}"#.into() };
        let text = serde_json::to_string(&opened).unwrap();
        assert_eq!(serde_json::from_str::<Opened>(&text).unwrap(), opened);
    }
}
