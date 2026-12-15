//! Las tools de lenguaje de los agentes (`lsp_*` en el servidor MCP `controlcode`).
//!
//! Son las mismas para cualquier lenguaje con extensión: el agente pide los errores de un
//! archivo y recibe lo que el editor le subraya a la persona, del mismo servidor. Las
//! posiciones van como las lee un agente en un archivo: línea y columna desde 1.
//!
//! A diferencia del editor, un agente sí espera: si el servidor está arrancando o indexando,
//! se le da tiempo (con tope), porque un "todavía no" lo haría reintentar a ciegas.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::{convert, Owner};
use crate::database::DbConnection;

const DEFAULT_WAIT: u64 = 30;
const MAX_WAIT: u64 = 300;
/// Cuánto silencio de diagnósticos alcanza para darlos por completos.
const QUIET: Duration = Duration::from_millis(1500);
const MAX_LINES: usize = 200;

pub(super) struct Caller {
    /// Donde se activan las extensiones (el workspace de la tab o de la tarea).
    pub workspace: String,
    /// Desde donde trabaja (en una tarea, su worktree).
    pub cwd: String,
}

fn caller(app: &AppHandle, payload: &Value) -> Result<Caller, String> {
    if let Some(task_id) = payload.get("taskId").and_then(Value::as_str) {
        let db = app.try_state::<DbConnection>().ok_or("la base no está disponible")?;
        let conn = db.lock().map_err(|e| e.to_string())?;
        let (workspace, cwd) = crate::runs::task_folders(&conn, task_id)?;
        return Ok(Caller { workspace, cwd });
    }
    let cwd = payload.get("cwd").and_then(Value::as_str).filter(|c| !c.is_empty()).ok_or("falta desde qué carpeta se pide (cwd)")?;
    Ok(Caller { workspace: cwd.to_string(), cwd: cwd.to_string() })
}

fn params(payload: &Value) -> &Value {
    payload.get("args").filter(|a| a.is_object()).unwrap_or(payload)
}

fn str_param<'a>(p: &'a Value, key: &str) -> Option<&'a str> {
    p.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

fn num_param(p: &Value, key: &str) -> Option<u64> {
    p.get(key).and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f as u64)).or_else(|| v.as_str().and_then(|s| s.parse().ok())))
}

fn text(t: String) -> Value {
    json!({ "text": t })
}

pub fn handle(app: &AppHandle, command: &str, payload: &Value) -> Result<Value, String> {
    let caller = caller(app, payload)?;
    let db = app.try_state::<DbConnection>().ok_or("la base no está disponible")?.inner().clone();
    let p = params(payload);
    match command {
        "lsp.diagnostics" => diagnostics(&db, &caller, str_param(p, "path"), num_param(p, "wait_s").or_else(|| num_param(p, "waitS"))),
        "lsp.hover" | "lsp.definition" | "lsp.references" => at_position(&db, &caller, command, p),
        "lsp.symbols" => symbols(&db, &caller, str_param(p, "query").unwrap_or(""), str_param(p, "path")),
        _ => Err(format!("comando desconocido: {command}")),
    }
    .map(text)
}

fn absolute(caller: &Caller, path: &str) -> PathBuf {
    let p = Path::new(path);
    if p.is_absolute() { p.to_path_buf() } else { Path::new(&caller.cwd).join(p) }
}

fn relative(caller: &Caller, path: &Path) -> String {
    path.strip_prefix(&caller.cwd).map(|r| r.to_string_lossy().into_owned()).unwrap_or_else(|_| path.to_string_lossy().into_owned())
}

/// Lo abre (leído de disco) en su servidor. `Err` con un texto para el agente si ninguna
/// extensión lo atiende.
fn open_for_agent(db: &DbConnection, caller: &Caller, path: &Path) -> Result<super::Target, String> {
    let content = std::fs::read_to_string(path).map_err(|e| format!("no se pudo leer {}: {e}", path.display()))?;
    let conn = db.lock().map_err(|e| e.to_string())?;
    match super::open_in(&conn, &caller.workspace, &caller.cwd, path, Some(content), Owner::Agent)? {
        Some(target) => Ok(target),
        None => Err(no_language(&conn, caller, path)),
    }
}

