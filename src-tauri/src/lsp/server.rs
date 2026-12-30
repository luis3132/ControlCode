//! Un servidor de lenguaje corriendo: el proceso, sus hilos y el ida y vuelta de JSON-RPC.
//!
//! Como el backend de una extensión, tiene un hilo que escribe desde una cola, uno que lee
//! y reparte, y uno que junta su stderr. Dos diferencias con aquel:
//!
//! - **El arranque no frena a nadie.** `initialize` puede tardar minutos (la primera vez, el
//!   lanzador de la extensión descarga el servidor). Lo que se mande mientras tanto queda en
//!   una compuerta y sale, en orden, apenas el servidor está listo: abrir un archivo y
//!   escribir no esperan a que rust-analyzer termine de indexar.
//! - **El servidor también pregunta** (`workspace/configuration`, `client/registerCapability`)
//!   y hay que contestarle siempre, aunque sea con nada: si no, algunos se quedan esperando.
//!
//! Nada de acá conoce a Tauri ni a la base: lo que pasa sale por [`Event`].

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::convert::path_to_uri;
use super::{watch, wire};
use crate::terminal::containment::ProcessGroup;

/// La primera vez el lanzador descarga el servidor: hay que darle tiempo.
const INIT_LIMIT: Duration = Duration::from_secs(15 * 60);
const TICK: Duration = Duration::from_millis(50);
const LOG_LINES: usize = 400;

