//! La API del host: lo que una extensión le puede pedir a la app.
//!
//! La misma para su backend (`host/<grupo>.<acción>` por JSON-RPC) y para su interfaz
//! (`controlcode.host.<grupo>.<acción>()`), que tiene un subconjunto. Lo que no es de
//! cualquiera pide el permiso de su manifest (ver `manifest::PERMISSIONS`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Value};

use super::storage;
use crate::database::DbConnection;

/// Cómo llega algo a la interfaz: el nombre del evento de Tauri y su contenido.
pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;
static EMIT: OnceLock<Emit> = OnceLock::new();

/// Al arrancar la app. Sin esto (los tests), los avisos a la interfaz no van a ningún lado.
pub fn set_emitter(emit: Emit) {
    let _ = EMIT.set(emit);
}

pub(crate) fn emit(event: &str, payload: Value) {
    if let Some(emit) = EMIT.get() {
        emit(event, payload);
    }
}

/// Un aviso de la extensión a sus vistas abiertas (`ui/emit`).
pub const UI_EVENT: &str = "ext-ui-emit";
/// Un mensaje para la persona (`ui.notify`).
pub const NOTIFY_EVENT: &str = "ext-notify";
/// Cambió qué extensiones hay o están activas: que la interfaz vuelva a pedir la lista.
pub const CHANGED_EVENT: &str = "ext-changed";
/// Cambió el globo del botón de una vista (`ui.badge`).
pub const BADGE_EVENT: &str = "ext-badge";

/// Los globos puestos: (extensión, workspace, vista) → `{count, variant, label}`. Viven lo que
/// vive su backend: uno que se apagó no puede seguir diciendo "3 corriendo".
static BADGES: Mutex<BTreeMap<(String, String, String), Value>> = Mutex::new(BTreeMap::new());

/// El globo de una vista, si tiene. `workspace` vacío: el de un backend global.
pub fn badge(id: &str, workspace: &str, view: &str) -> Option<Value> {
    let badges = BADGES.lock().unwrap_or_else(|e| e.into_inner());
    badges.get(&(id.into(), workspace.into(), view.into())).cloned()
}

/// Saca los globos de una extensión: de un workspace, o de todos (`None`).
pub fn clear_badges(id: &str, workspace: Option<&str>) {
    let mut badges = BADGES.lock().unwrap_or_else(|e| e.into_inner());
    let gone: Vec<_> = badges
        .keys()
        .filter(|(i, ws, _)| i == id && workspace.is_none_or(|w| w == ws))
        .cloned()
        .collect();
    for key in gone {
        badges.remove(&key);
        emit(BADGE_EVENT, json!({ "extensionId": key.0, "workspace": key.1, "view": key.2, "badge": null }));
    }
}

const MAX_READ: u64 = 5 * 1024 * 1024;
const SECRETS_SERVICE: &str = "com.luis.controlcode.ext";

/// De quién es el pedido.
pub struct Ctx {
    pub db: DbConnection,
    pub id: String,
    pub permissions: Vec<String>,
    /// La carpeta del proyecto. `None`: un backend global, que no tiene uno.
    pub cwd: Option<String>,
    /// La misma, en forma comparable. Vacía si es global.
    pub workspace: String,
}

/// Lo que puede pedir una interfaz. El resto es del backend: correr cosas, escribir
/// archivos y leer secretos no se hace desde HTML.
const UI_METHODS: &[&str] = &[
    "workspace.info",
    "storage.get",
    "storage.set",
    "storage.delete",
    "storage.keys",
    "ui.notify",
    "ui.badge",
    "fs.read",
    "fs.list",
    "fs.stat",
];

impl Ctx {
    fn need(&self, permission: &str) -> Result<(), String> {
        if self.permissions.iter().any(|p| p == permission) {
            return Ok(());
        }
        Err(format!("{} no declaró el permiso '{permission}' en su extension.json", self.id))
    }

