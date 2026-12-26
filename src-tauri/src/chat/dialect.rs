//! El chat con cualquier harness: cada CLI habla su propio dialecto headless, y acá se
//! traduce a los mismos [`ChatEvent`] que dibuja el chat de Claude Code.
//!
//! Lo que no se puede igualar se dice en cada uno:
//!
//! - **La sesión.** Claude Code y Gemini aceptan el id de afuera; el resto lo inventa y lo
//!   dice en el stream. Ese id llega como `Init`, el chat lo guarda en la tab y el turno
//!   siguiente la continúa.
//! - **Los permisos.** Solo Claude Code puede mandar sus preguntas a la app (el puente de
//!   permisos). Las demás corren sin nadie que conteste, así que cada modo se lleva a lo
//!   más parecido que ofrece cada una (ver `args`).
//! - **El cierre.** Las que no mandan un "terminé" con tokens y costo lo arman de lo juntado
//!   en el camino, al salir el proceso (ver `finish`).
//!
//! Las herramientas se llevan a los nombres y argumentos de Claude Code (`Read`,
//! `file_path`), así las tarjetas, el resumen de cambios y los diffs sirven para todas.

use std::collections::HashSet;

use serde_json::{json, Value};

use crate::runs::activity::tool_label;
use crate::runs::adapters::{code_mode_label, normalize_tool};

use super::parse::{self, clip, ChatEvent, MAX_RESULT_CHARS};
use super::session::ChatTurn;

/// Las CLIs que el chat sabe manejar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Harness {
    Claude,
    OpenCode,
    Codex,
    Gemini,
    Kimi,
}

impl Harness {
    pub fn of(agent_id: &str) -> Option<Self> {
        Some(match agent_id {
            "claude-code" => Self::Claude,
            "opencode" => Self::OpenCode,
            "codex" => Self::Codex,
            "gemini-cli" => Self::Gemini,
            "kimi-code" => Self::Kimi,
            _ => return None,
        })
    }

    pub fn agent_id(self) -> &'static str {
        match self {
            Self::Claude => "claude-code",
            Self::OpenCode => "opencode",
            Self::Codex => "codex",
            Self::Gemini => "gemini-cli",
            Self::Kimi => "kimi-code",
        }
    }

    /// El traductor de un turno.
    pub fn dialect(self, model: Option<String>) -> Box<dyn Dialect> {
        let acc = Acc { model, ..Acc::default() };
        match self {
            Self::Claude => Box::new(ClaudeDialect),
            Self::OpenCode => Box::new(OpenCodeDialect { acc, seen: HashSet::new() }),
            Self::Codex => Box::new(CodexDialect { acc, seen: HashSet::new(), todos: 0 }),
            Self::Gemini => Box::new(GeminiDialect { acc, pending: String::new() }),
            Self::Kimi => Box::new(KimiDialect { acc }),
        }
    }
}

/// Traduce el stdout de un turno, línea por línea.
pub trait Dialect: Send {
    fn line(&mut self, line: &str) -> Vec<ChatEvent>;
    /// Lo que queda al salir el proceso: el cierre, si la CLI no lo mandó.
    fn finish(&mut self, _code: Option<i32>) -> Vec<ChatEvent> {
        Vec::new()
    }
}

struct ClaudeDialect;

impl Dialect for ClaudeDialect {
    fn line(&mut self, line: &str) -> Vec<ChatEvent> {
        parse::parse_line(line)
    }
}

/// Lo que se junta de un turno para armar el cierre.
#[derive(Default)]
struct Acc {
    model: Option<String>,
    session_sent: bool,
    tokens_in: Option<i64>,
    tokens_out: Option<i64>,
    cost: Option<f64>,
    error: Option<String>,
    result_sent: bool,
    started: Option<std::time::Instant>,
}

impl Acc {
    /// El `Init` con la sesión, una sola vez.
    fn init(&mut self, session_id: Option<&str>) -> Option<ChatEvent> {
        if self.started.is_none() {
            self.started = Some(std::time::Instant::now());
        }
        let id = session_id.filter(|s| !s.is_empty())?;
        if self.session_sent {
            return None;
        }
        self.session_sent = true;
        Some(ChatEvent::Init {
            session_id: Some(id.to_string()),
            model: self.model.clone(),
            permission_mode: None,
            slash_commands: Vec::new(),
            terminal_commands: Vec::new(),
        })
    }

