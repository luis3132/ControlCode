use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::agent::{self, Caller};
use super::convert::{completions, diagnostic, hover, locations, path_to_uri, uri_to_path};
use super::server::setting;
use super::wire::{read_message, write_message};
use super::{find_root, Owner};
use crate::database::DbConnection;
use crate::extensions::manifest::RootStrategy;
use crate::extensions::registry;

fn db() -> DbConnection {
    Arc::new(Mutex::new(crate::database::test_db()))
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("cc-lsp-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn el_cable_lleva_el_largo_en_bytes_y_tolera_encabezados_de_mas() {
    let mut out = Vec::new();
    write_message(&mut out, "{\"a\":\"ñ\"}".as_bytes()).unwrap();
    assert!(out.starts_with(b"Content-Length: 10\r\n\r\n"), "la ñ son dos bytes");
    let mut more = b"\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: 2\r\n\r\n{}".to_vec();
    out.append(&mut more);
    let mut input = BufReader::new(&out[..]);
    assert_eq!(read_message(&mut input).unwrap().unwrap(), "{\"a\":\"ñ\"}".as_bytes());
    assert_eq!(read_message(&mut input).unwrap().unwrap(), b"{}");
    assert_eq!(read_message(&mut input).unwrap(), None);
    assert!(read_message(&mut BufReader::new(&b"X: 1\r\n\r\n{}"[..])).is_err(), "sin largo no se sabe dónde termina");
}

#[test]
fn rutas_y_uris_van_y_vuelven_con_espacios_y_acentos() {
    let path = Path::new("/home/ana/mis proyectos/canción#1/main.rs");
    let uri = path_to_uri(path);
    assert_eq!(uri, "file:///home/ana/mis%20proyectos/canci%C3%B3n%231/main.rs");
    assert_eq!(uri_to_path(&uri).unwrap(), path);
    assert_eq!(uri_to_path("file://localhost/tmp/x").unwrap(), Path::new("/tmp/x"));
    assert_eq!(uri_to_path("https://x"), None);
}

#[test]
fn la_raiz_es_la_carpeta_con_marcador_sin_salir_del_workspace() {
    let ws = temp("raiz");
    std::fs::create_dir_all(ws.join("crates/a/src")).unwrap();
    std::fs::write(ws.join("Cargo.toml"), "").unwrap();
    std::fs::write(ws.join("crates/a/Cargo.toml"), "").unwrap();
    let file = ws.join("crates/a/src/lib.rs");
    let markers = vec!["Cargo.toml".to_string()];
    assert_eq!(find_root(&ws, &file, &markers, RootStrategy::Nearest), ws.join("crates/a"));
    assert_eq!(find_root(&ws, &file, &markers, RootStrategy::Outermost), ws, "un workspace de Cargo es un proyecto");
    // Un marcador por encima del workspace no cuenta.
    let inner = ws.join("crates");
    assert_eq!(find_root(&inner, &inner.join("x.rs"), &["nada".into()], RootStrategy::Nearest), inner);
    assert_eq!(find_root(&ws.join("crates/a"), &file, &markers, RootStrategy::Outermost), ws.join("crates/a"));
}

#[test]
fn las_formas_del_protocolo_quedan_en_una_sola() {
    // Hover: string, MarkedString con lenguaje, lista y MarkupContent.
    assert_eq!(hover(&json!({ "contents": "hola" })).unwrap()["contents"], "hola");
    assert_eq!(hover(&json!({ "contents": { "language": "rust", "value": "fn x()" } })).unwrap()["contents"], "```rust\nfn x()\n```");
    assert_eq!(hover(&json!({ "contents": ["a", { "kind": "markdown", "value": "b" }] })).unwrap()["contents"], "a\n\n---\n\nb");
    assert!(hover(&json!({ "contents": "" })).is_none());

    // Definición: Location, lista y LocationLink.
    let range = json!({ "start": { "line": 1, "character": 2 }, "end": { "line": 1, "character": 5 } });
    assert_eq!(locations(&json!({ "uri": "file:///a.rs", "range": range }))[0]["path"], "/a.rs");
    let link = json!([{ "targetUri": "file:///b.rs", "targetRange": {}, "targetSelectionRange": range }]);
    assert_eq!(locations(&link)[0]["range"], range);
    assert!(locations(&Value::Null).is_empty());

    // Completado: lista con valores por defecto, `InsertReplaceEdit` y snippets.
    let list = completions(&json!({
        "isIncomplete": true,
        "itemDefaults": { "editRange": { "insert": range, "replace": range }, "insertTextFormat": 2 },
        "items": [
            { "label": "zeta", "sortText": "2" },
            { "label": "alfa", "sortText": "1", "textEdit": { "insert": range, "replace": range, "newText": "alfa()" }, "documentation": { "kind": "markdown", "value": "doc" } },
        ],
    }));
    assert_eq!(list["incomplete"], true);
    assert_eq!(list["items"][0]["label"], "alfa", "en el orden del servidor");
    assert_eq!(list["items"][0]["edit"]["newText"], "alfa()");
    assert_eq!(list["items"][0]["documentation"], "doc");
    assert_eq!(list["items"][1]["edit"]["range"], range, "el rango por defecto de la lista");
    assert_eq!(list["items"][1]["isSnippet"], true);

    let d = diagnostic(&json!({ "range": range, "severity": 2, "code": 308, "source": "rustc", "message": "m" }));
    assert_eq!((d["severity"].as_str(), d["code"].as_str()), (Some("warning"), Some("308")));
}

#[test]
fn los_settings_se_contestan_por_seccion() {
    let settings = json!({ "rust-analyzer": { "check": { "command": "clippy" } }, "java.format": { "enabled": false } });
    assert_eq!(setting(Some(&settings), Some("rust-analyzer.check.command")), "clippy");
    assert_eq!(setting(Some(&settings), Some("java.format")), json!({ "enabled": false }), "una clave con punto, tal cual");
    assert_eq!(setting(Some(&settings), Some("nada.de.esto")), Value::Null);
    assert_eq!(setting(Some(&settings), None), settings);
    assert_eq!(setting(None, Some("x")), Value::Null);
}

// ── De punta a punta, con un servidor de mentira ─────────────────────

/// Un servidor LSP mínimo en Node. Marca como error cada línea con `ERROR`; contesta hover
/// con la posición y lo que le respondió la app a `workspace/configuration`; se muere si
/// abren un archivo con `CRASH`. `SLOW_INIT` en el entorno demora `initialize`.
const FAKE_SERVER: &str = r#"
let buf = Buffer.alloc(0), id = 1000, flag = "?", docs = new Map();
const send = (m) => { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...m })); process.stdout.write(`Content-Length: ${b.length}\r\n\r\n`); process.stdout.write(b); };
const publish = (uri) => {
  const text = docs.get(uri) ?? "";
  const diagnostics = text.split("\n").flatMap((l, i) => l.includes("ERROR") ? [{ range: { start: { line: i, character: l.indexOf("ERROR") }, end: { line: i, character: l.indexOf("ERROR") + 5 } }, severity: 1, source: "fake", message: "hay un ERROR" }] : []);
  send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics } });
};
const handle = (m) => {
  if (m.method === "initialize") { setTimeout(() => send({ id: m.id, result: { capabilities: { textDocumentSync: { openClose: true, change: 1, save: { includeText: true } }, hoverProvider: true } } }), process.env.SLOW_INIT ? 700 : 0); return; }
  if (m.method === "initialized") {
    send({ id: id++, method: "workspace/configuration", params: { items: [{ section: "fake.flag" }] } });
    send({ id: id++, method: "client/registerCapability", params: { registrations: [{ id: "w", method: "workspace/didChangeWatchedFiles", registerOptions: { watchers: [{ globPattern: "**/*.fk" }] } }] } });
    return;
  }
  if (m.method === "workspace/didChangeWatchedFiles") { for (const c of m.params.changes) process.stderr.write(`vigilado ${c.type} ${c.uri.split("/").pop()}\n`); return; }
  if (m.id >= 1000 && !m.method) { if (Array.isArray(m.result)) flag = JSON.stringify(m.result[0]); return; }
  if (m.method === "textDocument/didOpen") {
    if (m.params.textDocument.text.includes("CRASH")) process.exit(3);
    docs.set(m.params.textDocument.uri, m.params.textDocument.text); publish(m.params.textDocument.uri); return;
  }
  if (m.method === "textDocument/didChange") { docs.set(m.params.textDocument.uri, m.params.contentChanges[0].text); publish(m.params.textDocument.uri); return; }
  if (m.method === "textDocument/didSave") { process.stderr.write("guardado " + (m.params.text ?? "sin texto") + "\n"); return; }
  if (m.method === "textDocument/hover") { const p = m.params.position; send({ id: m.id, result: { contents: { kind: "markdown", value: `en ${p.line}:${p.character} flag=${flag}` } } }); return; }
  if (m.method === "textDocument/definition") { send({ id: m.id, result: [{ uri: m.params.textDocument.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] }); return; }
  if (m.method === "shutdown") { send({ id: m.id, result: null }); return; }
  if (m.method === "exit") process.exit(0);
  if (m.id !== undefined && m.method) send({ id: m.id, error: { code: -32601, message: "no" } });
};
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const head = buf.indexOf("\r\n\r\n"); if (head < 0) return;
    const len = Number(/Content-Length: (\d+)/i.exec(buf.slice(0, head).toString())[1]);
    if (buf.length < head + 4 + len) return;
    const body = buf.slice(head + 4, head + 4 + len); buf = buf.slice(head + 4 + len);
    handle(JSON.parse(body.toString()));
  }
});
"#;

