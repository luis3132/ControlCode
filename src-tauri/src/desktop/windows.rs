//! Windows: los avisos de WinRT, los del centro de notificaciones, y el acento de
//! Configuración → Personalización → Colores.

use std::collections::VecDeque;
use std::sync::Mutex;

use windows::core::HSTRING;
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use windows::UI::ViewManagement::{UIColorType, UISettings};
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

use super::Opened;

/// Windows solo muestra avisos de una app que tiene un acceso directo con su identificador,
/// y eso lo crea el instalador. Corriendo suelta (`tauri dev`) se usa el de PowerShell, como
/// hace el plugin de avisos de Tauri: se ven, aunque firmados por PowerShell.
const POWERSHELL_APP_ID: &str = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

/// Los últimos avisos: tocarlos llega por su objeto, que tiene que seguir vivo.
const KEPT: usize = 50;
static KEEP: Mutex<VecDeque<ToastNotification>> = Mutex::new(VecDeque::new());

fn app_id() -> String {
    match super::APP.get() {
        Some(app) if !tauri::is_dev() => app.config().identifier.clone(),
        _ => POWERSHELL_APP_ID.into(),
    }
}

/// WinRT pide su inicialización en cada hilo; en uno nuevo no molesta a nadie más.
fn on_winrt_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> std::thread::JoinHandle<T> {
    std::thread::spawn(move || {
        // SAFETY: se inicializa el hilo recién creado, que no tenía COM.
        let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        work()
    })
}

pub fn notify(title: String, body: String, opened: Opened) {
    on_winrt_thread(move || {
        if let Err(e) = show(&title, &body, opened) {
            eprintln!("[avisos] Windows no mostró el aviso: {e}");
        }
    });
}

fn show(title: &str, body: &str, opened: Opened) -> windows::core::Result<()> {
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(toast_xml(title, body)))?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    toast.Activated(&TypedEventHandler::new(move |_, _| {
        super::open(opened.clone());
        Ok(())
    }))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id()))?.Show(&toast)?;
    let mut kept = KEEP.lock().unwrap_or_else(|e| e.into_inner());
    if kept.len() == KEPT {
        kept.pop_front();
    }
    kept.push_back(toast);
    Ok(())
}

fn toast_xml(title: &str, body: &str) -> String {
    format!(
        r#"<toast activationType="foreground"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual></toast>"#,
        escape(title),
        escape(body)
    )
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub fn accent() -> Option<String> {
    on_winrt_thread(|| {
        let color = UISettings::new().ok()?.GetColorValue(UIColorType::Accent).ok()?;
        Some(format!("#{:02x}{:02x}{:02x}", color.R, color.G, color.B))
    })
    .join()
    .ok()
    .flatten()
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn el_texto_del_aviso_no_rompe_su_xml() {
        let xml = toast_xml("Agente <1>", "pide \"Bash\" & más");
        assert!(xml.contains("<text>Agente &lt;1&gt;</text>"), "{xml}");
        assert!(xml.contains("<text>pide &quot;Bash&quot; &amp; más</text>"), "{xml}");
    }
}
