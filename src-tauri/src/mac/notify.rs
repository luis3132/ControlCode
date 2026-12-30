//! Avisos en el Centro de Notificaciones, con el framework de Apple y no con un plugin: es lo
//! que permite saber que tocaron uno y llevar a la persona a su tab.
//!
//! macOS solo se los da a una app empaquetada. Corriendo suelta (`tauri dev`) pedir el centro
//! tira una excepción, así que ahí salen por `osascript`: se ven, pero tocarlos no lleva a nada.

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread};
use objc2_foundation::{NSBundle, NSError, NSObject, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest, UNNotificationResponse,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use tauri::AppHandle;

// Lo que vuelve cuando tocan un aviso viaja en su identificador, que es lo único que el
// sistema devuelve tal cual sin armar un diccionario de Objective-C.
use crate::desktop::Opened;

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
pub fn init(_app: &AppHandle) {
    if !bundled() {
        return;
    }
    let delegate = Delegate::new();
    UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // El centro guarda una referencia débil: el delegado vive lo que la app.
    std::mem::forget(delegate);
}

/// Ya filtrado por `desktop`: lo mismo desde dos ventanas llega una sola vez.
pub fn send(title: String, body: String, opened: Opened) {
    if !bundled() {
        send_with_script(title, body);
        return;
    }
    let Ok(id) = serde_json::to_string(&opened) else { return };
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
    if let Ok(opened) = serde_json::from_str::<Opened>(id) {
        crate::desktop::open(opened);
    }
}

#[cfg(test)]
mod test {
    #[test]
    fn el_acento_del_sistema_es_un_color() {
        let hex = super::super::accent::hex().expect("macOS siempre tiene uno");
        assert!(hex.len() == 7 && hex.starts_with('#'), "{hex}");
    }
}