fn node() -> Option<PathBuf> {
    crate::util::find_program("node")
}

/// Una extensión de lenguaje de mentira, registrada y activa en todos lados.
fn fake_language(db: &DbConnection, id: &str, slow: bool) -> PathBuf {
    let dir = temp(&format!("ext-{id}"));
    std::fs::write(dir.join("server.js"), FAKE_SERVER).unwrap();
    let args = if slow { json!(["-e", "process.env.SLOW_INIT='1'; require(process.argv[1])", "${extensionDir}/server.js"]) } else { json!(["${extensionDir}/server.js"]) };
    let manifest = json!({
        "id": id, "name": "Fake", "version": "1.0.0",
        "contributes": { "languages": [{
            "id": "fake", "name": "Fake LS",
            "documents": [{ "languageId": "fake", "extensions": [".fk"] }],
            "server": { "command": "node", "args": args },
            "rootMarkers": ["fake.toml"],
            "settings": { "fake": { "flag": "on" } },
        }] },
    });
    std::fs::write(dir.join("extension.json"), manifest.to_string()).unwrap();
    // `require` de un .js con `"type": "module"` arriba fallaría; esta carpeta no tiene.
    std::fs::write(dir.join("package.json"), "{\"type\":\"commonjs\"}").unwrap();
    let conn = db.lock().unwrap();
    registry::register(&conn, id, &dir).unwrap();
    registry::set_enabled(&conn, id, registry::EVERYWHERE, true).unwrap();
    dir
}

