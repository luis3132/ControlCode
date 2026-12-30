//! `workspace/didChangeWatchedFiles`: avisarle al servidor lo que cambió en disco.
//!
//! Los agentes escriben archivos todo el tiempo, sin pasar por el editor. Algunos servidores
//! vigilan el disco por su cuenta (tsserver, rust-analyzer con `files.watcher: "server"`);
//! otros, como jdtls, esperan que se lo diga el cliente, y sin esto seguirían viendo el
//! código de antes. El servidor pide qué vigilar con `client/registerCapability` (globs como
//! `**/*.java`) y la app le manda, juntos cada un rato, los cambios que coinciden.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::Duration;

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use regex::Regex;
use serde_json::{json, Value};

use super::convert::{path_to_uri, uri_to_path};

const DEBOUNCE: Duration = Duration::from_millis(300);
/// Carpetas que no se le cuentan: dependencias, salidas de compilación y git. Cambian a
/// miles por segundo durante un build y ningún servidor necesita enterarse por acá.
const IGNORED: &[&str] = &[".git", "node_modules", "target", ".gradle", ".idea", ".venv", "__pycache__"];

const CREATED: u8 = 1;
const CHANGED: u8 = 2;
const DELETED: u8 = 3;

/// Lo que pidió el servidor en una registración.
pub struct Glob {
    regex: Regex,
    /// `None`: se compara contra la ruta absoluta; si no, contra la relativa a esta base.
    base: Option<PathBuf>,
    /// Qué cambios: 1 creado, 2 modificado, 4 borrado (por defecto, los tres).
    kind: u8,
}

impl Glob {
    pub fn matches(&self, path: &Path, change: u8) -> bool {
        let bit = match change {
            CREATED => 1,
            CHANGED => 2,
            _ => 4,
        };
        if self.kind & bit == 0 {
            return false;
        }
        let text = match &self.base {
            Some(base) => match path.strip_prefix(base) {
                Ok(rel) => rel.to_string_lossy().replace('\\', "/"),
                Err(_) => return false,
            },
            None => path.to_string_lossy().replace('\\', "/").trim_start_matches('/').to_string(),
        };
        self.regex.is_match(&text)
    }
}

/// Los `watchers` de un `DidChangeWatchedFilesRegistrationOptions`.
pub fn globs(options: &Value) -> Vec<Glob> {
    let Some(watchers) = options.get("watchers").and_then(Value::as_array) else { return Vec::new() };
    watchers
        .iter()
        .filter_map(|w| {
            let kind = w.get("kind").and_then(Value::as_u64).map(|k| k as u8).unwrap_or(7);
            let (pattern, base) = match w.get("globPattern")? {
                Value::String(p) => (p.clone(), None),
                // `RelativePattern`: `baseUri` es una URI o un `WorkspaceFolder`.
                Value::Object(o) => {
                    let base = match o.get("baseUri")? {
                        Value::String(uri) => uri_to_path(uri)?,
                        other => uri_to_path(other.get("uri")?.as_str()?)?,
                    };
                    (o.get("pattern")?.as_str()?.to_string(), Some(base))
                }
                _ => return None,
            };
            Some(Glob { regex: glob_regex(&pattern)?, base, kind })
        })
        .collect()
}

/// Un glob de LSP como regex: `**` cualquier cantidad de carpetas, `*` y `?` dentro de una,
/// `{a,b}` alternativas y `[…]` rangos.
pub fn glob_regex(glob: &str) -> Option<Regex> {
    let glob = glob.replace('\\', "/");
    let glob = glob.trim_start_matches('/');
    let chars: Vec<char> = glob.chars().collect();
    let mut out = String::from("^");
    let mut i = 0;
    let mut braces = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '*' if chars.get(i + 1) == Some(&'*') => {
                // `**/` puede no ser nada; `**` solo al final, todo.
                if chars.get(i + 2) == Some(&'/') {
                    out.push_str("(?:.*/)?");
                    i += 3;
                } else {
                    out.push_str(".*");
                    i += 2;
                }
                continue;
            }
            '*' => out.push_str("[^/]*"),
            '?' => out.push_str("[^/]"),
            '{' => {
                braces += 1;
                out.push_str("(?:");
            }
            '}' if braces > 0 => {
                braces -= 1;
                out.push(')');
            }
            ',' if braces > 0 => out.push('|'),
            '[' => {
                let end = chars[i..].iter().position(|&ch| ch == ']').map(|p| p + i)?;
                let inner: String = chars[i + 1..end].iter().collect();
                let inner = inner.strip_prefix('!').map(|r| format!("^{r}")).unwrap_or(inner);
                out.push('[');
                out.push_str(&inner.replace('\\', "\\\\"));
                out.push(']');
                i = end + 1;
                continue;
            }
            _ => out.push_str(&regex::escape(&c.to_string())),
        }
        i += 1;
    }
    out.push('$');
    Regex::new(&out).ok()
}

fn ignored(path: &Path, root: &Path) -> bool {
    let rel = path.strip_prefix(root).unwrap_or(path);
    rel.components().any(|c| matches!(c, Component::Normal(n) if IGNORED.iter().any(|i| n == *i)))
}

/// Vigila `root` y llama a `send` con cada tanda de cambios, ya filtrada por `wanted`.
/// Termina cuando se suelta el `RecommendedWatcher` que devuelve.
pub fn start(
    root: PathBuf,
    wanted: impl Fn(&Path, u8) -> bool + Send + 'static,
    send: impl Fn(Value) + Send + 'static,
) -> notify::Result<RecommendedWatcher> {
    let (tx, rx) = mpsc::channel::<notify::Event>();
    let tx: Sender<notify::Event> = tx;
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            let _ = tx.send(event);
        }
    })?;
    watcher.watch(&root, RecursiveMode::Recursive)?;
    std::thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            // Por archivo, si en la tanda apareció alguna vez como creado. Qué le pasó se
            // decide al final mirando el disco: macOS junta en un solo aviso todo lo que le
            // pasó a un archivo (creado, modificado, borrado), así que el orden de los
            // eventos no dice cómo quedó.
            let mut touched: BTreeMap<PathBuf, bool> = BTreeMap::new();
            let mut take = |event: notify::Event| {
                let created = matches!(event.kind, EventKind::Create(_) | EventKind::Modify(notify::event::ModifyKind::Name(_)));
                if !matches!(event.kind, EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(_)) {
                    return;
                }
                for path in event.paths {
                    if !ignored(&path, &root) {
                        *touched.entry(path).or_default() |= created;
                    }
                }
            };
            take(first);
            loop {
                match rx.recv_timeout(DEBOUNCE) {
                    Ok(event) => take(event),
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            // Uno creado y borrado en la misma tanda se avisa como borrado: al servidor no le
            // cuesta nada, y así no hace falta adivinar si existía antes.
            let list: Vec<Value> = touched
                .into_iter()
                .map(|(path, created)| {
                    let change = match (path.exists(), created) {
                        (false, _) => DELETED,
                        (true, true) => CREATED,
                        (true, false) => CHANGED,
                    };
                    (path, change)
                })
                .filter(|(path, change)| wanted(path, *change))
                .map(|(path, change)| json!({ "uri": path_to_uri(&path), "type": change }))
                .collect();
            if !list.is_empty() {
                send(json!({ "changes": list }));
            }
        }
    });
    Ok(watcher)
}
