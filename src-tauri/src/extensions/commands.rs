//! `ext.*`: lo que piden la CLI (`ccode ext …`) y el puente MCP de cada extensión.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::host::{self, Caller};
use super::manifest::Manifest;
use super::market;
use super::registry::{self, EVERYWHERE};
use crate::database::DbConnection;
use crate::ipc::protocol::{arg_str, arg_str_opt, arg_u64_opt};

const NEW_TAB: &str = "Los agentes la ven en las tabs que se abran desde ahora.";

/// Corre en el hilo de su conexión: puede esperar lo que tarde una tool.
pub fn run(app: &AppHandle, command: &str, args: &Value) -> Result<Value, String> {
    let db = app.try_state::<DbConnection>().ok_or("la base no está disponible")?.inner().clone();
    handle(&db, command, args)
}

pub(super) fn handle(db: &DbConnection, command: &str, args: &Value) -> Result<Value, String> {
    let result = handle_inner(db, command, args);
    // Las ventanas abiertas vuelven a pedir la lista: sus vistas y la página de extensiones.
    if result.is_ok() && matches!(command, "ext.dev" | "ext.enable" | "ext.disable" | "ext.remove" | "ext.install" | "ext.update") {
        super::api::emit(super::api::CHANGED_EVENT, json!({}));
    }
    result
}

fn handle_inner(db: &DbConnection, command: &str, args: &Value) -> Result<Value, String> {
    let conn = || db.lock().map_err(|e| e.to_string());
    match command {
        // Del puente MCP: `ext` es el id, junto a quién pide.
        "ext.tools" => Ok(json!({ "tools": host::tools(db, &arg_str(args, "ext")?, &caller(db, args)?)? })),
        "ext.call" => {
            let call_id = arg_str_opt(args, "callId");
            let cancelled = || crate::ipc::cancel::is_cancelled(call_id.as_deref());
            let arguments = args.get("arguments").cloned().unwrap_or_else(|| json!({}));
            host::call_tool(db, &arg_str(args, "ext")?, &caller(db, args)?, &arg_str(args, "name")?, arguments, &cancelled)
        }

        "ext.list" => {
            let workspace = arg_str(args, "cwd")?;
            let entries = registry::all(&*conn()?)?;
            let mut out = Vec::new();
            for entry in entries {
                let enabled = registry::is_enabled(&*conn()?, &entry.id, &workspace)?;
                let managed = market::is_managed(&entry.dir);
                let mut item = json!({
                    "id": entry.id,
                    "path": entry.dir.to_string_lossy(),
                    "source": if managed { "registry" } else { "dev" },
                    "registry": if managed { market::origin_of(&entry.dir) } else { None },
                    "enabled": enabled,
                    "state": host::state(&entry.id),
                });
                match &entry.manifest {
                    Ok(m) => {
                        item["name"] = json!(m.name);
                        item["version"] = json!(m.version);
                        item["description"] = json!(m.description);
                        item["server"] = json!(m.server_name());
                        item["tools"] = m.tools().iter().map(|t| t.name.as_str()).collect();
                        item["commands"] = m.contributes.commands.iter().map(|c| json!({ "id": c.id, "title": c.title })).collect();
                    }
                    Err(e) => item["error"] = json!(e),
                }
                out.push(item);
            }
            Ok(json!({ "workspace": workspace, "extensions": out }))
        }
        "ext.dev" => {
            let cwd = arg_str(args, "cwd")?;
            let dir = folder(&cwd, arg_str_opt(args, "path").as_deref())?;
            let manifest = Manifest::load(&dir)?;
            // Que falte el programa se ve ahora, y no cuando un agente use la tool.
            if let Some(backend) = &manifest.backend {
                backend.command.resolve(&dir)?;
            }
            if let Some(external) = manifest.contributes.mcp.as_ref().and_then(|m| m.external.as_ref()) {
                external.command.resolve(&dir)?;
            }
            let workspace = target(args)?;
            {
                let conn = conn()?;
                registry::register(&conn, &manifest.id, &dir)?;
                registry::set_enabled(&conn, &manifest.id, &workspace, true)?;
            }
            host::stop(&manifest.id);
            Ok(json!({
                "id": manifest.id,
                "path": dir.to_string_lossy(),
                "server": manifest.server_name(),
                "enabledIn": workspace,
                "note": NEW_TAB,
            }))
        }
        "ext.enable" | "ext.disable" => {
            let enabled = command == "ext.enable";
            let workspace = target(args)?;
            let id = {
                let conn = conn()?;
                let id = registry::find(&conn, &arg_str(args, "id")?)?.id;
                registry::set_enabled(&conn, &id, &workspace, enabled)?;
                id
            };
            if !enabled {
                host::stop(&id);
                crate::lsp::forget_extension(&id);
            }
            let key = if enabled { "enabledIn" } else { "disabledIn" };
            Ok(json!({ "id": id, key: workspace, "note": if enabled { NEW_TAB } else { "Las tabs abiertas la siguen listando, pero sus llamadas fallan." } }))
        }
        "ext.remove" => {
            let entry = registry::find(&*conn()?, &arg_str(args, "id")?)?;
            let id = entry.id;
            host::stop(&id);
            crate::lsp::forget_extension(&id);
            registry::unregister(&*conn()?, &id)?;
            // La instalada desde un repositorio se borra; una carpeta propia nunca se toca.
            let note = if market::delete_managed(&entry.dir) {
                "Se borró. Lo que guardó (su storage y sus descargas) queda, por si la volvés a instalar."
            } else {
                "Su carpeta y lo que guardó no se tocaron."
            };
            Ok(json!({ "id": id, "removed": true, "note": note }))
        }
        "ext.catalog" | "ext.search" => {
            let refresh = args.get("refresh").and_then(Value::as_bool).unwrap_or(false);
            market::catalog_json(db, refresh, arg_str_opt(args, "query").as_deref())
        }
        "ext.install" => market::install(db, &arg_str(args, "id")?, arg_str_opt(args, "registry").as_deref()),
        "ext.update" => market::update(db, arg_str_opt(args, "id").as_deref()),
        "ext.registries" => {
            if let Some(add) = arg_str_opt(args, "add") {
                market::add_registry(db, &add)?;
            }
            if let Some(remove) = arg_str_opt(args, "remove") {
                market::remove_registry(db, &remove)?;
            }
            let list: Vec<Value> = market::registries(db).into_iter().map(|(location, builtin)| json!({ "location": location, "builtin": builtin })).collect();
            Ok(json!({ "registries": list }))
        }
        "ext.restart" => {
            let id = registry::find(&*conn()?, &arg_str(args, "id")?)?.id;
            host::stop(&id);
            Ok(json!({ "id": id, "note": "Se lanza de nuevo con la próxima llamada." }))
        }
        "ext.logs" => {
            let id = registry::find(&*conn()?, &arg_str(args, "id")?)?.id;
            let lines = arg_u64_opt(args, "lines").unwrap_or(100) as usize;
            let mut logs = host::logs(&id, lines);
            for (server, text) in crate::lsp::logs_of(&id) {
                let skip = text.len().saturating_sub(lines);
                logs.push(json!({ "workspace": server, "lines": text[skip..] }));
            }
            Ok(json!({ "id": id, "state": host::state(&id), "logs": logs }))
        }
        "ext.run" => {
            // `controlcode.notes.clear`: la extensión y el comando. También `notes.clear`.
            let full = arg_str(args, "id")?;
            let (id, name) = full.rsplit_once('.').ok_or("el comando va como <extensión>.<comando>")?;
            // Sus argumentos: `args`, o los flags sueltos (`ccode ext run x.y --name a`).
            let params = match args.get("args") {
                Some(given) => given.clone(),
                None => {
                    let mut rest = args.as_object().cloned().unwrap_or_default();
                    for key in ["id", "cwd", "tabId", "taskId"] {
                        rest.remove(key);
                    }
                    Value::Object(rest)
                }
            };
            let result = host::run_command(db, id, &caller(db, args)?, name, params)?;
            Ok(json!({ "result": result }))
        }
        other => Err(format!("Comando desconocido: {other}")),
    }
}

