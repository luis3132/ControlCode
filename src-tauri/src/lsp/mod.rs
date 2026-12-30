//! Lenguajes: la app como cliente LSP de los servidores que declaran las extensiones.
//!
//! Una extensión con `contributes.languages` dice qué archivos atiende y cómo lanzar su
//! servidor (ver `extensions::manifest::Language`). La app hace el resto:
//!
//! - **Un servidor por proyecto.** La clave es (extensión, lenguaje, carpeta raíz), y la raíz
//!   sale de sus `rootMarkers`: dos proyectos de TypeScript en el mismo workspace son dos
//!   servidores; un workspace de Cargo con diez crates, uno solo (`root: outermost`).
//! - **Los documentos abiertos** son los del editor (con lo que no se guardó) y los que pidió
//!   un agente para ver sus errores (leídos de disco). Si el servidor se cae, al relanzarlo se
//!   le vuelven a abrir todos, con su texto de ese momento.
//! - **Los diagnósticos** se guardan por archivo y por servidor, y salen como evento
//!   (`lsp-diagnostics`) para el editor y el panel de Problemas, y como texto para la tool
//!   `lsp_diagnostics` de los agentes: la persona y el agente ven lo mismo.
//! - **Se apagan solos**: sin documentos abiertos por 10 minutos, y con la app.

pub mod agent;
pub mod convert;
mod server;
pub mod ui;
mod watch;
mod wire;

#[cfg(test)]
mod test;

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, Once};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde_json::{json, Value};

use crate::extensions::manifest::{self, Language, RootStrategy};
use crate::extensions::registry;
use server::{Event, Server, Spec, State};

pub const DIAGNOSTICS_EVENT: &str = "lsp-diagnostics";
pub const STATUS_EVENT: &str = "lsp-status";

/// Tres caídas en un minuto: no se relanza solo.
const CRASHES: usize = 3;
const CRASH_WINDOW: Duration = Duration::from_secs(60);
const STOP_GRACE: Duration = Duration::from_secs(2);
/// Un archivo que abrió un agente y nadie más mira, se cierra a los 5 minutos.
const AGENT_DOC_IDLE: Duration = Duration::from_secs(5 * 60);
const SERVER_IDLE: Duration = Duration::from_secs(10 * 60);

/// (extensión, lenguaje, raíz).
pub type Key = (String, String, PathBuf);

struct Entry {
    key: Key,
    name: String,
    dir: PathBuf,
    language: Language,
    server: Mutex<Option<Arc<Server>>>,
    crashes: Mutex<VecDeque<Instant>>,
    /// Por qué no se relanza (o el último error al lanzarlo).
    failure: Mutex<Option<String>>,
    last_used: Mutex<Instant>,
}

struct Doc {
    key: Key,
    uri: String,
    language_id: String,
    version: i64,
    text: String,
    /// Editores que lo tienen abierto (con la pantalla dividida, más de uno).
    editors: usize,
    /// Lo pidió un agente; cuándo fue la última vez.
    agent: Option<Instant>,
}

static SERVERS: LazyLock<Mutex<HashMap<Key, Arc<Entry>>>> = LazyLock::new(Default::default);
static DOCS: LazyLock<Mutex<HashMap<PathBuf, Doc>>> = LazyLock::new(Default::default);
/// Lo que dijo cada servidor de un archivo.
type ByServer = BTreeMap<Key, Vec<Value>>;
/// Por archivo y por servidor: dos servidores pueden opinar del mismo archivo.
static DIAGS: LazyLock<Mutex<HashMap<PathBuf, ByServer>>> = LazyLock::new(Default::default);
/// Cuándo llegaron los últimos diagnósticos de cada archivo: la tool de los agentes espera
/// a que lleguen los de después de su cambio.
static PUBLISHED: LazyLock<Mutex<HashMap<PathBuf, Instant>>> = LazyLock::new(Default::default);
/// La ruta real (sin enlaces) de un documento abierto → la que usa el editor. Los servidores
/// contestan con la real, y el editor tiene que reconocer su archivo.
static ALIASES: LazyLock<Mutex<HashMap<PathBuf, PathBuf>>> = LazyLock::new(Default::default);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn emit(event: &str, payload: Value) {
    crate::extensions::api::emit(event, payload);
}