pub struct Spec {
    /// Para los mensajes: "rust-analyzer", "TypeScript".
    pub name: String,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub root: PathBuf,
    pub env: Vec<(&'static str, String)>,
    pub init_options: Option<Value>,
    pub settings: Option<Value>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Starting,
    Indexing,
    Ready,
    Failed,
    Stopped,
}

/// Lo que el servidor cuenta. Quien lo lanzó decide qué hacer con cada cosa.
pub enum Event {
    /// `textDocument/publishDiagnostics`, tal cual.
    Diagnostics(Value),
    /// Cambió el estado o su mensaje.
    Status,
    /// Se cerró el proceso. `true`: porque se lo pidió la app.
    Exited(bool),
}

pub type Events = Arc<dyn Fn(Event) + Send + Sync>;

type Reply = Result<Value, String>;

pub struct Server {
    pub name: String,
    root: PathBuf,
    settings: Option<Value>,
    to_stdin: Mutex<Option<Sender<Vec<u8>>>>,
    /// Lo que se mandó antes de que terminara `initialize`. `None`: ya está abierta.
    gate: Mutex<Option<Vec<Vec<u8>>>>,
    pending: Mutex<HashMap<u64, Sender<Reply>>>,
    next_id: AtomicU64,
    child: Mutex<(Child, ProcessGroup)>,
    closed: AtomicBool,
    stopping: AtomicBool,
    /// Su caída ya se contó: la cuenta quien se entere primero (ver [`Server::take_crash`]).
    crash_counted: AtomicBool,
    capabilities: Mutex<Value>,
    status: Mutex<(State, Option<String>)>,
    /// Lo que está haciendo (`$/progress`), por token.
    progress: Mutex<BTreeMap<String, String>>,
    log: Mutex<VecDeque<String>>,
    events: Events,
    /// Lo que pidió vigilar (`workspace/didChangeWatchedFiles`), por id de registración.
    watched: Arc<Mutex<BTreeMap<String, Vec<watch::Glob>>>>,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
    me: Weak<Server>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Server {
    /// Lanza el proceso y empieza `initialize` sin esperarlo.
    pub fn start(spec: Spec, events: Events) -> Result<Arc<Self>, String> {
        let mut cmd = Command::new(&spec.program);
        cmd.args(&spec.args)
            .current_dir(&spec.root)
            .env_remove(crate::ipc::protocol::HANDSHAKE_ENV)
            .envs(spec.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        static NEXT_GROUP: AtomicUsize = AtomicUsize::new(0);
        // Lejos de las terminales y de los backends de extensiones (0x4000_0000).
        let mut group = ProcessGroup::new(0x5000_0000 + NEXT_GROUP.fetch_add(1, Ordering::Relaxed) as u32);
        let mut child = cmd.spawn().map_err(|e| format!("no se pudo lanzar {}: {e}", spec.program.display()))?;
        group.adopt(&child);
        let (Some(mut stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
            return Err("el proceso no tiene entrada y salida".into());
        };

        let (to_stdin, outgoing) = mpsc::channel::<Vec<u8>>();
        let server = Arc::new_cyclic(|me| Server {
            me: me.clone(),
            watched: Arc::new(Mutex::new(BTreeMap::new())),
            watcher: Mutex::new(None),
            name: spec.name.clone(),
            root: spec.root.clone(),
            settings: spec.settings.clone(),
            to_stdin: Mutex::new(Some(to_stdin)),
            gate: Mutex::new(Some(Vec::new())),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            child: Mutex::new((child, group)),
            closed: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
            crash_counted: AtomicBool::new(false),
            capabilities: Mutex::new(Value::Null),
            status: Mutex::new((State::Starting, None)),
            progress: Mutex::new(BTreeMap::new()),
            log: Mutex::new(VecDeque::new()),
            events,
        });

        std::thread::spawn(move || {
            for body in outgoing {
                if wire::write_message(&mut stdin, &body).is_err() {
                    break;
                }
            }
        });

        let reader = server.clone();
        std::thread::spawn(move || {
            let mut input = BufReader::new(stdout);
            loop {
                match wire::read_message(&mut input) {
                    Ok(Some(body)) => match serde_json::from_slice::<Value>(&body) {
                        Ok(message) => reader.dispatch(message),
                        Err(e) => reader.log_line(&format!("[controlcode] mensaje que no es JSON: {e}")),
                    },
                    Ok(None) => break,
                    Err(e) => {
                        reader.log_line(&format!("[controlcode] no se pudo leer al servidor: {e}"));
                        break;
                    }
                }
            }
            reader.closed.store(true, Ordering::SeqCst);
            reader.fail_pending();
            let asked = reader.stopping.load(Ordering::SeqCst);
            if !asked {
                let last = reader.last_words();
                reader.set_status(State::Failed, Some(if last.is_empty() { "el servidor se cerró".into() } else { last }));
            } else {
                reader.set_status(State::Stopped, None);
            }
            (reader.events)(Event::Exited(asked));
        });

        let errors = server.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                errors.log_line(&line);
                // Mientras arranca, lo último que dijo el lanzador es lo que se muestra
                // ("descargando rust-analyzer…").
                let text = line.trim();
                if !text.is_empty() && lock(&errors.status).0 == State::Starting {
                    errors.set_status(State::Starting, Some(text.chars().take(160).collect()));
                }
            }
        });

        let init = server.clone();
        let params = json!({
            "processId": std::process::id(),
            "clientInfo": { "name": "Control Code", "version": env!("CARGO_PKG_VERSION") },
            "rootUri": path_to_uri(&spec.root),
            "rootPath": spec.root.to_string_lossy(),
            "workspaceFolders": [{ "uri": path_to_uri(&spec.root), "name": folder_name(&spec.root) }],
            "capabilities": client_capabilities(),
            "initializationOptions": spec.init_options.clone().unwrap_or(Value::Null),
            "locale": "en",
        });
        std::thread::spawn(move || {
            match init.request_now("initialize", params, INIT_LIMIT) {
                Ok(result) => {
                    *lock(&init.capabilities) = result.get("capabilities").cloned().unwrap_or(Value::Null);
                    init.send_now(&json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }));
                    // Lo que alguien configuró antes de que el servidor preguntara.
                    if let Some(settings) = &init.settings {
                        init.send_now(&json!({ "jsonrpc": "2.0", "method": "workspace/didChangeConfiguration", "params": { "settings": settings } }));
                    }
                    let queued = lock(&init.gate).take().unwrap_or_default();
                    if let Some(tx) = lock(&init.to_stdin).as_ref() {
                        for body in queued {
                            let _ = tx.send(body);
                        }
                    }
                    let busy = !lock(&init.progress).is_empty();
                    init.set_status(if busy { State::Indexing } else { State::Ready }, init.progress_text());
                }
                Err(e) => {
                    if !init.stopping.load(Ordering::SeqCst) {
                        let last = init.last_words();
                        let message = if last.is_empty() { e } else { format!("{e}: {last}") };
                        init.set_status(State::Failed, Some(message));
                        init.kill();
                    }
                }
            }
        });
        Ok(server)
    }

    pub fn status(&self) -> (State, Option<String>) {
        lock(&self.status).clone()
    }

    pub fn capabilities(&self) -> Value {
        lock(&self.capabilities).clone()
    }

    pub fn is_alive(&self) -> bool {
        !self.closed.load(Ordering::SeqCst)
    }

    /// `true` una sola vez, si se cerró sin que la app se lo pidiera. Se entera primero el
    /// aviso de su hilo o quien lo encuentra muerto al ir a usarlo, según cuál llegue antes:
    /// así la caída cuenta enseguida, y una sola vez.
    pub fn take_crash(&self) -> bool {
        self.closed.load(Ordering::SeqCst) && !self.stopping.load(Ordering::SeqCst) && !self.crash_counted.swap(true, Ordering::SeqCst)
    }

    pub fn is_ready(&self) -> bool {
        self.is_alive() && lock(&self.gate).is_none()
    }

    /// Está haciendo algo que avisó (`$/progress`): indexar, `cargo check`, compilar.
    pub fn is_busy(&self) -> bool {
        !lock(&self.progress).is_empty()
    }

    /// Espera a que termine `initialize`. `false`: se cayó o no llegó a tiempo.
    pub fn wait_ready(&self, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if self.is_ready() {
                return true;
            }
            if !self.is_alive() || self.status().0 == State::Failed {
                return false;
            }
            std::thread::sleep(TICK);
        }
        self.is_ready()
    }

    pub fn notify(&self, method: &str, params: Value) {
        self.send(&json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    /// Un pedido, cuando ya está listo. Antes no se espera: quien pregunta mientras indexa
    /// (el autocompletado) prefiere nada a quedarse colgado.
    pub fn request(&self, method: &str, params: Value, limit: Duration) -> Reply {
        if !self.is_ready() {
            return Err(format!("{} todavía está arrancando", self.name));
        }
        self.request_now(method, params, limit)
    }

    fn request_now(&self, method: &str, params: Value, limit: Duration) -> Reply {
        if !self.is_alive() {
            return Err(format!("{} no está corriendo", self.name));
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        lock(&self.pending).insert(id, tx);
        self.send_now(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        let reply = rx.recv_timeout(limit);
        lock(&self.pending).remove(&id);
        match reply {
            Ok(reply) => reply,
            Err(RecvTimeoutError::Timeout) => {
                self.send_now(&json!({ "jsonrpc": "2.0", "method": "$/cancelRequest", "params": { "id": id } }));
                Err(format!("{} no contestó {method} en {} s", self.name, limit.as_secs()))
            }
            Err(RecvTimeoutError::Disconnected) => Err(format!("{} se cerró", self.name)),
        }
    }

    /// Por la compuerta: antes de `initialize`, a la cola.
    fn send(&self, message: &Value) {
        let body = message.to_string().into_bytes();
        let mut gate = lock(&self.gate);
        if let Some(queued) = gate.as_mut() {
            queued.push(body);
            return;
        }
        drop(gate);
        if let Some(tx) = lock(&self.to_stdin).as_ref() {
            let _ = tx.send(body);
        }
    }

    fn send_now(&self, message: &Value) {
        if let Some(tx) = lock(&self.to_stdin).as_ref() {
            let _ = tx.send(message.to_string().into_bytes());
        }
    }

    fn dispatch(&self, message: Value) {
        let method = message.get("method").and_then(Value::as_str);
        let id = message.get("id").cloned().filter(|id| !id.is_null());
        match (method, id) {
            (None, Some(id)) => {
                let Some(id) = id.as_u64() else { return };
                if let Some(tx) = lock(&self.pending).remove(&id) {
                    let reply = match message.get("error") {
                        Some(e) => Err(e.get("message").and_then(Value::as_str).unwrap_or("error del servidor").to_string()),
                        None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                    };
                    let _ = tx.send(reply);
                }
            }
            (Some(method), Some(id)) => {
                let params = message.get("params").cloned().unwrap_or(Value::Null);
                let reply = match self.answer(method, &params) {
                    Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
                    Err(code) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": format!("Control Code no atiende {method}") } }),
                };
                self.send_now(&reply);
            }
            (Some(method), None) => {
                let params = message.get("params").cloned().unwrap_or(Value::Null);
                self.on_notification(method, params);
            }
            (None, None) => {}
        }
    }

    /// Lo que el servidor le pregunta a la app.
    fn answer(&self, method: &str, params: &Value) -> Result<Value, i64> {
        match method {
            "workspace/configuration" => {
                let items = params.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
                Ok(Value::Array(
                    items.iter().map(|item| setting(self.settings.as_ref(), item.get("section").and_then(Value::as_str))).collect(),
                ))
            }
            "workspace/workspaceFolders" => Ok(json!([{ "uri": path_to_uri(&self.root), "name": folder_name(&self.root) }])),
            // No se aplican cambios a pedido del servidor: todavía no hay forma de mostrarlos
            // antes de tocar archivos de la persona.
            "workspace/applyEdit" => Ok(json!({ "applied": false, "failureReason": "Control Code no aplica cambios pedidos por el servidor" })),
            "window/showDocument" => Ok(json!({ "success": false })),
            "client/registerCapability" => {
                for r in params.get("registrations").and_then(Value::as_array).into_iter().flatten() {
                    if r.get("method").and_then(Value::as_str) == Some("workspace/didChangeWatchedFiles") {
                        let id = r.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                        let globs = watch::globs(r.get("registerOptions").unwrap_or(&Value::Null));
                        lock(&self.watched).insert(id, globs);
                        self.watch_disk();
                    }
                }
                Ok(Value::Null)
            }
            "client/unregisterCapability" => {
                // El protocolo lo escribió mal y así quedó: `unregisterations`.
                let list = params.get("unregisterations").or_else(|| params.get("unregistrations"));
                for r in list.and_then(Value::as_array).into_iter().flatten() {
                    if let Some(id) = r.get("id").and_then(Value::as_str) {
                        lock(&self.watched).remove(id);
                    }
                }
                Ok(Value::Null)
            }
            "window/workDoneProgress/create"
            | "window/showMessageRequest"
            | "workspace/semanticTokens/refresh"
            | "workspace/inlayHint/refresh"
            | "workspace/codeLens/refresh"
            | "workspace/diagnostic/refresh" => Ok(Value::Null),
            _ => Err(-32601),
        }
    }

    fn on_notification(&self, method: &str, params: Value) {
        match method {
            "textDocument/publishDiagnostics" => (self.events)(Event::Diagnostics(params)),
            "$/progress" => {
                let token = match params.get("token") {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                    None => return,
                };
                let value = params.get("value").cloned().unwrap_or(Value::Null);
                let kind = value.get("kind").and_then(Value::as_str).unwrap_or("");
                {
                    let mut progress = lock(&self.progress);
                    match kind {
                        "begin" | "report" => {
                            let previous = progress.get(&token).cloned().unwrap_or_default();
                            let title = value.get("title").and_then(Value::as_str).map(str::to_string);
                            let message = value.get("message").and_then(Value::as_str);
                            let percent = value.get("percentage").and_then(Value::as_u64);
                            // El título llega en `begin`; los `report` traen solo el detalle.
                            let head = title.unwrap_or_else(|| previous.split(" · ").next().unwrap_or("").to_string());
                            let mut text = head;
                            if let Some(m) = message.filter(|m| !m.is_empty()) {
                                text = if text.is_empty() { m.to_string() } else { format!("{text} · {m}") };
                            }
                            if let Some(p) = percent {
                                text = format!("{text} ({p}%)");
                            }
                            progress.insert(token, text);
                        }
                        "end" => {
                            progress.remove(&token);
                        }
                        _ => return,
                    }
                }
                if self.is_ready() {
                    let busy = self.is_busy();
                    self.set_status(if busy { State::Indexing } else { State::Ready }, self.progress_text());
                }
            }
            // jdtls cuenta su arranque así y no con `$/progress`: mientras no diga que está
            // listo, cuenta como trabajando.
            "language/status" => {
                let kind = params.get("type").and_then(Value::as_str).unwrap_or("");
                let message = params.get("message").and_then(Value::as_str).unwrap_or("").to_string();
                {
                    let mut progress = lock(&self.progress);
                    match kind {
                        "Starting" => {
                            progress.insert("language/status".into(), message.clone());
                        }
                        "Started" | "ServiceReady" | "Error" => {
                            progress.remove("language/status");
                        }
                        _ => return,
                    }
                }
                if kind == "Error" {
                    self.log_line(&format!("[{}] {message}", self.name));
                }
                if self.is_ready() {
                    let busy = self.is_busy();
                    self.set_status(if busy { State::Indexing } else { State::Ready }, self.progress_text());
                }
            }
            "window/logMessage" | "window/showMessage" => {
                if let Some(text) = params.get("message").and_then(Value::as_str) {
                    self.log_line(text);
                }
            }
            _ => {}
        }
    }

    /// Empieza a vigilar su carpeta (una vez): lo que cambie y coincida con lo que pidió se
    /// le manda como `workspace/didChangeWatchedFiles`.
    fn watch_disk(&self) {
        let mut slot = lock(&self.watcher);
        if slot.is_some() {
            return;
        }
        let watched = self.watched.clone();
        let me = self.me.clone();
        let wanted = move |path: &Path, change: u8| lock(&watched).values().flatten().any(|g| g.matches(path, change));
        let send = move |params: Value| {
            if let Some(server) = me.upgrade() {
                server.notify("workspace/didChangeWatchedFiles", params);
            }
        };
        match watch::start(self.root.clone(), wanted, send) {
            Ok(watcher) => {
                *slot = Some(watcher);
                self.log_line(&format!("[controlcode] vigilando los cambios en disco de {}", self.root.display()));
            }
            Err(e) => self.log_line(&format!("[controlcode] no se puede vigilar {}: {e}", self.root.display())),
        }
    }

    fn progress_text(&self) -> Option<String> {
        lock(&self.progress).values().next().cloned().filter(|t| !t.is_empty())
    }

    fn set_status(&self, state: State, message: Option<String>) {
        {
            let mut status = lock(&self.status);
            // Una caída ya contada no se pisa con lo que digan después los hilos que cierran:
            // el primer motivo es el bueno.
            if status.0 == State::Failed {
                return;
            }
            if *status == (state, message.clone()) {
                return;
            }
            *status = (state, message);
        }
        (self.events)(Event::Status);
    }

    fn log_line(&self, text: &str) {
        let mut log = lock(&self.log);
        for line in text.lines() {
            if log.len() >= LOG_LINES {
                log.pop_front();
            }
            log.push_back(line.chars().take(2000).collect());
        }
    }

    pub fn logs(&self) -> Vec<String> {
        lock(&self.log).iter().cloned().collect()
    }

    /// Las últimas líneas de stderr: casi siempre ahí está el porqué de una caída.
    fn last_words(&self) -> String {
        std::thread::sleep(Duration::from_millis(50));
        let log = lock(&self.log);
        let tail: Vec<&str> = log.iter().rev().take(8).map(String::as_str).collect();
        tail.into_iter().rev().collect::<Vec<_>>().join("\n")
    }

    fn fail_pending(&self) {
        for (_, tx) in lock(&self.pending).drain() {
            let _ = tx.send(Err(format!("{} se cerró", self.name)));
        }
    }

    /// `shutdown` y `exit`, como pide el protocolo; si no se va solo, se lo mata.
    pub fn stop(&self, grace: Duration) {
        self.stopping.store(true, Ordering::SeqCst);
        if self.is_ready() {
            let _ = self.request_now("shutdown", Value::Null, grace);
            self.send_now(&json!({ "jsonrpc": "2.0", "method": "exit" }));
            let deadline = Instant::now() + grace;
            while self.is_alive() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        self.kill();
    }

    fn kill(&self) {
        *lock(&self.to_stdin) = None;
        let mut child = lock(&self.child);
        child.1.kill_all();
        let _ = child.0.kill();
        let _ = child.0.wait();
        drop(child);
        self.fail_pending();
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let mut child = lock(&self.child);
        child.1.kill_all();
        let _ = child.0.kill();
    }
}

fn folder_name(path: &std::path::Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// El valor de una sección (`rust-analyzer.check`) dentro de los settings del manifest.
/// Sin sección, todo. Lo que no está es `null`: el servidor usa lo suyo.
pub fn setting(settings: Option<&Value>, section: Option<&str>) -> Value {
    let Some(mut value) = settings else { return Value::Null };
    let Some(section) = section.filter(|s| !s.is_empty()) else { return value.clone() };
    // Primero tal cual (`"rust-analyzer": {…}` con el punto adentro del nombre no pasa,
    // pero `"java.format"` como clave sí puede).
    if let Some(v) = value.get(section) {
        return v.clone();
    }
    for part in section.split('.') {
        match value.get(part) {
            Some(v) => value = v,
            None => return Value::Null,
        }
    }
    value.clone()
}

/// Lo que la app sabe hacer. Sin snippets ni ediciones de varios archivos: lo que no se
/// declara, el servidor no lo manda.
fn client_capabilities() -> Value {
    json!({
        "general": { "positionEncodings": ["utf-16"] },
        "textDocument": {
            "synchronization": { "didSave": true, "willSave": false, "dynamicRegistration": false },
            "publishDiagnostics": { "relatedInformation": false, "versionSupport": true, "codeDescriptionSupport": true },
            "completion": {
                "completionItem": {
                    "snippetSupport": true,
                    "documentationFormat": ["markdown", "plaintext"],
                    "deprecatedSupport": true,
                    "insertReplaceSupport": true,
                    "labelDetailsSupport": true,
                },
                "completionList": { "itemDefaults": ["editRange", "insertTextFormat"] },
                "contextSupport": true,
            },
            "hover": { "contentFormat": ["markdown", "plaintext"] },
            "definition": { "linkSupport": true },
            "references": {},
            "documentSymbol": { "hierarchicalDocumentSymbolSupport": true },
            "formatting": {},
        },
        "workspace": {
            "configuration": true,
            "workspaceFolders": true,
            "didChangeConfiguration": { "dynamicRegistration": false },
            "symbol": {},
            "applyEdit": false,
            "didChangeWatchedFiles": { "dynamicRegistration": true, "relativePatternSupport": true },
        },
        "window": { "workDoneProgress": true, "showMessage": {} },
    })
}