    fn add_tokens(&mut self, input: Option<i64>, output: Option<i64>) {
        if let Some(i) = input {
            self.tokens_in = Some(self.tokens_in.unwrap_or(0) + i);
        }
        if let Some(o) = output {
            self.tokens_out = Some(self.tokens_out.unwrap_or(0) + o);
        }
    }

    fn result(&mut self, ok: bool) -> ChatEvent {
        self.result_sent = true;
        ChatEvent::Result {
            ok,
            error: if ok { None } else { self.error.clone() },
            cost_usd: self.cost,
            tokens_in: self.tokens_in,
            tokens_out: self.tokens_out,
            duration_ms: self.started.map(|s| s.elapsed().as_millis() as i64),
        }
    }

    /// El cierre al salir: si terminó bien, o si se sabe qué falló. Sin eso, el chat
    /// muestra el stderr del proceso, que es más útil que un "falló" vacío.
    fn finish(&mut self, code: Option<i32>) -> Vec<ChatEvent> {
        if self.result_sent {
            return Vec::new();
        }
        let ok = code == Some(0) && self.error.is_none();
        if ok || self.error.is_some() {
            vec![self.result(ok)]
        } else {
            Vec::new()
        }
    }
}

/// La herramienta con los nombres de Claude Code, sin perder lo que el chat dibuja (el
/// texto de una edición, lo que se escribe, las tareas).
pub fn chat_tool(name: &str, input: &Value) -> (String, Value) {
    let (canonical, base) = normalize_tool(name, input);
    let mut out = base.as_object().cloned().unwrap_or_default();
    let keep = |out: &mut serde_json::Map<String, Value>, to: &str, from: &[&str]| {
        if out.contains_key(to) {
            return;
        }
        if let Some(v) = from.iter().find_map(|k| input.get(*k)).filter(|v| !v.is_null()) {
            out.insert(to.into(), v.clone());
        }
    };
    keep(&mut out, "old_string", &["old_string", "oldString", "old_str"]);
    keep(&mut out, "new_string", &["new_string", "newString", "new_str"]);
    keep(&mut out, "replace_all", &["replace_all", "replaceAll", "allow_multiple"]);
    keep(&mut out, "content", &["content"]);
    keep(&mut out, "description", &["description"]);
    keep(&mut out, "prompt", &["prompt"]);
    keep(&mut out, "query", &["query"]);
    let lower = name.to_ascii_lowercase();
    let canonical = match lower.as_str() {
        "todowrite" | "todo_write" | "write_todos" | "todolist" | "settodolist" | "update_plan" => {
            out.insert("todos".into(), Value::Array(todos(input)));
            "TodoWrite".to_string()
        }
        "task" | "agent" | "subagent" => "Task".to_string(),
        "websearch" | "web_search" | "google_web_search" | "searchweb" => "WebSearch".to_string(),
        "fetchurl" => "WebFetch".to_string(),
        _ => canonical,
    };
    if out.is_empty() {
        // Una herramienta que no se conoce: su input tal cual, para que se vea qué pidió.
        return (canonical, input.clone());
    }
    (canonical, Value::Object(out))
}

/// Las tareas de cualquier lista, como las de `TodoWrite`: `content` y `status`.
fn todos(input: &Value) -> Vec<Value> {
    let list = input
        .get("todos")
        .or_else(|| input.get("items"))
        .or_else(|| input.get("plan"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    list.iter()
        .map(|t| {
            let text = ["content", "description", "title", "text", "step"]
                .iter()
                .find_map(|k| t.get(*k).and_then(Value::as_str))
                .unwrap_or("")
                .to_string();
            let status = match t.get("status").and_then(Value::as_str) {
                Some("completed" | "done") => "completed",
                Some("in_progress" | "in-progress" | "active") => "in_progress",
                Some(_) | None if t.get("completed").and_then(Value::as_bool) == Some(true) => "completed",
                _ => "pending",
            };
            json!({ "content": text, "status": status, "activeForm": text })
        })
        .collect()
}

fn tool_use(id: &str, name: &str, input: &Value) -> ChatEvent {
    let (name, input) = chat_tool(name, input);
    ChatEvent::ToolUse { id: id.to_string(), label: tool_label(&name, &input), name, input, parent: None }
}

fn tool_result(id: &str, content: &str, is_error: bool) -> ChatEvent {
    let (content, truncated) = clip(content, MAX_RESULT_CHARS);
    ChatEvent::ToolResult {
        tool_use_id: id.to_string(),
        content,
        is_error,
        images: 0,
        truncated,
        parent: None,
        patch: None,
    }
}

fn text(text: &str) -> Option<ChatEvent> {
    let t = text.trim();
    (!t.is_empty()).then(|| ChatEvent::Text { text: t.to_string(), parent: None })
}

fn thinking(text: &str) -> Option<ChatEvent> {
    let t = text.trim();
    (!t.is_empty()).then(|| ChatEvent::Thinking { text: t.to_string(), parent: None })
}

fn str_at<'a>(v: &'a Value, pointer: &str) -> Option<&'a str> {
    v.pointer(pointer).and_then(Value::as_str)
}

