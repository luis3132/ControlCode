//! Lo que las páginas tienen en común en todos los sistemas: geometría, eventos y reglas. Sin
//! nada de la app ni del motor, para poder probarlo.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// El canal por el que el runtime de la página le habla a la app.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const CHANNEL: &str = "ccpage";

/// Va antes que el runtime en cada documento, y es por donde se hablan con la app: `post` para
/// allá, `deliver` para acá. La página no sabe quién es hasta que la app le hace `open` con su
/// id (dos páginas emparentadas comparten canal y script); lo que cuente antes, espera.
pub const BRIDGE: &str = r#"(() => {
  if (window.__controlcodeHost) return;
  const channel = window.webkit?.messageHandlers?.ccpage ?? window.chrome?.webview;
  if (!channel) return;
  const send = channel.postMessage.bind(channel), pack = JSON.stringify, waiting = [], listeners = [];
  let view = null;
  const put = (message) => { try { send(pack({ view, message })); return true; } catch { return false; } };
  Object.defineProperty(window, "__controlcodeHost", { value: Object.freeze({
    post: (message) => (view ? put(message) : (waiting.push(message), true)),
    listen: (fn) => { listeners.push(fn); },
    deliver: (message) => { for (const fn of listeners) fn(message); },
    open: (id) => { if (!view) { view = id; for (const m of waiting.splice(0)) put(m); } },
  }) });
})();"#;

