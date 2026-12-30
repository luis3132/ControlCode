//! El navegador de las tabs: páginas de verdad, cada una en su propia vista del motor del
//! sistema, encima de la interfaz.
//!
//! ## Por qué
//!
//! La primera versión era un `<iframe>` a través de un proxy local (ver `preview`). Sirve para
//! mirar el servidor del proyecto, pero no es un navegador: la página corre en el origen del
//! proxy, los sitios que prohíben los iframes se defienden, no hay inicio de sesión con Google,
//! ni pestañas, ni las herramientas de desarrollo del motor. Acá la página es la ventana
//! principal de su propia vista, con su origen, sus cookies y su historia.
//!
//! El proxy sigue: es el respaldo donde todavía no hay página nativa (ver `SUPPORTED`).
//!
//! ## Las partes
//!
//! - `model`: geometría, eventos y reglas, sin nada de la app. Probado.
//! - `linux` (WebKitGTK) y `windows` (WebView2): la página en sí. Corren enteras en el hilo de la
//!   interfaz y avisan por un `Sink`. macOS todavía no tiene la suya.
//! - Este archivo: los comandos, y a qué ventana de la app le toca cada aviso.
//!
//! La página NO tiene acceso a la app: no es un `Webview` de Tauri, así que no hay `invoke` ni
//! permisos que le puedan llegar. Lo único que le habla es el canal de `BRIDGE`, que lleva texto.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as native;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as native;
#[cfg(not(any(target_os = "linux", windows)))]
mod unsupported;
#[cfg(not(any(target_os = "linux", windows)))]
use unsupported as native;
#[cfg_attr(not(any(target_os = "linux", windows)), allow(dead_code))]
mod model;

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};

use model::{Cookie, Event, Place};

/// Una captura o las cookies tardan milisegundos: si no llegaron en esto, no van a llegar.
const PATIENCE: Duration = Duration::from_secs(10);
/// Abrir la primera levanta el navegador entero, y con el disco ocupado tarda.
const OPENING: Duration = Duration::from_secs(40);

/// De qué ventana de la app es cada página: a esa, y no a todas, se le cuenta lo que le pasa.
fn owners() -> MutexGuard<'static, HashMap<String, String>> {
    static OWNERS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    OWNERS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize, Clone)]
struct Notice {
    id: String,
    #[serde(flatten)]
    event: Event,
}

fn tell<R: Runtime>(app: &AppHandle<R>, id: &str, event: Event) {
    let Some(label) = owners().get(id).cloned() else { return };
    if let Event::NewTab { adopt: Some(child), .. } = &event {
        owners().insert(child.clone(), label.clone());
    }
    let _ = app.emit_to(label.as_str(), "page-event", Notice { id: id.to_string(), event });
}

/// Corre `f` en el hilo de la interfaz, donde viven las páginas, y espera su resultado.
async fn on_main<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "La interfaz no respondió.".to_string())?
}

/// Lo que la interfaz tiene que saber de las páginas de este sistema.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Support {
    /// Una página que no recibe el mouse (`Place::interactive`) se lo deja a la app. Si no, donde
    /// el click es para la app la página no puede estar: va una foto.
    click_through: bool,
}

/// `None` si en este sistema no hay páginas nativas: la interfaz usa el proxy.
#[tauri::command]
pub fn pages_supported() -> Option<Support> {
    native::SUPPORTED.then_some(Support { click_through: native::CLICK_THROUGH })
}

/// Abre la página `id` con `script` adentro de cada documento. Si ya existe —la abrió otra
/// página— la adopta como está.
#[tauri::command]
pub async fn pages_open<R: Runtime>(window: WebviewWindow<R>, id: String, url: String, script: String) -> Result<(), String> {
    let app = window.app_handle().clone();
    let profile = app.path().app_data_dir().map_err(|e| e.to_string())?.join("browser");
    std::fs::create_dir_all(&profile).map_err(|e| e.to_string())?;
    owners().insert(id.clone(), window.label().to_string());
    let sink = app.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let name = id.clone();
    on_main(&app, move || {
        native::set_sink(std::rc::Rc::new(move |id, event| tell(&sink, id, event)));
        native::open_in(&window, &profile, &name, &url, &script, move |opened| drop(tx.send(opened)));
        Ok(())
    })
    .await?;
    let opened = patiently(rx, OPENING).await.and_then(|opened| opened);
    if opened.is_err() {
        owners().remove(&id);
    }
    opened
}

