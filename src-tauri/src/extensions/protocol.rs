//! `ccext://`: los archivos de la interfaz de cada extensión.
//!
//! `ccext://localhost/<id>/ui/<archivo>` (en Windows, `http://ccext.localhost/…`). Solo sirve
//! lo que está adentro de `ui/`, y a cada HTML le agrega el script de `window.controlcode`.
//! Las vistas corren en un iframe sin `allow-same-origin`: no ven la app ni Tauri, y con
//! esta CSP tampoco pueden hablar con ningún servidor de afuera.

use std::borrow::Cow;
use std::path::Path;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

use super::manifest::is_ui_path;
use super::registry;
use crate::database::DbConnection;

pub const SCHEME: &str = "ccext";

/// El script de `window.controlcode`, tal cual se le sirve a cada vista.
pub const BRIDGE_JS: &str = BRIDGE;

const BRIDGE: &str = include_str!("assets/bridge.js");
const BASE_CSS: &str = include_str!("assets/base.css");

/// Dónde empieza la URL de una extensión. El webview de Windows no acepta esquemas propios
/// y Tauri los sirve como `http://<esquema>.localhost`.
pub fn base_url() -> &'static str {
    if cfg!(windows) { "http://ccext.localhost/" } else { "ccext://localhost/" }
}

/// Lo que puede cargar una vista: lo suyo y nada de afuera.
pub fn csp() -> String {
    let own = "'self' ccext: http://ccext.localhost";
    format!(
        "default-src 'none'; script-src {own} 'unsafe-inline'; style-src {own} 'unsafe-inline'; \
         img-src {own} data: blob:; font-src {own} data:; media-src {own} data: blob:; connect-src {own}; \
         form-action 'none'; base-uri 'none'; frame-src 'none'"
    )
}

pub fn handle<R: Runtime>(ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = ctx.app_handle().clone();
    let path = request.uri().path().to_string();
    // El disco y la base no se tocan en el hilo del webview.
    std::thread::spawn(move || {
        let db = app.try_state::<DbConnection>().map(|db| db.inner().clone());
        responder.respond(serve(db.as_ref(), &path));
    });
}

fn reply(status: StatusCode, mime: &str, body: Cow<'static, [u8]>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_SECURITY_POLICY, csp())
        .header(header::CACHE_CONTROL, "no-store")
        // La vista tiene un origen opaco: sin esto no puede leer sus propios archivos con
        // `fetch` ni cargar un `<script type="module">` (lo que genera Vite). Lo que se sirve
        // es solo su `ui/`, que no tiene nada secreto.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header("X-Content-Type-Options", "nosniff")
        .body(body.into_owned())
        .unwrap_or_default()
}

fn not_found(why: &str) -> Response<Vec<u8>> {
    reply(StatusCode::NOT_FOUND, "text/plain; charset=utf-8", Cow::Owned(why.as_bytes().to_vec()))
}

pub(super) fn serve(db: Option<&DbConnection>, path: &str) -> Response<Vec<u8>> {
    let path = percent_decode(path.trim_start_matches('/'));
    match path.as_str() {
        "_/bridge.js" => return reply(StatusCode::OK, "text/javascript; charset=utf-8", Cow::Borrowed(BRIDGE.as_bytes())),
        "_/base.css" => return reply(StatusCode::OK, "text/css; charset=utf-8", Cow::Borrowed(BASE_CSS.as_bytes())),
        _ => {}
    }
    let Some((id, rel)) = path.split_once('/') else { return not_found("falta la extensión") };
    if !is_ui_path(rel) {
        return not_found("solo se sirve lo que está en ui/");
    }
    let Some(db) = db else { return not_found("la base no está disponible") };
    let dir = match db.lock().map_err(|e| e.to_string()).and_then(|conn| registry::find(&conn, id)) {
        Ok(entry) if entry.id == id => entry.dir,
        _ => return not_found("no hay ninguna extensión con ese id"),
    };
    let ui = dir.join("ui");
    let file = dir.join(rel);
    // Un enlace adentro de ui/ que apunta afuera tampoco se sirve.
    let inside = match (file.canonicalize(), ui.canonicalize()) {
        (Ok(file), Ok(ui)) => file.starts_with(ui).then_some(file),
        _ => None,
    };
    let Some(file) = inside.filter(|f| f.is_file()) else { return not_found("no existe") };
    let Ok(bytes) = std::fs::read(&file) else { return not_found("no se pudo leer") };
    let mime = mime_of(&file);
    if mime.starts_with("text/html") {
        return reply(StatusCode::OK, mime, Cow::Owned(with_bridge(&String::from_utf8_lossy(&bytes)).into_bytes()));
    }
    reply(StatusCode::OK, mime, Cow::Owned(bytes))
}

/// El script va primero en `<head>`: así existe antes que los de la extensión.
pub fn with_bridge(html: &str) -> String {
    const TAG: &str = "<script src=\"/_/bridge.js\"></script>";
    let lower = html.to_ascii_lowercase();
    let at = lower.find("<head").and_then(|start| lower[start..].find('>').map(|end| start + end + 1));
    match at {
        Some(at) => format!("{}{TAG}{}", &html[..at], &html[at..]),
        None => format!("{TAG}{html}"),
    }
}

fn mime_of(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        if bytes[i] == b'%'
            && let (Some(hi), Some(lo)) = (bytes.get(i + 1).and_then(|b| hex(*b)), bytes.get(i + 2).and_then(|b| hex(*b)))
        {
            out.push((hi * 16 + lo) as u8);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