/// Lo que manda `BRIDGE`: de qué página es, y qué dice.
pub fn envelope(text: &str) -> Option<(String, Value)> {
    let mut value: Value = serde_json::from_str(text).ok()?;
    let view = value.get("view")?.as_str()?.to_string();
    Some((view, value.get_mut("message")?.take()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cookie {
    pub name: String,
    pub value: String,
    pub path: Option<String>,
    pub http_only: bool,
    pub secure: bool,
    /// En segundos. `None` = dura lo que la sesión.
    pub expires_at: Option<i64>,
}

/// Un rectángulo en píxeles CSS de la interfaz.
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    /// En píxeles enteros (`[x, y, ancho, alto]`), cubriendo el rectángulo completo: redondear
    /// para adentro dejaría una línea de la app asomando por el borde.
    pub fn pixels(&self) -> [i32; 4] {
        let (x, y) = (self.x.floor() as i32, self.y.floor() as i32);
        [x, y, (self.x + self.width).ceil() as i32 - x, (self.y + self.height).ceil() as i32 - y]
    }

    /// Multiplicado por la escala del monitor. Solo Windows trabaja en píxeles físicos.
    fn scaled(&self, by: f64) -> Rect {
        Rect { x: self.x * by, y: self.y * by, width: self.width * by, height: self.height * by }
    }

    /// Lo que queda al sacarle `hole`: hasta cuatro franjas.
    fn minus(self, hole: Rect) -> Vec<Rect> {
        let (right, bottom) = (self.x + self.width, self.y + self.height);
        let (x1, y1) = (self.x.max(hole.x), self.y.max(hole.y));
        let (x2, y2) = (right.min(hole.x + hole.width), bottom.min(hole.y + hole.height));
        if x1 >= x2 || y1 >= y2 {
            return vec![self];
        }
        [
            Rect { height: y1 - self.y, ..self },
            Rect { y: y2, height: bottom - y2, ..self },
            Rect { y: y1, width: x1 - self.x, height: y2 - y1, ..self },
            Rect { x: x2, y: y1, width: right - x2, height: y2 - y1 },
        ]
        .into_iter()
        .filter(|r| r.width > 0.0 && r.height > 0.0)
        .collect()
    }
}

/// Dónde está una página: `rect`, en la ventana; `visible` y `holes`, relativos a la página.
#[derive(Debug, Clone, Deserialize)]
pub struct Place {
    pub rect: Rect,
    pub zoom: f64,
    /// La parte a la vista. `None` = no se ve (otra tab encima); la página sigue viva.
    pub visible: Option<Rect>,
    /// Lo que la app tiene por encima: menús, diálogos.
    #[serde(default)]
    pub holes: Vec<Rect>,
    /// Recibe el mouse. Si no, se ve pero el click es para la app. Solo donde eso se puede (ver
    /// `Support::click_through`).
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub interactive: bool,
}

impl Place {
    /// Lo que hay que pintar: la parte a la vista sin los huecos.
    pub fn parts(&self) -> Vec<Rect> {
        let start: Vec<Rect> = self.visible.into_iter().filter(|r| r.width > 0.0 && r.height > 0.0).collect();
        self.holes.iter().fold(start, |parts, hole| parts.into_iter().flat_map(|p| p.minus(*hole)).collect())
    }

    /// En píxeles físicos: dónde va la página en la ventana (`[x, y, ancho, alto]`), y qué se
    /// pinta de ella (`[izquierda, arriba, derecha, abajo]`, relativo a la página).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn physical(&self, scale: f64) -> ([i32; 4], Vec<[i32; 4]>) {
        let bounds = self.rect.scaled(scale).pixels();
        // Cada parte se redondea en la ventana y recién ahí se pasa a la página: redondearlas por
        // separado correría el borde de un hueco un píxel respecto del menú que lo ocupa.
        let cut = |part: Rect| {
            let [x, y, w, h] = Rect { x: part.x + self.rect.x, y: part.y + self.rect.y, ..part }.scaled(scale).pixels();
            [x - bounds[0], y - bounds[1], x - bounds[0] + w, y - bounds[1] + h]
        };
        (bounds, self.parts().into_iter().map(cut).collect())
    }
}

/// Un atajo de navegador apretado con el foco en la página.
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Shortcut {
    NewTab,
    CloseTab,
    NextTab,
    PreviousTab,
    Address,
    Find,
    Reload,
    Back,
    Forward,
    ZoomIn,
    ZoomOut,
    ZoomReset,
    Devtools,
}

/// El atajo de una tecla de Windows (su código virtual). Con el foco en la página las teclas no
/// pasan por la app. Son los mismos que en Linux (ver `shortcut` en `linux`).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn shortcut_of(key: u32, ctrl: bool, shift: bool, alt: bool) -> Option<Shortcut> {
    const TAB: u32 = 0x09;
    const LEFT: u32 = 0x25;
    const RIGHT: u32 = 0x27;
    const F5: u32 = 0x74;
    const F12: u32 = 0x7B;
    // La de la fila de arriba (cualquier distribución) y la del teclado numérico.
    const PLUS: [u32; 2] = [0xBB, 0x6B];
    const MINUS: [u32; 2] = [0xBD, 0x6D];
    const ZERO: [u32; 2] = [0x30, 0x60];
    let letter = |c: char| key == c as u32;
    Some(match (ctrl, shift, alt) {
        (false, false, false) if key == F5 => Shortcut::Reload,
        (false, false, false) if key == F12 => Shortcut::Devtools,
        (false, false, true) if key == LEFT => Shortcut::Back,
        (false, false, true) if key == RIGHT => Shortcut::Forward,
        (true, true, false) if letter('I') => Shortcut::Devtools,
        (true, _, false) if PLUS.contains(&key) => Shortcut::ZoomIn,
        (true, _, false) if MINUS.contains(&key) => Shortcut::ZoomOut,
        (true, true, false) if key == TAB => Shortcut::PreviousTab,
        (true, false, false) if key == TAB => Shortcut::NextTab,
        (true, false, false) if ZERO.contains(&key) => Shortcut::ZoomReset,
        (true, false, false) if letter('T') => Shortcut::NewTab,
        (true, false, false) if letter('W') => Shortcut::CloseTab,
        (true, false, false) if letter('L') => Shortcut::Address,
        (true, false, false) if letter('R') => Shortcut::Reload,
        (true, false, false) if letter('F') => Shortcut::Find,
        _ => return None,
    })
}

/// Lo que le pasa a una página, como le llega a la interfaz.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    Url { url: String },
    Title { title: String },
    Icon { #[serde(serialize_with = "as_base64")] png: Vec<u8> },
    Load { loading: bool },
    Progress { value: f64 },
    History { back: bool, forward: bool },
    /// Algo que mandó el runtime (ver `protocol.ts`).
    Message { message: Value },
    /// La página abre otra. `adopt` = esa página ya existe con ese id: la tab nueva la toma en
    /// vez de cargar la URL, y así conserva a quien la abrió.
    NewTab { url: String, adopt: Option<String>, background: bool },
    /// Un enlace que no es de la web: lo abre el sistema.
    External { url: String },
    Download { path: String, ok: bool },
    Shortcut { shortcut: Shortcut },
    /// Llegó la respuesta de algo que pidió la página (ver `watch`). Ella misma no puede saber el
    /// status de sus imágenes, sus scripts ni el suyo propio.
    Response { url: String, status: u32, mime: String },
    /// La página tomó el teclado.
    Focus,
    /// La página se cerró sola (`window.close()`).
    Closed,
    /// Se cayó el proceso que la dibujaba.
    Crashed,
}

