//! Lo que se hace con un simulador: la parte privada (prender, tocar, girar) la pone
//! `native`; lo público (abrir una app o una URL, instalar, leer el log) va por `simctl`.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use super::model;
pub use super::native::{boot, button, devices, key, orient, points, select_all, shutdown, swipe, tap, type_text};

const QUICK: Duration = Duration::from_secs(60);
/// Instalar una app grande lleva un rato.
const INSTALL: Duration = Duration::from_secs(280);

/// `xcrun simctl <args…>`.
fn simctl(args: &[&str], limit: Duration) -> Result<String, String> {
    let mut all = vec!["simctl"];
    all.extend(args);
    crate::ios::output("/usr/bin/xcrun", &all, limit).map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Espera a que iOS termine de arrancar (la pantalla aparece bastante antes).
pub fn boot_finished(udid: &str, limit: Duration) -> Result<(), String> {
    simctl(&["bootstatus", udid], limit).map(|_| ())
}

pub fn open_url(udid: &str, url: &str) -> Result<(), String> {
    simctl(&["openurl", udid, url], QUICK).map(|_| ())
}

pub fn launch(udid: &str, bundle: &str) -> Result<(), String> {
    simctl(&["launch", udid, bundle], QUICK).map(|_| ())
}

/// Cierra la app (como deslizarla afuera en el selector de apps).
pub fn close(udid: &str, bundle: &str) -> Result<(), String> {
    simctl(&["terminate", udid, bundle], QUICK).map(|_| ())
}

pub fn install(udid: &str, app: &Path) -> Result<(), String> {
    simctl(&["install", udid, &app.to_string_lossy()], INSTALL).map(|_| ())
}

pub fn uninstall(udid: &str, bundle: &str) -> Result<(), String> {
    simctl(&["uninstall", udid, bundle], QUICK).map(|_| ())
}

pub fn apps(udid: &str) -> Result<Vec<model::App>, String> {
    Ok(model::parse_listapps(&simctl(&["listapps", udid], QUICK)?))
}

/// El bundle id de la app de la persona que está corriendo (`None` = ninguna, o solo de Apple).
pub fn foreground_app(udid: &str) -> Result<Option<String>, String> {
    Ok(model::parse_foreground_app(&simctl(&["spawn", udid, "launchctl", "list"], QUICK)?))
}

/// El log de iOS de los últimos `seconds` segundos, con el filtro de `model::log_args`.
pub fn log(udid: &str, args: &[String]) -> Result<String, String> {
    let mut all = vec!["spawn", udid, "log", "show"];
    all.extend(args.iter().map(String::as_str));
    simctl(&all, QUICK)
}

/// La foto de la pantalla en un PNG, por el camino público.
pub fn screenshot(udid: &str, path: &Path) -> Result<(), String> {
    simctl(&["io", udid, "screenshot", &path.to_string_lossy()], QUICK).map(|_| ())
}

/// La orientación de cada simulador que giró Control Code. iOS no dice la suya por una API
/// pública: arranca en vertical (como prende el aparato) y sigue lo que se le mandó.
static ORIENTATIONS: LazyLock<Mutex<HashMap<String, u32>>> = LazyLock::new(Default::default);

/// La orientación actual (`UIDeviceOrientation`; 1 = vertical, la de quien nunca se giró).
pub fn orientation(udid: &str) -> u32 {
    ORIENTATIONS.lock().ok().and_then(|m| m.get(udid).copied()).unwrap_or(1)
}

/// Gira el simulador un cuarto de vuelta (`left`/`right`); devuelve la orientación nueva.
pub fn rotate(udid: &str, direction: &str) -> Result<u32, String> {
    let next = model::next_orientation(orientation(udid), direction)?;
    orient(udid, next)?;
    if let Ok(mut map) = ORIENTATIONS.lock() {
        map.insert(udid.to_string(), next);
    }
    Ok(next)
}

/// Olvida la orientación guardada (el simulador se apagó y vuelve en vertical).
pub fn forget_orientation(udid: &str) {
    if let Ok(mut map) = ORIENTATIONS.lock() {
        map.remove(udid);
    }
}
