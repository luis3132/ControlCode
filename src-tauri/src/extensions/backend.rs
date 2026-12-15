//! El proceso de una extensión: JSON-RPC 2.0, un mensaje por línea, por stdin y stdout.
//!
//! Va en los dos sentidos: la app le pide cosas (`tool/call`, `command/execute`) y el
//! backend le pide otras a la app (`host/…`). Cada proceso tiene tres hilos:
//!
//! - uno escribe en su stdin, desde una cola: si el backend no lee, se llena su cola y no
//!   se traba quien llamó;
//! - uno lee su stdout y reparte respuestas y pedidos;
//! - uno junta su stderr en el log, que se ve con `ccode ext logs`.
//!
//! Nada de acá conoce a Tauri ni a la base: lo que el backend le pide a la app entra por
//! [`HostApi`]. Así se prueba con un proceso de verdad y sin la app.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::terminal::containment::ProcessGroup;

/// Lo que el backend le dice a la app: el método entero (`host/storage.get`, `ui/emit`) y
/// sus parámetros. A un aviso (sin id) no se le contesta: su resultado se descarta.
pub type HostApi = Arc<dyn Fn(&str, &Value) -> Result<Value, String> + Send + Sync>;
/// Dónde va cada línea de log.
pub type Log = Arc<Mutex<VecDeque<String>>>;

const START_LIMIT: Duration = Duration::from_secs(15);
/// Cada cuánto, mientras se espera, se mira si cancelaron o si el proceso murió.
const TICK: Duration = Duration::from_millis(100);
const LOG_LINES: usize = 500;
const LOG_LINE_CHARS: usize = 2000;

pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub dir: PathBuf,
    /// Lo que recibe en `initialize`.
    pub init: Value,
    /// Variables de entorno de más (`CONTROLCODE_EXT_DATA`).
    pub env: Vec<(&'static str, String)>,
}

/// Por qué no hubo respuesta. Lo distingue quien llama: solo una caída cuenta como caída.
#[derive(Debug, PartialEq)]
pub enum CallError {
    /// Lo contestó el backend.
    Backend(String),
    Timeout(Duration),
    Cancelled,
    /// El proceso se murió.
    Gone,
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CallError::Backend(message) => f.write_str(message),
            CallError::Timeout(limit) => write!(f, "la extensión no contestó en {} s", limit.as_secs_f32()),
            CallError::Cancelled => f.write_str("se canceló"),
            CallError::Gone => f.write_str("el proceso de la extensión se cerró"),
        }
    }
}

type Reply = Result<Value, CallError>;