/// La página cambió de lugar, de zoom, dejó de verse o le apareció algo encima.
#[tauri::command]
pub fn pages_place<R: Runtime>(app: AppHandle<R>, id: String, place: Place) -> Result<(), String> {
    app.run_on_main_thread(move || native::place(&id, &place)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pages_navigate<R: Runtime>(app: AppHandle<R>, id: String, url: String) -> Result<(), String> {
    if !model::navigable(&url) {
        return Err("Esa dirección no es de una página web.".into());
    }
    on_main(&app, move || native::navigate(&id, &url)).await
}

/// -1 atrás, 1 adelante, 0 recargar.
#[tauri::command]
pub async fn pages_history<R: Runtime>(app: AppHandle<R>, id: String, delta: i32) -> Result<(), String> {
    on_main(&app, move || native::history(&id, delta)).await
}

#[tauri::command]
pub async fn pages_stop<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    on_main(&app, move || native::stop(&id)).await
}

/// Le da el teclado a la página, o se lo saca si lo tiene.
#[tauri::command]
pub async fn pages_focus<R: Runtime>(app: AppHandle<R>, id: String, on: bool) -> Result<(), String> {
    on_main(&app, move || if on { native::focus(&id) } else { native::release_focus(&id) }).await
}

/// Un mensaje de la app para el runtime de la página (ver `protocol.ts`).
#[tauri::command]
pub async fn pages_post<R: Runtime>(app: AppHandle<R>, id: String, message: Value) -> Result<(), String> {
    on_main(&app, move || native::post(&id, &message)).await
}

/// Abre o cierra las herramientas de desarrollo del motor.
#[tauri::command]
pub async fn pages_devtools<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    on_main(&app, move || native::devtools(&id)).await
}

/// Busca en la página; con `text` vacío saca lo resaltado.
#[tauri::command]
pub async fn pages_find<R: Runtime>(app: AppHandle<R>, id: String, text: String, forward: bool) -> Result<(), String> {
    on_main(&app, move || native::find(&id, &text, forward)).await
}

#[tauri::command]
pub async fn pages_watch<R: Runtime>(app: AppHandle<R>, id: String, on: bool) -> Result<(), String> {
    on_main(&app, move || native::watch(&id, on)).await
}

/// La foto de la página, en PNG. Sale igual aunque esté tapada por otra tab.
#[tauri::command]
pub async fn pages_capture<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Response, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    on_main(&app, move || native::capture(&id, Box::new(move |png| drop(tx.send(png))))).await?;
    Ok(Response::new(patiently(rx, PATIENCE).await??))
}

#[tauri::command]
pub async fn pages_cookies<R: Runtime>(app: AppHandle<R>, id: String, url: String) -> Result<Vec<Cookie>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    on_main(&app, move || native::cookies(&id, &url, move |list| drop(tx.send(list)))).await?;
    patiently(rx, PATIENCE).await
}

/// Borra una cookie de `url` por su nombre, o todas.
#[tauri::command]
pub async fn pages_delete_cookies<R: Runtime>(app: AppHandle<R>, id: String, url: String, name: Option<String>) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    on_main(&app, move || native::delete_cookies(&id, &url, name, move |()| { let _ = tx.send(()); })).await?;
    patiently(rx, PATIENCE).await
}

/// Cambia el script que entra en cada documento, desde el próximo que cargue.
#[tauri::command]
pub async fn pages_script<R: Runtime>(app: AppHandle<R>, id: String, script: String) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    on_main(&app, move || native::set_script(&id, &script, move |()| { let _ = tx.send(()); })).await?;
    patiently(rx, PATIENCE).await
}

async fn patiently<T>(rx: tokio::sync::oneshot::Receiver<T>, limit: Duration) -> Result<T, String> {
    tokio::time::timeout(limit, rx)
        .await
        .map_err(|_| "El navegador tardó demasiado.".to_string())?
        .map_err(|_| "La página se cerró antes de contestar.".to_string())
}

#[tauri::command]
pub async fn pages_close<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    owners().remove(&id);
    on_main(&app, move || {
        native::close(&id);
        Ok(())
    })
    .await
}

/// Una ventana de la app se movió o cambió de monitor. En el hilo de la interfaz.
pub fn window_moved() {
    native::window_moved();
}

/// Cierra todas las páginas de una ventana: cuando se cierra, o cuando su interfaz arranca de
/// nuevo (una recarga las dejaría abiertas encima, sin nadie que las maneje).
pub fn close_all<R: Runtime>(app: &AppHandle<R>, label: &str) {
    let ids: Vec<String> = {
        let mut owners = owners();
        let ids = owners.iter().filter(|(_, owner)| *owner == label).map(|(id, _)| id.clone()).collect();
        owners.retain(|_, owner| owner != label);
        ids
    };
    if !ids.is_empty() {
        let _ = app.run_on_main_thread(move || ids.iter().for_each(|id| native::close(id)));
    }
}

#[tauri::command]
pub fn pages_reset<R: Runtime>(window: WebviewWindow<R>) {
    close_all(window.app_handle(), window.label());
}
