//! Prueba a mano del aislamiento de las vistas de extensiones en el webview del sistema.
//!
//! Una ventana oculta carga una vista por `ccext://` con la CSP, el puente y los encabezados
//! reales, y escribe en una línea `RESULT {…}` lo que la vista pudo hacer: hablar con la app
//! (`pong`, `called`, `event`), recibir el tema (`bg`) y el estado, leer sus archivos (`own`,
//! `module`), que la app pueda leer su icono para teñirlo (`icon`), y lo que no: conectarse afuera (`outside` = error), ver la app (`parentDom` =
//! blocked) o Tauri (`tauri` = undefined/undefined).
//!
//!     cargo run --example ccext_probe
//!
//! Verificado en Linux (WebKitGTK). Falta correrla en Windows (WebView2) y macOS (WKWebView).
use tauri::http::{header, Response};

const PARENT: &str = r#"<!doctype html><html><body>
<iframe id="f" sandbox="allow-scripts allow-forms" src="SRC"></iframe>
<script>
const log = [];
const report = (r) => { location.href = "probe://localhost/result?" + encodeURIComponent(JSON.stringify(r)); };
addEventListener("message", (e) => {
  const f = document.getElementById("f");
  if (e.source !== f.contentWindow) { log.push("foreign"); return; }
  const m = e.data; log.push(m.kind);
  if (m.kind === "hello") f.contentWindow.postMessage({ __ccext: 1, kind: "init", context: { extensionId: "acme.x", viewId: "main" }, state: { n: 1 }, theme: { "--cc-bg": "rgb(1, 2, 3)" } }, "*");
  if (m.kind === "host") f.contentWindow.postMessage({ __ccext: 1, kind: "reply", id: m.id, result: "pong:" + m.method }, "*");
  if (m.kind === "call") f.contentWindow.postMessage({ __ccext: 1, kind: "event", event: "changed", data: 42 }, "*") || f.contentWindow.postMessage({ __ccext: 1, kind: "reply", id: m.id, result: "called" }, "*");
  if (m.kind === "result") fetch("SRC".replace("index.html", "icon.svg")).then((r) => r.text()).catch((e) => "ERR " + e).then((icon) => report({ log, icon, ...m }));
});
setTimeout(() => report({ log, timeout: true }), 10000);
</script></body></html>"#;

const VIEW: &str = r#"<!doctype html><html><head><meta charset="utf-8"></head><body>
<script type="module">import { mod } from "./mod.js"; window.mod = mod;</script>
<script>
const violations = [];
document.addEventListener("securitypolicyviolation", (e) => violations.push(e.violatedDirective + " " + e.blockedURI));
controlcode.ready.then(async (ctx) => {
  let event = null; controlcode.on("changed", (d) => (event = d));
  const pong = await controlcode.host.ui.notify("hola");
  const called = await controlcode.call("list");
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--cc-bg").trim();
  let outside = "ok"; try { await fetch("http://127.0.0.1:9/x"); } catch (e) { outside = "error"; }
  let own = "ERR"; try { own = await (await fetch("data.json")).text(); } catch (e) { own = "ERR " + e; }
  let parentDom = "readable"; try { parent.document.title; } catch (e) { parentDom = "blocked"; }
  let storage = "usable"; try { localStorage.setItem("a", "1"); } catch (e) { storage = "blocked"; }
  await new Promise((r) => setTimeout(r, 300));
  const module = window.mod ?? "no cargó";
  parent.postMessage({ __ccext: 1, kind: "result", ctx, pong, called, event, bg, outside, own, parentDom, storage, violations, module,
    tauri: typeof window.__TAURI__ + "/" + typeof window.__TAURI_INTERNALS__, state: controlcode.state.get(), origin: location.origin, href: location.href }, "*");
});
</script></body></html>"#;

fn main() {
    let src = format!("{}acme.x/ui/index.html", controlcode_lib::extensions::protocol::base_url());
    tauri::Builder::default()
        .register_uri_scheme_protocol("probe", move |_ctx, req| {
            let path = req.uri().to_string();
            if path.contains("/result?") {
                let q = path.split_once("/result?").unwrap().1;
                println!("RESULT {}", urlencoding_decode(q));
                std::process::exit(0);
            }
            Response::builder().header(header::CONTENT_TYPE, "text/html").body(PARENT.replace("SRC", &src).into_bytes()).unwrap()
        })
        .register_uri_scheme_protocol("ccext", |_ctx, req| {
            let path = req.uri().path().to_string();
            let csp = controlcode_lib::extensions::protocol::csp();
            let (mime, body) = match path.as_str() {
                "/_/bridge.js" => ("text/javascript", controlcode_lib::extensions::protocol::BRIDGE_JS.to_string()),
                "/acme.x/ui/data.json" => ("application/json", "{\"own\":true}".to_string()),
                "/acme.x/ui/mod.js" => ("text/javascript", "export const mod = 'módulo ok';".to_string()),
                "/acme.x/ui/icon.svg" => ("image/svg+xml", "<svg/>".to_string()),
                _ => ("text/html", controlcode_lib::extensions::protocol::with_bridge(VIEW)),
            };
            Response::builder().header(header::CONTENT_TYPE, mime).header(header::CONTENT_SECURITY_POLICY, csp).header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*").body(body.into_bytes()).unwrap()
        })
        .setup(|app| {
            let url = if cfg!(windows) { "http://probe.localhost/index.html" } else { "probe://localhost/index.html" };
            tauri::WebviewWindowBuilder::new(app, "probe", tauri::WebviewUrl::CustomProtocol(url.parse().unwrap()))
                .visible(false)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .unwrap();
}

fn urlencoding_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && i + 2 < b.len()
            && let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16)
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
