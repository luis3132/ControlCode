//! Lo que pide un agente con las tools `ios_*`: leer la pantalla de un simulador o de un
//! iPhone y usarlo como una persona, además de lo que una persona haría desde la Mac (prender
//! simuladores, instalar y abrir apps, leer el log).
//!
//! Es el gemelo de `crate::android::agent`, con dos diferencias que vienen de iOS: la pantalla
//! se lee por OCR (ver `ocr`) y las coordenadas son puntos de iOS, no píxeles.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

use super::ocr::{self, Target};
use super::ops::{self, Action};
use super::simulator::model;
use super::{capture, IosDevice};

/// Un gesto sobre la pantalla, para dibujarlo en la vista con el color de quien lo hizo. En
/// proporción de la pantalla como se ve (0..1): la vista no sabe de puntos.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Touch {
    pub udid: String,
    /// `tap`, `hold`, `swipe`, `key` o `text`.
    pub kind: &'static str,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub x2: Option<f64>,
    pub y2: Option<f64>,
    /// La tecla o el texto, para mostrarlo.
    pub label: Option<String>,
}

impl Touch {
    fn at(udid: &str, kind: &'static str, at: (f64, f64), points: (f64, f64)) -> Self {
        let (x, y) = ratio(at, points);
        Touch { udid: udid.into(), kind, x: Some(x), y: Some(y), x2: None, y2: None, label: None }
    }

    fn said(udid: &str, kind: &'static str, label: String) -> Self {
        Touch { udid: udid.into(), kind, x: None, y: None, x2: None, y2: None, label: Some(label) }
    }
}

fn ratio(at: (f64, f64), points: (f64, f64)) -> (f64, f64) {
    ((at.0 / points.0.max(1.0)).clamp(0.0, 1.0), (at.1 / points.1.max(1.0)).clamp(0.0, 1.0))
}

/// Lo que vuelve una operación.
#[derive(Debug, Default)]
pub struct Outcome {
    pub text: String,
    /// Una imagen en base64 y su tipo, para `ios_screenshot`.
    pub image: Option<(String, &'static str)>,
    /// El dispositivo sobre el que actuó.
    pub udid: Option<String>,
    pub touches: Vec<Touch>,
}

impl Outcome {
    fn text(udid: Option<&str>, text: impl Into<String>) -> Self {
        Outcome { text: text.into(), udid: udid.map(str::to_string), ..Outcome::default() }
    }
}

// ── Estado compartido ──────────────────────────────────────────

type ByName<V> = LazyLock<Mutex<HashMap<String, V>>>;

/// Los textos de la última lectura de cada dispositivo, para los refs.
static TARGETS: ByName<Vec<Target>> = LazyLock::new(Default::default);
/// El dispositivo que usó cada agente la última vez: con varios, sigue con ese.
static LAST_USED: ByName<String> = LazyLock::new(Default::default);
/// Cuándo se hizo algo por última vez en cada dispositivo: la pantalla tarda en reaccionar.
static LAST_ACTION: ByName<Instant> = LazyLock::new(Default::default);
/// El dispositivo que la persona está mirando en su vista.
static PREFERRED: Mutex<Option<String>> = Mutex::new(None);

fn with<V, R>(cell: &ByName<V>, f: impl FnOnce(&mut HashMap<String, V>) -> R) -> R {
    f(&mut cell.lock().unwrap_or_else(|e| e.into_inner()))
}

/// La vista eligió este dispositivo (o ninguno).
pub fn set_preferred(udid: Option<String>) {
    *PREFERRED.lock().unwrap_or_else(|e| e.into_inner()) = udid;
}

// ── Pedido ─────────────────────────────────────────────────────

fn s<'a>(r: &'a Value, key: &str) -> Option<&'a str> {
    r.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty())
}

fn n(r: &Value, key: &str) -> Option<f64> {
    r.get(key).and_then(|v| v.as_f64().or_else(|| v.as_str()?.trim().parse().ok())).filter(|v| v.is_finite())
}

fn b(r: &Value, key: &str) -> bool {
    r.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// El dispositivo que se llama así, por id o por nombre. Con el mismo modelo en dos iOS, el
/// que esté listo.
fn named<'a>(all: &'a [IosDevice], wanted: &str) -> Result<&'a IosDevice, String> {
    let wanted_lower = wanted.to_lowercase();
    let mut found: Vec<&IosDevice> = all
        .iter()
        .filter(|d| {
            d.udid.eq_ignore_ascii_case(wanted) || d.name.to_lowercase() == wanted_lower || (!d.simulator && d.model.to_lowercase() == wanted_lower)
        })
        .collect();
    found.sort_by_key(|d| !d.ready());
    found.first().copied().ok_or_else(|| format!("There is no device '{wanted}'. {}", describe(all)))
}