fn int_at(v: &Value, pointer: &str) -> Option<i64> {
    v.pointer(pointer).and_then(Value::as_i64)
}

fn sum(values: &[Option<i64>]) -> Option<i64> {
    values.iter().any(Option::is_some).then(|| values.iter().flatten().sum())
}

// ── OpenCode ────────────────────────────────────────────────────

/// `opencode run --format json`, verificado con una corrida real de la 1.17 (ver el
/// fixture). Cada parte llega una vez, entera, cuando termina: no hay texto de a pedazos.
struct OpenCodeDialect {
    acc: Acc,
    /// Herramientas ya mostradas: una que pasa por `running` vuelve al completarse.
    seen: HashSet<String>,
}

impl Dialect for OpenCodeDialect {
    fn line(&mut self, line: &str) -> Vec<ChatEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return Vec::new() };
        let mut out: Vec<ChatEvent> = self.acc.init(str_at(&v, "/sessionID")).into_iter().collect();
        let part = v.get("part").cloned().unwrap_or(Value::Null);
        match v.get("type").and_then(Value::as_str) {
            Some("text") => out.extend(text(str_at(&part, "/text").unwrap_or(""))),
            Some("reasoning") => out.extend(thinking(str_at(&part, "/text").unwrap_or(""))),
            Some("tool_use") => {
                let id = str_at(&part, "/callID").or_else(|| str_at(&part, "/id")).unwrap_or("tool").to_string();
                let name = str_at(&part, "/tool").unwrap_or("tool");
                let input = part.pointer("/state/input").cloned().unwrap_or(Value::Null);
                if self.seen.insert(id.clone()) {
                    let mut event = tool_use(&id, name, &input);
                    if let (ChatEvent::ToolUse { label, .. }, Some(used)) = (&mut event, code_mode_label(&part)) {
                        *label = used;
                    }
                    out.push(event);
                }
                match str_at(&part, "/state/status") {
                    Some("completed") => out.push(tool_result(&id, str_at(&part, "/state/output").unwrap_or(""), false)),
                    Some("error") => {
                        let message = str_at(&part, "/state/error").or_else(|| str_at(&part, "/state/output")).unwrap_or("error");
                        out.push(tool_result(&id, message, true));
                    }
                    _ => {}
                }
            }
            Some("step_finish") => {
                let tokens = part.get("tokens").cloned().unwrap_or(Value::Null);
                let input = sum(&[int_at(&tokens, "/input"), int_at(&tokens, "/cache/read"), int_at(&tokens, "/cache/write")]);
                let output = int_at(&tokens, "/output");
                self.acc.add_tokens(input, output);
                if let Some(c) = part.get("cost").and_then(Value::as_f64) {
                    self.acc.cost = Some(self.acc.cost.unwrap_or(0.0) + c);
                }
                if let Some(used) = sum(&[input, output]).filter(|n| *n > 0) {
                    out.push(ChatEvent::Context { used: Some(used), window: None });
                }
            }
            Some("error") => {
                self.acc.error = Some(
                    str_at(&v, "/error/data/message")
                        .or_else(|| str_at(&v, "/error/message"))
                        .or_else(|| str_at(&v, "/error/name"))
                        .unwrap_or("error de OpenCode")
                        .to_string(),
                );
            }
            _ => {}
        }
        out
    }

    fn finish(&mut self, code: Option<i32>) -> Vec<ChatEvent> {
        self.acc.finish(code)
    }
}

// ── Codex ───────────────────────────────────────────────────────

/// `codex exec --json`: `thread.started`, `item.started`/`item.completed` y
/// `turn.completed`. Los tipos y campos de los ítems salen de la referencia de `codex
/// exec` y de sus tipos (`exec_events.rs`); no verificado contra una corrida, no está
/// instalado en la máquina donde se escribió.
struct CodexDialect {
    acc: Acc,
    seen: HashSet<String>,
    todos: usize,
}