// ── A qué servidor va cada archivo ────────────────────────────────

pub struct Target {
    pub key: Key,
    pub name: String,
    pub language_id: String,
    dir: PathBuf,
    language: Language,
}

/// El lenguaje de una extensión activa en `workspace` que atiende este archivo. Si dos lo
/// atienden, gana la extensión más específica (`.d.ts` antes que `.ts`), y a igualdad, la
/// primera registrada.
///
/// Con el workspace donde se activan las extensiones aparte de la carpeta
/// del proyecto: en una tarea de la flota, el worktree no es el workspace.
pub fn resolve_in(conn: &Connection, workspace: &str, cwd: &str, path: &Path) -> Result<Option<Target>, String> {
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mut best: Option<(usize, Target)> = None;
    for entry in registry::all(conn)? {
        let Ok(m) = &entry.manifest else { continue };
        if m.contributes.languages.is_empty() || !registry::is_enabled(conn, &entry.id, workspace)? {
            continue;
        }
        for language in &m.contributes.languages {
            for document in &language.documents {
                for ext in &document.extensions {
                    if !name.ends_with(&ext.to_lowercase()) || best.as_ref().is_some_and(|(len, _)| *len >= ext.len()) {
                        continue;
                    }
                    let root = find_root(Path::new(cwd), path, &language.root_markers, language.root);
                    best = Some((
                        ext.len(),
                        Target {
                            key: (entry.id.clone(), language.id.clone(), root),
                            name: language.name.clone(),
                            language_id: document.language_id.clone(),
                            dir: entry.dir.clone(),
                            language: language.clone(),
                        },
                    ));
                }
            }
        }
    }
    Ok(best.map(|(_, t)| t))
}

/// La carpeta raíz del proyecto de un archivo: la que tiene un marcador, sin subir por
/// encima del workspace. Sin marcador, el workspace (o la carpeta del archivo si está afuera).
pub fn find_root(cwd: &Path, file: &Path, markers: &[String], strategy: RootStrategy) -> PathBuf {
    let start = if file.is_dir() { file } else { file.parent().unwrap_or(file) };
    let inside = start.starts_with(cwd);
    let home = dirs::home_dir();
    let mut found = Vec::new();
    for dir in start.ancestors() {
        // Afuera del workspace se busca igual, pero sin pasar del home: un `package.json`
        // en `/` no es un proyecto.
        if !inside && home.as_deref() == Some(dir) {
            break;
        }
        if markers.iter().any(|m| dir.join(m).exists()) {
            found.push(dir.to_path_buf());
        }
        if inside && dir == cwd {
            break;
        }
    }
    let chosen = match strategy {
        RootStrategy::Nearest => found.first(),
        RootStrategy::Outermost => found.last(),
    };
    chosen.cloned().unwrap_or_else(|| if inside { cwd.to_path_buf() } else { start.to_path_buf() })
}

fn entry_for(target: &Target) -> Arc<Entry> {
    lock(&SERVERS)
        .entry(target.key.clone())
        .or_insert_with(|| {
            Arc::new(Entry {
                key: target.key.clone(),
                name: target.name.clone(),
                dir: target.dir.clone(),
                language: target.language.clone(),
                server: Mutex::new(None),
                crashes: Mutex::new(VecDeque::new()),
                failure: Mutex::new(None),
                last_used: Mutex::new(Instant::now()),
            })
        })
        .clone()
}

