//! Lo que usa el editor: abrir, escribir, guardar y preguntar.
//!
//! Las posiciones van como las cuenta el protocolo: línea desde 0 y columna en unidades de
//! UTF-16, que es justo como cuentan los strings de JavaScript (y CodeMirror). El editor no
//! convierte nada.
//!
//! Nada de esto frena al editor: lo que el servidor no contesta a tiempo es un error, y el
//! editor lo toma como "no hay nada que mostrar".

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::{convert, Owner};
use crate::database::DbConnection;

fn db(app: &AppHandle) -> Result<DbConnection, String> {
    Ok(app.try_state::<DbConnection>().ok_or("la base no está disponible")?.inner().clone())
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

fn position(line: u32, character: u32) -> Value {
    json!({ "position": { "line": line, "character": character } })
}

#[tauri::command]
pub async fn lsp_open(app: AppHandle, cwd: String, path: String, text: String) -> Result<Value, String> {
    let db = db(&app)?;
    blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        let target = super::open(&conn, &cwd, Path::new(&path), Some(text), Owner::Editor)?;
        Ok(match target {
            Some(t) => json!({ "language": t.language_id, "server": t.name }),
            None => json!({ "language": null, "server": null }),
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_change(path: String, text: String) -> Result<(), String> {
    blocking(move || super::change(Path::new(&path), text)).await
}

#[tauri::command]
pub async fn lsp_save(path: String, text: Option<String>) -> Result<(), String> {
    blocking(move || super::save(Path::new(&path), text)).await
}

#[tauri::command]
pub async fn lsp_close(path: String) -> Result<(), String> {
    blocking(move || {
        super::close(Path::new(&path));
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn lsp_completion(path: String, line: u32, character: u32, trigger: Option<String>) -> Result<Value, String> {
    blocking(move || {
        let mut params = position(line, character);
        params["context"] = match trigger.filter(|t| !t.is_empty()) {
            Some(t) => json!({ "triggerKind": 2, "triggerCharacter": t }),
            None => json!({ "triggerKind": 1 }),
        };
        let result = super::ask(Path::new(&path), "textDocument/completion", params, Duration::ZERO, Duration::from_secs(8))?;
        Ok(convert::completions(&result))
    })
    .await
}

#[tauri::command]
pub async fn lsp_hover(path: String, line: u32, character: u32) -> Result<Value, String> {
    blocking(move || {
        let result = super::ask(Path::new(&path), "textDocument/hover", position(line, character), Duration::ZERO, Duration::from_secs(5))?;
        Ok(convert::hover(&result).unwrap_or(Value::Null))
    })
    .await
}

#[tauri::command]
pub async fn lsp_definition(path: String, line: u32, character: u32) -> Result<Value, String> {
    blocking(move || {
        let result = super::ask(Path::new(&path), "textDocument/definition", position(line, character), Duration::ZERO, Duration::from_secs(10))?;
        Ok(Value::Array(convert::locations(&result)))
    })
    .await
}

#[tauri::command]
pub async fn lsp_references(path: String, line: u32, character: u32) -> Result<Value, String> {
    blocking(move || {
        let mut params = position(line, character);
        params["context"] = json!({ "includeDeclaration": true });
        let result = super::ask(Path::new(&path), "textDocument/references", params, Duration::ZERO, Duration::from_secs(15))?;
        Ok(Value::Array(convert::locations(&result)))
    })
    .await
}

#[tauri::command]
pub async fn lsp_format(path: String, tab_size: u32, insert_spaces: bool) -> Result<Value, String> {
    blocking(move || {
        let params = json!({ "options": { "tabSize": tab_size, "insertSpaces": insert_spaces } });
        let result = super::ask(Path::new(&path), "textDocument/formatting", params, Duration::ZERO, Duration::from_secs(10))?;
        Ok(if result.is_array() { result } else { json!([]) })
    })
    .await
}

#[tauri::command]
pub async fn lsp_diagnostics(cwd: String) -> Result<Value, String> {
    blocking(move || {
        Ok(Value::Array(
            super::diagnostics_under(&cwd)
                .into_iter()
                .map(|(path, diagnostics): (PathBuf, Vec<Value>)| json!({ "path": path.to_string_lossy(), "diagnostics": diagnostics }))
                .collect(),
        ))
    })
    .await
}

#[tauri::command]
pub async fn lsp_servers(cwd: String) -> Result<Value, String> {
    blocking(move || Ok(Value::Array(super::servers_under(&cwd)))).await
}
