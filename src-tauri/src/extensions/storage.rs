//! `host/storage.*`: el clave-valor de cada extensión, por workspace o global.

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

/// Vive en la base de la app: es para preferencias y listas, no para archivos.
const MAX_VALUE: usize = 1024 * 1024;

/// `workspace`: el de la extensión, o vacío si corre una sola vez para todos.
pub fn run(conn: &Connection, id: &str, workspace: &str, op: &str, params: &Value) -> Result<Value, String> {
    let scope = match params.get("scope").and_then(Value::as_str) {
        None | Some("workspace") => workspace,
        Some("global") => "",
        Some(other) => return Err(format!("scope desconocido: '{other}' (workspace o global)")),
    };
    let key = || params.get("key").and_then(Value::as_str).filter(|k| !k.is_empty()).ok_or("falta 'key'");
    let sql = |e: rusqlite::Error| e.to_string();
    match op {
        "get" => {
            let raw: Option<String> = conn
                .query_row(
                    "SELECT value FROM extension_storage WHERE extension_id = ?1 AND workspace = ?2 AND key = ?3",
                    params![id, scope, key()?],
                    |r| r.get(0),
                )
                .optional()
                .map_err(sql)?;
            Ok(raw.and_then(|r| serde_json::from_str(&r).ok()).unwrap_or(Value::Null))
        }
        "set" => {
            let value = params.get("value").ok_or("falta 'value'")?.to_string();
            if value.len() > MAX_VALUE {
                return Err(format!("el valor pasa de {} KB", MAX_VALUE / 1024));
            }
            conn.execute(
                "INSERT INTO extension_storage (extension_id, workspace, key, value) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(extension_id, workspace, key) DO UPDATE SET value = excluded.value",
                params![id, scope, key()?, value],
            )
            .map_err(sql)?;
            Ok(json!({}))
        }
        "delete" => {
            let gone = conn
                .execute(
                    "DELETE FROM extension_storage WHERE extension_id = ?1 AND workspace = ?2 AND key = ?3",
                    params![id, scope, key()?],
                )
                .map_err(sql)?;
            Ok(json!({ "deleted": gone > 0 }))
        }
        "keys" => {
            let mut stmt = conn
                .prepare("SELECT key FROM extension_storage WHERE extension_id = ?1 AND workspace = ?2 ORDER BY key")
                .map_err(sql)?;
            let keys = stmt
                .query_map(params![id, scope], |r| r.get::<_, String>(0))
                .and_then(Iterator::collect::<Result<Vec<_>, _>>)
                .map_err(sql)?;
            Ok(json!(keys))
        }
        _ => Err(format!("método desconocido: host/storage.{op}")),
    }
}
