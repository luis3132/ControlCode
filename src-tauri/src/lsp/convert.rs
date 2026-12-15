//! Lo que va y viene del servidor, en la forma que usa la app.
//!
//! LSP tiene varias formas para lo mismo (un hover puede ser un texto, una lista de textos
//! o un `MarkupContent`; una definición, un `Location`, una lista o `LocationLink`s). Acá se
//! dejan en una sola, así el editor y las tools de los agentes no conocen las variantes.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// `file:///…`, con lo que no es seguro en una URI escapado.
pub fn path_to_uri(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    // En Windows `C:/x` va como `file:///C:/x`.
    let text = if text.starts_with('/') { text } else { format!("/{text}") };
    let mut out = String::from("file://");
    for b in text.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' | b':' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// `None` si no es un `file:`.
pub fn uri_to_path(uri: &str) -> Option<PathBuf> {
    let rest = uri.strip_prefix("file://")?;
    // `file://localhost/x` es lo mismo que `file:///x`.
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(v) = u8::from_str_radix(&rest[i + 1..i + 3], 16)
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    let text = String::from_utf8_lossy(&out).into_owned();
    // `/C:/x` → `C:/x`.
    let windows_drive = text.len() > 2 && text.as_bytes()[0] == b'/' && text.as_bytes()[2] == b':';
    Some(PathBuf::from(if cfg!(windows) && windows_drive { text[1..].replace('/', "\\") } else { text }))
}

pub fn severity(n: Option<u64>) -> &'static str {
    match n {
        Some(1) => "error",
        Some(2) => "warning",
        Some(3) => "info",
        Some(4) => "hint",
        // Sin gravedad: el protocolo deja que el cliente decida. Un error es lo prudente.
        _ => "error",
    }
}

/// Un `Diagnostic` del protocolo, en la forma de la app.
pub fn diagnostic(d: &Value) -> Value {
    let code = match d.get("code") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    };
    json!({
        "range": d.get("range").cloned().unwrap_or_else(|| json!({ "start": { "line": 0, "character": 0 }, "end": { "line": 0, "character": 0 } })),
        "severity": severity(d.get("severity").and_then(Value::as_u64)),
        "message": d.get("message").and_then(Value::as_str).unwrap_or(""),
        "source": d.get("source").and_then(Value::as_str),
        "code": code,
    })
}

/// Un hover en Markdown. `None` si no dijo nada.
pub fn hover(result: &Value) -> Option<Value> {
    let contents = result.get("contents")?;
    let text = markup(contents);
    if text.trim().is_empty() {
        return None;
    }
    Some(json!({ "contents": text, "range": result.get("range") }))
}

fn markup(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().map(markup).filter(|s| !s.trim().is_empty()).collect::<Vec<_>>().join("\n\n---\n\n"),
        Value::Object(o) => {
            let text = o.get("value").and_then(Value::as_str).unwrap_or("");
            match o.get("language").and_then(Value::as_str) {
                // `MarkedString` con lenguaje: un bloque de código.
                Some(lang) => format!("```{lang}\n{text}\n```"),
                None => text.to_string(),
            }
        }
        _ => String::new(),
    }
}

/// `Location`, `Location[]` o `LocationLink[]`, como `[{ path, range }]`.
pub fn locations(result: &Value) -> Vec<Value> {
    let items: Vec<&Value> = match result {
        Value::Array(items) => items.iter().collect(),
        Value::Object(_) => vec![result],
        _ => Vec::new(),
    };
    items
        .into_iter()
        .filter_map(|item| {
            let (uri, range) = match item.get("targetUri") {
                Some(uri) => (uri, item.get("targetSelectionRange").or_else(|| item.get("targetRange"))?),
                None => (item.get("uri")?, item.get("range")?),
            };
            let path = uri_to_path(uri.as_str()?)?;
            Some(json!({ "path": path.to_string_lossy(), "range": range }))
        })
        .collect()
}

/// Tope de sugerencias: tsserver puede mandar miles (todos los globales) y el editor
/// filtra igual a medida que se escribe.
const MAX_COMPLETIONS: usize = 1000;

/// `CompletionItem[]` o `CompletionList`, aplanado.
pub fn completions(result: &Value) -> Value {
    let (items, incomplete, defaults) = match result {
        Value::Array(items) => (items.clone(), false, Value::Null),
        Value::Object(o) => (
            o.get("items").and_then(Value::as_array).cloned().unwrap_or_default(),
            o.get("isIncomplete").and_then(Value::as_bool).unwrap_or(false),
            o.get("itemDefaults").cloned().unwrap_or(Value::Null),
        ),
        _ => (Vec::new(), false, Value::Null),
    };
    let mut items: Vec<&Value> = items.iter().collect();
    // Lo que el servidor considera mejor, primero: es lo que sobrevive al tope.
    items.sort_by(|a, b| {
        let key = |i: &Value| i.get("sortText").or_else(|| i.get("label")).and_then(Value::as_str).unwrap_or("").to_string();
        key(a).cmp(&key(b))
    });
    let default_range = defaults.get("editRange").map(|r| r.get("insert").unwrap_or(r).clone());
    let default_format = defaults.get("insertTextFormat").and_then(Value::as_u64);
    let out: Vec<Value> = items
        .into_iter()
        .take(MAX_COMPLETIONS)
        .map(|item| {
            let label = item.get("label").and_then(Value::as_str).unwrap_or("");
            let format = item.get("insertTextFormat").and_then(Value::as_u64).or(default_format);
            let text_edit = item.get("textEdit");
            let edit = match text_edit {
                Some(e) => {
                    // `InsertReplaceEdit`: lo que reemplaza hasta el cursor.
                    let range = e.get("range").or_else(|| e.get("insert")).cloned();
                    range.map(|range| json!({ "range": range, "newText": e.get("newText").and_then(Value::as_str).unwrap_or(label) }))
                }
                None => default_range.clone().map(|range| {
                    let text = item.get("textEditText").or_else(|| item.get("insertText")).and_then(Value::as_str).unwrap_or(label);
                    json!({ "range": range, "newText": text })
                }),
            };
            let detail = item.get("detail").and_then(Value::as_str).map(str::to_string).or_else(|| {
                item.get("labelDetails").and_then(|d| d.get("description").or_else(|| d.get("detail"))).and_then(Value::as_str).map(str::to_string)
            });
            let documentation = item.get("documentation").map(markup).filter(|d| !d.trim().is_empty());
            json!({
                "label": label,
                "kind": item.get("kind"),
                "detail": detail,
                "documentation": documentation,
                "insertText": item.get("insertText"),
                "isSnippet": format == Some(2),
                "edit": edit,
                "filterText": item.get("filterText"),
                "sortText": item.get("sortText"),
            })
        })
        .collect();
    json!({ "incomplete": incomplete, "items": out })
}

/// El nombre de un `SymbolKind`, para que el agente lea "function" y no "12".
pub fn symbol_kind(n: Option<u64>) -> &'static str {
    // Empieza en 1 (`File`): el 0 no existe.
    const KINDS: [&str; 27] = [
        "symbol", "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum",
        "interface", "function", "variable", "constant", "string", "number", "boolean", "array", "object", "key", "null",
        "enum member", "struct", "event", "operator", "type parameter",
    ];
    n.and_then(|n| KINDS.get(n as usize)).copied().unwrap_or("symbol")
}
