//! Lo que pide la interfaz de la app: la página de extensiones y las vistas de cada una.

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use super::api;
use super::host;
use super::manifest::Scope;
use super::protocol::base_url;
use super::registry::{self, workspace_key};
use crate::database::DbConnection;

/// Al arrancar: los avisos de las extensiones llegan a todas las ventanas como eventos.
pub fn init(app: &AppHandle) {
    let app = app.clone();
    api::set_emitter(std::sync::Arc::new(move |event, payload| {
        let _ = app.emit(event, payload);
    }));
}

fn db(app: &AppHandle) -> Result<DbConnection, String> {
    Ok(app.try_state::<DbConnection>().ok_or("la base no está disponible")?.inner().clone())
}

/// Lo de la página de extensiones y `ccode ext`: listar, registrar, activar, logs…
#[tauri::command]
pub async fn ext_command(app: AppHandle, command: String, args: Value) -> Result<Value, String> {
    const ALLOWED: &[&str] =
        &["ext.list", "ext.dev", "ext.enable", "ext.disable", "ext.remove", "ext.restart", "ext.logs", "ext.run", "ext.catalog", "ext.install", "ext.update", "ext.registries"];
    if !ALLOWED.contains(&command.as_str()) {
        return Err(format!("{command} no se pide desde acá"));
    }
    let db = db(&app)?;
    tauri::async_runtime::spawn_blocking(move || super::commands::handle(&db, &command, &args))
        .await
        .map_err(|e| e.to_string())?
}

/// Las vistas de las extensiones activas en esta carpeta.
#[tauri::command]
pub fn ext_views(db: State<'_, DbConnection>, cwd: String) -> Result<Value, String> {
    let conn = db.lock().map_err(|e| e.to_string())?;
    let mut views = Vec::new();
    let workspace = workspace_key(&cwd);
    for entry in registry::all(&conn)? {
        let Ok(manifest) = &entry.manifest else { continue };
        if manifest.contributes.views.is_empty() || !registry::is_enabled(&conn, &entry.id, &cwd)? {
            continue;
        }
        let global = manifest.backend.as_ref().is_some_and(|b| b.scope == Scope::Global);
        for view in &manifest.contributes.views {
            let url = |path: &str| format!("{}{}/{path}", base_url(), entry.id);
            views.push(json!({
                "extensionId": entry.id,
                "extensionName": manifest.name,
                "viewId": view.id,
                "title": view.title,
                "location": view.location,
                "zone": view.zone,
                "url": url(&view.entry),
                "iconUrl": view.icon.as_deref().map(url),
                "tint": view.tint,
                "badge": super::api::badge(&entry.id, if global { "" } else { &workspace }, &view.id),
                "global": global,
            }));
        }
    }
    Ok(json!({ "workspace": workspace, "views": views }))
}

/// `controlcode.call()` de una vista.
#[tauri::command]
pub async fn ext_ui_call(app: AppHandle, id: String, cwd: String, view: String, method: String, params: Value) -> Result<Value, String> {
    let db = db(&app)?;
    tauri::async_runtime::spawn_blocking(move || host::ui_call(&db, &id, &cwd, &view, &method, params))
        .await
        .map_err(|e| e.to_string())?
}

/// `controlcode.host.*` de una vista (lo que no resuelve la interfaz misma).
#[tauri::command]
pub async fn ext_ui_host(app: AppHandle, id: String, cwd: String, method: String, params: Value) -> Result<Value, String> {
    let db = db(&app)?;
    tauri::async_runtime::spawn_blocking(move || host::ui_host(&db, &id, &cwd, &method, &params))
        .await
        .map_err(|e| e.to_string())?
}

/// Se abrió o se cerró una vista: mientras haya alguna, su backend no se apaga solo.
#[tauri::command]
pub fn ext_view_opened(id: String, cwd: String, global: bool, open: bool) {
    host::view_opened(&id, &cwd, global, open);
}
