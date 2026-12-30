//! El workspace y los chats, como los ve un teléfono.
//!
//! La conversación vive en la ventana (el store del chat, o el archivo de sesión de una TUI
//! que corre en la consola), así que acá solo se lleva la cuenta de quién mira qué y se
//! reparte lo que la ventana publica:
//!
//! - cada ventana publica su workspace (la carpeta de su tab activa, con sus sesiones), y
//!   el "actual" es el de la última que se usó;
//! - un teléfono abre un chat, la ventana dueña de esa tab contesta con una foto, y desde
//!   ahí manda solo lo que cambia (ver `features/remote/phone` en el frontend).

use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Debug, Default)]
struct Published {
    workspace: Value,
    tab_ids: Vec<String>,
}

/// Los workspaces publicados, por ventana, y cuál fue la última que se usó.
#[derive(Default)]
pub struct Workspaces {
    windows: HashMap<String, Published>,
    current: Option<String>,
}

impl Workspaces {
    /// Guarda lo de una ventana. Devuelve `true` si cambió lo que ven los teléfonos.
    pub fn publish(&mut self, label: &str, workspace: Value, tab_ids: Vec<String>, focused: bool, open: &[String]) -> bool {
        self.windows.retain(|l, _| l == label || open.contains(l));
        let before = self.current().clone();
        self.windows.insert(label.into(), Published { workspace, tab_ids });
        // La ventana actual manda hasta que se use otra; si se cerró, la que publique.
        let gone = self.current.as_ref().is_none_or(|c| !self.windows.contains_key(c));
        if focused || gone {
            self.current = Some(label.into());
        }
        *self.current() != before
    }

    pub fn current(&self) -> &Value {
        self.current.as_ref().and_then(|c| self.windows.get(c)).map_or(&Value::Null, |p| &p.workspace)
    }

    /// La ventana que tiene una tab.
    pub fn window_of(&self, tab_id: &str) -> Option<String> {
        self.windows.iter().find(|(_, p)| p.tab_ids.iter().any(|t| t == tab_id)).map(|(l, _)| l.clone())
    }
}

/// Qué chats tiene abiertos cada teléfono: pares (teléfono, tab).
#[derive(Default)]
pub struct Watchers(Vec<(String, String)>);

impl Watchers {
    pub fn add(&mut self, device: &str, tab_id: &str) {
        if !self.0.iter().any(|(d, t)| d == device && t == tab_id) {
            self.0.push((device.into(), tab_id.into()));
        }
    }

    /// Un chat, o todos los de ese teléfono.
    pub fn remove(&mut self, device: &str, tab_id: Option<&str>) {
        self.0.retain(|(d, t)| !(d == device && tab_id.is_none_or(|x| x == t)));
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }

    pub fn devices_of(&self, tab_id: &str) -> Vec<String> {
        self.0.iter().filter(|(_, t)| t == tab_id).map(|(d, _)| d.clone()).collect()
    }

    pub fn tabs(&self) -> Vec<String> {
        let mut tabs: Vec<String> = self.0.iter().map(|(_, t)| t.clone()).collect();
        tabs.sort();
        tabs.dedup();
        tabs
    }
}

