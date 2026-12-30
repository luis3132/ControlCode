//! Los servidores MCP de las extensiones, en el formato que recibe cada agente.
//!
//! Cada extensión activa en el workspace es un servidor más, al lado de `controlcode`:
//! con la forma `server` es `ccode mcp --ext <id>` (la app la atiende), con `external` es
//! su comando tal cual (lo lanza el agente). Ninguna de sus tools se aprueba sola: es
//! código de otra persona.

use serde_json::{json, Value};

use super::manifest::MAX_TOOL_SECS;
use super::registry::{self, Server};

/// Un servidor listo para escribir en la config de un agente.
#[derive(Debug, Clone, PartialEq)]
pub struct McpServer {
    pub name: String,
    pub program: String,
    pub args: Vec<String>,
}

/// Lo que espera el agente a una tool: lo que pueda pedir una, y margen para la CLI.
pub fn timeout_ms() -> u64 {
    (MAX_TOOL_SECS + 60) * 1000
}

/// Los de las extensiones activas en `workspace`. `ccode` es el binario de la CLI; `scope`
/// dice quién llama (`--cwd <c> --tab <t>`, o `--task <id>`).
pub fn servers(conn: &rusqlite::Connection, workspace: &str, ccode: &str, scope: &[&str]) -> Vec<McpServer> {
    registry::servers(conn, workspace).into_iter().map(|server| to_mcp(server, ccode, scope)).collect()
}

fn to_mcp(Server { extension, name, external }: Server, ccode: &str, scope: &[&str]) -> McpServer {
    match external {
        Some((program, args)) => McpServer { name, program, args },
        None => {
            let mut args = vec!["mcp".to_string(), "--ext".into(), extension];
            args.extend(scope.iter().map(|a| a.to_string()));
            McpServer { name, program: ccode.into(), args }
        }
    }
}

/// Con la app: la base y el binario de la CLI. Vacío si falta alguno.
pub fn for_app(app: &tauri::AppHandle, workspace: &str, scope: &[&str]) -> Vec<McpServer> {
    use tauri::Manager;
    let Some(ccode) = crate::ipc::install::source_binary(app) else { return Vec::new() };
    let Some(db) = app.try_state::<crate::database::DbConnection>() else { return Vec::new() };
    let Ok(conn) = db.lock() else { return Vec::new() };
    servers(&conn, workspace, &ccode.to_string_lossy(), scope)
}

/// Claude Code y Gemini: `mcpServers.<nombre> = { command, args, timeout }`.
pub fn add_to_mcp_servers(config: &mut Value, servers: &[McpServer]) {
    if servers.is_empty() {
        return;
    }
    if !config["mcpServers"].is_object() {
        config["mcpServers"] = json!({});
    }
    for s in servers {
        config["mcpServers"][&s.name] = json!({ "command": s.program, "args": s.args, "timeout": timeout_ms() });
    }
}

/// OpenCode: `mcp.<nombre>` local, y que pregunte por todas sus tools (`<nombre>_*`).
pub fn add_to_opencode(config: &mut Value, servers: &[McpServer]) {
    if servers.is_empty() {
        return;
    }
    for key in ["mcp", "permission"] {
        if !config[key].is_object() {
            config[key] = json!({});
        }
    }
    for s in servers {
        let mut command = vec![s.program.clone()];
        command.extend(s.args.iter().cloned());
        config["mcp"][&s.name] = json!({ "type": "local", "command": command, "enabled": true, "timeout": timeout_ms() });
        config["permission"][format!("{}_*", s.name)] = json!("ask");
    }
}

/// Codex: sus `-c`. `writes` deja pasar solas las que la extensión declara de solo lectura.
pub fn codex_args(servers: &[McpServer]) -> Vec<String> {
    let mut out = Vec::new();
    for s in servers {
        let key = |k: &str| format!("mcp_servers.{}.{k}", s.name);
        for value in [
            format!("{}={}", key("command"), json!(s.program)),
            format!("{}={}", key("args"), json!(s.args)),
            format!("{}={}", key("tool_timeout_sec"), timeout_ms() / 1000),
            format!("{}=\"writes\"", key("default_tools_approval_mode")),
        ] {
            out.push("-c".into());
            out.push(value);
        }
    }
    out
}
