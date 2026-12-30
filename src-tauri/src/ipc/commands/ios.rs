//! `ios.run`: un agente usando un simulador de iOS o un iPhone, desde las tools `ios_*`.
//!
//! El gemelo de `android`: el trabajo lo hace `crate::ios::agent`, y lo que se suma acá es la
//! ventana, para que aparezca la vista del proyecto y se dibuje cada toque con el color del
//! agente.

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use super::browser::{project_of_task, window_with_folder, window_with_tab};

pub(super) fn ios_run(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let request = args
        .get("request")
        .filter(|r| r.get("op").and_then(Value::as_str).is_some())
        .ok_or("Falta qué hacer en el dispositivo ('request.op')")?;
    let (tab, task) = (args.get("tabId").and_then(Value::as_str), args.get("taskId").and_then(Value::as_str));
    let cwd = match args.get("cwd").and_then(Value::as_str) {
        Some(cwd) => Some(cwd.to_string()),
        None => task.and_then(|id| project_of_task(app, id).ok()),
    };
    let owner = match (tab, task) {
        (Some(id), _) => Some(json!({ "kind": "tab", "id": id })),
        (None, Some(id)) => Some(json!({ "kind": "task", "id": id })),
        (None, None) => None,
    };

    let outcome = crate::ios::agent::run(app, request, tab.or(task).unwrap_or(""), cwd.as_deref())?;

    if let Some(udid) = &outcome.udid {
        let window = tab
            .and_then(|tab| window_with_tab(app, tab).ok().flatten())
            .or_else(|| cwd.as_deref().and_then(|c| window_with_folder(app, c).ok().flatten()));
        let open = json!({ "cwd": cwd, "udid": udid, "owner": owner });
        let _ = match &window {
            Some(label) => app.emit_to(label.as_str(), "ios-agent", &open),
            None => app.emit("ios-agent", &open),
        };
        for touch in &outcome.touches {
            let _ = app.emit("ios-touch", json!({ "touch": touch, "owner": owner }));
        }
    }

    let mut data = json!({ "text": outcome.text });
    if let Some((image, mime)) = outcome.image {
        data["image"] = json!(image);
        data["mime"] = json!(mime);
    }
    Ok(data)
}