    /// `ui.badge {view, count, variant?, label?}`: el globo del botón de una vista. `count` 0
    /// lo saca.
    fn badge(&self, params: &Value) -> Result<Value, String> {
        let view = params.get("view").and_then(Value::as_str).ok_or("falta 'view'")?;
        let count = params.get("count").and_then(Value::as_u64).ok_or("'count' tiene que ser un entero desde 0")?;
        let variant = params
            .get("variant")
            .and_then(Value::as_str)
            .filter(|v| ["accent", "warning"].contains(v))
            .unwrap_or("accent");
        let label = params.get("label").and_then(Value::as_str).map(|l| l.chars().take(120).collect::<String>());
        let key = (self.id.clone(), self.workspace.clone(), view.to_string());
        let badge = (count > 0).then(|| json!({ "count": count, "variant": variant, "label": label }));
        {
            let mut badges = BADGES.lock().unwrap_or_else(|e| e.into_inner());
            match &badge {
                Some(b) => badges.insert(key, b.clone()),
                None => badges.remove(&key),
            };
        }
        emit(BADGE_EVENT, json!({ "extensionId": self.id, "workspace": self.workspace, "view": view, "badge": badge }));
        Ok(Value::Null)
    }

    /// Un pedido de su backend: `host/…` o un aviso (`ui/emit`).
    pub fn backend_request(&self, method: &str, params: &Value) -> Result<Value, String> {
        if let Some(name) = method.strip_prefix("host/") {
            return self.call(name, params);
        }
        match method {
            "ui/emit" => {
                let event = params.get("event").and_then(Value::as_str).ok_or("falta 'event'")?;
                emit(UI_EVENT, json!({
                    "extensionId": self.id,
                    "workspace": self.workspace,
                    "view": params.get("view"),
                    "event": event,
                    "data": params.get("data").cloned().unwrap_or(Value::Null),
                }));
                Ok(Value::Null)
            }
            // Las tools son las del manifest; las dinámicas vienen más adelante.
            "tools/changed" => Ok(Value::Null),
            _ => Err(format!("método desconocido: {method}")),
        }
    }

    /// Un pedido de su interfaz.
    pub fn ui_request(&self, method: &str, params: &Value) -> Result<Value, String> {
        if !UI_METHODS.contains(&method) {
            return Err(format!("host.{method} no está disponible desde la interfaz: pedíselo a tu backend"));
        }
        self.call(method, params)
    }

    fn call(&self, method: &str, params: &Value) -> Result<Value, String> {
        if let Some(op) = method.strip_prefix("storage.") {
            let conn = self.db.lock().map_err(|e| e.to_string())?;
            return storage::run(&conn, &self.id, &self.workspace, op, params);
        }
        if let Some(op) = method.strip_prefix("fs.") {
            return self.fs(op, params);
        }
        if let Some(op) = method.strip_prefix("secrets.") {
            self.need("secrets")?;
            return secrets(&self.id, op, params);
        }
        match method {
            "workspace.info" => Ok(match &self.cwd {
                Some(cwd) => json!({ "cwd": cwd, "name": Path::new(cwd).file_name().map(|n| n.to_string_lossy()) }),
                None => Value::Null,
            }),
            "ui.notify" => {
                let message = params.get("message").and_then(Value::as_str).ok_or("falta 'message'")?;
                let level = params
                    .get("level")
                    .and_then(Value::as_str)
                    .filter(|l| ["info", "success", "warning", "error"].contains(l))
                    .unwrap_or("info");
                emit(NOTIFY_EVENT, json!({ "extensionId": self.id, "message": message, "level": level }));
                Ok(Value::Null)
            }
            "ui.badge" => self.badge(params),
            _ => Err(format!("método desconocido: host/{method}")),
        }
    }

