//! Usar un dispositivo Apple sin importar cuál: un simulador (`simulator::ops`) o un aparato
//! físico (`device::ops`), según el id. Es lo que llaman la vista y los agentes.
//!
//! Afuera de macOS existe igual, para que lo demás compile y se pruebe en cualquier sistema,
//! pero todo contesta lo mismo: acá no se puede.

#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(not(target_os = "macos"))]
pub use nowhere::*;

/// Lo que se le puede hacer a la pantalla o a las apps. Los puntos son los de iOS, con la
/// pantalla como se ve.
#[derive(Debug, Clone, Copy)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub enum Action<'a> {
    Tap { at: (f64, f64), ms: u64 },
    Swipe { from: (f64, f64), to: (f64, f64), ms: u64 },
    Type(&'a str),
    Key(&'a str),
    /// Seleccionar todo lo que hay en el campo con foco.
    SelectAll,
    /// Un botón del aparato o un gesto del sistema.
    Button(&'a str),
    Launch(&'a str),
    Close(&'a str),
    OpenUrl(&'a str),
    Install(&'a std::path::Path),
    Uninstall(&'a str),
}

#[cfg(target_os = "macos")]
mod mac {
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    use image::RgbImage;
    use tauri::{AppHandle, Emitter};

    use super::Action;
    use crate::ios::device::model::{self as physical, Transport};
    use crate::ios::device::{ops as phone, sessions};
    use crate::ios::simulator::model::{self, App};
    use crate::ios::simulator::ops as sim;
    use crate::ios::{capture, temp_file, IosDevice};

    /// Los simuladores del Xcode y los aparatos físicos que conoce la Mac. `fresh` = volver a
    /// preguntar por los físicos (tarda cerca de un segundo).
    pub fn devices(fresh: bool) -> Result<Vec<IosDevice>, String> {
        let phones = sessions::devices(fresh).unwrap_or_else(|e| {
            eprintln!("[ios] {e}");
            Vec::new()
        });
        let sims = match sim::devices() {
            Ok(list) => list,
            // Con un aparato físico a mano, que falten los simuladores no es motivo para no mostrarlo.
            Err(e) if !phones.is_empty() => {
                eprintln!("[ios] {e}");
                Vec::new()
            }
            Err(e) => return Err(e),
        };
        let phones = phones.into_iter().map(|p| {
            let state = if p.ready() {
                "ready"
            } else if p.developer_mode == Some(false) {
                "developerMode"
            } else if !p.paired {
                "untrusted"
            } else {
                debug_assert_eq!(p.transport, Transport::None);
                "disconnected"
            };
            let (width, height) = sessions::status(&p.id)
                .and_then(|s| s.display)
                .map_or((0.0, 0.0), |d| physical::display_points((d.w, d.h), &p.family));
            IosDevice {
                udid: p.id,
                name: p.name,
                model: p.model,
                os: format!("iOS {}", p.os),
                family: p.family,
                simulator: false,
                state: state.into(),
                width,
                height,
            }
        });
        let sims = sims.into_iter().map(|d| IosDevice {
            udid: d.udid,
            model: d.name.clone(),
            name: d.name,
            os: d.runtime,
            family: d.family,
            simulator: true,
            state: d.state,
            width: d.width,
            height: d.height,
        });
        Ok(phones.chain(sims).collect())
    }

    /// Prende el simulador y espera a que tenga pantalla (iOS todavía termina de arrancar).
    pub fn boot(udid: &str, light: bool) -> Result<(), String> {
        sim::boot(udid, light)?;
        sim::forget_orientation(udid);
        Ok(())
    }

    /// Espera a que iOS termine de arrancar.
    pub fn boot_finished(udid: &str, limit: Duration) -> Result<(), String> {
        sim::boot_finished(udid, limit)
    }

    pub fn shutdown(udid: &str) -> Result<(), String> {
        sim::forget_orientation(udid);
        sim::shutdown(udid)
    }

    /// Gira el simulador un cuarto de vuelta (`left`/`right`) y les avisa a las vistas que lo
    /// muestran: la nativa se acomoda ya, y la ventana acuesta el marco con el evento.
    pub fn rotate(app: &AppHandle, udid: &str, direction: &str) -> Result<&'static str, String> {
        if physical::is_physical(udid) {
            return Err("Un aparato físico se gira con la mano.".into());
        }
        let name = model::orientation_name(sim::rotate(udid, direction)?);
        let target = udid.to_string();
        let _ = app.run_on_main_thread(move || crate::ios::simulator::native::view::reorient(&target));
        let _ = app.emit("ios-orientation", serde_json::json!({ "udid": udid, "orientation": name }));
        Ok(name)
    }

    pub fn orientation(udid: &str) -> &'static str {
        model::orientation_name(sim::orientation(udid))
    }

    /// El tamaño de la pantalla como se ve, en puntos de iOS.
    pub fn points(app: &AppHandle, udid: &str) -> Result<(f64, f64), String> {
        if physical::is_physical(udid) { phone::points(app, udid) } else { sim::points(udid) }
    }

    pub fn act(app: &AppHandle, udid: &str, action: Action) -> Result<(), String> {
        if physical::is_physical(udid) {
            return match action {
                Action::Tap { at, ms } => phone::tap(app, udid, at.0, at.1, ms),
                Action::Swipe { from, to, ms } => phone::swipe(app, udid, from, to, ms),
                Action::Type(text) => phone::type_text(app, udid, text),
                Action::Key(name) => phone::key(app, udid, name),
                Action::SelectAll => phone::select_all(app, udid),
                // `home` es las dos cosas: el botón, que anda en todos los modelos.
                Action::Button(name) if physical::button_usage(name).is_none() && physical::gesture(name).is_some() => {
                    phone::gesture(app, udid, name)
                }
                Action::Button(name) => phone::button(app, udid, name),
                Action::Launch(bundle) => phone::launch(udid, bundle),
                Action::Close(bundle) => match phone::close(udid, bundle)? {
                    0 => Err(format!("La app {bundle} no está abierta.")),
                    _ => Ok(()),
                },
                Action::OpenUrl(url) => phone::open_url(udid, url),
                Action::Install(path) => phone::install(udid, path),
                Action::Uninstall(bundle) => phone::uninstall(udid, bundle),
            };
        }
        match action {
            Action::Tap { at, ms } => sim::tap(udid, at.0, at.1, ms),
            Action::Swipe { from, to, ms } => sim::swipe(udid, from, to, ms),
            Action::Type(text) => sim::type_text(udid, text),
            Action::Key(name) => sim::key(udid, name),
            Action::SelectAll => sim::select_all(udid),
            Action::Button(name) => sim::button(udid, name),
            Action::Launch(bundle) => sim::launch(udid, bundle),
            Action::Close(bundle) => sim::close(udid, bundle),
            Action::OpenUrl(url) => sim::open_url(udid, url),
            Action::Install(path) => sim::install(udid, path),
            Action::Uninstall(bundle) => sim::uninstall(udid, bundle),
        }
    }

    /// La pantalla de ahora y su tamaño en puntos de iOS.
    ///
    /// Primero por adentro, que es lo rápido (la `IOSurface` del simulador o el último cuadro
    /// del espejo); si no se puede, por el camino público, que tarda cerca de un segundo.
    pub fn frame(app: &AppHandle, device: &IosDevice) -> Result<(RgbImage, (f64, f64)), String> {
        let udid = device.udid.as_str();
        if !device.simulator {
            let inside = phone::frame(app, udid).ok().flatten().and_then(|(data, w, h)| capture::from_bgra(&data, w, h));
            let image = match inside {
                Some(image) => image,
                None => from_file("screenshot", |path| phone::screenshot(udid, path))?,
            };
            let points = physical::display_points(image.dimensions(), &device.family);
            return Ok((image, points));
        }
        let points = sim::points(udid)?;
        // La superficie del simulador está siempre en vertical: girado, va la foto de `simctl`, que sale derecha.
        let inside = (sim::orientation(udid) == 1)
            .then(|| crate::ios::simulator::native::screen(udid).ok()?.surface()?.pixels().ok())
            .flatten()
            .and_then(|p| capture::from_bgra(&p.data, p.width, p.height));
        match inside {
            Some(image) => Ok((image, points)),
            None => Ok((from_file("screenshot", |path| sim::screenshot(udid, path))?, points)),
        }
    }

    fn from_file(what: &str, shoot: impl FnOnce(&Path) -> Result<(), String>) -> Result<RgbImage, String> {
        let path = temp_file(what, "png");
        let done = shoot(&path);
        let bytes = std::fs::read(&path);
        let _ = std::fs::remove_file(&path);
        done?;
        let bytes = bytes.map_err(|e| format!("No se pudo leer la captura: {e}"))?;
        image::load_from_memory(&bytes).map(|i| i.to_rgb8()).map_err(|e| format!("No se pudo leer la captura: {e}"))
    }

    /// Guarda la captura de la pantalla en la carpeta Imágenes; devuelve dónde.
    pub fn save_screenshot(udid: &str) -> Result<PathBuf, String> {
        let folder = dirs::picture_dir().or_else(dirs::home_dir).ok_or("No se encontró la carpeta Imágenes.")?;
        std::fs::create_dir_all(&folder).map_err(|e| format!("No se pudo crear {}: {e}", folder.display()))?;
        let path = folder.join(format!("controlcode-ios-{}.png", crate::util::now_ts()));
        if physical::is_physical(udid) { phone::screenshot(udid, &path)? } else { sim::screenshot(udid, &path)? }
        Ok(path)
    }

    pub fn apps(udid: &str) -> Result<Vec<App>, String> {
        if physical::is_physical(udid) { phone::apps(udid) } else { sim::apps(udid) }
    }

    /// La app que está corriendo. En un aparato físico no hay forma pública de saberlo.
    pub fn foreground_app(udid: &str) -> Result<Option<String>, String> {
        if physical::is_physical(udid) { Ok(None) } else { sim::foreground_app(udid) }
    }

    /// El log de iOS, con los argumentos de `simulator::model::log_args`.
    pub fn log(udid: &str, args: &[String]) -> Result<String, String> {
        if physical::is_physical(udid) {
            return Err("El log de un aparato físico no se puede leer desde acá: se ve en la app Consola de la Mac.".into());
        }
        sim::log(udid, args)
    }
}

#[cfg(not(target_os = "macos"))]
mod nowhere {
    use std::path::PathBuf;
    use std::time::Duration;

    use image::RgbImage;
    use tauri::AppHandle;

    use super::Action;
    use crate::ios::simulator::model::App;
    use crate::ios::{IosDevice, ONLY_MAC};

    pub fn devices(_: bool) -> Result<Vec<IosDevice>, String> {
        Err(ONLY_MAC.into())
    }
    pub fn boot(_: &str, _: bool) -> Result<(), String> {
        Err(ONLY_MAC.into())
    }
    pub fn boot_finished(_: &str, _: Duration) -> Result<(), String> {
        Err(ONLY_MAC.into())
    }
    pub fn shutdown(_: &str) -> Result<(), String> {
        Err(ONLY_MAC.into())
    }
    pub fn rotate(_: &AppHandle, _: &str, _: &str) -> Result<&'static str, String> {
        Err(ONLY_MAC.into())
    }
    pub fn orientation(_: &str) -> &'static str {
        "portrait"
    }
    pub fn points(_: &AppHandle, _: &str) -> Result<(f64, f64), String> {
        Err(ONLY_MAC.into())
    }
    pub fn act(_: &AppHandle, _: &str, _: Action) -> Result<(), String> {
        Err(ONLY_MAC.into())
    }
    pub fn frame(_: &AppHandle, _: &IosDevice) -> Result<(RgbImage, (f64, f64)), String> {
        Err(ONLY_MAC.into())
    }
    pub fn save_screenshot(_: &str) -> Result<PathBuf, String> {
        Err(ONLY_MAC.into())
    }
    pub fn apps(_: &str) -> Result<Vec<App>, String> {
        Err(ONLY_MAC.into())
    }
    pub fn foreground_app(_: &str) -> Result<Option<String>, String> {
        Err(ONLY_MAC.into())
    }
    pub fn log(_: &str, _: &[String]) -> Result<String, String> {
        Err(ONLY_MAC.into())
    }
}
