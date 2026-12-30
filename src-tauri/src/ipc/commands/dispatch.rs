//! El router: traduce el nombre del comando de la CLI al handler que lo atiende.
//!
//! Cada comando se resuelve por el camino más corto posible:
//!
//! - **Lecturas** (`*.list`, `tab output`, `workspace status`) van directo a SQLite o al
//!   registro de PTYs, sin molestar al frontend.
//! - **Acciones sobre ventanas/workspaces/skills** reusan los mismos comandos Tauri que
//!   usa la UI, así la CLI nunca toma un camino distinto al de un click.
//! - **Crear/cerrar tabs** pasa por `bridge`, porque mientras la app corre la fuente de
//!   verdad de las tabs es el store del frontend (ver el comentario de ese módulo).

use serde_json::Value;
use tauri::AppHandle;

use super::agents::{account_list, agent_list, prelaunch_list};
use super::android::android_run;
use super::app::app_status;
use super::ask::user_ask;
use super::browser::browser_run;
use super::canvas::canvas_run;
use super::ios::ios_run;
use super::shared::bridge_call;
use super::runs::{run_approve, run_orchestrate};
use super::skills::{skill_edit, skill_install, skill_list, skill_new, skill_search, skill_show};
use super::tabs::{tab_create, tab_list, tab_output, tab_send};
use super::watch::{watch_add, watch_list, watch_remove, watch_wait};
use super::windows::{window_create, window_list};
use super::workspaces::{workspace_list, workspace_open, workspace_status};
use crate::ipc::protocol::Response;

pub fn dispatch(app: &AppHandle, command: &str, args: &Value) -> Response {
    let result = match command {
        "tab.list" => tab_list(app),
        "tab.output" => tab_output(app, args),
        "tab.send" => tab_send(app, args),
        "tab.create" => tab_create(app, args),
        "tab.close" => bridge_call(app, "tab.close", args),
        "agent.list" => agent_list(app),
        "account.list" => account_list(app),
        "prelaunch.list" => prelaunch_list(app),
        "watch.add" => watch_add(app, args),
        "watch.remove" => watch_remove(app, args),
        "watch.list" => watch_list(app),
        "watch.wait" => watch_wait(args),
        "window.list" => window_list(app),
        "window.create" => window_create(app),
        "workspace.list" => workspace_list(app),
        "workspace.open" => workspace_open(app, args),
        "workspace.status" => workspace_status(app),
        "skill.list" => skill_list(app),
        "skill.search" => skill_search(app, args),
        "skill.install" => skill_install(app, args),
        "skill.show" => skill_show(app, args),
        "skill.new" => skill_new(app, args),
        "skill.edit" => skill_edit(app, args),
        // Los que manda un agente y no una persona, desde el `ccode mcp` que lanzó su TUI.
        // `run.approve` bloquea hasta que alguien decide; `browser.run` maneja el
        // navegador de las tabs del proyecto.
        "run.approve" => run_approve(app, args),
        "browser.run" => browser_run(app, args),
        "canvas.run" => canvas_run(app, args),
        "android.run" => android_run(app, args),
        "ios.run" => ios_run(app, args),
        "user.ask" => user_ask(app, args),
        "forge.run" => crate::forge::tools::run(app, args),
        // Otra computadora por SSH: `ssh.tool` lo manda el MCP de un agente; `ssh.list` y
        // `ssh.run` son de la CLI.
        "ssh.tool" => crate::ssh::tools::run(app, args),
        "ssh.list" => crate::ssh::tools::cli_list(app),
        "ssh.run" => crate::ssh::tools::cli_run(app, args),
        "mcp.cancel" => {
            if let Some(id) = args.get("callId").and_then(Value::as_str) {
                crate::ipc::cancel::cancel(id);
            }
            Ok(serde_json::json!({}))
        }
        "run.roster" => run_orchestrate(app, "run.roster", args),
        "run.plan" => run_orchestrate(app, "run.plan", args),
        "run.addTask" => run_orchestrate(app, "run.addTask", args),
        "run.status" => run_orchestrate(app, "run.status", args),
        "run.result" => run_orchestrate(app, "run.result", args),
        "run.await" => run_orchestrate(app, "run.await", args),
        "run.addFact" => run_orchestrate(app, "run.addFact", args),
        "run.facts" => run_orchestrate(app, "run.facts", args),
        "run.cancelTask" => run_orchestrate(app, "run.cancelTask", args),
        "run.rerouteTask" => run_orchestrate(app, "run.rerouteTask", args),
        // Extensiones: la CLI (`ccode ext`) y el puente MCP de cada una (`ccode mcp --ext`).
        "ext.tools" => crate::extensions::run(app, command, args),
        "ext.call" => crate::extensions::run(app, command, args),
        "ext.list" => crate::extensions::run(app, command, args),
        "ext.dev" => crate::extensions::run(app, command, args),
        "ext.enable" => crate::extensions::run(app, command, args),
        "ext.disable" => crate::extensions::run(app, command, args),
        "ext.remove" => crate::extensions::run(app, command, args),
        "ext.restart" => crate::extensions::run(app, command, args),
        "ext.logs" => crate::extensions::run(app, command, args),
        "ext.run" => crate::extensions::run(app, command, args),
        "ext.search" => crate::extensions::run(app, command, args),
        "ext.catalog" => crate::extensions::run(app, command, args),
        "ext.install" => crate::extensions::run(app, command, args),
        "ext.update" => crate::extensions::run(app, command, args),
        "ext.registries" => crate::extensions::run(app, command, args),
        "app.status" => app_status(app),
        // Subprocesos: los procesos largos que un agente (o la CLI) le pide a la app que
        // corra por él. Cada uno ve los de su workspace.
        "lsp.diagnostics" => crate::lsp::agent::handle(app, command, args),
        "lsp.hover" => crate::lsp::agent::handle(app, command, args),
        "lsp.definition" => crate::lsp::agent::handle(app, command, args),
        "lsp.references" => crate::lsp::agent::handle(app, command, args),
        "lsp.symbols" => crate::lsp::agent::handle(app, command, args),
        "proc.start" => crate::procs::handle(app, command, args),
        "proc.list" => crate::procs::handle(app, command, args),
        "proc.output" => crate::procs::handle(app, command, args),
        "proc.wait" => crate::procs::handle(app, command, args),
        "proc.send" => crate::procs::handle(app, command, args),
        "proc.stop" => crate::procs::handle(app, command, args),
        "proc.restart" => crate::procs::handle(app, command, args),
        other => Err(format!("Comando desconocido: {other}")),
    };

    match result {
        Ok(data) => Response::ok(data),
        Err(e) => Response::err(e),
    }
}