/// El servidor corriendo; lo lanza si hace falta. `true` si recién se lanzó (y ya se le
/// abrieron los documentos que le tocan).
fn ensure(entry: &Arc<Entry>) -> Result<(Arc<Server>, bool), String> {
    *lock(&entry.last_used) = Instant::now();
    let mut slot = lock(&entry.server);
    if let Some(server) = slot.as_ref() {
        if server.is_alive() {
            return Ok((server.clone(), false));
        }
        // Recién caído: su aviso puede no haber llegado todavía, y la caída tiene que contar
        // antes de decidir si se lo relanza.
        if server.take_crash() {
            lock(&entry.crashes).push_back(Instant::now());
        }
    }
    {
        let mut crashes = lock(&entry.crashes);
        while crashes.front().is_some_and(|at| at.elapsed() > CRASH_WINDOW) {
            crashes.pop_front();
        }
        if crashes.len() >= CRASHES {
            let why = lock(&entry.failure).clone().unwrap_or_default();
            return Err(format!(
                "{} se cayó {CRASHES} veces seguidas y no se vuelve a lanzar solo. Reiniciá la extensión ({}) cuando esté arreglado. {why}",
                entry.name, entry.key.0
            ));
        }
    }
    let spec = match spec_for(entry) {
        Ok(spec) => spec,
        Err(e) => {
            *lock(&entry.failure) = Some(e.clone());
            // `info` mira el servidor: sin soltarlo antes, se esperaría a sí mismo.
            drop(slot);
            emit(STATUS_EVENT, info(entry));
            return Err(e);
        }
    };
    let key = entry.key.clone();
    let server = Server::start(spec, Arc::new(move |event| on_event(&key, event))).inspect_err(|e| {
        lock(&entry.crashes).push_back(Instant::now());
        *lock(&entry.failure) = Some(e.clone());
    })?;
    *lock(&entry.failure) = None;
    for doc in lock(&DOCS).values().filter(|d| d.key == entry.key) {
        server.notify("textDocument/didOpen", did_open(doc));
    }
    *slot = Some(server.clone());
    drop(slot);
    emit(STATUS_EVENT, info(entry));
    reap_idle();
    Ok((server, true))
}

/// Cómo lanzarlo, leído de su manifest de ahora: quien escribe la extensión la reinicia y
/// espera ver lo que acaba de cambiar.
fn spec_for(entry: &Entry) -> Result<Spec, String> {
    let language = manifest::Manifest::load(&entry.dir)
        .ok()
        .and_then(|m| m.contributes.languages.into_iter().find(|l| l.id == entry.key.1))
        .unwrap_or_else(|| entry.language.clone());
    let program = language.server.command.resolve(&entry.dir).map_err(|e| format!("{}: {e}", entry.name))?;
    Ok(Spec {
        name: entry.name.clone(),
        program,
        args: manifest::expand(&language.server.args, &entry.dir),
        root: entry.key.2.clone(),
        env: manifest::process_env(&entry.key.0),
        init_options: language.initialization_options,
        settings: language.settings,
    })
}

fn did_open(doc: &Doc) -> Value {
    json!({ "textDocument": { "uri": doc.uri, "languageId": doc.language_id, "version": doc.version, "text": doc.text } })
}

fn on_event(key: &Key, event: Event) {
    match event {
        Event::Diagnostics(params) => {
            let Some(path) = params.get("uri").and_then(Value::as_str).and_then(convert::uri_to_path) else { return };
            let path = lock(&ALIASES).get(&path).cloned().unwrap_or(path);
            let list: Vec<Value> = params.get("diagnostics").and_then(Value::as_array).map(|d| d.iter().map(convert::diagnostic).collect()).unwrap_or_default();
            set_diagnostics(&path, key, list);
        }
        Event::Status => {
            if let Some(entry) = lock(&SERVERS).get(key).cloned() {
                emit(STATUS_EVENT, info(&entry));
            }
        }
        Event::Exited(asked) => {
            let paths: Vec<PathBuf> = lock(&DIAGS).iter().filter(|(_, by)| by.contains_key(key)).map(|(p, _)| p.clone()).collect();
            for path in paths {
                set_diagnostics(&path, key, Vec::new());
            }
            if let Some(entry) = lock(&SERVERS).get(key).cloned() {
                let current = lock(&entry.server).clone();
                if !asked && let Some(server) = current {
                    // Si ya se relanzó, el de ahora está vivo y no hay nada que contar.
                    if server.take_crash() {
                        lock(&entry.crashes).push_back(Instant::now());
                    }
                    if !server.is_alive() {
                        *lock(&entry.failure) = server.status().1;
                    }
                }
                emit(STATUS_EVENT, info(&entry));
            }
        }
    }
}