/// El dispositivo sobre el que actuar.
///
/// Con uno solo listo, ese. Con varios: el que se pidió, o el que este agente venía usando, o
/// el que la persona tiene en su vista. Si no se puede saber, se lo pregunta en vez de
/// adivinar: tocar el teléfono equivocado no se deshace.
fn choose<'a>(all: &'a [IosDevice], wanted: Option<&str>, recent: &[String]) -> Result<&'a IosDevice, String> {
    let ready: Vec<&IosDevice> = all.iter().filter(|d| d.ready()).collect();
    let chosen = match (wanted, ready.as_slice()) {
        (Some(wanted), _) => named(all, wanted)?,
        (None, []) => return Err(format!("No device is ready. {}", describe(all))),
        (None, [one]) => one,
        (None, many) => recent
            .iter()
            .find_map(|udid| many.iter().find(|d| &d.udid == udid))
            .ok_or_else(|| format!("Several devices are ready; say which one with `device`. {}", describe(all)))?,
    };
    if chosen.ready() {
        Ok(chosen)
    } else {
        Err(format!("{} is not ready: {}", chosen.name, hint(chosen)))
    }
}

/// Qué le falta a un dispositivo que no está listo.
fn hint(d: &IosDevice) -> &'static str {
    match d.state.as_str() {
        "shutdown" => "it is shut down. Boot it with ios_simulator.",
        "booting" => "it is still booting. Try again in a moment.",
        "shuttingDown" => "it is shutting down.",
        "untrusted" => "ask the user to unlock it and tap Trust.",
        "developerMode" => "ask the user to turn on Developer Mode (Settings > Privacy & Security).",
        _ => "it is not connected. Ask the user to plug it in, or to unlock it on the same Wi-Fi.",
    }
}

/// Los que sirven primero, y de los simuladores apagados solo los nombres: un Xcode trae
/// decenas.
fn describe(all: &[IosDevice]) -> String {
    let (off, on): (Vec<&IosDevice>, Vec<&IosDevice>) = all.iter().partition(|d| d.simulator && d.state == "shutdown");
    let mut out = String::new();
    if !on.is_empty() {
        let list: Vec<String> = on.iter().map(|d| format!("{} ({}, {}, {})", d.udid, d.name, d.os, d.state)).collect();
        out.push_str(&format!("Devices: {}. ", list.join("; ")));
    }
    if !off.is_empty() {
        let mut names: Vec<String> = off.iter().map(|d| format!("{} ({})", d.name, d.os)).collect();
        names.dedup();
        out.push_str(&format!("Simulators that can be booted with ios_simulator: {}.", names.join(", ")));
    }
    if out.is_empty() {
        out.push_str("There are no simulators (the user can add one in Xcode) and no iPhone or iPad is connected.");
    }
    out.trim_end().to_string()
}

fn pick(request: &Value, actor: &str) -> Result<IosDevice, String> {
    let all = ops::devices(false)?;
    let last = with(&LAST_USED, |m| m.get(actor).cloned());
    let preferred = PREFERRED.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let recent: Vec<String> = [last, preferred].into_iter().flatten().collect();
    let chosen = choose(&all, s(request, "device"), &recent)?.clone();
    with(&LAST_USED, |m| m.insert(actor.to_string(), chosen.udid.clone()));
    Ok(chosen)
}

/// Dónde y a quién se le hace un pedido.
struct Use<'a> {
    app: &'a AppHandle,
    device: &'a IosDevice,
    request: &'a Value,
}