impl CodexDialect {
    /// La herramienta de un ítem, o `None` si el ítem no es una.
    fn tool_of(item: &Value) -> Option<(String, Value)> {
        let kind = item.get("type").and_then(Value::as_str)?;
        Some(match kind {
            "command_execution" => ("Bash".into(), json!({ "command": item.get("command").cloned().unwrap_or(Value::Null) })),
            "mcp_tool_call" => (
                format!(
                    "mcp__{}__{}",
                    str_at(item, "/server").unwrap_or("mcp"),
                    str_at(item, "/tool").unwrap_or("tool")
                ),
                item.get("arguments").cloned().unwrap_or(Value::Null),
            ),
            "web_search" => ("WebSearch".into(), json!({ "query": item.get("query").cloned().unwrap_or(Value::Null) })),
            "todo_list" => ("TodoWrite".into(), json!({ "items": item.get("items").cloned().unwrap_or(Value::Null) })),
            "file_change" => {
                let paths: Vec<String> = item
                    .get("changes")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|c| c.get("path").and_then(Value::as_str).map(str::to_string))
                    .collect();
                ("ApplyPatch".into(), json!({ "files": paths, "changes": item.get("changes").cloned().unwrap_or(Value::Null) }))
            }
            _ => return None,
        })
    }

    /// Lo que devolvió la herramienta de un ítem terminado, y si falló.
    fn output_of(item: &Value) -> (String, bool) {
        let failed = matches!(str_at(item, "/status"), Some("failed" | "declined"));
        match item.get("type").and_then(Value::as_str) {
            Some("command_execution") => {
                let code = int_at(item, "/exit_code");
                let output = str_at(item, "/aggregated_output").unwrap_or("").to_string();
                (output, failed || code.is_some_and(|c| c != 0))
            }
            Some("mcp_tool_call") => {
                if let Some(e) = str_at(item, "/error/message") {
                    return (e.to_string(), true);
                }
                let blocks = item.pointer("/result/content").and_then(Value::as_array).cloned().unwrap_or_default();
                let joined: Vec<&str> = blocks.iter().filter_map(|b| b.get("text").and_then(Value::as_str)).collect();
                (joined.join("\n"), failed)
            }
            Some("file_change") => {
                let lines: Vec<String> = item
                    .get("changes")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .map(|c| format!("{} {}", str_at(c, "/kind").unwrap_or("update"), str_at(c, "/path").unwrap_or("?")))
                    .collect();
                (lines.join("\n"), failed)
            }
            _ => (String::new(), failed),
        }
    }
}

impl Dialect for CodexDialect {
    fn line(&mut self, line: &str) -> Vec<ChatEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return Vec::new() };
        let mut out: Vec<ChatEvent> = Vec::new();
        match v.get("type").and_then(Value::as_str) {
            Some("thread.started") => out.extend(self.acc.init(str_at(&v, "/thread_id"))),
            Some(kind @ ("item.started" | "item.updated" | "item.completed")) => {
                let item = v.get("item").cloned().unwrap_or(Value::Null);
                let id = str_at(&item, "/id").unwrap_or("item").to_string();
                let done = kind == "item.completed";
                match item.get("type").and_then(Value::as_str) {
                    Some("agent_message") if done => out.extend(text(str_at(&item, "/text").unwrap_or(""))),
                    Some("reasoning") if done => out.extend(thinking(str_at(&item, "/text").unwrap_or(""))),
                    Some("error") if done => out.extend(text(&format!("⚠ {}", str_at(&item, "/message").unwrap_or("error")))),
                    _ => {
                        if let Some((name, input)) = Self::tool_of(&item) {
                            if name == "TodoWrite" {
                                // Una lista de tareas se actualiza muchas veces: cada versión
                                // es una llamada nueva, como `TodoWrite`.
                                self.todos += 1;
                                let key = format!("{id}#{}", self.todos);
                                out.push(tool_use(&key, &name, &input));
                                out.push(tool_result(&key, "", false));
                            } else {
                                if self.seen.insert(id.clone()) {
                                    out.push(tool_use(&id, &name, &input));
                                }
                                if done {
                                    let (content, is_error) = Self::output_of(&item);
                                    out.push(tool_result(&id, &content, is_error));
                                }
                            }
                        }
                    }
                }
            }
            Some("turn.completed") => {
                let input = int_at(&v, "/usage/input_tokens");
                let output = int_at(&v, "/usage/output_tokens");
                self.acc.add_tokens(input, output);
                if let Some(used) = sum(&[input, output]).filter(|n| *n > 0) {
                    out.push(ChatEvent::Context { used: Some(used), window: None });
                }
            }
            Some("turn.failed") => {
                self.acc.error = Some(str_at(&v, "/error/message").unwrap_or("el turno de Codex falló").to_string());
            }
            Some("error") => {
                self.acc.error = Some(str_at(&v, "/message").unwrap_or("error de Codex").to_string());
            }
            _ => {}
        }
        out
    }

    fn finish(&mut self, code: Option<i32>) -> Vec<ChatEvent> {
        self.acc.finish(code)
    }
}

