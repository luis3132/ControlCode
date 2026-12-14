//! Lo que se hace en un iPhone o iPad físico: tocar, deslizar, escribir, botones, gestos del sistema y la foto de
//! la pantalla (por la sesión de espejo), y abrir, cerrar o instalar apps (por `devicectl`, público).
//!
//! Cada operación de entrada se asegura una sesión conectada con el toque listo (el helper solo manda HID mientras
//! el video está abierto) y le manda las líneas al helper, que las ejecuta en orden. Las coordenadas son puntos de
//! iOS, como en el simulador.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tauri::AppHandle;

use super::model::{self, Edge, TouchPhase};
use super::native::view::Presenter;
use super::session::{InputTx, Status};
use super::sessions;
use crate::ios::simulator::model::App;

/// Cuánto esperar a que el aparato quede listo para el toque (abrir el túnel y el video lleva de 1 a 8 s por Wi-Fi).
const READY_WAIT: Duration = Duration::from_secs(20);
const QUICK: Duration = Duration::from_secs(40);
/// Instalar una app grande por Wi-Fi lleva minutos.
const INSTALL: Duration = Duration::from_secs(280);

/// La sesión lista para una acción; al soltarla, deja de contar como alguien mirando.
struct Ready {
    input: InputTx,
    status: Status,
    presenter: Arc<Presenter>,
    family: String,
    device: String,
}

impl Ready {
    fn points(&self) -> Result<(f64, f64), String> {
        let d = self.status.display.ok_or("Todavía no se conoce el tamaño de la pantalla del aparato.")?;
        Ok(model::display_points((d.w, d.h), &self.family))
    }
}

impl Drop for Ready {
    fn drop(&mut self) {
        sessions::release(&self.device);
    }
}

fn ready(app: &AppHandle, device: &str) -> Result<Ready, String> {
    let (input, status, presenter, family) = sessions::agent(app, device, READY_WAIT)?;
    Ok(Ready { input, status, presenter, family, device: device.to_string() })
}

fn pause(ms: u64) {
    // El ritmo del dedo: el HID no tiene reloj propio, e iOS lee la velocidad del arrastre por el intervalo.
    std::thread::park_timeout(Duration::from_millis(ms));
}

pub fn points(app: &AppHandle, device: &str) -> Result<(f64, f64), String> {
    ready(app, device)?.points()
}

/// Un toque en (x, y) puntos de iOS: baja, se queda `ms` y sube.
pub fn tap(app: &AppHandle, device: &str, x: f64, y: f64, ms: u64) -> Result<(), String> {
    let r = ready(app, device)?;
    let p = model::point_ratio(x, y, r.points()?)?;
    r.input.send(vec![model::touch_line(TouchPhase::Start, p, None, Edge::None)]);
    pause(ms);
    r.input.send(vec![model::touch_line(TouchPhase::End, p, None, Edge::None)]);
    Ok(())
}

/// Un arrastre de `from` a `to` en `ms`; `hold` = cuánto se queda quieto el dedo al final antes de soltar.
pub(crate) fn drag(input: &InputTx, from: (f64, f64), to: (f64, f64), ms: u64, edge: Edge, hold: u64) {
    let steps = (ms / 16).clamp(4, 120) as u32;
    let lines = model::swipe_lines(from, to, steps, edge);
    let last = lines.len() - 1;
    for (i, line) in lines.into_iter().enumerate() {
        if i == last && hold > 0 {
            pause(hold);
        }
        input.send(vec![line]);
        if i < last {
            pause(16);
        }
    }
}

/// Desliza de un punto a otro en `ms` milisegundos (puntos de iOS).
pub fn swipe(app: &AppHandle, device: &str, from: (f64, f64), to: (f64, f64), ms: u64) -> Result<(), String> {
    let r = ready(app, device)?;
    let size = r.points()?;
    let (a, b) = (model::point_ratio(from.0, from.1, size)?, model::point_ratio(to.0, to.1, size)?);
    drag(&r.input, a, b, ms, Edge::None, 0);
    Ok(())
}