fn no_language(conn: &rusqlite::Connection, caller: &Caller, path: &Path) -> String {
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_else(|| path.display().to_string());
    let available: Vec<String> = crate::extensions::registry::all(conn)
        .unwrap_or_default()
        .into_iter()
        .filter(|e| crate::extensions::registry::is_enabled(conn, &e.id, &caller.workspace).unwrap_or(false))
        .filter_map(|e| e.manifest.ok())
        .flat_map(|m| m.contributes.languages.into_iter().map(|l| l.name))
        .collect();
    if available.is_empty() {
        format!("No language extension is enabled in this workspace, so there is no language server for {ext} files. The user can add one (TypeScript, Rust, Java…) in Control Code → Extensions.")
    } else {
        format!("No enabled language extension handles {ext} files. Enabled languages here: {}.", available.join(", "))
    }
}

fn format_diagnostic(caller: &Caller, path: &Path, d: &Value) -> String {
    let line = d.pointer("/range/start/line").and_then(Value::as_u64).unwrap_or(0) + 1;
    let col = d.pointer("/range/start/character").and_then(Value::as_u64).unwrap_or(0) + 1;
    let severity = d.get("severity").and_then(Value::as_str).unwrap_or("error");
    let message = d.get("message").and_then(Value::as_str).unwrap_or("").replace('\n', "\n    ");
    let origin = match (d.get("source").and_then(Value::as_str), d.get("code").and_then(Value::as_str)) {
        (Some(s), Some(c)) => format!(" [{s} {c}]"),
        (Some(s), None) => format!(" [{s}]"),
        (None, Some(c)) => format!(" [{c}]"),
        (None, None) => String::new(),
    };
    format!("{}:{line}:{col} {severity}: {message}{origin}", relative(caller, path))
}

fn rank(severity: &str) -> u8 {
    match severity {
        "error" => 0,
        "warning" => 1,
        "info" => 2,
        _ => 3,
    }
}

/// "rust-analyzer: indexing (40%)" de los que no están listos.
fn server_notes(caller: &Caller) -> Vec<String> {
    super::servers_under(&caller.cwd)
        .iter()
        .filter(|s| s.get("state").and_then(Value::as_str) != Some("ready"))
        .map(|s| {
            let name = s.get("name").and_then(Value::as_str).unwrap_or("?");
            let state = s.get("state").and_then(Value::as_str).unwrap_or("?");
            match s.get("message").and_then(Value::as_str) {
                Some(m) => format!("{name}: {state} ({m})"),
                None => format!("{name}: {state}"),
            }
        })
        .collect()
}

fn wait_limit(wait_s: Option<u64>) -> Duration {
    Duration::from_secs(wait_s.unwrap_or(DEFAULT_WAIT).min(MAX_WAIT))
}

pub(super) fn diagnostics(db: &DbConnection, caller: &Caller, path: Option<&str>, wait_s: Option<u64>) -> Result<String, String> {
    let limit = wait_limit(wait_s);
    let start = Instant::now();
    match path {
        Some(path) => {
            let path = absolute(caller, path);
            let target = open_for_agent(db, caller, &path)?;
            // Algunos servidores (rust-analyzer con `cargo check`) chequean de verdad al guardar.
            super::save(&path, None)?;
            let settled = wait_for(caller, Some(&path), start, limit);
            let mut list = super::diagnostics_of(&path);
            list.sort_by_key(|d| (rank(d.get("severity").and_then(Value::as_str).unwrap_or("")), d.pointer("/range/start/line").and_then(Value::as_u64)));
            let mut out = Vec::new();
            if list.is_empty() {
                out.push(format!("No problems in {} ({}).", relative(caller, &path), target.name));
            } else {
                out.push(summary(&list, 1));
                out.extend(list.iter().take(MAX_LINES).map(|d| format_diagnostic(caller, &path, d)));
            }
            let others: usize = super::diagnostics_under(&caller.cwd)
                .iter()
                .filter(|(p, l)| *p != path && l.iter().any(|d| d.get("severity").and_then(Value::as_str) == Some("error")))
                .count();
            if others > 0 {
                out.push(format!("{others} other file(s) in the project have errors (call lsp_diagnostics without path to list them)."));
            }
            if !settled {
                out.extend(server_notes(caller).into_iter().map(|n| format!("Still working, results may be incomplete: {n}")));
            }
            Ok(out.join("\n"))
        }
        None => {
            let started = {
                let conn = db.lock().map_err(|e| e.to_string())?;
                super::start_for_workspace(&conn, &caller.workspace, &caller.cwd)?
            };
            if super::servers_under(&caller.cwd).is_empty() {
                let conn = db.lock().map_err(|e| e.to_string())?;
                let hint = no_language(&conn, caller, Path::new(""));
                return Ok(if hint.starts_with("No language extension is enabled") {
                    hint
                } else {
                    "No language server found a project here (no Cargo.toml, package.json, pom.xml… in this folder or its direct subfolders). Pass `path` to check a specific file.".into()
                });
            }
            let settled = wait_for(caller, None, start, limit);
            let mut files = super::diagnostics_under(&caller.cwd);
            files.sort_by_key(|(p, l)| (l.iter().map(|d| rank(d.get("severity").and_then(Value::as_str).unwrap_or(""))).min().unwrap_or(9), p.clone()));
            let all: Vec<&Value> = files.iter().flat_map(|(_, l)| l.iter()).collect();
            let mut out = Vec::new();
            if all.is_empty() {
                out.push("No problems reported.".to_string());
            } else {
                out.push(summary(&all.iter().map(|v| (*v).clone()).collect::<Vec<_>>(), files.len()));
                let mut lines = 0;
                'files: for (path, list) in &files {
                    let mut list = list.clone();
                    list.sort_by_key(|d| (rank(d.get("severity").and_then(Value::as_str).unwrap_or("")), d.pointer("/range/start/line").and_then(Value::as_u64)));
                    for d in &list {
                        if lines >= MAX_LINES {
                            out.push(format!("… and more (showing the first {MAX_LINES}). Pass `path` to see one file."));
                            break 'files;
                        }
                        out.push(format_diagnostic(caller, path, d));
                        lines += 1;
                    }
                }
            }
            if !started.is_empty() {
                out.push(format!("Started: {}.", started.join(", ")));
            }
            out.push("Note: some servers (TypeScript) only report files that are open; pass `path` to check one.".into());
            if !settled {
                out.extend(server_notes(caller).into_iter().map(|n| format!("Still working, results may be incomplete: {n}")));
            }
            Ok(out.join("\n"))
        }
    }
}