// ── Gemini CLI ──────────────────────────────────────────────────

/// `gemini -o stream-json`: `init`, `message` (el texto de a pedazos con `delta`),
/// `tool_use`, `tool_result` y `result`. Según el código de `@google/gemini-cli`
/// (`StreamJsonFormatter`); no verificado contra una corrida.
struct GeminiDialect {
    acc: Acc,
    /// El texto que viene llegando de a pedazos: sale entero cuando llega otra cosa.
    pending: String,
}

impl GeminiDialect {
    fn flush(&mut self) -> Option<ChatEvent> {
        let done = std::mem::take(&mut self.pending);
        text(&done)
    }
}

impl Dialect for GeminiDialect {
    fn line(&mut self, line: &str) -> Vec<ChatEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return Vec::new() };
        let mut out: Vec<ChatEvent> = Vec::new();
        let kind = v.get("type").and_then(Value::as_str);
        if kind != Some("message") {
            out.extend(self.flush());
        }
        match kind {
            Some("init") => {
                if let Some(m) = str_at(&v, "/model") {
                    self.acc.model = Some(m.to_string());
                }
                out.extend(self.acc.init(str_at(&v, "/session_id")));
            }
            Some("message") if str_at(&v, "/role") == Some("assistant") => {
                let chunk = str_at(&v, "/content").unwrap_or("");
                if v.get("delta").and_then(Value::as_bool) == Some(true) {
                    self.pending.push_str(chunk);
                    if !chunk.is_empty() {
                        out.push(ChatEvent::TextDelta { text: chunk.to_string(), parent: None });
                    }
                } else {
                    self.pending.clear();
                    out.extend(text(chunk));
                }
            }
            Some("tool_use") => {
                let id = str_at(&v, "/tool_id").unwrap_or("tool");
                let name = str_at(&v, "/tool_name").unwrap_or("tool");
                out.push(tool_use(id, name, v.get("parameters").unwrap_or(&Value::Null)));
            }
            Some("tool_result") => {
                let id = str_at(&v, "/tool_id").unwrap_or("tool");
                let ok = str_at(&v, "/status") == Some("success");
                let content = if ok {
                    str_at(&v, "/output").unwrap_or("")
                } else {
                    str_at(&v, "/error/message").or_else(|| str_at(&v, "/output")).unwrap_or("error")
                };
                out.push(tool_result(id, content, !ok));
            }
            Some("error") => {
                if let Some(m) = str_at(&v, "/message") {
                    out.extend(text(&format!("⚠ {m}")));
                }
            }
            Some("result") => {
                let input = int_at(&v, "/stats/input_tokens");
                let output = int_at(&v, "/stats/output_tokens");
                self.acc.add_tokens(input, output);
                if let Some(used) = sum(&[input, output]).filter(|n| *n > 0) {
                    out.push(ChatEvent::Context { used: Some(used), window: None });
                }
                let ok = str_at(&v, "/status").map_or(true, |s| s == "success");
                if !ok {
                    self.acc.error = Some(str_at(&v, "/error/message").unwrap_or("Gemini terminó con error").to_string());
                }
                out.push(self.acc.result(ok));
            }
            _ => {}
        }
        out
    }

    fn finish(&mut self, code: Option<i32>) -> Vec<ChatEvent> {
        let mut out: Vec<ChatEvent> = self.flush().into_iter().collect();
        out.extend(self.acc.finish(code));
        out
    }
}

// ── Kimi Code ───────────────────────────────────────────────────

