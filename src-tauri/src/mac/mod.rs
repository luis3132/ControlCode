//! Lo que hace que la app se comporte como una de macOS: la barra de menú, el Centro de
//! Notificaciones y el color de acento del sistema. Los avisos y el acento se piden por
//! `desktop`, que es común a las tres plataformas.
//!
//! Los comandos existen en todas las plataformas (el registro de comandos es uno solo), pero
//! fuera de macOS no hacen nada: la interfaz ni los llama.

#[cfg(target_os = "macos")]
pub mod accent;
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
