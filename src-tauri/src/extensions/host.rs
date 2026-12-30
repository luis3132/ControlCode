//! Lanza los backends cuando hacen falta, los comparte y los vigila.
//!
//! Hay un proceso por extensión y workspace (o uno solo, con `scope: global`), y lo usan
//! todos los agentes de ese workspace: lo que hace uno lo ve el otro. Se lanza en la
//! primera llamada y se apaga si nadie lo usa por un rato.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, Once};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Value};

use super::backend::{last_words, log_line, Backend, CallError, HostApi, Launch, Log};
use super::manifest::{expand, platform, Manifest, Scope, API_VERSION, FILE};
use super::registry::{self, workspace_key, Entry};
use super::api::Ctx;
use crate::database::DbConnection;

const IDLE_STOP: Duration = Duration::from_secs(600);
const STOP_GRACE: Duration = Duration::from_secs(5);
/// Al cerrar la app no se espera tanto: la ventana ya no está.
const EXIT_GRACE: Duration = Duration::from_millis(1500);
/// Tantas caídas en este tiempo y no se lanza más sola.
const CRASHES: usize = 3;
const CRASH_WINDOW: Duration = Duration::from_secs(60);

/// Quién llama.
#[derive(Debug, Clone, Default)]
pub struct Caller {
    /// La carpeta del proyecto.
    pub workspace: String,
    /// Donde trabaja el agente: la misma, o el worktree de su tarea.
    pub cwd: String,
    pub tab: Option<String>,
    pub task: Option<String>,
}

/// Cuándo se tocaron los archivos con los que se lanzó.
type Stamp = Vec<(PathBuf, Option<SystemTime>)>;

#[derive(Default)]
struct Running {
    backend: Option<Arc<Backend>>,
    stamp: Stamp,
    crashes: VecDeque<Instant>,
    failed: bool,
}

#[derive(Default)]
struct Slot {
    running: Mutex<Running>,
    log: Log,
    /// Vistas abiertas: mientras haya alguna, no se apaga por inactivo.
    views: AtomicUsize,
}

/// Por extensión y workspace (vacío si es global).
type Slots = HashMap<(String, String), Arc<Slot>>;
static SLOTS: LazyLock<Mutex<Slots>> = LazyLock::new(Default::default);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn slots_of(id: &str) -> Vec<(String, Arc<Slot>)> {
    lock(&SLOTS).iter().filter(|((ext, _), _)| ext == id).map(|((_, ws), s)| (ws.clone(), s.clone())).collect()
}

/// La extensión, si está activa para quien llama.
fn active(db: &DbConnection, id: &str, workspace: &str) -> Result<(PathBuf, Manifest), String> {
    let conn = db.lock().map_err(|e| e.to_string())?;
    let Entry { id, dir, manifest } = registry::find(&conn, id)?;
    if !registry::is_enabled(&conn, &id, workspace)? {
        return Err(format!("la extensión '{id}' no está activa en {workspace} (`ccode ext enable {id}`)"));
    }
    Ok((dir, manifest?))
}

/// Las tools, como las pide `tools/list`.
pub fn tools(db: &DbConnection, id: &str, caller: &Caller) -> Result<Value, String> {
    let (_, manifest) = active(db, id, &caller.workspace)?;
    Ok(manifest.tools().iter().map(|t| t.schema()).collect())
}

pub fn call_tool(db: &DbConnection, id: &str, caller: &Caller, name: &str, arguments: Value, cancelled: &dyn Fn() -> bool) -> Result<Value, String> {
    let (dir, manifest) = active(db, id, &caller.workspace)?;
    let tool = manifest.tools().iter().find(|t| t.name == name).ok_or_else(|| format!("'{name}' no es una tool de {}", manifest.id))?;
    let params = json!({
        "name": name,
        "arguments": arguments,
        "caller": { "tabId": caller.tab, "taskId": caller.task, "cwd": caller.cwd },
    });
    call(db, &dir, &manifest, caller, "tool/call", params, tool.timeout(), cancelled).map(tool_result)
}

pub fn run_command(db: &DbConnection, id: &str, caller: &Caller, command: &str, args: Value) -> Result<Value, String> {
    let (dir, manifest) = active(db, id, &caller.workspace)?;
    if !manifest.contributes.commands.iter().any(|c| c.id == command) {
        return Err(format!("{} no tiene el comando '{command}'", manifest.id));
    }
    let params = json!({ "id": command, "args": args });
    call(db, &dir, &manifest, caller, "command/execute", params, Duration::from_secs(60), &|| false)
}

/// Un `CallToolResult` pasa como está; cualquier otra cosa se envuelve, así un backend
/// simple puede devolver un texto o un objeto.
pub(super) fn tool_result(result: Value) -> Value {
    if result.get("content").is_some_and(Value::is_array) {
        return result;
    }
    let text = match result {
        Value::String(text) => text,
        other => other.to_string(),
    };
    json!({ "content": [{ "type": "text", "text": text }] })
}