fn set_diagnostics(path: &Path, key: &Key, list: Vec<Value>) {
    let merged = {
        let mut diags = lock(&DIAGS);
        let by = diags.entry(path.to_path_buf()).or_default();
        if list.is_empty() {
            by.remove(key);
        } else {
            by.insert(key.clone(), list);
        }
        let merged: Vec<Value> = by.values().flatten().cloned().collect();
        if by.is_empty() {
            diags.remove(path);
        }
        merged
    };
    lock(&PUBLISHED).insert(path.to_path_buf(), Instant::now());
    emit(DIAGNOSTICS_EVENT, json!({ "path": path.to_string_lossy(), "diagnostics": merged }));
}

/// Cómo está un servidor, para el panel y el editor.
fn info(entry: &Entry) -> Value {
    let (state, message) = match lock(&entry.server).as_ref() {
        Some(server) => server.status(),
        None => (State::Stopped, None),
    };
    let failure = lock(&entry.failure).clone();
    let (state, message) = match (state, failure) {
        // No se pudo lanzar (o no se relanza más): eso es lo que hay que ver.
        (State::Stopped, Some(why)) => (State::Failed, Some(why)),
        (state, failure) => (state, message.or(failure.filter(|_| state == State::Failed))),
    };
    json!({
        "extensionId": entry.key.0,
        "language": entry.key.1,
        "name": entry.name,
        "root": entry.key.2.to_string_lossy(),
        "state": state,
        "message": message,
    })
}

// ── Documentos ─────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq)]
pub enum Owner {
    Editor,
    Agent,
}

/// Abre un archivo en su servidor. `None`: ninguna extensión activa lo atiende.
///
/// Un agente que pide un archivo que ya está en el editor no pisa su texto: lo que manda es
/// lo que la persona ve, con lo que no guardó.
pub fn open(conn: &Connection, cwd: &str, path: &Path, text: Option<String>, owner: Owner) -> Result<Option<Target>, String> {
    open_in(conn, cwd, cwd, path, text, owner)
}

pub fn open_in(conn: &Connection, workspace: &str, cwd: &str, path: &Path, text: Option<String>, owner: Owner) -> Result<Option<Target>, String> {
    let Some(target) = resolve_in(conn, workspace, cwd, path)? else { return Ok(None) };
    if let Ok(real) = std::fs::canonicalize(path)
        && real != path
    {
        lock(&ALIASES).insert(real, path.to_path_buf());
    }
    let entry = entry_for(&target);
    let mut fresh = None;
    let mut changed = None;
    {
        let mut docs = lock(&DOCS);
        match docs.get_mut(path) {
            Some(doc) => {
                match owner {
                    Owner::Editor => {
                        doc.editors += 1;
                        if let Some(text) = text.filter(|t| *t != doc.text) {
                            doc.text = text;
                            doc.version += 1;
                            changed = Some((doc.uri.clone(), doc.version, doc.text.clone()));
                        }
                    }
                    Owner::Agent => {
                        doc.agent = Some(Instant::now());
                        // Solo de agentes: lo que manda es el disco.
                        if doc.editors == 0
                            && let Some(text) = text.filter(|t| *t != doc.text)
                        {
                            doc.text = text;
                            doc.version += 1;
                            changed = Some((doc.uri.clone(), doc.version, doc.text.clone()));
                        }
                    }
                }
                if doc.key != target.key {
                    // Se reinició o cambió la extensión que lo atiende: se reabre donde va.
                    doc.key = target.key.clone();
                    doc.language_id = target.language_id.clone();
                    fresh = Some(did_open(doc));
                    changed = None;
                }
            }
            None => {
                let doc = Doc {
                    key: target.key.clone(),
                    uri: convert::path_to_uri(path),
                    language_id: target.language_id.clone(),
                    version: 1,
                    text: text.unwrap_or_default(),
                    editors: usize::from(owner == Owner::Editor),
                    agent: (owner == Owner::Agent).then(Instant::now),
                };
                fresh = Some(did_open(&doc));
                docs.insert(path.to_path_buf(), doc);
            }
        }
    }
    let (server, started) = ensure(&entry)?;
    if !started {
        if let Some(params) = fresh {
            server.notify("textDocument/didOpen", params);
        }
        if let Some((uri, version, text)) = changed {
            server.notify("textDocument/didChange", json!({ "textDocument": { "uri": uri, "version": version }, "contentChanges": [{ "text": text }] }));
        }
    }
    Ok(Some(target))
}