/// Quién pide: una tarea de la flota, una tab, o alguien en una carpeta.
fn caller(db: &DbConnection, args: &Value) -> Result<Caller, String> {
    if let Some(task) = arg_str_opt(args, "taskId") {
        let conn = db.lock().map_err(|e| e.to_string())?;
        let (workspace, cwd) = crate::runs::task_folders(&conn, &task)?;
        return Ok(Caller { workspace, cwd, tab: None, task: Some(task) });
    }
    let cwd = arg_str(args, "cwd")?;
    Ok(Caller { workspace: cwd.clone(), cwd, tab: arg_str_opt(args, "tabId"), task: None })
}

/// Dónde se activa: en la carpeta desde la que se pide, o en todas con `--all`.
fn target(args: &Value) -> Result<String, String> {
    if args.get("all").and_then(Value::as_bool).unwrap_or(false) {
        return Ok(EVERYWHERE.into());
    }
    arg_str(args, "cwd")
}

fn folder(cwd: &str, path: Option<&str>) -> Result<PathBuf, String> {
    let dir = Path::new(cwd).join(path.unwrap_or("."));
    let dir = dir.canonicalize().map_err(|e| format!("no se pudo abrir {}: {e}", dir.display()))?;
    // Windows le antepone `\\?\`, y muchos programas no entienden una carpeta así.
    let clean = dir.to_string_lossy().strip_prefix(r"\\?\").map(PathBuf::from);
    Ok(clean.unwrap_or(dir))
}