fn summary(list: &[Value], files: usize) -> String {
    let count = |s: &str| list.iter().filter(|d| d.get("severity").and_then(Value::as_str) == Some(s)).count();
    format!("{} error(s), {} warning(s), {} other in {files} file(s):", count("error"), count("warning"), list.len() - count("error") - count("warning"))
}

/// Espera a que los diagnósticos se asienten: que lleguen los de después de `start` (si
/// hay archivo), que ningún servidor esté trabajando y un rato de silencio. `false` si se
/// acabó el tiempo antes.
fn wait_for(caller: &Caller, path: Option<&Path>, start: Instant, limit: Duration) -> bool {
    let deadline = start + limit;
    // Sin archivo no hay "los de después": se da un momento para que empiecen.
    let floor = start + if path.is_some() { Duration::ZERO } else { Duration::from_secs(3) };
    loop {
        let now = Instant::now();
        let last = match path {
            Some(p) => super::published(p),
            None => super::latest_published_under(&caller.cwd),
        };
        let fresh = path.is_none() || last.is_some_and(|t| t >= start);
        let quiet = last.is_none_or(|t| t.elapsed() >= QUIET);
        if now >= floor && fresh && quiet && !super::busy_under(&caller.cwd) {
            return true;
        }
        if super::failed_under(&caller.cwd) && path.is_some_and(super::server_failed_for) {
            return false;
        }
        if now >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub(super) fn at_position(db: &DbConnection, caller: &Caller, command: &str, p: &Value) -> Result<String, String> {
    let path = absolute(caller, str_param(p, "path").ok_or("missing path")?);
    let line = num_param(p, "line").ok_or("missing line (1-based)")?.max(1) - 1;
    let column = num_param(p, "column").unwrap_or(1).max(1) - 1;
    open_for_agent(db, caller, &path)?;
    let mut params = json!({ "position": { "line": line, "character": column } });
    let method = match command {
        "lsp.hover" => "textDocument/hover",
        "lsp.definition" => "textDocument/definition",
        _ => {
            params["context"] = json!({ "includeDeclaration": true });
            "textDocument/references"
        }
    };
    let result = super::ask(&path, method, params, Duration::from_secs(120), Duration::from_secs(30))?;
    match command {
        "lsp.hover" => Ok(convert::hover(&result)
            .and_then(|h| h.get("contents").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| "Nothing to show at that position.".into())),
        _ => {
            let locations = convert::locations(&result);
            if locations.is_empty() {
                return Ok(if command == "lsp.definition" { "No definition found." } else { "No references found." }.into());
            }
            let total = locations.len();
            let mut out: Vec<String> = locations.iter().take(100).map(|l| location_line(caller, l)).collect();
            if total > 100 {
                out.push(format!("… {} more", total - 100));
            }
            Ok(out.join("\n"))
        }
    }
}

/// `src/x.rs:12:5  let y = f(x);`: con la línea, que es lo que el agente iba a leer después.
fn location_line(caller: &Caller, l: &Value) -> String {
    let path = PathBuf::from(l.get("path").and_then(Value::as_str).unwrap_or(""));
    let line = l.pointer("/range/start/line").and_then(Value::as_u64).unwrap_or(0);
    let col = l.pointer("/range/start/character").and_then(Value::as_u64).unwrap_or(0);
    let source = std::fs::read_to_string(&path).ok().and_then(|t| t.lines().nth(line as usize).map(|s| s.trim().chars().take(160).collect::<String>()));
    match source {
        Some(s) if !s.is_empty() => format!("{}:{}:{}  {s}", relative(caller, &path), line + 1, col + 1),
        _ => format!("{}:{}:{}", relative(caller, &path), line + 1, col + 1),
    }
}

fn symbols(db: &DbConnection, caller: &Caller, query: &str, path: Option<&str>) -> Result<String, String> {
    if let Some(path) = path {
        let path = absolute(caller, path);
        open_for_agent(db, caller, &path)?;
        let result = super::ask(&path, "textDocument/documentSymbol", json!({}), Duration::from_secs(120), Duration::from_secs(30))?;
        let mut out = Vec::new();
        outline(caller, &path, &result, 0, query, &mut out);
        return Ok(if out.is_empty() { "No symbols.".into() } else { out.join("\n") });
    }
    {
        let conn = db.lock().map_err(|e| e.to_string())?;
        super::start_for_workspace(&conn, &caller.workspace, &caller.cwd)?;
    }
    let replies = super::ask_all(&caller.cwd, "workspace/symbol", json!({ "query": query }), Duration::from_secs(120), Duration::from_secs(30));
    if replies.is_empty() {
        return Ok("No language server is running for this workspace. Pass `path` to start the one for that file.".into());
    }
    let mut out = Vec::new();
    for (name, reply) in replies {
        match reply {
            Ok(Value::Array(items)) => {
                for s in items.iter().take(100) {
                    let kind = convert::symbol_kind(s.get("kind").and_then(Value::as_u64));
                    let label = s.get("name").and_then(Value::as_str).unwrap_or("?");
                    let container = s.get("containerName").and_then(Value::as_str).filter(|c| !c.is_empty());
                    let at = s.get("location").map(|l| {
                        let uri = l.get("uri").and_then(Value::as_str).unwrap_or("");
                        let path = convert::uri_to_path(uri).unwrap_or_default();
                        let line = l.pointer("/range/start/line").and_then(Value::as_u64).map(|n| format!(":{}", n + 1)).unwrap_or_default();
                        format!("{}{line}", relative(caller, &path))
                    });
                    out.push(format!("{kind} {label}{}  {}", container.map(|c| format!(" (in {c})")).unwrap_or_default(), at.unwrap_or_default()));
                }
                if items.len() > 100 {
                    out.push(format!("… {} more from {name}", items.len() - 100));
                }
            }
            Ok(_) => {}
            Err(e) => out.push(format!("{name}: {e}")),
        }
    }
    Ok(if out.is_empty() { format!("No symbols matching '{query}'.") } else { out.join("\n") })
}

/// Un `documentSymbol` jerárquico (o plano), con sangría.
fn outline(caller: &Caller, path: &Path, value: &Value, depth: usize, query: &str, out: &mut Vec<String>) {
    let Some(items) = value.as_array() else { return };
    let q = query.to_lowercase();
    for s in items {
        let name = s.get("name").and_then(Value::as_str).unwrap_or("?");
        let kind = convert::symbol_kind(s.get("kind").and_then(Value::as_u64));
        let line = s
            .pointer("/selectionRange/start/line")
            .or_else(|| s.pointer("/range/start/line"))
            .or_else(|| s.pointer("/location/range/start/line"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        if q.is_empty() || name.to_lowercase().contains(&q) {
            out.push(format!("{}{kind} {name}  {}:{}", "  ".repeat(depth), relative(caller, path), line + 1));
        }
        if let Some(children) = s.get("children") {
            outline(caller, path, children, depth + 1, query, out);
        }
    }
}