/// El servidor de un documento abierto. Si la extensión se reinició, lo vuelve a buscar
/// con el workspace con el que se abrió.
fn server_of(path: &Path) -> Result<Option<(Arc<Server>, String)>, String> {
    let (key, uri) = match lock(&DOCS).get(path) {
        Some(doc) => (doc.key.clone(), doc.uri.clone()),
        None => return Ok(None),
    };
    let entry = lock(&SERVERS).get(&key).cloned();
    let entry = match entry {
        Some(entry) => entry,
        None => return Ok(None),
    };
    let (server, _) = ensure(&entry)?;
    Ok(Some((server, uri)))
}

/// El texto nuevo de un documento del editor.
pub fn change(path: &Path, text: String) -> Result<(), String> {
    let update = {
        let mut docs = lock(&DOCS);
        let Some(doc) = docs.get_mut(path) else { return Ok(()) };
        if doc.text == text {
            return Ok(());
        }
        doc.text = text;
        doc.version += 1;
        (doc.uri.clone(), doc.version, doc.text.clone())
    };
    if let Some((server, _)) = server_of(path)? {
        server.notify("textDocument/didChange", json!({ "textDocument": { "uri": update.0, "version": update.1 }, "contentChanges": [{ "text": update.2 }] }));
    }
    Ok(())
}

/// Se guardó: muchos servidores corren su chequeo completo recién acá (`cargo check`).
pub fn save(path: &Path, text: Option<String>) -> Result<(), String> {
    if let Some(text) = text.clone() {
        change(path, text)?;
    }
    let Some((server, uri)) = server_of(path)? else { return Ok(()) };
    let include = server
        .capabilities()
        .pointer("/textDocumentSync/save/includeText")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut params = json!({ "textDocument": { "uri": uri } });
    if include {
        params["text"] = json!(lock(&DOCS).get(path).map(|d| d.text.clone()).unwrap_or_default());
    }
    server.notify("textDocument/didSave", params);
    Ok(())
}

/// Un editor lo cerró. Si nadie más lo tiene, se cierra en el servidor.
pub fn close(path: &Path) {
    let closed = {
        let mut docs = lock(&DOCS);
        let Some(doc) = docs.get_mut(path) else { return };
        doc.editors = doc.editors.saturating_sub(1);
        if doc.editors > 0 || doc.agent.is_some() {
            return;
        }
        docs.remove(path).map(|d| (d.key, d.uri))
    };
    if let Some((key, uri)) = closed {
        close_in(&key, &uri);
    }
}

fn close_in(key: &Key, uri: &str) {
    let server = lock(&SERVERS).get(key).and_then(|e| lock(&e.server).clone());
    if let Some(server) = server.filter(|s| s.is_alive()) {
        server.notify("textDocument/didClose", json!({ "textDocument": { "uri": uri } }));
    }
}

// ── Preguntas ─────────────────────────────────────────────────────

/// Un pedido sobre una posición de un documento abierto (`textDocument/hover`…). `wait`:
/// cuánto esperar a que el servidor termine de arrancar (el editor no espera; un agente sí).
pub fn ask(path: &Path, method: &str, mut params: Value, wait: Duration, limit: Duration) -> Result<Value, String> {
    let Some((server, uri)) = server_of(path)? else {
        return Err("ningún servidor de lenguaje tiene abierto este archivo".into());
    };
    if !wait.is_zero() && !server.wait_ready(wait) {
        let (_, message) = server.status();
        return Err(format!("{} todavía no está listo{}", server.name, message.map(|m| format!(": {m}")).unwrap_or_default()));
    }
    params["textDocument"] = json!({ "uri": uri });
    server.request(method, params, limit)
}

/// Un pedido a todos los servidores corriendo en un workspace (`workspace/symbol`).
pub fn ask_all(cwd: &str, method: &str, params: Value, wait: Duration, limit: Duration) -> Vec<(String, Result<Value, String>)> {
    let servers: Vec<Arc<Server>> = entries_under(cwd).iter().filter_map(|e| lock(&e.server).clone()).filter(|s| s.is_alive()).collect();
    servers
        .into_iter()
        .map(|server| {
            let reply = if server.wait_ready(wait) { server.request(method, params.clone(), limit) } else { Err(format!("{} todavía no está listo", server.name)) };
            (server.name.clone(), reply)
        })
        .collect()
}

