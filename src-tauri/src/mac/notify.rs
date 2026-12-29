//! Avisos en el Centro de Notificaciones, con el framework de Apple y no con un plugin: es lo
//! que permite saber que tocaron uno y llevar a la persona a su tab.
//!
//! macOS solo se los da a una app empaquetada. Corriendo suelta (`tauri dev`) pedir el centro
//! tira una excepción, así que ahí salen por `osascript`: se ven, pero tocarlos no lleva a nada.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread};
use objc2_foundation::{NSBundle, NSError, NSObject, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest, UNNotificationResponse,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use tauri::{AppHandle, Emitter, Manager};

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Cuántas claves se recuerdan para no repetir un aviso.
const REMEMBERED: usize = 200;
static SENT: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

/// Lo que vuelve cuando tocan un aviso. Viaja en su identificador, que es lo único que el
/// sistema devuelve tal cual sin armar un diccionario de Objective-C.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct Opened {
    key: String,
    label: String,
    target: String,
}

define_class!(
    // SAFETY: `NSObject` no pide nada a quien hereda, y la clase no implementa `Drop`.
    #[unsafe(super(NSObject))]
    #[name = "ControlCodeNotificationDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &block2::DynBlock<dyn Fn()>,
        ) {
            open(&response.notification().request().identifier().to_string());
            done.call(());
        }
    }
);

impl Delegate {
    fn new() -> Retained<Self> {
        // SAFETY: `init` de `NSObject`, sin variables propias que inicializar.
        unsafe { msg_send![Self::alloc(), init] }
    }
}

fn bundled() -> bool {
    NSBundle::mainBundle().bundlePath().to_string().ends_with(".app")
}

/// Al arrancar: si la app se abrió tocando un aviso, el delegado ya tiene que estar.
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    if !bundled() {
        return;
    }
    let delegate = Delegate::new();
    UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // El centro guarda una referencia débil: el delegado vive lo que la app.
    std::mem::forget(delegate);
}

pub fn send(key: String, title: String, body: String, label: String, target: String) {
    if !first_time(&mut SENT.lock().unwrap_or_else(|e| e.into_inner()), &key) {
        return;
    }
    if !bundled() {
        send_with_script(title, body);
        return;
    }
    let Ok(id) = serde_json::to_string(&Opened { key, label, target }) else { return };
    // La primera vez macOS le pregunta a la persona; después contesta solo. El aviso sale
    // recién con el permiso, así el que disparó la pregunta tampoco se pierde.
    let handler = RcBlock::new(move |granted: Bool, _: *mut NSError| {
        if !granted.as_bool() {
            return;
        }
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&title));
        content.setBody(&NSString::from_str(&body));
        let request =
            UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&id), &content, None);
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, None);
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &handler);
}

fn first_time(sent: &mut VecDeque<String>, key: &str) -> bool {
    if sent.iter().any(|k| k == key) {
        return false;
    }
    if sent.len() == REMEMBERED {
        sent.pop_front();
    }
    sent.push_back(key.to_string());
    true
}

fn send_with_script(title: String, body: String) {
    std::thread::spawn(move || {
        // Los textos van como argumentos y no adentro del script: traen lo que sea.
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args(["-e", "on run argv", "-e"])
            .arg("display notification (item 3 of argv) with title (item 2 of argv)")
            .args(["-e", "end run", "aviso"])
            .args([title, body])
            .output();
    });
}

fn open(id: &str) {
    let (Some(app), Ok(opened)) = (APP.get(), serde_json::from_str::<Opened>(id)) else { return };
    if let Some(window) = app.get_webview_window(&opened.label) {
        crate::window::raise(&window);
    }
    let _ = app.emit("cc-notification-open", opened);
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn el_mismo_aviso_desde_dos_ventanas_sale_una_vez() {
        let mut sent = VecDeque::new();
        assert!(first_time(&mut sent, "permiso:1"));
        assert!(!first_time(&mut sent, "permiso:1"));
        assert!(first_time(&mut sent, "permiso:2"));
        for i in 0..REMEMBERED {
            first_time(&mut sent, &format!("otro:{i}"));
        }
        assert_eq!(sent.len(), REMEMBERED);
    }

    #[test]
    fn el_acento_del_sistema_es_un_color() {
        let hex = super::super::accent::hex().expect("macOS siempre tiene uno");
        assert!(hex.len() == 7 && hex.starts_with('#'), "{hex}");
    }
}