fn wait_until(what: &str, limit: Duration, mut ok: impl FnMut() -> bool) {
    let deadline = Instant::now() + limit;
    while !ok() {
        assert!(Instant::now() < deadline, "no pasó a tiempo: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn messages(path: &Path) -> Vec<String> {
    super::diagnostics_of(path).iter().map(|d| d["message"].as_str().unwrap_or("").to_string()).collect()
}

#[test]
fn el_editor_abre_escribe_y_pregunta_y_los_errores_van_y_vienen() {
    let Some(_) = node() else { return };
    let db = db();
    fake_language(&db, "acme.fake-editor", true);
    let ws = temp("ws-editor");
    let file = ws.join("main.fk");
    let cwd = ws.to_string_lossy().into_owned();

    // Sin extensión que lo atienda, no pasa nada.
    let conn = db.lock().unwrap();
    assert!(super::open(&conn, &cwd, &ws.join("x.txt"), Some("hola".into()), Owner::Editor).unwrap().is_none());
    // Se abre mientras `initialize` todavía no volvió: el `didOpen` espera en la compuerta.
    let target = super::open(&conn, &cwd, &file, Some("bien\nun ERROR acá".into()), Owner::Editor).unwrap().unwrap();
    drop(conn);
    assert_eq!(target.language_id, "fake");
    assert!(super::ask(&file, "textDocument/hover", json!({ "position": { "line": 0, "character": 0 } }), Duration::ZERO, Duration::from_secs(5)).is_err(), "el editor no espera a que arranque");

    wait_until("el error del archivo", Duration::from_secs(10), || messages(&file) == ["hay un ERROR"]);
    let d = &super::diagnostics_of(&file)[0];
    assert_eq!((d["range"]["start"]["line"].as_u64(), d["range"]["start"]["character"].as_u64()), (Some(1), Some(3)));
    assert_eq!(super::diagnostics_under(&cwd).len(), 1);

    super::change(&file, "todo bien".into()).unwrap();
    wait_until("que se borre", Duration::from_secs(5), || messages(&file).is_empty());

    // La app le contestó la configuración con los settings del manifest.
    let hover = super::ask(&file, "textDocument/hover", json!({ "position": { "line": 0, "character": 4 } }), Duration::from_secs(5), Duration::from_secs(5)).unwrap();
    assert_eq!(super::convert::hover(&hover).unwrap()["contents"], "en 0:4 flag=\"on\"");

    let servers = super::servers_under(&cwd);
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0]["state"], "ready");
    assert_eq!(servers[0]["root"], cwd.as_str(), "sin marcador, la raíz es el workspace");

    super::save(&file, Some("guardado ERROR".into())).unwrap();
    wait_until("el error de lo guardado", Duration::from_secs(5), || !messages(&file).is_empty());
    let logs = super::logs_of("acme.fake-editor");
    wait_until("el didSave con su texto", Duration::from_secs(5), || super::logs_of("acme.fake-editor")[0].1.iter().any(|l| l == "guardado guardado ERROR"));
    assert_eq!(logs.len(), 1);

    super::close(&file);
    super::forget_extension("acme.fake-editor");
    assert!(super::diagnostics_of(&file).is_empty(), "desactivada, sus errores se van del editor");
    assert!(super::servers_under(&cwd).is_empty());
}