    fn fs(&self, op: &str, params: &Value) -> Result<Value, String> {
        let root = self.cwd.as_deref().ok_or("una extensión global no tiene proyecto: no hay archivos que leer")?;
        let rel = params.get("path").and_then(Value::as_str).unwrap_or(".");
        match op {
            "read" => {
                self.need("fs:workspace:read")?;
                let path = inside(root, rel, false)?;
                let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
                if size > MAX_READ {
                    return Err(format!("{rel} pesa {} MB: el tope es {} MB", size / 1024 / 1024, MAX_READ / 1024 / 1024));
                }
                let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
                String::from_utf8(bytes).map(Value::String).map_err(|_| format!("{rel} no es texto"))
            }
            "list" => {
                self.need("fs:workspace:read")?;
                let path = inside(root, rel, false)?;
                let mut entries: Vec<Value> = std::fs::read_dir(&path)
                    .map_err(|e| e.to_string())?
                    .flatten()
                    .map(|e| json!({ "name": e.file_name().to_string_lossy(), "dir": e.file_type().is_ok_and(|t| t.is_dir()) }))
                    .collect();
                entries.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
                Ok(json!(entries))
            }
            "stat" => {
                self.need("fs:workspace:read")?;
                let Ok(path) = inside(root, rel, false) else { return Ok(Value::Null) };
                let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
                let modified = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64);
                Ok(json!({ "size": meta.len(), "dir": meta.is_dir(), "modified": modified }))
            }
            "write" => {
                self.need("fs:workspace:write")?;
                let content = params.get("content").and_then(Value::as_str).ok_or("falta 'content'")?;
                let path = inside(root, rel, true)?;
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                std::fs::write(&path, content).map_err(|e| e.to_string())?;
                Ok(json!({ "path": path.to_string_lossy() }))
            }
            _ => Err(format!("método desconocido: host/fs.{op}")),
        }
    }
}

/// `rel` adentro de `root`, siguiendo enlaces: uno que apunta afuera tampoco vale.
/// `new`: puede no existir todavía (se mira su carpeta más cercana que sí existe).
fn inside(root: &str, rel: &str, new: bool) -> Result<PathBuf, String> {
    let root = Path::new(root).canonicalize().map_err(|e| format!("no se pudo abrir el proyecto: {e}"))?;
    let wanted = root.join(rel);
    let outside = || format!("'{rel}' queda afuera del proyecto");
    if !new {
        let real = wanted.canonicalize().map_err(|e| format!("{rel}: {e}"))?;
        return if real.starts_with(&root) { Ok(real) } else { Err(outside()) };
    }
    if wanted.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err(outside());
    }
    let mut existing = wanted.as_path();
    while !existing.exists() {
        existing = existing.parent().ok_or_else(outside)?;
    }
    let real = existing.canonicalize().map_err(|e| e.to_string())?;
    if !real.starts_with(&root) {
        return Err(outside());
    }
    Ok(real.join(wanted.strip_prefix(existing).map_err(|_| outside())?))
}

/// En el llavero del sistema, aparte de lo de la app: `<id>/<clave>`.
fn secrets(id: &str, op: &str, params: &Value) -> Result<Value, String> {
    let key = params.get("key").and_then(Value::as_str).filter(|k| !k.is_empty()).ok_or("falta 'key'")?;
    let entry = keyring::Entry::new(SECRETS_SERVICE, &format!("{id}/{key}")).map_err(|e| e.to_string())?;
    let unavailable = |e: keyring::Error| format!("el llavero del sistema no está disponible: {e}");
    match op {
        "get" => match entry.get_password() {
            Ok(value) => Ok(json!(value)),
            Err(keyring::Error::NoEntry) => Ok(Value::Null),
            Err(e) => Err(unavailable(e)),
        },
        "set" => {
            let value = params.get("value").and_then(Value::as_str).ok_or("falta 'value' (texto)")?;
            entry.set_password(value).map_err(unavailable)?;
            Ok(json!({}))
        }
        "delete" => match entry.delete_credential() {
            Ok(()) => Ok(json!({ "deleted": true })),
            Err(keyring::Error::NoEntry) => Ok(json!({ "deleted": false })),
            Err(e) => Err(unavailable(e)),
        },
        _ => Err(format!("método desconocido: host/secrets.{op}")),
    }
}