pub struct Backend {
    /// `None` al apagarlo: cierra su stdin.
    to_stdin: Mutex<Option<Sender<String>>>,
    pending: Mutex<HashMap<u64, Sender<Reply>>>,
    next_id: AtomicU64,
    child: Mutex<(Child, ProcessGroup)>,
    closed: AtomicBool,
    busy: AtomicUsize,
    last_used: Mutex<Instant>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn log_line(log: &Log, text: &str) {
    let mut lines = lock(log);
    for line in text.lines() {
        if lines.len() >= LOG_LINES {
            lines.pop_front();
        }
        lines.push_back(line.chars().take(LOG_LINE_CHARS).collect());
    }
}

impl Backend {
    /// Lanza el proceso y espera a que conteste `initialize`.
    pub fn start(launch: Launch, host: HostApi, log: Log) -> Result<Arc<Self>, String> {
        let mut cmd = Command::new(&launch.program);
        cmd.args(&launch.args)
            .current_dir(&launch.dir)
            // La llave de la app es para los agentes. Una extensión habla por acá, donde se
            // puede decidir qué se le deja hacer.
            .env_remove(crate::ipc::protocol::HANDSHAKE_ENV)
            .envs(launch.env.iter().map(|(k, v)| (k, v)))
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
        // Lejos de los ids de las terminales, que nombran su grupo con el mismo número.
        let mut group = ProcessGroup::new(0x4000_0000 + NEXT_GROUP.fetch_add(1, Ordering::Relaxed) as u32);
        let mut child = cmd.spawn().map_err(|e| format!("no se pudo lanzar {}: {e}", launch.program.display()))?;
        group.adopt(&child);
        let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let (Some(mut stdin), Some(stdout), Some(stderr)) = (stdin, stdout, stderr) else {
            return Err("el proceso no tiene entrada y salida".into());
        };

        let (to_stdin, outgoing) = mpsc::channel::<String>();
        let backend = Arc::new(Backend {
            to_stdin: Mutex::new(Some(to_stdin)),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            child: Mutex::new((child, group)),
            closed: AtomicBool::new(false),
            busy: AtomicUsize::new(0),
            last_used: Mutex::new(Instant::now()),
        });

        std::thread::spawn(move || {
            for line in outgoing {
                if writeln!(stdin, "{line}").and_then(|_| stdin.flush()).is_err() {
                    break;
                }
            }
        });
        let errors = log.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut line = Vec::new();
            // Por bytes: una línea que no es UTF-8 no puede cortar el log.
            while reader.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
                log_line(&errors, &String::from_utf8_lossy(&line));
                line.clear();
            }
        });
        let weak = Arc::downgrade(&backend);
        let lines = log.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            while reader.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
                let Some(backend) = weak.upgrade() else { return };
                let text = String::from_utf8_lossy(&line).trim().to_string();
                line.clear();
                if !text.is_empty() {
                    backend.receive(&text, &host, &lines);
                }
            }
            if let Some(backend) = weak.upgrade() {
                backend.fail_pending();
            }
        });

        let ready = backend.call("initialize", launch.init, START_LIMIT, &|| false);
        if let Err(e) = ready {
            backend.kill();
            return Err(match e {
                CallError::Gone => format!("se cerró al arrancar{}", last_words(&log)),
                other => format!("no arrancó: {other}"),
            });
        }
        backend.notify("initialized", json!({}));
        Ok(backend)
    }

    fn send(&self, message: &Value) -> bool {
        lock(&self.to_stdin).as_ref().is_some_and(|tx| tx.send(message.to_string()).is_ok())
    }

    pub fn notify(&self, method: &str, params: Value) {
        self.send(&json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    fn receive(self: &Arc<Self>, text: &str, host: &HostApi, log: &Log) {
        let Ok(message) = serde_json::from_str::<Value>(text) else {
            // Un `print` de depuración en stdout es el error más común al escribir una.
            log_line(log, &format!("[stdout, no es JSON-RPC] {text}"));
            return;
        };
        let params = || message.get("params").cloned().unwrap_or(Value::Null);
        match (message.get("method").and_then(Value::as_str), message.get("id").filter(|id| !id.is_null())) {
            // Un pedido a la app. En su hilo: no puede frenar las respuestas que vienen atrás.
            (Some(method), Some(id)) => {
                let (method, id, params) = (method.to_string(), id.clone(), params());
                let (backend, host) = (Arc::downgrade(self), host.clone());
                std::thread::spawn(move || {
                    let result = host(&method, &params);
                    let reply = match result {
                        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
                        Err(message) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } }),
                    };
                    if let Some(backend) = backend.upgrade() {
                        backend.send(&reply);
                    }
                });
            }
            (Some("log"), None) => {
                let params = params();
                let field = |k: &str| params.get(k).and_then(Value::as_str).unwrap_or_default();
                log_line(log, &format!("[{}] {}", if field("level").is_empty() { "info" } else { field("level") }, field("message")));
            }
            // `ui/emit`, `tools/changed`… Un aviso que no se conoce no es un error.
            (Some(method), None) => {
                let _ = host(method, &params());
            }
            (None, Some(id)) => {
                let Some(waiting) = id.as_u64().and_then(|id| lock(&self.pending).remove(&id)) else { return };
                let reply = match message.get("error").filter(|e| !e.is_null()) {
                    Some(error) => Err(CallError::Backend(
                        error.get("message").and_then(Value::as_str).map_or_else(|| error.to_string(), str::to_string),
                    )),
                    None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = waiting.send(reply);
            }
            (None, None) => log_line(log, &format!("[stdout, no es un mensaje] {text}")),
        }
    }

    fn fail_pending(&self) {
        self.closed.store(true, Ordering::SeqCst);
        for (_, waiting) in lock(&self.pending).drain() {
            let _ = waiting.send(Err(CallError::Gone));
        }
    }

    /// Le pide algo y espera. `cancelled` se consulta mientras tanto.
    pub fn call(&self, method: &str, params: Value, limit: Duration, cancelled: &dyn Fn() -> bool) -> Reply {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        lock(&self.pending).insert(id, tx);
        self.busy.fetch_add(1, Ordering::SeqCst);
        let reply = self.wait(id, method, params, limit, cancelled, &rx);
        self.busy.fetch_sub(1, Ordering::SeqCst);
        *lock(&self.last_used) = Instant::now();
        lock(&self.pending).remove(&id);
        // Que deje de trabajar en algo que ya no espera nadie.
        if matches!(reply, Err(CallError::Timeout(_) | CallError::Cancelled)) {
            self.notify("$/cancel", json!({ "id": id }));
        }
        reply
    }

    fn wait(&self, id: u64, method: &str, params: Value, limit: Duration, cancelled: &dyn Fn() -> bool, rx: &mpsc::Receiver<Reply>) -> Reply {
        if !self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })) {
            return Err(CallError::Gone);
        }
        let started = Instant::now();
        loop {
            let left = limit.saturating_sub(started.elapsed());
            match rx.recv_timeout(left.min(TICK)) {
                Ok(reply) => return reply,
                Err(RecvTimeoutError::Disconnected) => return Err(CallError::Gone),
                Err(RecvTimeoutError::Timeout) => {}
            }
            if cancelled() {
                return Err(CallError::Cancelled);
            }
            // El proceso puede haber muerto con un nieto que dejó la salida abierta: ahí el
            // hilo que la lee no se entera nunca.
            if !self.is_alive() {
                // Lo último que contestó puede estar todavía en camino.
                return rx.recv_timeout(Duration::from_millis(300)).unwrap_or(Err(CallError::Gone));
            }
            if started.elapsed() >= limit {
                return Err(CallError::Timeout(limit));
            }
        }
    }

    pub fn is_alive(&self) -> bool {
        !self.closed.load(Ordering::SeqCst) && matches!(lock(&self.child).0.try_wait(), Ok(None))
    }

    /// Alguien lo está por usar: que no se apague por inactivo justo ahora.
    pub fn touch(&self) {
        *lock(&self.last_used) = Instant::now();
    }

    /// Hace cuánto que nadie lo usa. `None` si está atendiendo algo.
    pub fn idle(&self) -> Option<Duration> {
        (self.busy.load(Ordering::SeqCst) == 0).then(|| lock(&self.last_used).elapsed())
    }

    /// Lo apaga por las buenas (`shutdown`, `exit`) y, si no se va en `grace`, lo mata.
    pub fn stop(&self, grace: Duration) {
        let deadline = Instant::now() + grace;
        if self.is_alive() {
            let _ = self.call("shutdown", json!({}), grace, &|| false);
            self.notify("exit", json!({}));
            *lock(&self.to_stdin) = None;
            while self.is_alive() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        self.kill();
    }

    /// Lo mata con todo lo que haya lanzado.
    pub fn kill(&self) {
        *lock(&self.to_stdin) = None;
        let mut child = lock(&self.child);
        child.1.kill_all();
        let _ = child.0.kill();
        let _ = child.0.wait();
        drop(child);
        self.fail_pending();
    }
}

impl Drop for Backend {
    fn drop(&mut self) {
        self.kill();
    }
}

/// Lo último que dijo antes de caerse, para el mensaje de error.
pub fn last_words(log: &Log) -> String {
    // El hilo que junta su stderr puede ir un poco atrás.
    std::thread::sleep(Duration::from_millis(50));
    let lines = lock(log);
    let tail: Vec<&str> = lines.iter().rev().take(15).map(String::as_str).filter(|l| !l.trim().is_empty()).collect();
    if tail.is_empty() {
        return String::new();
    }
    format!(":\n{}", tail.into_iter().rev().collect::<Vec<_>>().join("\n"))
}