impl Use<'_> {
    fn udid(&self) -> &str {
        &self.device.udid
    }

    fn act(&self, action: Action) -> Result<(), String> {
        let done = ops::act(self.app, self.udid(), action);
        with(&LAST_ACTION, |m| m.insert(self.udid().to_string(), Instant::now()));
        done
    }

    fn says(&self, text: impl Into<String>) -> Outcome {
        Outcome::text(Some(self.udid()), text)
    }

    // ── Lectura de la pantalla ─────────────────────────────────

    /// La pantalla, ya quieta después de lo último que se hizo: recién tocado un botón, la foto
    /// sale de la pantalla anterior o de la mitad de la animación.
    fn settled(&self) -> Result<(image::RgbImage, (f64, f64)), String> {
        const REACT: Duration = Duration::from_millis(500);
        const SETTLE: Duration = Duration::from_millis(1500);
        let since = with(&LAST_ACTION, |m| m.get(self.udid()).map(Instant::elapsed));
        if let Some(since) = since.filter(|s| *s < REACT) {
            std::thread::sleep(REACT - since);
        }
        let mut frame = ops::frame(self.app, self.device)?;
        if since.is_some_and(|s| s < SETTLE * 2) {
            let deadline = Instant::now() + SETTLE;
            while Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(200));
                let next = ops::frame(self.app, self.device)?;
                let moving = capture::changed(&capture::digest(&frame.0), &capture::digest(&next.0));
                frame = next;
                if !moving {
                    break;
                }
            }
        }
        Ok(frame)
    }

    fn read(&self) -> Result<(Vec<Target>, (f64, f64)), String> {
        let (image, points) = self.settled()?;
        let targets = ocr::targets(ocr::read(&image)?, points);
        with(&TARGETS, |m| m.insert(self.udid().to_string(), targets.clone()));
        Ok((targets, points))
    }

    fn snapshot(&self) -> Result<Outcome, String> {
        let (targets, (w, h)) = self.read()?;
        let current = ops::foreground_app(self.udid()).ok().flatten();
        let mut out = format!(
            "{} ({}) — {}{}, screen {w:.0}x{h:.0} points\n",
            self.device.name,
            self.udid(),
            self.device.os,
            current.map(|c| format!(", app {c}")).unwrap_or_default(),
        );
        if targets.is_empty() {
            out.push_str("There is no text on the screen. Use ios_screenshot to see it and tap by coordinates.");
        } else {
            out.push_str(&ocr::render(&targets));
            out.push_str(
                "\n\nThis is the text found by looking at the screen: icons, switches and pictures without text are not \
listed (use ios_screenshot for those). Act with the refs (ios_tap ref=\"i3\") or by coordinates (the @x,y center \
of each text).",
            );
        }
        Ok(self.says(out))
    }

    fn screenshot(&self) -> Result<Outcome, String> {
        let (image, (w, h)) = self.settled()?;
        let max = n(self.request, "max").map_or(1280, |m| m.clamp(320.0, 2000.0) as u32);
        let (jpeg, width, height) = capture::jpeg(&image, max)?;
        let text = format!(
            "Screen {w:.0}x{h:.0} points, shown at {width}x{height}. Tools take iOS points: multiply what you measure on \
this image by {:.3}.",
            w / f64::from(width)
        );
        Ok(Outcome { image: Some((base64::engine::general_purpose::STANDARD.encode(jpeg), "image/jpeg")), ..self.says(text) })
    }

    /// Dónde actuar: un ref de la última lectura, un texto (busca en la pantalla de ahora) o
    /// coordenadas. Devuelve los bordes del elemento (o un punto) y cómo nombrarlo.
    fn locate(&self, request: &Value) -> Result<Option<([f64; 4], String)>, String> {
        if let Some(reference) = s(request, "ref") {
            let reference = reference.trim_start_matches('[').trim_end_matches(']');
            let found = with(&TARGETS, |m| m.get(self.udid()).and_then(|t| t.iter().find(|t| t.reference == reference).cloned()));
            let target = found.ok_or_else(|| {
                format!("There is no element {reference} in the last snapshot of this device. Take a new ios_snapshot.")
            })?;
            return Ok(Some((target.bounds, format!("{reference} \"{}\"", target.text))));
        }
        if let Some(text) = s(request, "text").or_else(|| s(request, "target")) {
            let (targets, _) = self.read()?;
            let target = ocr::find(&targets, text)
                .ok_or_else(|| format!("Nothing on screen says \"{text}\". Take an ios_snapshot to see what is there."))?;
            return Ok(Some((target.bounds, format!("\"{}\"", target.text))));
        }
        match (n(request, "x"), n(request, "y")) {
            (Some(x), Some(y)) => Ok(Some(([x, y, x, y], format!("{x:.0},{y:.0}")))),
            (None, None) => Ok(None),
            _ => Err("Give both x and y.".into()),
        }
    }

    // ── Usarlo ─────────────────────────────────────────────────

    fn tap(&self) -> Result<Outcome, String> {
        let (bounds, name) = self.locate(self.request)?.ok_or("Say where to tap: `ref`, `text`, or `x` and `y`.")?;
        let at = ocr::center(bounds);
        let points = ops::points(self.app, self.udid())?;
        let hold = n(self.request, "hold_ms").map(|ms| ms.clamp(100.0, 10_000.0) as u64);
        let double = b(self.request, "double") && hold.is_none();
        let mut touches = Vec::new();
        for i in 0..if double { 2 } else { 1 } {
            if i > 0 {
                std::thread::sleep(Duration::from_millis(80));
            }
            self.act(Action::Tap { at, ms: hold.unwrap_or(60) })?;
            touches.push(Touch::at(self.udid(), if hold.is_some() { "hold" } else { "tap" }, at, points));
        }
        let verb = match hold {
            Some(ms) => format!("Long-pressed ({ms} ms)"),
            None if double => "Double-tapped".into(),
            None => "Tapped".into(),
        };
        Ok(Outcome { touches, ..self.says(format!("{verb} {name} at {:.0},{:.0}.", at.0, at.1)) })
    }

    fn swipe(&self) -> Result<Outcome, String> {
        let r = self.request;
        let ms = n(r, "duration_ms").map_or(300, |ms| ms.clamp(50.0, 5000.0) as u64);
        let points = ops::points(self.app, self.udid())?;
        let exact = (n(r, "from_x"), n(r, "from_y"), n(r, "to_x"), n(r, "to_y"));
        let (from, to) = if let (Some(x1), Some(y1), Some(x2), Some(y2)) = exact {
            ((x1, y1), (x2, y2))
        } else {
            let direction = s(r, "direction").ok_or("Give a `direction` (up, down, left, right) or from_x/from_y/to_x/to_y.")?;
            // Un texto es un renglón: se desliza a su altura si es de costado, y en toda la pantalla si no.
            let around = self.locate(r)?.map(|(bounds, _)| ocr::center(bounds));
            scroll_path(points, around, direction, n(r, "amount").unwrap_or(0.7)).ok_or("`direction` must be up, down, left or right.")?
        };
        self.act(Action::Swipe { from, to, ms })?;
        let (x2, y2) = ratio(to, points);
        let touch = Touch { x2: Some(x2), y2: Some(y2), ..Touch::at(self.udid(), "swipe", from, points) };
        let what = s(r, "direction").map_or_else(String::new, |d| format!(" (scroll {d})"));
        Ok(Outcome {
            touches: vec![touch],
            ..self.says(format!("Swiped from {:.0},{:.0} to {:.0},{:.0}{what}.", from.0, from.1, to.0, to.1))
        })
    }

    fn type_text(&self) -> Result<Outcome, String> {
        let text = self.request.get("text").and_then(Value::as_str).unwrap_or("");
        let mut touches = Vec::new();
        let mut said = Vec::new();
        // Primero tocar el campo, si se dijo cuál.
        if let Some((bounds, name)) = self.locate(&json!({ "ref": self.request.get("ref"), "target": self.request.get("target") }))? {
            let at = ocr::center(bounds);
            self.act(Action::Tap { at, ms: 60 })?;
            touches.push(Touch::at(self.udid(), "tap", at, ops::points(self.app, self.udid())?));
            said.push(format!("tapped {name}"));
            std::thread::sleep(Duration::from_millis(400));
        }
        if b(self.request, "clear") {
            self.act(Action::SelectAll)?;
            self.act(Action::Key("delete"))?;
            said.push("cleared the field".into());
        }
        let (typeable, skipped) = typeable(text);
        if !typeable.is_empty() {
            self.act(Action::Type(&typeable))?;
            said.push(format!("typed {} characters", typeable.chars().count()));
            touches.push(Touch::said(self.udid(), "text", typeable.chars().take(40).collect()));
        }
        if b(self.request, "submit") {
            self.act(Action::Key("enter"))?;
            said.push("pressed enter".into());
        }
        let mut out = if said.is_empty() { "Nothing to type.".to_string() } else { capitalize(&said.join(", ")) + "." };
        if !skipped.is_empty() {
            out.push_str(&format!(
                " These characters are not on the device's hardware keyboard and were left out: {skipped}. Ask the user to \
type them, or write the text without them."
            ));
        }
        Ok(Outcome { touches, ..self.says(out) })
    }

    /// Teclas del teclado o botones del aparato, uno atrás del otro.
    fn press(&self, field: &str, usage: &str, press: impl Fn(&str) -> Result<(), String>) -> Result<Outcome, String> {
        let names = list(self.request.get(field));
        if names.is_empty() {
            return Err(usage.into());
        }
        for (i, name) in names.iter().enumerate() {
            if i > 0 {
                std::thread::sleep(Duration::from_millis(120));
            }
            press(name)?;
        }
        let touch = Touch::said(self.udid(), "key", names.join(" "));
        Ok(Outcome { touches: vec![touch], ..self.says(format!("Pressed {}.", names.join(", "))) })
    }

    fn key(&self) -> Result<Outcome, String> {
        self.press("key", "Say which `key`: enter, delete, escape, tab, space, up, down, left or right.", |k| self.act(Action::Key(k)))
    }

    fn button(&self) -> Result<Outcome, String> {
        const USAGE: &str = "Say which `button`: home, lock or siri; rotate_left or rotate_right on a simulator; on a real \
device also volume_up, volume_down, mute, control_center, notification_center, spotlight or app_switcher.";
        self.press("button", USAGE, |name| match name {
            "rotate_left" => ops::rotate(self.app, self.udid(), "left").map(|_| ()),
            "rotate_right" => ops::rotate(self.app, self.udid(), "right").map(|_| ()),
            _ => self.act(Action::Button(name)),
        })
    }

    // ── Apps y log ─────────────────────────────────────────────

    fn bundle(&self) -> Result<&str, String> {
        let bundle = s(self.request, "bundle").ok_or("Say which `bundle` (e.g. com.example.app).")?;
        model::check_bundle(bundle)?;
        Ok(bundle)
    }

    fn app(&self) -> Result<Outcome, String> {
        let text = match s(self.request, "action").unwrap_or("current") {
            "launch" | "open" | "start" => {
                let bundle = self.bundle()?;
                self.act(Action::Launch(bundle))?;
                format!("Launched {bundle}.")
            }
            "stop" | "close" => {
                let bundle = self.bundle()?;
                self.act(Action::Close(bundle))?;
                format!("Stopped {bundle}.")
            }
            "open_url" | "url" | "deeplink" => {
                let url = s(self.request, "url").ok_or("Give the `url` (a web address or a deep link like myapp://screen).")?;
                let url = model::normalize_url(url)?;
                self.act(Action::OpenUrl(&url))?;
                format!("Opened {url}.")
            }
            "list" => {
                let all = b(self.request, "all");
                let filter = s(self.request, "filter").map(str::to_lowercase);
                let apps: Vec<String> = ops::apps(self.udid())?
                    .into_iter()
                    .filter(|a| all || a.user)
                    .map(|a| format!("{} ({})", a.bundle, a.name))
                    .filter(|line| filter.as_deref().is_none_or(|f| line.to_lowercase().contains(f)))
                    .collect();
                if apps.is_empty() {
                    "No apps match.".into()
                } else {
                    let note = if all { "" } else { " (user-installed; all=true for system ones too)" };
                    format!("{} apps{note}:\n{}", apps.len(), apps.join("\n"))
                }
            }
            "current" if !self.device.simulator => "iOS does not say which app is open on a real device: look at it with ios_snapshot.".into(),
            "current" => match ops::foreground_app(self.udid())? {
                Some(bundle) => format!("Running: {bundle}"),
                None => "No app is running: the home screen is showing.".into(),
            },
            other => return Err(format!("Unknown action '{other}': use launch, stop, open_url, list or current.")),
        };
        Ok(self.says(text))
    }

    fn install(&self, cwd: Option<&str>) -> Result<Outcome, String> {
        let text = match s(self.request, "action").unwrap_or("install") {
            "install" => {
                let raw = s(self.request, "path").ok_or("Give the `path` of the .app (or the .ipa, on a real device).")?;
                let path = match cwd {
                    Some(cwd) if Path::new(raw).is_relative() => Path::new(cwd).join(raw),
                    _ => Path::new(raw).to_path_buf(),
                };
                if !path.exists() {
                    return Err(format!("There is nothing at {}.", path.display()));
                }
                self.act(Action::Install(&path))?;
                format!("Installed {}.", path.display())
            }
            "uninstall" => {
                let bundle = self.bundle()?;
                self.act(Action::Uninstall(bundle))?;
                format!("Uninstalled {bundle}.")
            }
            other => return Err(format!("Unknown action '{other}': use install or uninstall.")),
        };
        Ok(self.says(text))
    }

    fn wait(&self) -> Result<Outcome, String> {
        let timeout = Duration::from_secs_f64(n(self.request, "timeout_s").unwrap_or(10.0).clamp(1.0, 60.0));
        let started = Instant::now();
        let wanted = s(self.request, "text");
        let gone = b(self.request, "gone");
        let mut last: Option<Vec<u8>> = None;
        let mut read_at = started;
        loop {
            let (image, points) = ops::frame(self.app, self.device)?;
            let digest = capture::digest(&image);
            let still = last.as_deref().is_some_and(|l| !capture::changed(l, &digest));
            let took = started.elapsed().as_secs_f64();
            match wanted {
                None if still => return Ok(self.says(format!("The screen settled after {took:.1} s."))),
                // Con la pantalla igual no hace falta leerla de nuevo, que es lo caro; cada tanto sí, por si lo que
                // cambió era muy chico.
                Some(text) if !still || read_at.elapsed() > Duration::from_secs(2) => {
                    read_at = Instant::now();
                    let present = ocr::find(&ocr::targets(ocr::read(&image)?, points), text).is_some();
                    if present != gone {
                        let what = if gone { "disappeared" } else { "appeared" };
                        return Ok(self.says(format!("\"{text}\" {what} after {took:.1} s.")));
                    }
                }
                _ => {}
            }
            last = Some(digest);
            if started.elapsed() >= timeout {
                let secs = timeout.as_secs();
                return Err(match wanted {
                    None => format!("The screen kept changing for {secs} s."),
                    Some(text) if gone => format!("\"{text}\" is still on screen after {secs} s."),
                    Some(text) => format!("\"{text}\" did not appear after {secs} s."),
                });
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }

    fn log(&self) -> Result<Outcome, String> {
        let r = self.request;
        let seconds = n(r, "seconds").map_or(60, |v| v.clamp(1.0, 3600.0) as u64);
        let lines = n(r, "lines").map_or(200, |v| v.clamp(1.0, 2000.0) as usize);
        let app = match s(r, "bundle") {
            Some(_) => {
                let bundle = self.bundle()?;
                let known = ops::apps(self.udid())?.into_iter().find(|a| a.bundle == bundle);
                let known = known.ok_or_else(|| format!("{bundle} is not installed. Use ios_app action=list to find it."))?;
                Some((known.bundle, known.executable))
            }
            None => None,
        };
        let args = model::log_args(seconds, app.as_ref().map(|(b, e)| (b.as_str(), e.as_str())), b(r, "errors"), b(r, "debug"));
        let grep = match s(r, "grep") {
            Some(pattern) => Some(regex::Regex::new(&format!("(?i){pattern}")).map_err(|e| format!("Bad `grep`: {e}"))?),
            None => None,
        };
        Ok(self.says(tail(&ops::log(self.udid(), &args)?, grep.as_ref(), lines, 40_000)))
    }
}

/// El arrastre que muestra lo que hay más allá en esa dirección, en puntos: para ver lo de
/// abajo, el dedo sube. `around` = por dónde pasar, si se dijo.
fn scroll_path(points: (f64, f64), around: Option<(f64, f64)>, direction: &str, amount: f64) -> Option<((f64, f64), (f64, f64))> {
    let (w, h) = points;
    let amount = amount.clamp(0.1, 1.0);
    let (x, y) = around.unwrap_or((w / 2.0, h / 2.0));
    // Lejos de los bordes: ahí un arrastre es un gesto de iOS (volver, ir a inicio, el Centro de Control).
    let vertical = h * 0.7 * amount / 2.0;
    let horizontal = w * 0.8 * amount / 2.0;
    let (mid_x, mid_y) = (w / 2.0, h / 2.0);
    Some(match direction.to_lowercase().as_str() {
        "down" => ((x, mid_y + vertical), (x, mid_y - vertical)),
        "up" => ((x, mid_y - vertical), (x, mid_y + vertical)),
        "right" => ((mid_x + horizontal, y), (mid_x - horizontal, y)),
        "left" => ((mid_x - horizontal, y), (mid_x + horizontal, y)),
        _ => return None,
    })
}

/// Lo que se puede escribir con el teclado del aparato, y lo que no (una vez cada carácter).
fn typeable(text: &str) -> (String, String) {
    let mut skipped = String::new();
    let kept = text
        .chars()
        .filter(|c| {
            let ok = model::char_usage(*c).is_some();
            if !ok && *c != '\r' && !skipped.contains(*c) {
                skipped.push(*c);
            }
            ok
        })
        .collect();
    (kept, skipped)
}

/// `"home"`, `"home, lock"` o `["home", "lock"]`.
fn list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(list)) => list.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        Some(Value::String(one)) => one.split(',').map(|k| k.trim().to_string()).filter(|k| !k.is_empty()).collect(),
        _ => Vec::new(),
    }
}