/// `kimi --prompt … --output-format stream-json`: un mensaje de chat por línea (`role`,
/// `content`, `tool_calls`; los resultados con `role: "tool"`) y, al final, el
/// `session.resume_hint` con el id de la sesión. Según la referencia del comando; no
/// verificado contra una corrida.
struct KimiDialect {
    acc: Acc,
}

impl Dialect for KimiDialect {
    fn line(&mut self, line: &str) -> Vec<ChatEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return Vec::new() };
        let mut out: Vec<ChatEvent> = Vec::new();
        if str_at(&v, "/type") == Some("session.resume_hint") {
            out.extend(self.acc.init(str_at(&v, "/session_id")));
            return out;
        }
        self.acc.init(None);
        match str_at(&v, "/role") {
            Some("assistant") => {
                match v.get("content") {
                    Some(Value::String(s)) => out.extend(text(s)),
                    Some(Value::Array(parts)) => {
                        for p in parts {
                            match str_at(p, "/type") {
                                Some("think" | "thinking" | "reasoning") => out.extend(thinking(
                                    str_at(p, "/think").or_else(|| str_at(p, "/thinking")).or_else(|| str_at(p, "/text")).unwrap_or(""),
                                )),
                                _ => out.extend(text(str_at(p, "/text").unwrap_or(""))),
                            }
                        }
                    }
                    _ => {}
                }
                for call in v.get("tool_calls").and_then(Value::as_array).into_iter().flatten() {
                    let id = str_at(call, "/id").unwrap_or("tool");
                    let name = str_at(call, "/function/name").unwrap_or("tool");
                    // Los argumentos vienen como texto JSON, como en la API de chat.
                    let input = match call.pointer("/function/arguments") {
                        Some(Value::String(a)) => serde_json::from_str::<Value>(a).unwrap_or(Value::Null),
                        Some(other) => other.clone(),
                        None => Value::Null,
                    };
                    out.push(tool_use(id, name, &input));
                }
            }
            Some("tool") => {
                let id = str_at(&v, "/tool_call_id").unwrap_or("tool");
                let content = match v.get("content") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Array(parts)) => {
                        parts.iter().filter_map(|p| str_at(p, "/text")).collect::<Vec<_>>().join("\n")
                    }
                    _ => String::new(),
                };
                let is_error = content.trim_start().starts_with("<system>ERROR") || content.trim_start().starts_with("Error:");
                out.push(tool_result(id, &content, is_error));
            }
            _ => {}
        }
        out
    }

    fn finish(&mut self, code: Option<i32>) -> Vec<ChatEvent> {
        self.acc.finish(code)
    }
}

// ── Cómo se lanza cada una ──────────────────────────────────────

/// Un pedido que empieza con guion se leería como flag.
fn safe_prompt(text: &str) -> String {
    if text.starts_with('-') { format!(" {text}") } else { text.to_string() }
}

/// El texto del mensaje y las imágenes ya guardadas en archivos (las CLIs que no son
/// Claude Code las reciben por ruta, no en el stream).
pub struct Message {
    pub text: String,
    pub images: Vec<std::path::PathBuf>,
}

/// Saca el texto y guarda las imágenes del contenido de la API en archivos temporales.
pub fn message_of(content: &[Value], tab_id: &str) -> Message {
    use base64::Engine as _;
    let mut text: Vec<String> = Vec::new();
    let mut images = Vec::new();
    for (i, block) in content.iter().enumerate() {
        match str_at(block, "/type") {
            Some("text") => text.extend(str_at(block, "/text").map(str::to_string)),
            Some("image") => {
                let Some(data) = str_at(block, "/source/data") else { continue };
                let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) else { continue };
                let ext = match str_at(block, "/source/media_type") {
                    Some("image/jpeg") => "jpg",
                    Some("image/gif") => "gif",
                    Some("image/webp") => "webp",
                    _ => "png",
                };
                let stamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                let path = std::env::temp_dir().join(format!("controlcode-chat-{tab_id}-{stamp}-{i}.{ext}"));
                if std::fs::write(&path, bytes).is_ok() {
                    images.push(path);
                }
            }
            _ => {}
        }
    }
    Message { text: text.join("\n\n"), images }
}

/// El modo de permisos que pidió el chat (`default`, `acceptEdits`, `plan`,
/// `bypassPermissions`).
fn mode_of(turn: &ChatTurn) -> &str {
    turn.permission_mode.as_deref().unwrap_or("default")
}