#[test]
fn si_el_servidor_se_cae_se_relanza_con_sus_documentos_hasta_tres_veces() {
    let Some(_) = node() else { return };
    let db = db();
    fake_language(&db, "acme.fake-crash", false);
    let ws = temp("ws-crash");
    let cwd = ws.to_string_lossy().into_owned();
    let good = ws.join("bueno.fk");
    let conn = db.lock().unwrap();
    super::open(&conn, &cwd, &good, Some("un ERROR".into()), Owner::Editor).unwrap();
    wait_until("el primer error", Duration::from_secs(10), || !messages(&good).is_empty());

    // Abrir uno que lo tumba: se cae, y sus errores se borran.
    let bad = ws.join("malo.fk");
    super::open(&conn, &cwd, &bad, Some("CRASH".into()), Owner::Editor).unwrap();
    drop(conn);
    wait_until("la caída", Duration::from_secs(10), || super::servers_under(&cwd)[0]["state"] == "failed");
    wait_until("que se borren sus errores", Duration::from_secs(10), || messages(&good).is_empty());
    super::close(&bad);

    // El próximo cambio lo relanza y le vuelve a abrir lo que tenía abierto.
    super::change(&good, "otro ERROR".into()).unwrap();
    wait_until("el error de nuevo", Duration::from_secs(10), || !messages(&good).is_empty());

    // Dos caídas más en un minuto: ya no se relanza solo.
    for _ in 0..2 {
        let conn = db.lock().unwrap();
        let _ = super::open(&conn, &cwd, &bad, Some("CRASH".into()), Owner::Editor);
        drop(conn);
        wait_until("otra caída", Duration::from_secs(10), || super::servers_under(&cwd)[0]["state"] == "failed");
        super::close(&bad);
    }
    let err = super::change(&good, "y otro ERROR".into()).unwrap_err();
    assert!(err.contains("3 veces"), "{err}");
    // Reiniciar la extensión olvida las caídas.
    super::stop_extension("acme.fake-crash");
    super::change(&good, "último ERROR".into()).unwrap();
    wait_until("vuelve", Duration::from_secs(10), || !messages(&good).is_empty());
    super::forget_extension("acme.fake-crash");
}