fn capitalize(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// Las últimas `lines` líneas que cumplen, hasta `max` bytes: en un log importa el final.
fn tail(text: &str, grep: Option<&regex::Regex>, lines: usize, max: usize) -> String {
    let mut kept: Vec<&str> = Vec::new();
    let mut size = 0;
    let wanted = |l: &&str| !l.trim().is_empty() && !l.starts_with("Timestamp ") && grep.is_none_or(|re| re.is_match(l));
    for line in text.lines().rev().filter(wanted).take(lines) {
        size += line.len() + 1;
        if size > max {
            break;
        }
        kept.push(line);
    }
    kept.reverse();
    if kept.is_empty() { "(no lines)".into() } else { kept.join("\n") }
}

// ── Sin dispositivo elegido ────────────────────────────────────

fn devices_report(actor: &str) -> Result<Outcome, String> {
    let all = ops::devices(true)?;
    let mut out = describe(&all);
    for d in all.iter().filter(|d| !d.simulator && !d.ready()) {
        out.push_str(&format!("\n{}: {}", d.name, hint(d)));
    }
    if let Some(last) = with(&LAST_USED, |m| m.get(actor).cloned()) {
        out.push_str(&format!("\nThe one you used last: {last}."));
    }
    Ok(Outcome::text(None, out))
}

fn simulator(request: &Value, actor: &str) -> Result<Outcome, String> {
    let all: Vec<IosDevice> = ops::devices(false)?.into_iter().filter(|d| d.simulator).collect();
    let Some(wanted) = s(request, "device") else {
        return Ok(Outcome::text(None, format!("Say which one with `device`. {}", describe(&all))));
    };
    let one = named(&all, wanted)?;
    let udid = one.udid.as_str();
    match s(request, "action").unwrap_or("boot") {
        "boot" | "start" => {
            if !one.ready() {
                ops::boot(udid, b(request, "light"))?;
            }
            with(&LAST_USED, |m| m.insert(actor.to_string(), one.udid.clone()));
            let text = match ops::boot_finished(udid, Duration::from_secs(150)) {
                Ok(()) => format!("{} is running ({udid}).", one.name),
                Err(_) => format!("{} is on ({udid}) but iOS is still starting: wait a moment before using it.", one.name),
            };
            Ok(Outcome::text(Some(udid), text))
        }
        "shutdown" | "stop" => {
            ops::shutdown(udid)?;
            Ok(Outcome::text(None, format!("Shut down {}.", one.name)))
        }
        other => Err(format!("Unknown action '{other}': use boot or shutdown.")),
    }
}

/// Atiende un pedido de las tools `ios_*`. `actor` es quien pide (el id de su tab o tarea);
/// `cwd`, su proyecto, para las rutas relativas.
pub fn run(app: &AppHandle, request: &Value, actor: &str, cwd: Option<&str>) -> Result<Outcome, String> {
    if !super::available() {
        return Err(super::ONLY_MAC.into());
    }
    let op = s(request, "op").ok_or("Missing 'op'.")?;
    match op {
        "devices" => return devices_report(actor),
        "simulator" => return simulator(request, actor),
        _ => {}
    }
    let device = pick(request, actor)?;
    let usage = Use { app, device: &device, request };
    let mut outcome = match op {
        "snapshot" => usage.snapshot(),
        "screenshot" => usage.screenshot(),
        "tap" => usage.tap(),
        "swipe" => usage.swipe(),
        "type" => usage.type_text(),
        "key" => usage.key(),
        "button" => usage.button(),
        "app" => usage.app(),
        "install" => usage.install(cwd),
        "wait" => usage.wait(),
        "log" => usage.log(),
        other => Err(format!("Unknown op '{other}'.")),
    }?;
    // Si la persona está usando el dispositivo, que el agente lo sepa en vez de pelearle el
    // control: lo que vea puede haber cambiado por ella.
    let ago = super::last_user_touch(&device.udid).map(|at| at.elapsed()).filter(|d| *d < Duration::from_secs(4));
    if let Some(ago) = ago {
        outcome.text.push_str(&format!(
            "\n\nNote: the user touched this device {:.0} s ago from Control Code. They may be using it; if what \
you see changed unexpectedly, that is why. Avoid fighting them for control: wait, or ask with ask_user.",
            ago.as_secs_f64().max(1.0)
        ));
    }
    Ok(outcome)
}

#[cfg(test)]
mod test {
    use super::*;

    fn device(udid: &str, name: &str, simulator: bool, state: &str) -> IosDevice {
        IosDevice {
            udid: udid.into(),
            name: name.into(),
            model: "iPhone 17".into(),
            os: "iOS 27.0".into(),
            family: "iphone".into(),
            simulator,
            state: state.into(),
            width: 402.0,
            height: 874.0,
        }
    }

    #[test]
    fn con_uno_solo_listo_es_ese_y_con_varios_el_que_se_venia_usando() {
        let one = [device("A", "iPhone 17", true, "booted"), device("B", "iPhone Air", true, "shutdown")];
        assert_eq!(choose(&one, None, &[]).unwrap().udid, "A");

        let two = [device("A", "iPhone 17", true, "booted"), device("device:C", "iPhone de Ana", false, "ready")];
        let e = choose(&two, None, &[]).unwrap_err();
        assert!(e.contains("say which one"), "{e}");
        assert_eq!(choose(&two, None, &["Z".into(), "device:C".into()]).unwrap().udid, "device:C");
        assert_eq!(choose(&two, Some("iphone de ana"), &[]).unwrap().udid, "device:C");
    }

    #[test]
    fn un_dispositivo_que_no_esta_listo_dice_que_le_falta() {
        let all = [device("A", "iPhone 17", true, "shutdown"), device("device:C", "iPhone de Ana", false, "developerMode")];
        assert!(choose(&all, None, &[]).unwrap_err().contains("ios_simulator"));
        assert!(choose(&all, Some("iPhone 17"), &[]).unwrap_err().contains("shut down"));
        assert!(choose(&all, Some("iPhone de Ana"), &[]).unwrap_err().contains("Developer Mode"));
        assert!(choose(&all, Some("Pixel"), &[]).unwrap_err().contains("There is no device"));
    }

    #[test]
    fn con_el_mismo_modelo_en_dos_ios_gana_el_prendido() {
        let all = [device("A", "iPhone 17", true, "shutdown"), device("B", "iPhone 17", true, "booted")];
        assert_eq!(named(&all, "iPhone 17").unwrap().udid, "B");
        assert_eq!(named(&all, "a").unwrap().udid, "A");
    }

    #[test]
    fn para_ver_lo_de_abajo_el_dedo_sube_lejos_de_los_bordes() {
        let (from, to) = scroll_path((400.0, 800.0), None, "down", 1.0).unwrap();
        assert!(from.1 > to.1 && from.0 == to.0);
        assert!(from.1 < 800.0 * 0.9 && to.1 > 800.0 * 0.1, "{from:?} {to:?}");
        let (from, to) = scroll_path((400.0, 800.0), Some((100.0, 300.0)), "right", 0.5).unwrap();
        assert!(from.0 > to.0 && from.1 == 300.0 && to.1 == 300.0);
        assert!(scroll_path((400.0, 800.0), None, "diagonal", 0.5).is_none());
    }

    #[test]
    fn lo_que_no_esta_en_el_teclado_se_saltea_y_se_dice() {
        assert_eq!(typeable("Hola, año ñ 👋"), ("Hola, ao  ".into(), "ñ👋".into()));
        assert_eq!(typeable("a\r\nb"), ("a\nb".into(), String::new()));
    }

    #[test]
    fn del_log_vuelve_el_final() {
        let log = "Timestamp               Ty Process\n1 uno\n2 dos\n\n3 tres\n4 error\n";
        assert_eq!(tail(log, None, 2, 1000), "3 tres\n4 error");
        assert_eq!(tail(log, Some(&regex::Regex::new("(?i)DOS|tres").unwrap()), 10, 1000), "2 dos\n3 tres");
        assert_eq!(tail(log, None, 10, 9), "4 error");
        assert_eq!(tail("", None, 10, 9), "(no lines)");
    }

    #[test]
    fn varias_teclas_van_separadas_por_comas_o_en_lista() {
        assert_eq!(list(Some(&json!("home, lock"))), ["home", "lock"]);
        assert_eq!(list(Some(&json!(["home"]))), ["home"]);
        assert!(list(None).is_empty());
    }
}
