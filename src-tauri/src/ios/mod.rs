//! Ver y usar dispositivos Apple en macOS: los simuladores de iOS del Xcode y los iPhone y
//! iPad físicos. La persona desde su vista y los agentes desde las tools `ios_*`, igual que
//! con Android (`crate::android`).
//!
//! Es solo de macOS: en Linux y Windows [`available`] dice que no, y ni la vista ni las
//! tools aparecen. Lo que se puede probar sin una Mac (la lógica pura de cada parte) vive
//! en los `model.rs`, en `agent` y en `ocr`, y compila en todos los sistemas.
//!
//! El código que habla con Apple (`simulator`, `device` y el helper
//! `helpers/iphone-mirror`) viene de ADE-AGS (<https://github.com/tonalenar/ADE-AGS>,
//! Apache-2.0), adaptado. Cómo funciona y por qué cada API privada: `docs/IOS.md`.

pub mod agent;
pub mod commands;
mod capture;
pub mod device;
mod ocr;
mod ops;
pub mod simulator;
#[cfg(target_os = "macos")]
mod marks;

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

use serde::Serialize;

/// Lo que contesta todo cuando no hay con qué.
pub(crate) const ONLY_MAC: &str = "Los dispositivos Apple solo se pueden usar desde macOS, con el Xcode instalado.";

/// Un simulador, un iPhone o un iPad.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IosDevice {
    /// El UDID del simulador, o `device:<identificador>` en un aparato físico.
    pub udid: String,
    pub name: String,
    /// `iPhone 15 Pro Max`, en uno físico. En un simulador es lo mismo que el nombre.
    pub model: String,
    /// `iOS 27.0`.
    pub os: String,
    /// `iphone` o `ipad`.
    pub family: String,
    pub simulator: bool,
    /// Simulador: `shutdown`, `booting`, `booted`, `shuttingDown`. Físico: `ready`,
    /// `disconnected`, `untrusted` o `developerMode` (lo que le falta).
    pub state: String,
    /// La pantalla en puntos de iOS; `0` = todavía no se sabe.
    pub width: f64,
    pub height: f64,
}

impl IosDevice {
    /// Se puede usar ya.
    pub fn ready(&self) -> bool {
        matches!(self.state.as_str(), "booted" | "ready")
    }
}

/// Dónde está la carpeta Developer del Xcode elegido, o `None` si no hay Xcode. Las
/// Command Line Tools solas no alcanzan: no traen ni simuladores ni `devicectl`.
#[cfg(target_os = "macos")]
pub(crate) fn developer_dir() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    let chosen = output("/usr/bin/xcode-select", &["-p"], std::time::Duration::from_secs(5))
        .ok()
        .map(|out| PathBuf::from(String::from_utf8_lossy(&out.stdout).trim()));
    [chosen, Some(PathBuf::from("/Applications/Xcode.app/Contents/Developer"))]
        .into_iter()
        .flatten()
        .find(|dir| dir.join("usr/bin/simctl").is_file())
}

/// Si en este equipo se pueden usar dispositivos Apple: macOS con Xcode.
pub fn available() -> bool {
    #[cfg(target_os = "macos")]
    {
        developer_dir().is_some()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Corre un programa y devuelve su salida; si falla o tarda de más, por qué.
#[cfg(target_os = "macos")]
pub(crate) fn output(program: &str, args: &[&str], limit: std::time::Duration) -> Result<std::process::Output, String> {
    let name = std::path::Path::new(program).file_name().and_then(|n| n.to_str()).unwrap_or(program);
    let what = args.first().copied().unwrap_or("");
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    let out = crate::util::output_with_timeout(&mut cmd, limit).map_err(|e| format!("{name} {what}: {e}"))?;
    if out.status.success() {
        return Ok(out);
    }
    let why = String::from_utf8_lossy(&out.stderr);
    let why = if why.trim().is_empty() { String::from_utf8_lossy(&out.stdout) } else { why };
    Err(format!("{name} {what}: {}", why.trim()))
}

/// Una ruta nueva en la carpeta temporal.
#[cfg(target_os = "macos")]
pub(crate) fn temp_file(what: &str, extension: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("controlcode-ios-{what}-{}.{extension}", uuid::Uuid::new_v4()))
}

/// Cuándo tocó la persona cada pantalla por última vez.
static USER_TOUCH: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);

/// La persona tocó la pantalla de `udid`: lo llama la vista nativa en cada toque.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn user_touched(udid: &str) {
    if let Ok(mut map) = USER_TOUCH.lock() {
        map.insert(udid.to_string(), Instant::now());
    }
}

fn last_user_touch(udid: &str) -> Option<Instant> {
    USER_TOUCH.lock().ok()?.get(udid).copied()
}

/// Suelta todo al cerrar la app: los espejos de los aparatos físicos se paran (el helper
/// corta el stream en el aparato antes de salir). Los simuladores que prendió Control Code
/// se apagan solos con el proceso (`persist: NO`, ver `simulator::native::device::boot`).
pub fn stop_all() {
    #[cfg(target_os = "macos")]
    device::sessions::stop_all();
}