#[test]
fn un_agente_ve_los_mismos_errores_y_navega_desde_1() {
    let Some(_) = node() else { return };
    let db = db();
    fake_language(&db, "acme.fake-agent", false);
    let ws = temp("ws-agent");
    std::fs::write(ws.join("fake.toml"), "").unwrap();
    std::fs::create_dir_all(ws.join("src")).unwrap();
    std::fs::write(ws.join("src/a.fk"), "uno\ndos ERROR\n").unwrap();
    let caller = Caller { workspace: ws.to_string_lossy().into_owned(), cwd: ws.to_string_lossy().into_owned() };

    let out = agent::diagnostics(&db, &caller, Some("src/a.fk"), Some(10)).unwrap();
    assert!(out.starts_with("1 error(s), 0 warning(s)"), "{out}");
    assert!(out.contains("src/a.fk:2:5 error: hay un ERROR [fake]"), "{out}");

    // El agente arregla el archivo en disco y vuelve a preguntar: se lee de nuevo.
    std::fs::write(ws.join("src/a.fk"), "uno\ndos\n").unwrap();
    let out = agent::diagnostics(&db, &caller, Some("src/a.fk"), Some(10)).unwrap();
    assert!(out.starts_with("No problems in src/a.fk (Fake LS)"), "{out}");

    let hover = agent::at_position(&db, &caller, "lsp.hover", &json!({ "path": "src/a.fk", "line": 2, "column": 3 })).unwrap();
    assert!(hover.starts_with("en 1:2"), "línea y columna desde 1 → desde 0: {hover}");
    let def = agent::at_position(&db, &caller, "lsp.definition", &json!({ "path": "src/a.fk", "line": 1, "column": 1 })).unwrap();
    assert_eq!(def, "src/a.fk:1:1  uno");

    // Lo que no atiende nadie lo dice, con lo que sí hay.
    std::fs::write(ws.join("notas.txt"), "x").unwrap();
    let err = agent::diagnostics(&db, &caller, Some("notas.txt"), Some(1)).unwrap_err();
    assert!(err.contains("Enabled languages here: Fake LS"), "{err}");

    // Sin archivo: lanza el servidor del proyecto (por su marcador) y lista lo que sabe.
    super::forget_extension("acme.fake-agent");
    fake_language(&db, "acme.fake-agent", false);
    let out = agent::diagnostics(&db, &caller, None, Some(10)).unwrap();
    assert!(out.contains("Started: Fake LS"), "{out}");
    super::forget_extension("acme.fake-agent");
}

#[test]
fn los_globs_de_lsp_se_entienden_como_los_de_vscode() {
    use super::watch::{glob_regex, globs};
    let is = |glob: &str, path: &str| glob_regex(glob).unwrap().is_match(path);
    assert!(is("**/*.java", "home/ana/p/src/A.java") && is("**/*.java", "A.java"));
    assert!(!is("**/*.java", "home/ana/p/A.javax"));
    assert!(is("**/{pom.xml,build.gradle}", "p/pom.xml") && is("**/{pom.xml,build.gradle}", "p/sub/build.gradle"));
    assert!(is("src/*.rs", "src/main.rs") && !is("src/*.rs", "src/a/main.rs"));
    assert!(is("**/.settings/*.prefs", "p/.settings/org.eclipse.jdt.core.prefs"));
    assert!(is("file?.[ch]", "file1.c") && !is("file?.[!ch]", "file1.c"));
    assert!(is("**", "cualquier/cosa"));

    let base = std::env::temp_dir();
    let list = globs(&json!({ "watchers": [
        { "globPattern": "**/*.java" },
        { "globPattern": { "baseUri": path_to_uri(&base), "pattern": "src/**" }, "kind": 4 },
    ] }));
    assert!(list[0].matches(Path::new("/p/src/A.java"), 2));
    assert!(list[1].matches(&base.join("src/x/y.txt"), 3), "borrado");
    assert!(!list[1].matches(&base.join("src/x/y.txt"), 2), "kind 4: solo borrados");
    assert!(!list[1].matches(Path::new("/otra/src/y.txt"), 3), "fuera de su base");
}

