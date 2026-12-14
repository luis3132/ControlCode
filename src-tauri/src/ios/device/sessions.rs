//! Las pantallas que espejan un aparato físico y la sesión de cada uno.
//!
//! Una sesión por aparato, compartida por las pantallas que lo muestran (dos ventanas, o un agente que lo usa
//! mientras la persona mira). Solo espeja mientras alguna está a la vista; sin nadie mirando por un rato, para
//! (ver `model::IDLE_GRACE`).

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::model::{self, PhysicalDevice};
use super::native::view::Presenter;
use super::session::{self, InputTx, Session, Status};

/// Cuánto vale la última lista del `devicectl`: cada una lanza un proceso que tarda cerca de un segundo, y la
/// vista pregunta seguido.
const LIST_EVERY: Duration = Duration::from_secs(8);

#[derive(Default)]
struct State {
    /// Pantalla → (aparato, a la vista).
    screens: HashMap<String, (String, bool)>,
    sessions: HashMap<String, Session>,
    /// La última lista, con el IPv6 del túnel (el helper lo usa si CoreDevice no lo dice) y la familia de cada uno.
    listed: Option<(Instant, Vec<PhysicalDevice>)>,
}

impl State {
    fn visible(&self, device: &str) -> bool {
        self.screens.values().any(|(d, v)| d == device && *v)
    }

    fn known(&self, device: &str) -> Option<&PhysicalDevice> {
        self.listed.as_ref()?.1.iter().find(|d| d.id == device)
    }
}

static STATE: LazyLock<Mutex<State>> = LazyLock::new(Default::default);

fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Los iPhone y iPad físicos que conoce CoreDevice. `fresh` = preguntar de nuevo aunque la lista sea reciente.
pub fn devices(fresh: bool) -> Result<Vec<PhysicalDevice>, String> {
    if !fresh {
        if let Some((at, list)) = &state().listed {
            if at.elapsed() < LIST_EVERY {
                return Ok(list.clone());
            }
        }
    }
    let file = crate::ios::temp_file("devices", "json");
    let path = file.to_string_lossy().into_owned();
    let out = crate::ios::output(
        "/usr/bin/xcrun",
        &["devicectl", "list", "devices", "--quiet", "--json-output", &path],
        Duration::from_secs(20),
    );
    let json = std::fs::read_to_string(&file);
    let _ = std::fs::remove_file(&file);
    out?;
    let list = model::parse_devicectl(&json.map_err(|e| format!("devicectl: {e}"))?)?;
    state().listed = Some((Instant::now(), list.clone()));
    Ok(list)
}

/// La pantalla `id` pasa a mostrar `device`: abre la sesión del aparato, si es la primera. Devuelve los cuadros y
/// por dónde mandarle entrada.
pub fn open(app: &AppHandle, id: &str, device: &str, visible: bool) -> Result<(Arc<Presenter>, InputTx), String> {
    let identifier = model::physical_identifier(device).ok_or(model::NOT_PHYSICAL)?.to_string();
    let mut s = state();
    // La pantalla cambió de aparato: el anterior puede haber quedado sin nadie.
    if let Some((old, _)) = s.screens.insert(id.to_string(), (device.to_string(), visible)) {
        if old != device {
            settle(&mut s, &old);
        }
    }
    let tunnel = s.known(device).and_then(|d| d.tunnel_ip.clone());
    let any = s.visible(device);
    let session = s
        .sessions
        .entry(device.to_string())
        .or_insert_with(|| session::start(app.clone(), device.to_string(), identifier, tunnel, any));
    session.want(any);
    Ok((session.presenter.clone(), session.input()))
}

/// El id de la "pantalla" que usa un agente mientras actúa: sin nadie mirando, el aparato también tiene que espejar
/// para la foto y para que el toque sepa el tamaño de la pantalla.
fn agent_screen(device: &str) -> String {
    format!("agent:{device}")
}

/// La sesión del aparato para un agente, ya conectada y con el toque listo (espera hasta `wait`). Abre una si no
/// hay; `release` la suelta (para sola después de un rato sin nadie mirando).
pub fn agent(app: &AppHandle, device: &str, wait: Duration) -> Result<(InputTx, Status, Arc<Presenter>, String), String> {
    match session::unavailable() {
        Some("xcode") => return Err(model::NEEDS_XCODE.into()),
        Some(_) => return Err(model::NO_HELPER.into()),
        None => {}
    }
    let (presenter, input) = open(app, &agent_screen(device), device, true)?;
    let (waiter, family) = {
        let s = state();
        let session = s.sessions.get(device).ok_or("La sesión del aparato no se abrió.")?;
        (session.waiter(), s.known(device).map_or_else(|| "iphone".into(), |d| d.family.clone()))
    };
    // Espera fuera del candado del estado: las pantallas siguen actualizándose mientras el aparato conecta.
    let status = waiter.wait(wait)?;
    Ok((input, status, presenter, family))
}

/// El agente terminó: su "pantalla" sale de la vista (la sesión para después de un rato, si nadie más mira).
pub fn release(device: &str) {
    seen(&agent_screen(device), false);
}

pub fn seen(id: &str, visible: bool) {
    let mut s = state();
    let Some(device) = s.screens.get_mut(id).map(|entry| {
        entry.1 = visible;
        entry.0.clone()
    }) else {
        return;
    };
    settle(&mut s, &device);
}

pub fn close(id: &str) {
    let mut s = state();
    if let Some((device, _)) = s.screens.remove(id) {
        settle(&mut s, &device);
    }
}

/// Le dice a la sesión del aparato si alguien mira; sin ninguna pantalla, para (y para el stream en el aparato).
fn settle(s: &mut State, device: &str) {
    if !s.screens.values().any(|(d, _)| d == device) {
        if let Some(session) = s.sessions.remove(device) {
            session.stop();
        }
        return;
    }
    let any = s.visible(device);
    if let Some(session) = s.sessions.get(device) {
        session.want(any);
    }
}

pub fn status(device: &str) -> Option<Status> {
    state().sessions.get(device).map(Session::status)
}

pub fn stop_all() {
    let mut s = state();
    for (_, session) in s.sessions.drain() {
        session.stop();
    }
    s.screens.clear();
}