lazy_static::lazy_static! {
    static ref WORKSPACES: Mutex<Workspaces> = Mutex::new(Workspaces::default());
    static ref WATCHERS: Mutex<Watchers> = Mutex::new(Watchers::default());
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Lo que las ventanas necesitan saber de los teléfonos.
#[derive(Serialize, Clone, Debug)]
pub struct PhoneState {
    connected: bool,
    online: bool,
    tabs: Vec<String>,
}

fn phone_state() -> PhoneState {
    PhoneState {
        connected: super::client::status().state == "connected",
        online: !super::client::online_ids().is_empty(),
        tabs: lock(&WATCHERS).tabs(),
    }
}

/// Les cuenta a las ventanas quién está mirando qué.
pub fn announce(app: &AppHandle) {
    let _ = app.emit("cc-phone-state", phone_state());
}

pub fn unwatch(device: &str, tab_id: Option<&str>) {
    lock(&WATCHERS).remove(device, tab_id);
}

/// Se cortó la conexión con el relay: nadie está mirando.
pub fn clear() {
    lock(&WATCHERS).clear();
}

/// El workspace actual, para la respuesta de `state`.
pub fn workspace() -> Value {
    lock(&WORKSPACES).current().clone()
}

/// La ventana del workspace actual, si sigue abierta: ahí se abre lo que se pide de afuera.
pub fn current_window(app: &AppHandle) -> Option<String> {
    let label = lock(&WORKSPACES).current.clone()?;
    app.get_webview_window(&label).map(|_| label)
}

pub fn window_of(tab_id: &str) -> Option<String> {
    lock(&WORKSPACES).window_of(tab_id)
}

/// Un pedido sobre el chat de una tab, a la ventana que la tiene.
pub fn ask(app: &AppHandle, tab_id: &str, op: &str, mut args: Value) -> Result<Value, String> {
    let window = window_of(tab_id).ok_or("Esa sesión ya no está abierta.")?;
    args["op"] = json!(op);
    args["tabId"] = json!(tab_id);
    let reply = crate::ipc::bridge::ask_frontend(app, "phone.chat", &args, Some(&window))?;
    crate::ipc::bridge::unwrap_frontend_result(reply)
}

/// Igual, para una tab recién creada: la ventana la publica un instante después.
pub fn ask_when_published(app: &AppHandle, tab_id: &str, op: &str, args: Value) -> Result<Value, String> {
    for _ in 0..50 {
        if window_of(tab_id).is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    ask(app, tab_id, op, args)
}

pub fn open(app: &AppHandle, device: &str, tab_id: &str) -> Result<Value, String> {
    // Primero se anota, después se pide la foto: la ventana descarta los chats que nadie
    // mira, y un cambio que salga justo después de la foto ya tiene a quién llegarle.
    lock(&WATCHERS).add(device, tab_id);
    announce(app);
    let snapshot = ask(app, tab_id, "open", json!({}));
    if snapshot.is_err() {
        unwatch(device, Some(tab_id));
        announce(app);
    }
    snapshot
}

/// Recorta los textos de un JSON a `max` caracteres. Un permiso trae el input entero de la
/// herramienta (un `Write`, el archivo completo), y lo que no entra en un frame del relay no
/// llega nunca: es peor no enterarse del permiso que verlo cortado.
pub fn clip(value: &Value, max: usize) -> Value {
    match value {
        Value::String(s) if s.chars().count() > max => Value::String(s.chars().take(max).chain(['…']).collect()),
        Value::Array(list) => Value::Array(list.iter().map(|v| clip(v, max)).collect()),
        Value::Object(map) => Value::Object(map.iter().map(|(k, v)| (k.clone(), clip(v, max))).collect()),
        other => other.clone(),
    }
}

/// La cola de permisos, en un tamaño que siempre se puede mandar.
pub fn approvals(pending: &[crate::runs::PendingApproval]) -> Value {
    const LIMIT: usize = 120 * 1024;
    let full = json!(pending);
    [20_000, 4_000, 800, 100]
        .into_iter()
        .map(|max| clip(&full, max))
        .find(|v| v.to_string().len() <= LIMIT)
        .unwrap_or_else(|| json!([]))
}

// ── Comandos ─────────────────────────────────────────────────────

#[tauri::command]
pub async fn remote_phone_state() -> PhoneState {
    phone_state()
}

#[tauri::command]
pub async fn remote_publish_workspace(
    window: tauri::WebviewWindow,
    workspace: Value,
    tab_ids: Vec<String>,
    focused: bool,
) -> Result<(), String> {
    let open: Vec<String> = window.app_handle().webview_windows().into_keys().collect();
    let changed = lock(&WORKSPACES).publish(window.label(), workspace, tab_ids, focused, &open);
    if changed {
        super::client::broadcast("workspace", json!({ "workspace": self::workspace() }));
    }
    Ok(())
}

/// Un cambio en un chat, para los teléfonos que lo tienen abierto. Síncrono a propósito:
/// los cambios se aplican en orden, y dos comandos `async` podrían cruzarse.
#[tauri::command]
pub fn remote_publish_chat(tab_id: String, event: String, data: Value) -> Result<(), String> {
    if event != "chat.patch" && event != "chat.reset" {
        return Err(format!("evento desconocido: {event}"));
    }
    let devices = lock(&WATCHERS).devices_of(&tab_id);
    for device in devices {
        super::client::send_event(&device, &event, data.clone());
    }
    Ok(())
}