pub fn type_text(app: &AppHandle, device: &str, text: &str) -> Result<(), String> {
    let lines = model::text_lines(text)?;
    ready(app, device)?.input.send(lines);
    Ok(())
}

pub fn key(app: &AppHandle, device: &str, name: &str) -> Result<(), String> {
    let lines = model::key_lines(name)?;
    ready(app, device)?.input.send(lines.to_vec());
    Ok(())
}

/// ⌘A: selecciona todo en el campo con foco.
pub fn select_all(app: &AppHandle, device: &str) -> Result<(), String> {
    ready(app, device)?.input.send(model::select_all_lines());
    Ok(())
}

/// Aprieta y suelta un botón físico (inicio, bloquear, volumen, silencio, Siri).
pub fn button(app: &AppHandle, device: &str, name: &str) -> Result<(), String> {
    let [down, up] = model::button_lines(name)?;
    let r = ready(app, device)?;
    r.input.send(vec![down]);
    pause(90);
    r.input.send(vec![up]);
    Ok(())
}

/// Un gesto del sistema: Centro de Control, Centro de Notificaciones, búsqueda, selector de apps o inicio.
pub fn gesture(app: &AppHandle, device: &str, name: &str) -> Result<(), String> {
    let g = model::gesture(name).ok_or_else(|| format!("Gesto desconocido: \"{name}\"."))?;
    let r = ready(app, device)?;
    drag(&r.input, g.from, g.to, g.ms, g.edge, g.hold_ms);
    Ok(())
}

/// El último cuadro del espejo (BGRA, sin los bordes del video), si es confiable.
pub fn frame(app: &AppHandle, device: &str) -> Result<Option<(Vec<u8>, usize, usize)>, String> {
    Ok(ready(app, device)?.presenter.snapshot())
}

/// La foto del `devicectl` (pública, cerca de 1 s), para cuando el espejo no tiene un cuadro confiable.
pub fn screenshot(device: &str, path: &Path) -> Result<(), String> {
    let identifier = identifier(device)?;
    devicectl(
        &["device", "capture", "screenshot", "--device", identifier, "--quiet", "--destination", &path.to_string_lossy()],
        QUICK,
    )?;
    if path.is_file() { Ok(()) } else { Err("El devicectl no dejó ninguna foto.".into()) }
}

fn identifier(device: &str) -> Result<&str, String> {
    model::physical_identifier(device).ok_or_else(|| model::NOT_PHYSICAL.into())
}

/// Las apps instaladas tal como las cuenta el `devicectl`.
fn installed(device: &str) -> Result<Vec<Value>, String> {
    let root = devicectl_json(&["device", "info", "apps", "--device", identifier(device)?, "--include-all-apps"])?;
    root.pointer("/result/apps")
        .and_then(Value::as_array)
        .cloned()
        .ok_or_else(|| "El devicectl no devolvió la lista de apps instaladas.".into())
}

/// Nombre y bundle id de cada app: la ruta de los contenedores no hace falta afuera.
pub fn apps(device: &str) -> Result<Vec<App>, String> {
    Ok(installed(device)?
        .iter()
        .filter_map(|app| {
            let bundle = app.get("bundleIdentifier").and_then(Value::as_str)?;
            let name = ["name", "displayName", "appName"].iter().find_map(|key| app.get(key).and_then(Value::as_str)).unwrap_or(bundle);
            Some(App { bundle: bundle.into(), name: name.into(), executable: String::new(), user: !bundle.starts_with("com.apple.") })
        })
        .collect())
}

pub fn launch(device: &str, bundle: &str) -> Result<(), String> {
    devicectl(&["device", "process", "launch", "--device", identifier(device)?, "--quiet", bundle], QUICK)
}

