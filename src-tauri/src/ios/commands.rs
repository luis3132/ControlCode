//! Los comandos de la vista de iOS: qué dispositivos hay, dónde va la pantalla en la ventana y
//! los botones de la barra.
//!
//! La pantalla no pasa por acá: es una vista nativa por encima del webview, que muestra los
//! cuadros y recibe el mouse y el teclado sola. El frontend le reserva un lugar, y con
//! `ios_attach`/`ios_place`/`ios_detach` le dice dónde está.
//!
//! Todo lo que habla con CoreSimulator o con `devicectl` bloquea: corre fuera del hilo
//! principal.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Webview};

use super::ops::{self, Action};
use super::simulator::model::Place;
use super::{agent, IosDevice};

async fn off_main<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IosStatus {
    /// Si en este equipo se puede; si no, la vista no se ofrece.
    pub available: bool,
    pub devices: Vec<IosDevice>,
    /// Qué falta para ver la pantalla de un aparato físico: `xcode` o `helper`. `None` = nada.
    pub mirror: Option<&'static str>,
    /// Por qué no se pudieron listar los dispositivos.
    pub error: Option<String>,
}

/// Si se puede usar iOS en este equipo y, con `devices`, qué dispositivos hay.
///
/// Sin `devices` solo mira si está el Xcode: preguntar por los dispositivos levanta los
/// servicios de CoreSimulator, y eso tiene que pasar por abrir la vista, no por abrir la app.
#[tauri::command]
pub async fn ios_status(devices: bool) -> Result<IosStatus, String> {
    off_main(move || {
        let available = super::available();
        let (list, error) = match available && devices {
            true => match ops::devices(false) {
                Ok(list) => (list, None),
                Err(e) => (Vec::new(), Some(e)),
            },
            false => (Vec::new(), None),
        };
        Ok(IosStatus { available, devices: list, mirror: mirror_missing(), error })
    })
    .await
}

#[cfg(target_os = "macos")]
fn mirror_missing() -> Option<&'static str> {
    super::device::session::unavailable()
}

#[cfg(not(target_os = "macos"))]
fn mirror_missing() -> Option<&'static str> {
    None
}

/// Cómo está la conexión con un aparato físico (`None` = sin espejo abierto).
#[tauri::command]
pub fn ios_mirror_status(udid: String) -> Option<serde_json::Value> {
    #[cfg(target_os = "macos")]
    {
        super::device::sessions::status(&udid).and_then(|s| serde_json::to_value(s).ok())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = udid;
        None
    }
}

#[tauri::command]
pub async fn ios_boot(udid: String, light: bool) -> Result<(), String> {
    off_main(move || ops::boot(&udid, light)).await
}

#[tauri::command]
pub async fn ios_shutdown(udid: String) -> Result<(), String> {
    off_main(move || ops::shutdown(&udid)).await
}

/// Un botón del aparato (`home`, `lock`, `volume_up`…) o un gesto del sistema.
#[tauri::command]
pub async fn ios_button(app: AppHandle, udid: String, name: String) -> Result<(), String> {
    super::user_touched(&udid);
    off_main(move || ops::act(&app, &udid, Action::Button(&name))).await
}

/// Gira el simulador un cuarto de vuelta (`left`/`right`); devuelve la orientación nueva.
#[tauri::command]
pub async fn ios_rotate(app: AppHandle, udid: String, direction: String) -> Result<String, String> {
    off_main(move || ops::rotate(&app, &udid, &direction).map(str::to_string)).await
}

/// La última orientación que se le mandó al simulador: una vista que se abre después de un giro
/// ya dibuja el marco acostado.
#[tauri::command]
pub fn ios_orientation(udid: String) -> &'static str {
    ops::orientation(&udid)
}

/// Guarda la captura en la carpeta Imágenes; devuelve la ruta.
#[tauri::command]
pub async fn ios_screenshot(udid: String) -> Result<String, String> {
    off_main(move || ops::save_screenshot(&udid).map(|p| p.to_string_lossy().into_owned())).await
}

/// La persona eligió qué dispositivo mirar: es el que usan los agentes cuando hay varios y no
/// dicen cuál.
#[tauri::command]
pub fn ios_select(udid: Option<String>) {
    agent::set_preferred(udid);
}

// ── La pantalla en la ventana ──────────────────────────────────

/// Un gesto de un agente, en proporción de la pantalla, con su color.
#[derive(Debug, Deserialize)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct MarkArgs {
    pub x: f64,
    pub y: f64,
    pub x2: Option<f64>,
    pub y2: Option<f64>,
    /// `#rrggbb`.
    pub color: String,
}

/// `#rrggbb` → rojo, verde y azul de 0 a 1. Lo que no se entiende, blanco.
fn rgb(hex: &str) -> (f64, f64, f64) {
    let digits = hex.trim().trim_start_matches('#');
    let at = |i: usize| digits.get(i..i + 2).and_then(|d| u8::from_str_radix(d, 16).ok()).map(|v| f64::from(v) / 255.0);
    match (at(0), at(2), at(4)) {
        (Some(r), Some(g), Some(b)) => (r, g, b),
        _ => (1.0, 1.0, 1.0),
    }
}

/// Qué ventana abrió cada pantalla: al cerrarse o recargarse una ventana nadie llama a
/// `ios_detach`, y hay que soltarlas igual.
static SCREENS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