fn as_base64<S: serde::Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
    use base64::Engine;
    s.serialize_str(&base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Lo que la barra de direcciones puede abrir. Ni `file:` (leer el disco) ni `javascript:`.
pub fn navigable(url: &str) -> bool {
    let lower = url.trim_start().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower == "about:blank"
}

/// Un esquema que no es de la web: lo abre el sistema. Los de adentro de una página (`blob:`,
/// `data:`) sí son de la web.
pub fn external(url: &str) -> bool {
    !["http:", "https:", "about:", "blob:", "data:", "javascript:", "webkit:"].iter().any(|s| url.starts_with(s))
}

pub fn host_of(url: &str) -> String {
    url.split("://").nth(1).and_then(|rest| rest.split(['/', '?', '#']).next()).unwrap_or(url).to_string()
}

/// El host sin el puerto.
pub fn name_of(url: &str) -> String {
    let host = host_of(url);
    match host.rsplit_once(':') {
        Some((name, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => name.to_string(),
        _ => host,
    }
}

/// ¿Es esta máquina? El mismo criterio que `isLocalUrl` en la interfaz.
pub fn is_local(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") || host == "::1" || host == "0.0.0.0" || host.starts_with("127.")
}

/// Lo que se ve en Linux cuando un sitio no contesta (WebView2 trae la suya): cuál, por qué, y cómo volver a probar. `error` ya
/// viene en el idioma del sistema.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn failure_page(url: &str, error: &str) -> String {
    let escape = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    format!(
        "<!doctype html><meta charset=utf-8><meta name=color-scheme content='light dark'><title>{host}</title>\
         <style>body{{font:15px/1.5 system-ui;display:grid;place-content:center;justify-items:start;min-height:90vh;margin:0;padding:0 2rem}}\
         h1{{font-size:1.4rem;margin:0}}p{{opacity:.65;max-width:34rem;margin:.4rem 0 1.2rem;overflow-wrap:anywhere}}\
         button{{font:inherit;font-size:1.2rem;line-height:1;padding:.5rem .9rem;border-radius:.6rem;border:1px solid #8886;background:none;color:inherit;cursor:pointer}}</style>\
         <h1>{host}</h1><p>{error}</p><button onclick=location.reload()>↻</button>",
        host = escape(&host_of(url)),
        error = escape(error),
    )
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Dónde guardar una descarga: `informe.pdf`, y si ya está, `informe (1).pdf`. El nombre lo elige
/// el sitio, así que se queda solo con la última parte: no puede salir de la carpeta.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn unique_path(dir: &Path, suggested: &str) -> PathBuf {
    let name = suggested.rsplit(['/', '\\']).next().unwrap_or("").trim().trim_start_matches('.');
    let name = if name.is_empty() { "descarga" } else { name };
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    (1..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap_or(first)
}

#[cfg(test)]
mod test {
    use super::*;

    fn r(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect { x, y, width, height }
    }

    fn place(visible: Option<Rect>, holes: Vec<Rect>) -> Place {
        Place { rect: r(0.0, 0.0, 800.0, 600.0), zoom: 1.0, visible, holes, interactive: true }
    }

    fn area(parts: &[Rect]) -> f64 {
        parts.iter().map(|p| p.width * p.height).sum()
    }

    #[test]
    fn se_pinta_lo_visible_menos_lo_que_tiene_encima() {
        let all = Some(r(0.0, 0.0, 800.0, 600.0));
        assert!(place(None, vec![]).parts().is_empty());
        assert_eq!(place(all, vec![]).parts(), vec![r(0.0, 0.0, 800.0, 600.0)]);
        // Un menú en una esquina, y un diálogo en el medio que se le pisa.
        let parts = place(all, vec![r(600.0, 0.0, 200.0, 100.0), r(550.0, 50.0, 100.0, 100.0)]).parts();
        assert_eq!(area(&parts), 800.0 * 600.0 - 20_000.0 - 10_000.0 + 50.0 * 50.0);
        assert!(place(all, vec![r(-10.0, -10.0, 900.0, 900.0)]).parts().is_empty());
        assert_eq!(place(all, vec![r(900.0, 0.0, 10.0, 10.0)]).parts().len(), 1);
    }

    #[test]
    fn los_pixeles_cubren_el_borde() {
        assert_eq!(r(10.5, 0.2, 100.0, 50.0).pixels(), [10, 0, 101, 51]);
        assert_eq!(r(0.5, 0.5, 10.4, 10.4).scaled(1.25).pixels(), [0, 0, 14, 14]);
    }

    #[test]
    fn en_pixeles_fisicos_el_hueco_cae_justo_sobre_el_menu() {
        let mut place = place(Some(r(0.0, 0.0, 800.0, 600.0)), vec![]);
        place.rect = r(10.5, 20.0, 800.0, 600.0);
        let (bounds, parts) = place.physical(1.25);
        assert_eq!(bounds, [13, 25, 1001, 750]);
        assert_eq!(parts, vec![[0, 0, 1001, 750]]);
        // Un menú a 100 px del borde de la página: en la ventana empieza en (110.5 * 1.25).
        place.holes = vec![r(100.0, 0.0, 700.0, 600.0)];
        assert_eq!(place.physical(1.25).1, vec![[0, 0, 126, 750]]);
        place.visible = None;
        assert!(place.physical(1.25).1.is_empty());
    }

    #[test]
    fn los_atajos_de_windows() {
        let key = |c: char| c as u32;
        assert_eq!(shortcut_of(key('T'), true, false, false), Some(Shortcut::NewTab));
        assert_eq!(shortcut_of(0x09, true, true, false), Some(Shortcut::PreviousTab));
        assert_eq!(shortcut_of(0x7B, false, false, false), Some(Shortcut::Devtools));
        assert_eq!(shortcut_of(0x25, false, false, true), Some(Shortcut::Back));
        assert_eq!(shortcut_of(0xBB, true, true, false), Some(Shortcut::ZoomIn));
        // Escribir no es un atajo, y Ctrl+Alt es AltGr: así se escribe la @ en varios teclados.
        assert_eq!(shortcut_of(key('T'), false, false, false), None);
        assert_eq!(shortcut_of(key('L'), true, false, true), None);
    }

    #[test]
    fn solo_abre_paginas_web() {
        for ok in ["https://accounts.google.com/", "HTTP://localhost:5173", "about:blank"] {
            assert!(navigable(ok), "{ok}");
        }
        for bad in ["javascript:alert(1)", "file:///etc/passwd", "mailto:a@b.c", "about:config", "nada"] {
            assert!(!navigable(bad), "{bad}");
        }
    }

    #[test]
    fn el_host_y_si_es_de_esta_maquina() {
        assert_eq!(host_of("https://localhost:8443/a?b#c"), "localhost:8443");
        assert_eq!(name_of("https://localhost:8443/a"), "localhost");
        assert_eq!(name_of("https://[::1]/"), "[::1]");
        assert!(external("mailto:a@b.c") && !external("blob:https://x.com/1"));
        assert!(is_local("localhost") && is_local("127.0.0.1") && is_local("[::1]") && is_local("app.localhost"));
        assert!(!is_local("localhost.evil.com") && !is_local("example.com"));
    }

    #[test]
    fn un_mensaje_sin_pagina_no_es_de_nadie() {
        assert_eq!(envelope(r#"{"view":"a","message":{"type":"nav"}}"#).unwrap().0, "a");
        assert!(envelope(r#"{"view":null,"message":{}}"#).is_none());
        assert!(envelope("cualquier cosa").is_none());
    }

    #[test]
    fn una_descarga_no_pisa_nada_ni_sale_de_la_carpeta() {
        let dir = std::env::temp_dir().join(format!("cc-pages-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(unique_path(&dir, "informe.pdf"), dir.join("informe.pdf"));
        std::fs::write(dir.join("informe.pdf"), "x").unwrap();
        assert_eq!(unique_path(&dir, "informe.pdf"), dir.join("informe (1).pdf"));
        assert_eq!(unique_path(&dir, "../../.bashrc"), dir.join("bashrc"));
        assert_eq!(unique_path(&dir, "/"), dir.join("descarga"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// La dirección la puede elegir cualquier sitio: no puede meter código en la página de error.
    #[test]
    fn la_pagina_de_error_no_ejecuta_lo_que_trae_la_direccion() {
        let html = failure_page("http://<script>alert(1)</script>/x", "no se encontró <b>");
        assert!(!html.contains("<script>") && !html.contains("<b>"));
        assert!(failure_page("https://x.com/a", "").contains("<h1>x.com</h1>"));
    }
}
