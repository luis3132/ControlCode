//! Lo que hace que la app se comporte como una de macOS: la barra de menú, el Centro de
//! Notificaciones y el color de acento del sistema.
//!
//! Los comandos existen en todas las plataformas (el registro de comandos es uno solo), pero
//! fuera de macOS no hacen nada: la interfaz ni los llama.

#[cfg(target_os = "macos")]
mod accent;
#[cfg(target_os = "macos")]
pub mod menu;
#[cfg(target_os = "macos")]
pub mod notify;

use std::collections::HashMap;

/// Arma la barra de menú con los textos en el idioma de la Mac. La interfaz la llama al
/// arrancar: las traducciones viven allá.
#[tauri::command]
pub fn mac_set_menu(app: tauri::AppHandle, labels: HashMap<String, String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return menu::set(&app, &labels).map_err(|e| e.to_string());
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, labels);
        Ok(())
    }
}

/// Un aviso en el Centro de Notificaciones. `key` identifica lo que pasó: si dos ventanas
/// avisan lo mismo, sale una sola vez. `target` vuelve a `window` si la persona lo toca.
#[tauri::command]
pub fn mac_notify(key: String, title: String, body: String, window: String, target: String) {
    #[cfg(target_os = "macos")]
    notify::send(key, title, body, window, target);
    #[cfg(not(target_os = "macos"))]
    let _ = (key, title, body, window, target);
}

/// El color de acento de Ajustes del Sistema, como `#rrggbb`.
#[tauri::command]
pub fn mac_accent_color() -> Option<String> {
    #[cfg(target_os = "macos")]
    return accent::hex();
    #[cfg(not(target_os = "macos"))]
    None
}