fn screens() -> std::sync::MutexGuard<'static, HashMap<String, String>> {
    SCREENS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Las pantallas que abrió la ventana `window`, ya olvidadas.
fn forget_window(window: &str) -> Vec<String> {
    let mut all = screens();
    let ids: Vec<String> = all.iter().filter(|(_, w)| *w == window).map(|(id, _)| id.clone()).collect();
    for id in &ids {
        all.remove(id);
    }
    ids
}

/// Saca las pantallas de una ventana. Se llama en el hilo de la interfaz.
fn close_screens(ids: &[String]) {
    #[cfg(target_os = "macos")]
    for id in ids {
        super::device::sessions::close(id);
        super::device::native::view::detach(id);
        super::simulator::native::view::detach(id);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = ids;
}

/// La ventana se cerró: sus pantallas también.
pub fn window_closed(app: &AppHandle, window: &str) {
    let ids = forget_window(window);
    if !ids.is_empty() {
        let _ = app.run_on_main_thread(move || close_screens(&ids));
    }
}

/// La interfaz (re)arrancó: lo que haya quedado abierto de antes de recargarla ya no tiene quién
/// lo mueva ni lo cierre.
#[tauri::command]
pub fn ios_reset(app: AppHandle, webview: Webview) {
    window_closed(&app, webview.window().label());
}

/// Muestra la pantalla de `udid` en la ventana, como la pantalla `id`, en `place`.
///
/// Conectarse puede tardar, y en el medio la persona puede haber elegido otro dispositivo o
/// cerrado la vista: si `ios_detach` llegó antes, no se muestra nada. Por eso cada vez que se
/// abre una pantalla lleva un `id` nuevo.
#[tauri::command]
pub async fn ios_attach(app: AppHandle, webview: Webview, id: String, udid: String, place: Place) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        screens().insert(id.clone(), webview.window().label().to_string());
        let (tx, rx) = tokio::sync::oneshot::channel();
        // SAFETY (las dos): `with_webview` corre en el hilo de la interfaz e `inner()` es el WKWebView de la
        // ventana.
        if super::device::model::is_physical(&udid) {
            let (presenter, input) = super::device::sessions::open(&app, &id, &udid, place.visible.is_some())?;
            webview.with_webview(move |platform| {
                let shown = match screens().contains_key(&id) {
                    true => unsafe { super::device::native::view::attach(platform.inner(), &id, &udid, presenter, input, &place) },
                    false => Ok(()),
                };
                let _ = tx.send(shown);
            })
        } else {
            let target = udid.clone();
            let (screen, hid) = off_main(move || super::simulator::native::connect(&target)).await?;
            webview.with_webview(move |platform| {
                let shown = match screens().contains_key(&id) {
                    true => unsafe { super::simulator::native::view::attach(platform.inner(), &id, &udid, screen, hid, &place) },
                    false => Ok(()),
                };
                let _ = tx.send(shown);
            })
        }
        .map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "La interfaz no respondió.".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, webview, id, udid, place);
        Err(super::ONLY_MAC.into())
    }
}

/// Dónde está la pantalla ahora (se movió un panel, se abrió un menú por encima). Va con cada
/// cambio, así que no espera nada.
#[tauri::command]
pub fn ios_place(webview: Webview, id: String, place: Place) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        super::device::sessions::seen(&id, place.visible.is_some());
        webview
            .with_webview(move |platform| {
                // SAFETY: como en `ios_attach`. La pantalla es de una de las dos: la otra no la conoce.
                unsafe {
                    super::simulator::native::view::place(platform.inner(), &id, &place);
                    super::device::native::view::place(platform.inner(), &id, &place);
                }
            })
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (webview, id, place);
        Err(super::ONLY_MAC.into())
    }
}

/// Saca la pantalla `id` de la ventana (el simulador sigue prendido).
#[tauri::command]
pub fn ios_detach(app: AppHandle, id: String) -> Result<(), String> {
    screens().remove(&id);
    app.run_on_main_thread(move || close_screens(&[id])).map_err(|e| e.to_string())
}

/// Dibuja el gesto de un agente encima de la pantalla `id`.
#[tauri::command]
pub fn ios_mark(app: AppHandle, id: String, mark: MarkArgs) -> Result<(), String> {
    let color = rgb(&mark.color);
    #[cfg(target_os = "macos")]
    {
        let mark = super::marks::Mark { from: (mark.x, mark.y), to: mark.x2.zip(mark.y2), color };
        app.run_on_main_thread(move || {
            super::simulator::native::view::mark(&id, &mark);
            super::device::native::view::mark(&id, &mark);
        })
        .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, id, mark, color);
        Err(super::ONLY_MAC.into())
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn el_color_viene_en_hexadecimal() {
        assert_eq!(rgb("#ff0080"), (1.0, 0.0, 128.0 / 255.0));
        assert_eq!(rgb("azul"), (1.0, 1.0, 1.0));
        assert_eq!(rgb("ñandú"), (1.0, 1.0, 1.0));
    }

    #[test]
    fn al_cerrar_una_ventana_se_olvidan_solo_sus_pantallas() {
        for (id, window) in [("t:1", "t-a"), ("t:2", "t-b"), ("t:3", "t-a")] {
            screens().insert(id.into(), window.into());
        }
        let mut ids = forget_window("t-a");
        ids.sort();
        assert_eq!(ids, ["t:1", "t:3"]);
        assert!(screens().contains_key("t:2"));
        assert!(forget_window("t-a").is_empty());
    }
}