#[test]
fn lo_que_cambia_en_disco_le_llega_al_servidor_que_lo_pidio() {
    let Some(_) = node() else { return };
    let db = db();
    fake_language(&db, "acme.fake-watch", false);
    let ws = temp("ws-watch");
    std::fs::create_dir_all(ws.join("node_modules")).unwrap();
    let cwd = ws.to_string_lossy().into_owned();
    let conn = db.lock().unwrap();
    super::open(&conn, &cwd, &ws.join("a.fk"), Some("x".into()), Owner::Editor).unwrap();
    drop(conn);
    let logs = || super::logs_of("acme.fake-watch").first().map(|(_, l)| l.clone()).unwrap_or_default();
    // Lo que registra llega después de `initialized`: se escribe recién cuando ya vigila.
    wait_until("que empiece a vigilar", Duration::from_secs(30), || logs().iter().any(|l| l.contains("vigilando")));
    std::fs::write(ws.join("node_modules/dep.fk"), "no se cuenta").unwrap();
    std::fs::write(ws.join("notas.txt"), "no lo pidió").unwrap();
    std::fs::write(ws.join("b.fk"), "lo escribió un agente").unwrap();
    wait_until("el aviso del archivo nuevo", Duration::from_secs(30), || logs().iter().any(|l| l == "vigilado 1 b.fk"));
    std::thread::sleep(Duration::from_millis(600));
    assert!(!logs().iter().any(|l| l.contains("dep.fk") || l.contains("notas.txt")), "{:?}", logs());
    std::fs::remove_file(ws.join("b.fk")).unwrap();
    wait_until("el aviso del borrado", Duration::from_secs(30), || logs().iter().any(|l| l == "vigilado 3 b.fk"));
    super::forget_extension("acme.fake-watch");
}

#[test]
fn un_manifest_con_lenguajes_se_valida() {
    use crate::extensions::manifest::Manifest;
    let base = |languages: Value| json!({ "id": "acme.x", "name": "X", "version": "1.0.0", "contributes": { "languages": languages } }).to_string();
    let ok = json!([{ "id": "x", "name": "X", "documents": [{ "languageId": "x", "extensions": [".x", ".d.x"] }], "server": { "command": "x-ls" } }]);
    let m = Manifest::parse(&base(ok)).unwrap();
    assert_eq!(m.contributes.languages[0].root, RootStrategy::Nearest);

    let bad = |languages: Value| Manifest::parse(&base(languages)).unwrap_err();
    assert!(bad(json!([{ "id": "x", "name": "X", "documents": [{ "languageId": "x", "extensions": ["x"] }], "server": { "command": "x" } }])).contains("con su punto"));
    assert!(bad(json!([{ "id": "x", "name": "X", "documents": [], "server": { "command": "x" } }])).contains("qué archivos"));
    assert!(bad(json!([{ "id": "X!", "name": "X", "documents": [{ "languageId": "x", "extensions": [".x"] }], "server": { "command": "x" } }])).contains("minúsculas"));
    assert!(bad(json!([{ "id": "x", "name": "X", "documents": [{ "languageId": "x", "extensions": [".x"] }], "server": { "command": "x" }, "rootMarkers": ["a/b"] }])).contains("sin carpetas"));
}