/// Los argumentos de un turno de una CLI que no es Claude Code (esa usa
/// `session::claude_args`). `mcp` son los argumentos extra para enchufarle el servidor de
/// la app, si los hay.
pub fn args(harness: Harness, turn: &ChatTurn, msg: &Message, mcp_args: &[String]) -> Vec<String> {
    let model = turn.model.as_deref().filter(|m| !m.is_empty());
    let mut args: Vec<String> = Vec::new();
    match harness {
        Harness::Claude => unreachable!("Claude Code usa session::claude_args"),
        Harness::OpenCode => {
            args.extend(["run", "--format", "json", "--thinking"].map(String::from));
            if turn.resume {
                args.extend(["--session".into(), turn.session_id.clone()]);
            }
            if let Some(m) = model {
                args.extend(["--model".into(), m.into()]);
            }
            match mode_of(turn) {
                // Su agente de planificación no edita nada.
                "plan" => args.extend(["--agent".into(), "plan".into()]),
                // Lo que preguntaría, aprobado. El resto: lo que diga su configuración; lo
                // que pida permiso sin terminal lo rechaza solo.
                "bypassPermissions" => args.push("--auto".into()),
                _ => {}
            }
            for image in &msg.images {
                args.extend(["--file".into(), image.to_string_lossy().into_owned()]);
            }
            args.extend(mcp_args.iter().cloned());
            args.push("--".into());
            args.push(msg.text.clone());
        }
        Harness::Codex => {
            args.extend(["exec", "--json", "--skip-git-repo-check"].map(String::from));
            match mode_of(turn) {
                "plan" => args.extend(["--sandbox".into(), "read-only".into()]),
                "bypassPermissions" => args.push("--dangerously-bypass-approvals-and-sandbox".into()),
                // `exec` no tiene a quién preguntar: edita y corre comandos dentro de la
                // carpeta, en su sandbox, que es lo que la TUI aprobaría por defecto.
                _ => args.extend(["--sandbox".into(), "workspace-write".into()]),
            }
            if let Some(m) = model {
                args.extend(["--model".into(), m.into()]);
            }
            if let Some(effort) = turn.effort.as_deref() {
                let effort = if effort == "max" { "xhigh" } else { effort };
                args.extend(["-c".into(), format!("model_reasoning_effort=\"{effort}\"")]);
            }
            for image in &msg.images {
                args.extend(["--image".into(), image.to_string_lossy().into_owned()]);
            }
            args.extend(mcp_args.iter().cloned());
            if turn.resume {
                args.extend(["resume".into(), turn.session_id.clone()]);
            }
            args.push("--".into());
            args.push(msg.text.clone());
        }
        Harness::Gemini => {
            // Las imágenes, con la sintaxis de `@ruta` que entiende su lector de archivos.
            let mut prompt = msg.text.clone();
            for image in &msg.images {
                prompt.push_str(&format!("\n@{}", image.to_string_lossy()));
            }
            args.extend(["--prompt".into(), safe_prompt(&prompt)]);
            args.extend(["--output-format", "stream-json", "--skip-trust"].map(String::from));
            if turn.resume {
                args.extend(["--resume".into(), turn.session_id.clone()]);
            } else {
                // Acepta el id de afuera, como Claude Code.
                args.extend(["--session-id".into(), turn.session_id.clone()]);
            }
            let mode = match mode_of(turn) {
                "acceptEdits" => "auto_edit",
                "plan" => "plan",
                "bypassPermissions" => "yolo",
                _ => "default",
            };
            args.extend(["--approval-mode".into(), mode.into()]);
            if let Some(m) = model {
                args.extend(["--model".into(), m.into()]);
            }
            args.extend(mcp_args.iter().cloned());
        }
        Harness::Kimi => {
            // Con `--prompt` corre siempre con aprobación automática: no acepta otro modo.
            let mut prompt = msg.text.clone();
            for image in &msg.images {
                prompt.push_str(&format!("\n\n(Image attached: {})", image.to_string_lossy()));
            }
            args.extend(["--prompt".into(), safe_prompt(&prompt)]);
            args.extend(["--output-format".into(), "stream-json".into()]);
            if turn.resume {
                args.extend(["--session".into(), turn.session_id.clone()]);
            }
            if let Some(m) = model {
                args.extend(["--model".into(), m.into()]);
            }
            args.extend(mcp_args.iter().cloned());
        }
    }
    args
}
