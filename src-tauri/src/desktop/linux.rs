//! Linux: los avisos por `org.freedesktop.Notifications`, que GNOME y KDE muestran con su
//! propio estilo y avisan cuando los tocan, y el acento del portal de configuración.

use std::collections::BTreeMap;
use std::sync::{LazyLock, Mutex, OnceLock};

use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::{OwnedValue, Value};

use super::Opened;

const NOTIFICATIONS: &str = "org.freedesktop.Notifications";
const NOTIFICATIONS_PATH: &str = "/org/freedesktop/Notifications";
/// El nombre del `.desktop` que instalan el `.deb` y el `.rpm`: de ahí salen el icono y el
/// nombre con que el escritorio agrupa los avisos.
const DESKTOP_ENTRY: &str = "controlcode";
/// Cuántos avisos sin cerrar se recuerdan para saber adónde llevar si los tocan.
const REMEMBERED: usize = 200;

/// Los avisos mostrados que todavía se pueden tocar, por su número.
static SHOWN: LazyLock<Mutex<BTreeMap<u32, Opened>>> = LazyLock::new(Default::default);

fn session() -> Option<&'static Connection> {
    static SESSION: OnceLock<Option<Connection>> = OnceLock::new();
    SESSION.get_or_init(|| Connection::session().ok()).as_ref()
}

/// Si el servidor de avisos entiende marcas (`<b>`, `&amp;`): entonces el texto se escapa,
/// o un `<` de una tool cortaría el aviso. La primera vez también empieza a escucharlo.
fn markup() -> Option<bool> {
    static MARKUP: OnceLock<Option<bool>> = OnceLock::new();
    *MARKUP.get_or_init(|| {
        let conn = session()?;
        let proxy = Proxy::new(conn, NOTIFICATIONS, NOTIFICATIONS_PATH, NOTIFICATIONS).ok()?;
        let capabilities: Vec<String> = proxy.call("GetCapabilities", &()).ok()?;
        listen(conn.clone());
        Some(capabilities.iter().any(|c| c == "body-markup"))
    })
}

pub fn notify(title: String, body: String, opened: Opened) {
    // Fuera del hilo de quien llama: D-Bus puede tardar, y la interfaz no espera un aviso.
    std::thread::spawn(move || {
        let (Some(markup), Some(conn)) = (markup(), session()) else { return };
        let Ok(proxy) = Proxy::new(conn, NOTIFICATIONS, NOTIFICATIONS_PATH, NOTIFICATIONS) else { return };
        let body = if markup { escape(&body) } else { body };
        let hints: BTreeMap<&str, Value> =
            BTreeMap::from([("desktop-entry", Value::from(DESKTOP_ENTRY)), ("urgency", Value::U8(1))]);
        // "default" es tocar el aviso entero; su texto no se muestra.
        let actions = ["default", ""];
        let reply: zbus::Result<u32> =
            proxy.call("Notify", &("Control Code", 0u32, DESKTOP_ENTRY, title.as_str(), body.as_str(), &actions[..], hints, -1i32));
        if let Ok(id) = reply {
            remember(&mut SHOWN.lock().unwrap_or_else(|e| e.into_inner()), id, opened);
        }
    });
}

fn remember(shown: &mut BTreeMap<u32, Opened>, id: u32, opened: Opened) {
    shown.insert(id, opened);
    // Un aviso que nunca se cierra (hay servidores que no lo dicen) no queda para siempre.
    while shown.len() > REMEMBERED {
        shown.pop_first();
    }
}