fn under(path: &Path, cwd: &Path) -> bool {
    path.starts_with(cwd) || std::fs::canonicalize(cwd).is_ok_and(|real| path.starts_with(real))
}

fn entries_under(cwd: &str) -> Vec<Arc<Entry>> {
    let cwd = Path::new(cwd);
    lock(&SERVERS).values().filter(|e| under(&e.key.2, cwd) || cwd.starts_with(&e.key.2)).cloned().collect()
}

/// Los diagnósticos de los archivos de un workspace.
pub fn diagnostics_under(cwd: &str) -> Vec<(PathBuf, Vec<Value>)> {
    let cwd = Path::new(cwd);
    let mut out: Vec<(PathBuf, Vec<Value>)> = lock(&DIAGS)
        .iter()
        .filter(|(path, _)| under(path, cwd))
        .map(|(path, by)| (path.clone(), by.values().flatten().cloned().collect()))
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

pub fn diagnostics_of(path: &Path) -> Vec<Value> {
    lock(&DIAGS).get(path).map(|by| by.values().flatten().cloned().collect()).unwrap_or_default()
}

pub fn servers_under(cwd: &str) -> Vec<Value> {
    let mut out: Vec<Value> = entries_under(cwd).iter().map(|e| info(e)).collect();
    out.sort_by_key(|v| v.to_string());
    out
}

/// Cuándo llegaron los últimos diagnósticos de un archivo.
fn published(path: &Path) -> Option<Instant> {
    lock(&PUBLISHED).get(path).copied()
}

/// Los últimos diagnósticos que llegaron de algún archivo del workspace.
fn latest_published_under(cwd: &str) -> Option<Instant> {
    let cwd = Path::new(cwd);
    lock(&PUBLISHED).iter().filter(|(p, _)| under(p, cwd)).map(|(_, t)| *t).max()
}

/// Algún servidor del workspace se cayó.
fn failed_under(cwd: &str) -> bool {
    servers_under(cwd).iter().any(|s| s.get("state").and_then(Value::as_str) == Some("failed"))
}

/// El servidor del documento abierto en `path` se cayó o no arranca.
fn server_failed_for(path: &Path) -> bool {
    let Some(key) = lock(&DOCS).get(path).map(|d| d.key.clone()) else { return false };
    let Some(entry) = lock(&SERVERS).get(&key).cloned() else { return false };
    info(&entry).get("state").and_then(Value::as_str) == Some("failed")
}

/// Algún servidor del workspace está trabajando (indexando, `cargo check`).
fn busy_under(cwd: &str) -> bool {
    entries_under(cwd).iter().any(|e| lock(&e.server).as_ref().is_some_and(|s| s.is_alive() && (!s.is_ready() || s.is_busy())))
}

/// Lanza los servidores de los lenguajes cuyo proyecto está en el workspace (un marcador en
/// la carpeta o en una de sus hijas), sin abrir ningún archivo: para que un agente pueda ver
/// los errores de todo el proyecto en los lenguajes que lo reportan así.
pub fn start_for_workspace(conn: &Connection, workspace: &str, cwd: &str) -> Result<Vec<String>, String> {
    let base = Path::new(cwd);
    let mut dirs = vec![base.to_path_buf()];
    if let Ok(read) = std::fs::read_dir(base) {
        dirs.extend(
            read.flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .filter(|e| !e.file_name().to_string_lossy().starts_with('.') && e.file_name() != "node_modules" && e.file_name() != "target")
                .map(|e| e.path()),
        );
    }
    let mut started = Vec::new();
    for entry in registry::all(conn)? {
        let Ok(m) = &entry.manifest else { continue };
        if m.contributes.languages.is_empty() || !registry::is_enabled(conn, &entry.id, workspace)? {
            continue;
        }
        for language in &m.contributes.languages {
            if language.root_markers.is_empty() {
                continue;
            }
            let mut roots: Vec<PathBuf> = dirs
                .iter()
                .filter(|d| language.root_markers.iter().any(|mk| d.join(mk).exists()))
                .map(|d| find_root(base, d, &language.root_markers, language.root))
                .collect();
            roots.sort();
            roots.dedup();
            for root in roots {
                let target = Target {
                    key: (entry.id.clone(), language.id.clone(), root),
                    name: language.name.clone(),
                    language_id: String::new(),
                    dir: entry.dir.clone(),
                    language: language.clone(),
                };
                let e = entry_for(&target);
                if ensure(&e).is_ok_and(|(_, fresh)| fresh) {
                    started.push(format!("{} ({})", e.name, e.key.2.display()));
                }
            }
        }
    }
    Ok(started)
}

// ── Apagar ─────────────────────────────────────────────────────────

fn stop_entries(entries: Vec<Arc<Entry>>) {
    let servers: Vec<Arc<Server>> = entries.iter().filter_map(|e| lock(&e.server).take()).collect();
    let handles: Vec<_> = servers.into_iter().map(|s| std::thread::spawn(move || s.stop(STOP_GRACE))).collect();
    for h in handles {
        let _ = h.join();
    }
}

/// Se reinició una extensión: sus servidores se apagan y olvidan sus caídas. Los documentos
/// quedan, y al próximo cambio se relanzan con lo nuevo.
pub fn stop_extension(id: &str) {
    let entries: Vec<Arc<Entry>> = lock(&SERVERS).values().filter(|e| e.key.0 == id).cloned().collect();
    for entry in &entries {
        lock(&entry.crashes).clear();
        *lock(&entry.failure) = None;
    }
    stop_entries(entries.clone());
    for entry in &entries {
        emit(STATUS_EVENT, info(entry));
    }
}

/// Se desactivó o quitó: además se olvidan sus servidores y sus documentos, y sus
/// diagnósticos se borran del editor y del panel.
pub fn forget_extension(id: &str) {
    stop_extension(id);
    lock(&SERVERS).retain(|k, _| k.0 != id);
    lock(&DOCS).retain(|_, d| d.key.0 != id);
    let stale: Vec<(PathBuf, Vec<Key>)> = lock(&DIAGS)
        .iter()
        .map(|(p, by)| (p.clone(), by.keys().filter(|k| k.0 == id).cloned().collect::<Vec<_>>()))
        .filter(|(_, keys)| !keys.is_empty())
        .collect();
    for (path, keys) in stale {
        for key in keys {
            set_diagnostics(&path, &key, Vec::new());
        }
    }
}

pub fn stop_all() {
    let entries: Vec<Arc<Entry>> = lock(&SERVERS).drain().map(|(_, e)| e).collect();
    stop_entries(entries);
}

fn reap_idle() {
    static STARTED: Once = Once::new();
    STARTED.call_once(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(30));
            reap_once(AGENT_DOC_IDLE, SERVER_IDLE);
        });
    });
}