#[allow(clippy::too_many_arguments)]
fn call(db: &DbConnection, dir: &Path, manifest: &Manifest, caller: &Caller, method: &str, params: Value, limit: Duration, cancelled: &dyn Fn() -> bool) -> Result<Value, String> {
    let global = manifest.backend.as_ref().is_some_and(|b| b.scope == Scope::Global);
    let workspace = if global { String::new() } else { workspace_key(&caller.workspace) };
    let slot = lock(&SLOTS).entry((manifest.id.clone(), workspace.clone())).or_default().clone();
    let backend = acquire(db, &slot, dir, manifest, (!global).then_some(caller.workspace.as_str()), &workspace)?;
    let reply = backend.call(method, params, limit, cancelled);
    if reply == Err(CallError::Gone) {
        let message = format!("{}: {}{}", manifest.id, CallError::Gone, last_words(&slot.log));
        let mut running = lock(&slot.running);
        // Solo si sigue siendo el mismo: varias llamadas a la vez ven la misma caída.
        if running.backend.as_ref().is_some_and(|b| Arc::ptr_eq(b, &backend)) {
            running.backend = None;
            crashed(&mut running);
        }
        return Err(message);
    }
    reply.map_err(|e| e.to_string())
}

fn crashed(running: &mut Running) {
    running.crashes.push_back(Instant::now());
    while running.crashes.front().is_some_and(|at| at.elapsed() > CRASH_WINDOW) {
        running.crashes.pop_front();
    }
    running.failed = running.crashes.len() >= CRASHES;
}

/// El backend corriendo; lo lanza si hace falta. Con el candado puesto durante el
/// arranque: dos agentes que llaman a la vez no lanzan dos procesos.
fn acquire(db: &DbConnection, slot: &Slot, dir: &Path, manifest: &Manifest, cwd: Option<&str>, workspace: &str) -> Result<Arc<Backend>, String> {
    let spec = manifest.backend.as_ref().ok_or_else(|| format!("{} no tiene backend", manifest.id))?;
    let program = spec.command.resolve(dir).map_err(|e| format!("{}: {e}", manifest.id))?;
    let args = expand(&spec.args, dir);
    let stamp = stamp(dir, &program, &args);

    let mut running = lock(&slot.running);
    let changed = running.stamp != stamp;
    if let Some(backend) = &running.backend {
        // Cambió el programa (alguien la está escribiendo): se relanza, salvo que esté
        // atendiendo a otro, que se quedaría sin respuesta.
        if backend.is_alive() && (!changed || backend.idle().is_none()) {
            backend.touch();
            return Ok(backend.clone());
        }
        if backend.is_alive() {
            log_line(&slot.log, "[controlcode] cambió: se relanza");
            backend.stop(STOP_GRACE);
        }
        running.backend = None;
    }
    if changed {
        running.crashes.clear();
        running.failed = false;
    }
    if running.failed {
        return Err(format!(
            "{} se cayó {CRASHES} veces seguidas y no se vuelve a lanzar sola. Mirá `ccode ext logs {0}` y, cuando esté, `ccode ext restart {0}`",
            manifest.id
        ));
    }

    running.stamp = stamp;
    // Lo que dijo el proceso anterior ya no vale.
    super::api::clear_badges(&manifest.id, Some(workspace));
    let launch = Launch {
        program,
        args,
        dir: dir.to_path_buf(),
        init: json!({
            "apiVersion": format!("{}.{}", API_VERSION.0, API_VERSION.1),
            "extensionId": manifest.id,
            "workspace": cwd.map(|cwd| json!({ "cwd": cwd })),
            "platform": platform(),
        }),
        env: super::manifest::process_env(&manifest.id),
    };
    match Backend::start(launch, host_api(db, manifest, cwd, workspace), slot.log.clone()) {
        Ok(backend) => {
            running.backend = Some(backend.clone());
            reap_idle();
            Ok(backend)
        }
        Err(e) => {
            crashed(&mut running);
            Err(format!("{}: {e}", manifest.id))
        }
    }
}

fn stamp(dir: &Path, program: &Path, args: &[String]) -> Stamp {
    let own = args.iter().map(|a| dir.join(a)).filter(|p| p.is_file());
    [dir.join(FILE), program.to_path_buf()]
        .into_iter()
        .chain(own)
        .map(|p| {
            let at = std::fs::metadata(&p).and_then(|m| m.modified()).ok();
            (p, at)
        })
        .collect()
}