/// Termina el proceso de la app (el `devicectl` pide el PID, así que primero hay que encontrarlo). Devuelve
/// cuántos eran.
pub fn close(device: &str, bundle: &str) -> Result<usize, String> {
    let id = identifier(device)?;
    let apps = installed(device)?;
    let app = apps
        .iter()
        .find(|app| app.get("bundleIdentifier").and_then(Value::as_str) == Some(bundle))
        .ok_or_else(|| format!("La app {bundle} no está instalada en este aparato."))?;
    let app_url = path_field(app, &["url", "bundleURL", "bundleUrl", "applicationPath"]).map(device_path).unwrap_or_default();
    let processes = devicectl_json(&["device", "info", "processes", "--device", id])?;
    let rows = processes
        .pointer("/result/runningProcesses")
        .or_else(|| processes.pointer("/result/processes"))
        .and_then(Value::as_array)
        .ok_or("El devicectl no devolvió los procesos en ejecución.")?;
    let pids: BTreeSet<u64> = rows
        .iter()
        .filter(|process| {
            let declared = ["bundleIdentifier", "bundleID", "bundleId"].iter().find_map(|key| process.get(key).and_then(Value::as_str));
            declared == Some(bundle)
                || path_field(process, &["executable", "executablePath"])
                    .is_some_and(|path| model::is_app_executable(&device_path(path), &app_url, bundle))
        })
        .filter_map(|process| {
            let pid = process.get("processIdentifier").or_else(|| process.get("pid"))?;
            pid.as_u64().or_else(|| pid.as_str()?.parse().ok())
        })
        .collect();
    for pid in &pids {
        devicectl(&["device", "process", "terminate", "--device", id, "--quiet", "--pid", &pid.to_string()], QUICK)?;
    }
    Ok(pids.len())
}

/// Abre una URL con la app que la atienda en iOS, incluidos los esquemas propios de cada app.
pub fn open_url(device: &str, url: &str) -> Result<(), String> {
    devicectl(&["device", "process", "openURL", "--device", identifier(device)?, "--quiet", url], QUICK)
}

pub fn install(device: &str, app: &Path) -> Result<(), String> {
    devicectl(&["device", "install", "app", "--device", identifier(device)?, "--quiet", &app.to_string_lossy()], INSTALL)
}

pub fn uninstall(device: &str, bundle: &str) -> Result<(), String> {
    devicectl(&["device", "uninstall", "app", "--device", identifier(device)?, "--quiet", bundle], QUICK)
}

/// El `devicectl` representa algunas rutas como URL o como un objeto `{ path | url }`.
fn path_field<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| {
        let field = value.get(*key)?;
        field.as_str().or_else(|| ["path", "url"].iter().find_map(|nested| field.get(*nested).and_then(Value::as_str)))
    })
}

/// Pasa un `file://` a ruta; una ruta absoluta queda como vino del aparato.
fn device_path(raw: &str) -> String {
    reqwest::Url::parse(raw)
        .ok()
        .filter(|url| url.scheme() == "file")
        .and_then(|url| url.to_file_path().ok())
        .map_or_else(|| raw.to_string(), |path| path.to_string_lossy().into_owned())
}

fn devicectl_json(args: &[&str]) -> Result<Value, String> {
    let file = crate::ios::temp_file("devicectl", "json");
    let path = file.to_string_lossy().into_owned();
    let mut all = args.to_vec();
    all.extend(["--quiet", "--json-output", path.as_str()]);
    let done = devicectl(&all, QUICK);
    let raw = std::fs::read_to_string(&file);
    let _ = std::fs::remove_file(&file);
    done?;
    let raw = raw.map_err(|e| format!("No se pudo leer la respuesta del devicectl: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("El devicectl devolvió un JSON inválido: {e}"))
}

fn devicectl(args: &[&str], limit: Duration) -> Result<(), String> {
    let mut all = vec!["devicectl"];
    all.extend(args);
    crate::ios::output("/usr/bin/xcrun", &all, limit).map(|_| ()).map_err(|e| model::device_error_help(&e))
}