fn reap_once(doc_idle: Duration, server_idle: Duration) {
    let closed: Vec<(Key, String)> = {
        let mut docs = lock(&DOCS);
        let stale: Vec<PathBuf> = docs
            .iter()
            .filter(|(_, d)| d.editors == 0 && d.agent.is_none_or(|at| at.elapsed() > doc_idle))
            .map(|(p, _)| p.clone())
            .collect();
        stale.iter().filter_map(|p| docs.remove(p)).map(|d| (d.key, d.uri)).collect()
    };
    for (key, uri) in &closed {
        close_in(key, uri);
    }
    let in_use: Vec<Key> = lock(&DOCS).values().map(|d| d.key.clone()).collect();
    let idle: Vec<Arc<Entry>> = lock(&SERVERS)
        .values()
        .filter(|e| !in_use.contains(&e.key) && lock(&e.last_used).elapsed() > server_idle && lock(&e.server).is_some())
        .cloned()
        .collect();
    stop_entries(idle);
}

/// Los logs de los servidores de una extensión, para `ccode ext logs`.
pub fn logs_of(id: &str) -> Vec<(String, Vec<String>)> {
    lock(&SERVERS)
        .values()
        .filter(|e| e.key.0 == id)
        .filter_map(|e| lock(&e.server).as_ref().map(|s| (format!("{} ({})", e.name, e.key.2.display()), s.logs())))
        .collect()
}

