//! La barra de menú. Los atajos con ⌘ son de acá y no de un oyente de teclado: macOS los
//! resuelve en el menú antes de que la tecla llegue al webview, terminal incluida.
//!
//! Lo que es de la interfaz (abrir una sección, cerrar una tab) se le manda a la ventana
//! enfocada con `cc-menu`; lo que es de la ventana o del sistema se hace acá.

use std::collections::HashMap;

use tauri::menu::{
    AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Wry};
use tauri_plugin_opener::OpenerExt;

/// Los menús de click derecho avisan por el mismo evento: esto separa los de la barra.
const PREFIX: &str = "cc:";
const REPO: &str = "https://github.com/luis3132/ControlCode";

#[derive(Clone, serde::Serialize)]
struct Action<'a> {
    label: &'a str,
    id: &'a str,
}

pub fn set(app: &AppHandle, labels: &HashMap<String, String>) -> tauri::Result<()> {
    // Un texto que falte muestra su clave: se nota, y no deja a la app sin menú.
    // Un `&` suelto es la marca de tecla de Windows y se borra: el que se lee va doble.
    let text = |key: &str| labels.get(key).map_or(key, String::as_str).replace('&', "&&");
    let item = |id: &str, accelerator: Option<&str>| {
        MenuItem::with_id(app, format!("{PREFIX}{id}"), text(id), true, accelerator)
    };
    let line = || PredefinedMenuItem::separator(app);

    let about = AboutMetadata {
        name: Some("Control Code".into()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };
    let app_menu = Submenu::with_items(app, "Control Code", true, &[
        &PredefinedMenuItem::about(app, Some(&text("about")), Some(about))?,
        &line()?,
        &item("settings", Some("Cmd+,"))?,
        &line()?,
        &PredefinedMenuItem::services(app, Some(&text("services")))?,
        &line()?,
        &PredefinedMenuItem::hide(app, Some(&text("hide")))?,
        &PredefinedMenuItem::hide_others(app, Some(&text("hideOthers")))?,
        &PredefinedMenuItem::show_all(app, Some(&text("showAll")))?,
        &line()?,
        &PredefinedMenuItem::quit(app, Some(&text("quit")))?,
    ])?;

    let file = Submenu::with_items(app, text("file"), true, &[
        &item("newAgent", Some("Cmd+T"))?,
        &item("newWindow", Some("Cmd+N"))?,
        &item("addFolder", Some("Cmd+O"))?,
        &line()?,
        &item("closeTab", Some("Cmd+W"))?,
        &item("closeWindow", Some("Cmd+Shift+W"))?,
    ])?;

    let edit = Submenu::with_items(app, text("edit"), true, &[
        &PredefinedMenuItem::undo(app, Some(&text("undo")))?,
        &PredefinedMenuItem::redo(app, Some(&text("redo")))?,
        &line()?,
        &PredefinedMenuItem::cut(app, Some(&text("cut")))?,
        &PredefinedMenuItem::copy(app, Some(&text("copy")))?,
        &PredefinedMenuItem::paste(app, Some(&text("paste")))?,
        &PredefinedMenuItem::select_all(app, Some(&text("selectAll")))?,
    ])?;

    let view = Submenu::with_items(app, text("view"), true, &[
        &item("leftPanel", None)?,
        &item("rightPanel", None)?,
        &line()?,
        &PredefinedMenuItem::fullscreen(app, Some(&text("fullscreen")))?,
    ])?;

    let tabs = Submenu::new(app, text("goToTab"), true)?;
    for n in 1..=9 {
        tabs.append(&item(&format!("tab{n}"), Some(&format!("Cmd+{n}")))?)?;
    }
    // Mismas letras que con Ctrl en Windows y Linux (ver `shortcuts.ts`).
    let go = Submenu::with_items(app, text("go"), true, &[
        &item("goto:/", Some("Cmd+Shift+H"))?,
        &item("goto:/sessions", Some("Cmd+Shift+E"))?,
        &item("goto:/skills", Some("Cmd+Shift+K"))?,
        &item("goto:/marketplace", Some("Cmd+Shift+M"))?,
        &item("goto:/fleet", Some("Cmd+Shift+F"))?,
        &item("goto:/processes", None)?,
        &item("goto:/forge", None)?,
        &item("goto:/extensions", None)?,
        &line()?,
        // Sin tecla a la vista: ⌃⇥ lo atiende la interfaz, igual en las tres plataformas.
        &item("nextTab", None)?,
        &item("prevTab", None)?,
        &tabs,
    ])?;

    let window = Submenu::with_id_and_items(app, WINDOW_SUBMENU_ID, text("window"), true, &[
        &PredefinedMenuItem::minimize(app, Some(&text("minimize")))?,
        &PredefinedMenuItem::maximize(app, Some(&text("zoom")))?,
    ])?;

    let help = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, text("help"), true, &[
        &item("shortcuts", None)?,
        &line()?,
        &item("releases", None)?,
        &item("repo", None)?,
        &item("issue", None)?,
    ])?;

    app.set_menu(Menu::with_items(app, &[&app_menu, &file, &edit, &view, &go, &window, &help])?)?;
    Ok(())
}

pub fn on_event(app: &AppHandle<Wry>, event: MenuEvent) {
    let Some(id) = event.id().as_ref().strip_prefix(PREFIX) else { return };
    let url = match id {
        "repo" => Some(REPO.to_string()),
        "releases" => Some(format!("{REPO}/releases")),
        "issue" => Some(format!("{REPO}/issues/new")),
        _ => None,
    };
    if let Some(url) = url {
        if let Err(e) = app.opener().open_url(url, None::<&str>) {
            eprintln!("[menu] no se pudo abrir el enlace: {e}");
        }
        return;
    }
    let Some(window) = target_window(app) else { return };
    if id == "closeWindow" {
        // Pasa por `CloseRequested`, igual que el botón rojo: guarda antes de cerrar.
        let _ = window.close();
        return;
    }
    let _ = app.emit("cc-menu", Action { label: window.label(), id });
}

/// La ventana enfocada; con todas minimizadas, cualquiera, para que ⌘N siga andando.
fn target_window(app: &AppHandle) -> Option<WebviewWindow> {
    let windows = app.webview_windows();
    windows.values().find(|w| w.is_focused().unwrap_or(false)).or_else(|| windows.values().next()).cloned()
}