/// Las tres extensiones de ejemplo contra sus servidores de verdad: TypeScript, rust-analyzer
/// y jdtls. Bajan lo que les falte (cientos de MB, minutos), así que no corre sola:
/// `CC_TEST_EXTENSIONS_REPO=<clon de controlcode-extensions> CC_TEST_EXT_DATA=<carpeta>
/// cargo test --lib real -- --ignored --nocapture`.
#[test]
#[ignore]
fn con_los_servidores_de_verdad() {
    let only = std::env::var("CC_TEST_LANGS").unwrap_or_else(|_| "typescript,rust,java".into());
    let db = db();
    // Las extensiones están en su propio repositorio (luis3132/controlcode-extensions).
    let Some(examples) = std::env::var_os("CC_TEST_EXTENSIONS_REPO").map(PathBuf::from) else {
        eprintln!("falta CC_TEST_EXTENSIONS_REPO: la carpeta de controlcode-extensions");
        return;
    };
    let ask = |file: &Path, method: &str, line: u32, character: u32| {
        super::ask(file, method, json!({ "position": { "line": line, "character": character }, "context": { "includeDeclaration": true } }), Duration::from_secs(120), Duration::from_secs(60))
    };
    let check = |name: &str, files: &[(&str, &str)], main: &str, error: &str, def: (u32, u32, &str), rename: Option<(&str, &str, &str)>| {
        if !only.split(',').any(|l| l == name) {
            return;
        }
        let started = Instant::now();
        let id = format!("controlcode.{name}");
        let conn = db.lock().unwrap();
        registry::register(&conn, &id, &examples.join(name)).unwrap();
        registry::set_enabled(&conn, &id, registry::EVERYWHERE, true).unwrap();
        let ws = temp(&format!("real-{name}"));
        for (path, text) in files {
            let path = ws.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let cwd = ws.to_string_lossy().into_owned();
        let file = ws.join(main);
        let text = std::fs::read_to_string(&file).unwrap();
        super::open(&conn, &cwd, &file, Some(text), Owner::Editor).unwrap().expect("la extensión atiende el archivo");
        drop(conn);

        let show = || format!("{:?}\n{:?}", messages(&file), super::logs_of(&id).first().map(|(_, l)| l.iter().rev().take(15).cloned().collect::<Vec<_>>()));
        let deadline = Instant::now() + Duration::from_secs(900);
        while !messages(&file).iter().any(|m| m.contains(error)) {
            assert!(Instant::now() < deadline, "{name}: no llegó «{error}»: {}", show());
            std::thread::sleep(Duration::from_millis(200));
        }
        eprintln!("[{name}] errores en {:?}: {:?}", started.elapsed(), messages(&file));

        let hover = ask(&file, "textDocument/hover", def.0, def.1).unwrap();
        eprintln!("[{name}] hover: {}", super::convert::hover(&hover).map(|h| h["contents"].to_string()).unwrap_or_default().chars().take(120).collect::<String>());
        let found = super::convert::locations(&ask(&file, "textDocument/definition", def.0, def.1).unwrap());
        assert!(found.iter().any(|l| l["path"].as_str().is_some_and(|p| p.ends_with(def.2))), "{name}: definición {found:?}");
        let refs = super::convert::locations(&ask(&file, "textDocument/references", def.0, def.1).unwrap());
        eprintln!("[{name}] definición → {def:?}, {} referencias", refs.len());
        assert!(!refs.is_empty(), "{name}: referencias");

        // Un agente cambia otro archivo en disco, sin pasar por el editor.
        if let Some((path, from, to)) = rename {
            let other = ws.join(path);
            std::fs::write(&other, std::fs::read_to_string(&other).unwrap().replace(from, to)).unwrap();
            let deadline = Instant::now() + Duration::from_secs(60);
            loop {
                let found = super::convert::locations(&ask(&file, "textDocument/definition", def.0, def.1).unwrap());
                let gone = !found.iter().any(|l| l["path"].as_str().is_some_and(|p| p.ends_with(def.2)));
                if gone {
                    break;
                }
                assert!(Instant::now() < deadline, "{name}: no se enteró de que cambió {path}: {}", show());
                std::thread::sleep(Duration::from_millis(500));
            }
            eprintln!("[{name}] se enteró de {path}; errores: {:?}", messages(&file));
        }
        super::forget_extension(&id);
    };

    check(
        "typescript",
        &[("tsconfig.json", "{}"), ("src/a.ts", "export function greet(n: string) {\n  return n;\n}\n"), ("src/main.ts", "import { greet } from \"./a\";\nconst x: number = greet(\"hola\");\nconsole.log(x);\n")],
        "src/main.ts",
        "not assignable to type 'number'",
        (1, 19, "src/a.ts"),
        Some(("src/a.ts", "greet", "saludar")),
    );
    check(
        "rust",
        &[("Cargo.toml", "[package]\nname = \"real\"\nversion = \"0.1.0\"\nedition = \"2021\"\n"), ("src/a.rs", "pub fn greet() -> String {\n    String::new()\n}\n"), ("src/main.rs", "mod a;\nfn main() {\n    let x: i32 = a::greet();\n    println!(\"{x}\");\n}\n")],
        "src/main.rs",
        "mismatched types",
        (2, 20, "src/a.rs"),
        Some(("src/a.rs", "greet", "saludar")),
    );
    check(
        "java",
        &[
            ("pom.xml", "<project xmlns=\"http://maven.apache.org/POM/4.0.0\"><modelVersion>4.0.0</modelVersion><groupId>x</groupId><artifactId>real</artifactId><version>1</version><properties><maven.compiler.release>17</maven.compiler.release></properties></project>"),
            ("src/main/java/x/B.java", "package x;\n\npublic class B {\n    public int hello() {\n        return 1;\n    }\n}\n"),
            ("src/main/java/x/A.java", "package x;\n\npublic class A {\n    int f() {\n        String s = new B().hello();\n        return 0;\n    }\n}\n"),
        ],
        "src/main/java/x/A.java",
        "Type mismatch",
        (4, 28, "src/main/java/x/B.java"),
        Some(("src/main/java/x/B.java", "hello", "hola")),
    );
}