/// Lo que esta extensión le puede pedir a la app.
fn host_api(db: &DbConnection, manifest: &Manifest, cwd: Option<&str>, workspace: &str) -> HostApi {
    let ctx = Ctx {
        db: db.clone(),
        id: manifest.id.clone(),
        permissions: manifest.permissions.clone(),
        cwd: cwd.map(str::to_string),
        workspace: workspace.to_string(),
    };
    Arc::new(move |method, params| ctx.backend_request(method, params))
}

/// Lo que pide su interfaz (`controlcode.host.*`), en el workspace de la ventana.
pub fn ui_host(db: &DbConnection, id: &str, cwd: &str, method: &str, params: &Value) -> Result<Value, String> {
    let (_, manifest) = active(db, id, cwd)?;
    let ctx = Ctx {
        db: db.clone(),
        id: manifest.id.clone(),
        permissions: manifest.permissions,
        cwd: Some(cwd.to_string()),
        workspace: workspace_key(cwd),
    };
    ctx.ui_request(method, params)
}

/// `controlcode.call()` de una vista: a su backend, como `ui/call`.
pub fn ui_call(db: &DbConnection, id: &str, cwd: &str, view: &str, method: &str, params: Value) -> Result<Value, String> {
    let (dir, manifest) = active(db, id, cwd)?;
    let caller = Caller { workspace: cwd.into(), cwd: cwd.into(), ..Default::default() };
    let params = json!({ "view": view, "method": method, "params": params });
    call(db, &dir, &manifest, &caller, "ui/call", params, Duration::from_secs(120), &|| false)
}

/// Se abrió (`open`) o se cerró una vista: con alguna abierta no se apaga por inactivo.
pub fn view_opened(id: &str, cwd: &str, global: bool, open: bool) {
    let workspace = if global { String::new() } else { workspace_key(cwd) };
    let slot = lock(&SLOTS).entry((id.to_string(), workspace)).or_default().clone();
    if open {
        slot.views.fetch_add(1, Ordering::SeqCst);
    } else {
        let _ = slot.views.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1));
    }
}

/// Apaga los que nadie usa. Los globales quedan: se declararon así para estar siempre.
fn reap_idle() {
    static STARTED: Once = Once::new();
    STARTED.call_once(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(60));
            let slots: Vec<((String, String), Arc<Slot>)> = lock(&SLOTS)
                .iter()
                .filter(|((_, ws), s)| !ws.is_empty() && s.views.load(Ordering::SeqCst) == 0)
                .map(|(key, s)| (key.clone(), s.clone()))
                .collect();
            for ((id, workspace), slot) in slots {
                // Ocupado arrancando: no está inactivo.
                let Ok(mut running) = slot.running.try_lock() else { continue };
                if running.backend.as_ref().is_some_and(|b| b.idle().is_some_and(|t| t >= IDLE_STOP))
                    && let Some(backend) = running.backend.take()
                {
                    backend.stop(STOP_GRACE);
                    super::api::clear_badges(&id, Some(&workspace));
                }
            }
        });
    });
}

/// Para sus procesos y olvida sus caídas. La próxima llamada la lanza de nuevo.
pub fn stop(id: &str) {
    super::api::clear_badges(id, None);
    // Sus servidores de lenguaje también: se relanzan con lo nuevo al próximo cambio.
    crate::lsp::stop_extension(id);
    for (_, slot) in slots_of(id) {
        let mut running = lock(&slot.running);
        if let Some(backend) = running.backend.take() {
            backend.stop(STOP_GRACE);
        }
        running.crashes.clear();
        running.failed = false;
    }
}

/// Al cerrar la app. Todos a la vez: el tiempo es uno solo.
pub fn stop_all() {
    let slots: Vec<Arc<Slot>> = lock(&SLOTS).drain().map(|(_, s)| s).collect();
    let stopping: Vec<_> = slots
        .into_iter()
        .filter_map(|slot| slot.running.try_lock().ok().and_then(|mut r| r.backend.take()))
        .map(|backend| std::thread::spawn(move || backend.stop(EXIT_GRACE)))
        .collect();
    for thread in stopping {
        let _ = thread.join();
    }
}

/// `running`, `failed` o `stopped`.
pub fn state(id: &str) -> &'static str {
    let mut state = "stopped";
    for (_, slot) in slots_of(id) {
        // Arrancando: ya cuenta como corriendo.
        let Ok(running) = slot.running.try_lock() else { return "running" };
        if running.backend.as_ref().is_some_and(|b| b.is_alive()) {
            return "running";
        }
        if running.failed {
            state = "failed";
        }
    }
    state
}

/// Las últimas `lines` de cada uno de sus procesos.
pub fn logs(id: &str, lines: usize) -> Vec<Value> {
    slots_of(id)
        .into_iter()
        .map(|(workspace, slot)| {
            let log = lock(&slot.log);
            let tail: Vec<&String> = log.iter().skip(log.len().saturating_sub(lines)).collect();
            json!({ "workspace": workspace, "lines": tail })
        })
        .collect()
}