/// Qué avisos tocaron y cuáles se cerraron, mientras dure la app.
fn listen(conn: Connection) {
    std::thread::spawn(move || {
        let Ok(proxy) = Proxy::new(&conn, NOTIFICATIONS, NOTIFICATIONS_PATH, NOTIFICATIONS) else { return };
        let Ok(signals) = proxy.receive_all_signals() else { return };
        for message in signals {
            let header = message.header();
            let opened = match header.member().map(|m| m.as_str()) {
                Some("ActionInvoked") => match message.body().deserialize::<(u32, String)>() {
                    Ok((id, action)) if action == "default" => SHOWN.lock().unwrap_or_else(|e| e.into_inner()).remove(&id),
                    _ => None,
                },
                Some("NotificationClosed") => {
                    if let Ok((id, _reason)) = message.body().deserialize::<(u32, u32)>() {
                        SHOWN.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                    }
                    None
                }
                _ => None,
            };
            if let Some(opened) = opened {
                super::open(opened);
            }
        }
    });
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// GNOME (47 o más) y KDE publican el acento en el portal. Sin portal, o sin acento
/// elegido, no hay.
pub fn accent() -> Option<String> {
    let proxy = Proxy::new(
        session()?,
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.Settings",
    )
    .ok()?;
    let key = ("org.freedesktop.appearance", "accent-color");
    // `ReadOne` es de la versión 2; `Read`, la de antes, lo devuelve envuelto una vez más.
    let value: OwnedValue = proxy.call("ReadOne", &key).or_else(|_| proxy.call("Read", &key)).ok()?;
    let (r, g, b) = rgb(&value)?;
    super::hex_from_unit(r, g, b)
}

fn rgb(value: &Value) -> Option<(f64, f64, f64)> {
    match value {
        Value::Value(inner) => rgb(inner),
        Value::Structure(s) => match s.fields() {
            [Value::F64(r), Value::F64(g), Value::F64(b)] => Some((*r, *g, *b)),
            _ => None,
        },
        _ => None,
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn opened(key: &str) -> Opened {
        Opened { key: key.into(), label: "main".into(), target: "{}".into() }
    }

    #[test]
    fn el_texto_de_un_aviso_no_se_lee_como_marcas() {
        assert_eq!(escape("falló <Bash> & más"), "falló &lt;Bash&gt; &amp; más");
    }

    #[test]
    fn los_avisos_sin_cerrar_no_se_acumulan_para_siempre() {
        let mut shown = BTreeMap::new();
        for id in 0..(REMEMBERED as u32 + 10) {
            remember(&mut shown, id, opened(&id.to_string()));
        }
        assert_eq!(shown.len(), REMEMBERED);
        // Se olvidan los más viejos.
        assert!(!shown.contains_key(&0));
        assert!(shown.contains_key(&(REMEMBERED as u32 + 9)));
    }

    #[test]
    fn el_acento_se_lee_con_y_sin_el_envoltorio_de_la_version_vieja() {
        let color = Value::from(zbus::zvariant::Structure::from((0.5f64, 0.25f64, 1.0f64)));
        assert_eq!(rgb(&color), Some((0.5, 0.25, 1.0)));
        let wrapped = Value::Value(Box::new(color.try_clone().unwrap()));
        assert_eq!(rgb(&wrapped), Some((0.5, 0.25, 1.0)));
        assert_eq!(rgb(&Value::from("azul")), None);
    }
}

#[cfg(test)]
mod en_este_escritorio {
    /// Con un escritorio de verdad: `CC_TEST_DESKTOP=1 cargo test en_este_escritorio -- --ignored`.
    /// Muestra un aviso y lee el acento.
    #[test]
    #[ignore]
    fn el_acento_y_un_aviso() {
        assert!(std::env::var("CC_TEST_DESKTOP").is_ok(), "pedilo con CC_TEST_DESKTOP=1");
        println!("acento: {:?}", super::accent());
        super::notify("Control Code".into(), "Prueba de aviso <ok> & listo".into(), super::Opened { key: "k".into(), label: "x".into(), target: "{}".into() });
        std::thread::sleep(std::time::Duration::from_secs(2));
        println!("mostrados: {:?}", super::SHOWN.lock().unwrap().keys().collect::<Vec<_>>());
    }
}
