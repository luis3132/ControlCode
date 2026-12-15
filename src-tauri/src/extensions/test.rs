//! Las extensiones: el manifest, el registro, el proceso y su supervisión, la API del host,
//! `ccext://` y lo que se escribe en la config de cada agente.
//!
//! Los del proceso lanzan un backend de verdad en Node (`FIXTURE`). Sin `node` en el PATH
//! se saltan, avisando.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::agents::{add_to_mcp_servers, add_to_opencode, codex_args, McpServer};
use super::api::Ctx;
use super::host::{self, Caller};
use super::manifest::{is_ui_path, Manifest, Scope};
use super::protocol::{serve, with_bridge};
use super::registry::{self, workspace_key, EVERYWHERE};
use super::storage;
use crate::database::DbConnection;

fn db() -> DbConnection {
    Arc::new(Mutex::new(crate::database::test_db()))
}

fn manifest(extra: Value) -> Result<Manifest, String> {
    let mut base = json!({ "id": "acme.db", "name": "DB", "version": "1.0.0" });
    if let (Some(base), Value::Object(extra)) = (base.as_object_mut(), extra) {
        base.extend(extra);
    }
    Manifest::parse(&base.to_string())
}

fn with_tools(tools: Value) -> Value {
    json!({ "backend": { "command": "node", "args": ["main.js"] }, "contributes": { "mcp": { "tools": tools } } })
}

// ---------------------------------------------------------------- manifest

#[test]
fn el_manifest_del_ejemplo_es_valido() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/extensions/notes");
    let m = Manifest::load(&dir).expect("el ejemplo tiene que cargar");
    assert_eq!(m.id, "controlcode.notes");
    assert_eq!(m.server_name(), Some("notes"));
    assert_eq!(m.tools().len(), 3);
    assert_eq!(m.contributes.views.len(), 1);
}

#[test]
fn el_manifest_de_docker_es_valido() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/extensions/docker");
    let m = Manifest::load(&dir).expect("el ejemplo de Docker tiene que cargar");
    assert_eq!(m.server_name(), Some("docker"));
    assert_eq!(m.backend.as_ref().unwrap().scope, Scope::Global, "Docker es uno solo para todos los proyectos");
    let remove = m.tools().iter().find(|t| t.name == "remove").unwrap();
    assert!(remove.destructive);
    assert!(m.tools().iter().filter(|t| t.read_only).count() >= 5);
}

#[test]
fn los_manifests_de_los_demas_ejemplos_son_validos() {
    let examples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/extensions");
    let load = |name: &str| Manifest::load(&examples.join(name)).unwrap_or_else(|e| panic!("{name}: {e}"));

    let db = load("database");
    assert_eq!(db.server_name(), Some("db"));
    assert!(db.tools().iter().find(|t| t.name == "query").unwrap().read_only);
    assert!(db.tools().iter().find(|t| t.name == "execute").unwrap().destructive);

    // Los de lenguaje: sin backend, solo su servidor, y cada uno con sus archivos.
    for (name, ext) in [("typescript", ".tsx"), ("rust", ".rs"), ("java", ".java")] {
        let m = load(name);
        assert!(m.backend.is_none(), "{name}");
        let languages = &m.contributes.languages;
        assert!(
            languages.iter().any(|l| l.documents.iter().any(|d| d.extensions.iter().any(|e| e == ext))),
            "{name} tiene que atender {ext}",
        );
    }
}

#[test]
fn un_id_tiene_que_ser_editor_punto_nombre() {
    for bad in ["db", "Acme.db", "acme.", ".db", "acme.d_b", "acme.-db"] {
        assert!(manifest(json!({ "id": bad })).is_err(), "{bad} no debería valer");
    }
    assert!(manifest(json!({ "id": "acme-co.db-manager2" })).is_ok());
}

#[test]
fn el_servidor_toma_la_ultima_parte_del_id_y_no_puede_llamarse_controlcode() {
    let m = manifest(with_tools(json!([{ "name": "q", "description": "d" }]))).unwrap();
    assert_eq!(m.server_name(), Some("db"));

    let mut bad = with_tools(json!([{ "name": "q", "description": "d" }]));
    bad["contributes"]["mcp"]["server"] = json!("controlcode");
    assert!(manifest(bad).unwrap_err().contains("servidor de la app"));

    let mut under = with_tools(json!([{ "name": "q", "description": "d" }]));
    under["contributes"]["mcp"]["server"] = json!("my_db");
    assert!(manifest(under).is_err(), "con guion bajo, Gemini y OpenCode no lo separan de la tool");
}

#[test]
fn las_tools_se_validan() {
    let err = |tools: Value| manifest(with_tools(tools)).unwrap_err();
    assert!(err(json!([{ "name": "a b", "description": "d" }])).contains("solo puede llevar"));
    assert!(err(json!([{ "name": "q", "description": "d" }, { "name": "q", "description": "d" }])).contains("dos veces"));
    assert!(err(json!([{ "name": "q", "description": " " }])).contains("descripción"));
    assert!(err(json!([{ "name": "q", "description": "d", "inputSchema": { "type": "string" } }])).contains("object"));
    assert!(err(json!([{ "name": "q", "description": "d", "readOnly": true, "destructive": true }])).contains("a la vez"));
    assert!(err(json!([])).contains("ninguna tool"));
}

#[test]
fn una_tool_sin_schema_recibe_uno_vacio_y_sus_anotaciones() {
    let m = manifest(with_tools(json!([
        { "name": "look", "description": "d", "readOnly": true },
        { "name": "drop", "description": "d", "destructive": true, "timeoutSecs": 99999 },
    ])))
    .unwrap();
    let look = m.tools()[0].schema();
    assert_eq!(look["inputSchema"]["type"], "object");
    assert_eq!(look["annotations"]["readOnlyHint"], true);
    assert!(look["annotations"].get("destructiveHint").is_none());
    let drop = &m.tools()[1];
    assert_eq!(drop.schema()["annotations"]["destructiveHint"], true);
    assert_eq!(drop.timeout(), Duration::from_secs(super::manifest::MAX_TOOL_SECS), "el tope manda");
    assert_eq!(m.tools()[0].timeout(), Duration::from_secs(60));
}

#[test]
fn tools_y_comandos_necesitan_backend() {
    let tools = json!({ "contributes": { "mcp": { "tools": [{ "name": "q", "description": "d" }] } } });
    assert!(manifest(tools).unwrap_err().contains("backend"));
    let commands = json!({ "contributes": { "commands": [{ "id": "go", "title": "Go" }] } });
    assert!(manifest(commands).unwrap_err().contains("backend"));
}

#[test]
fn un_mcp_externo_no_lleva_tools_ni_variables_que_todavia_no_se_reemplazan() {
    let ext = |args: Value| json!({ "contributes": { "mcp": { "external": { "command": "npx", "args": args } } } });
    assert!(manifest(ext(json!(["-y", "@acme/mcp"]))).is_ok());
    assert!(manifest(ext(json!(["--token", "${secret:token}"]))).unwrap_err().contains("todavía no"));
    let mut both = ext(json!([]));
    both["contributes"]["mcp"]["tools"] = json!([{ "name": "q", "description": "d" }]);
    assert!(manifest(both).unwrap_err().contains("no los dos"));
}

#[test]
fn el_programa_es_de_la_extension_o_del_path() {
    let with = |command: Value| manifest(json!({ "backend": { "command": command } }));
    assert!(with(json!("bin/server")).is_ok());
    assert!(with(json!("node")).is_ok());
    for bad in ["/usr/bin/node", "../x", "bin/../../x", "C:\\x.exe", "\\\\server\\x", "..\\x"] {
        assert!(with(json!(bad)).is_err(), "{bad} no debería valer");
    }
    assert!(with(json!({ "linux-x64": "bin/a", "windows-x64": "/abs" })).is_err(), "se miran todas las plataformas");
}

#[test]
fn un_programa_por_plataforma_dice_cual_falta() {
    let m = manifest(json!({ "backend": { "command": { "nada-x99": "bin/a" } } })).unwrap();
    let err = m.backend.unwrap().command.resolve(Path::new("/tmp")).unwrap_err();
    assert!(err.contains(&super::manifest::platform()) && err.contains("nada-x99"), "{err}");
}

#[test]
fn engine_acepta_la_misma_mayor_y_una_menor_que_no_sea_nueva() {
    for ok in ["1", "1.0", "^1.0"] {
        assert!(manifest(json!({ "engine": ok })).is_ok(), "{ok}");
    }
    for bad in ["2.0", "^1.5", "0.9", "uno"] {
        assert!(manifest(json!({ "engine": bad })).is_err(), "{bad}");
    }
}

#[test]
fn las_vistas_viven_en_ui_y_los_permisos_tienen_que_existir() {
    let view = |entry: &str| json!({ "contributes": { "views": [{ "id": "main", "title": "T", "entry": entry }] } });
    let m = manifest(view("ui/index.html")).unwrap();
    assert_eq!(m.contributes.views[0].location, super::manifest::Location::Tab);
    for bad in ["index.html", "ui/", "ui/../x.html", "/ui/x.html"] {
        assert!(manifest(view(bad)).is_err(), "{bad}");
    }
    let mut zone = view("ui/a.html");
    zone["contributes"]["views"][0]["zone"] = json!("middle");
    assert!(manifest(zone).is_err());

    assert!(manifest(json!({ "permissions": ["fs:workspace:read", "secrets"] })).is_ok());
    assert!(manifest(json!({ "permissions": ["root"] })).unwrap_err().contains("no existe el permiso"));
    assert!(is_ui_path("ui/a/b.js") && !is_ui_path("ui/a/../../b"));
}

#[test]
fn lo_que_no_conoce_se_ignora() {
    let m = manifest(json!({ "contributes": { "editors": [{ "id": "csv" }], "themes": [] }, "icon": "x.png" }));
    assert!(m.is_ok(), "los puntos de contribución de fases futuras no rompen el manifest");
}

// ---------------------------------------------------------------- registro

#[test]
fn la_clave_del_workspace_ignora_la_barra_final() {
    assert_eq!(workspace_key("/home/a/proj/"), workspace_key("/home/a/proj"));
    assert_eq!(workspace_key("/"), "/");
}

#[test]
fn activar_en_un_proyecto_le_gana_a_todos_y_todos_olvida_lo_de_cada_uno() {
    let db = db();
    let conn = db.lock().unwrap();
    registry::register(&conn, "acme.db", Path::new("/x")).unwrap();
    assert!(!registry::is_enabled(&conn, "acme.db", "/p").unwrap(), "sin fila, apagada");

    registry::set_enabled(&conn, "acme.db", EVERYWHERE, true).unwrap();
    registry::set_enabled(&conn, "acme.db", "/p/", false).unwrap();
    assert!(!registry::is_enabled(&conn, "acme.db", "/p").unwrap());
    assert!(registry::is_enabled(&conn, "acme.db", "/q").unwrap());

    registry::set_enabled(&conn, "acme.db", EVERYWHERE, true).unwrap();
    assert!(registry::is_enabled(&conn, "acme.db", "/p").unwrap(), "--all pisa lo dicho por carpeta");

    registry::unregister(&conn, "acme.db").unwrap();
    assert!(!registry::is_enabled(&conn, "acme.db", "/q").unwrap(), "sacarla borra dónde estaba activa");
}

fn write_ext(dir: &Path, manifest: Value) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("extension.json"), manifest.to_string()).unwrap();
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("cc-ext-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn se_busca_por_id_o_por_su_ultima_parte_si_no_se_repite() {
    let db = db();
    let conn = db.lock().unwrap();
    let base = temp("find");
    for id in ["acme.db", "other.db", "acme.notes"] {
        let dir = base.join(id);
        write_ext(&dir, json!({ "id": id, "name": "x", "version": "1" }));
        registry::register(&conn, id, &dir).unwrap();
    }
    assert_eq!(registry::find(&conn, "notes").unwrap().id, "acme.notes");
    assert_eq!(registry::find(&conn, "other.db").unwrap().id, "other.db");
    assert!(registry::find(&conn, "db").unwrap_err().contains("más de una"));
    assert!(registry::find(&conn, "nada").unwrap_err().contains("ccode ext list"));
}

#[test]
fn los_servidores_del_workspace_no_chocan_de_nombre_y_saltean_los_rotos() {
    let db = db();
    let conn = db.lock().unwrap();
    let base = temp("servers");
    let tools = json!([{ "name": "q", "description": "d" }]);
    let exts = [
        ("acme.db", json!({ "backend": { "command": "node" }, "contributes": { "mcp": { "tools": tools } } })),
        ("other.db", json!({ "backend": { "command": "node" }, "contributes": { "mcp": { "tools": tools } } })),
        ("acme.broken", json!({ "contributes": { "mcp": { "tools": [] } } })),
        ("acme.ext", json!({ "contributes": { "mcp": { "external": { "command": "bin/srv", "args": ["${extensionDir}/conf"] } } } })),
        ("acme.off", json!({ "backend": { "command": "node" }, "contributes": { "mcp": { "tools": tools } } })),
    ];
    for (id, extra) in exts {
        let dir = base.join(id);
        let mut m = json!({ "id": id, "name": "x", "version": "1" });
        m.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        write_ext(&dir, m);
        registry::register(&conn, id, &dir).unwrap();
        registry::set_enabled(&conn, id, "/p", id != "acme.off").unwrap();
    }
    std::fs::create_dir_all(base.join("acme.ext/bin")).unwrap();
    std::fs::write(base.join("acme.ext/bin/srv"), "").unwrap();

    let servers = registry::servers(&conn, "/p");
    let names: Vec<&str> = servers.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["db", "ext", "db-2"], "ordenadas por id; la rota y la apagada no están");
    let ext = servers.iter().find(|s| s.name == "ext").unwrap();
    let (program, args) = ext.external.as_ref().unwrap();
    assert!(program.ends_with("srv"));
    assert_eq!(args[0], format!("{}/conf", base.join("acme.ext").display()));

    let mcp = super::agents::servers(&conn, "/p", "/bin/ccode", &["--cwd", "/p", "--tab", "t1"]);
    assert_eq!(mcp[0], McpServer {
        name: "db".into(),
        program: "/bin/ccode".into(),
        args: ["mcp", "--ext", "acme.db", "--cwd", "/p", "--tab", "t1"].map(String::from).to_vec(),
    });
    assert!(registry::servers(&conn, "/otro").is_empty());
}

// ---------------------------------------------------------------- config de cada agente

fn server() -> McpServer {
    McpServer { name: "db".into(), program: "/bin/ccode".into(), args: vec!["mcp".into(), "--ext".into(), "acme.db".into()] }
}

#[test]
fn claude_y_gemini_reciben_un_servidor_mas_y_sin_extensiones_nada_cambia() {
    let mut config = json!({ "mcpServers": { "controlcode": { "command": "x" } } });
    let before = config.clone();
    add_to_mcp_servers(&mut config, &[]);
    assert_eq!(config, before);
    add_to_mcp_servers(&mut config, &[server()]);
    assert_eq!(config["mcpServers"]["controlcode"]["command"], "x");
    assert_eq!(config["mcpServers"]["db"]["args"], json!(["mcp", "--ext", "acme.db"]));
}

#[test]
fn opencode_pregunta_por_todas_las_tools_de_una_extension() {
    let mut config = json!({ "mcp": { "controlcode": {} }, "permission": { "controlcode_git_push": "ask" } });
    add_to_opencode(&mut config, &[server()]);
    assert_eq!(config["mcp"]["db"]["command"], json!(["/bin/ccode", "mcp", "--ext", "acme.db"]));
    assert_eq!(config["mcp"]["db"]["type"], "local");
    assert_eq!(config["permission"]["db_*"], "ask");
    assert_eq!(config["permission"]["controlcode_git_push"], "ask");
}

#[test]
fn codex_recibe_sus_c_por_servidor() {
    let args = codex_args(&[server()]);
    assert_eq!(args.iter().filter(|a| *a == "-c").count(), 4);
    assert!(args.contains(&"mcp_servers.db.command=\"/bin/ccode\"".to_string()));
    assert!(args.contains(&"mcp_servers.db.default_tools_approval_mode=\"writes\"".to_string()));
}

// ---------------------------------------------------------------- storage y API del host

#[test]
fn storage_separa_extensiones_y_workspaces() {
    let db = db();
    let conn = db.lock().unwrap();
    storage::run(&conn, "a.x", "/p", "set", &json!({ "key": "k", "value": { "n": 1 } })).unwrap();
    storage::run(&conn, "a.x", "/p", "set", &json!({ "key": "g", "value": 2, "scope": "global" })).unwrap();
    assert_eq!(storage::run(&conn, "a.x", "/p", "get", &json!({ "key": "k" })).unwrap(), json!({ "n": 1 }));
    assert_eq!(storage::run(&conn, "a.x", "/q", "get", &json!({ "key": "k" })).unwrap(), Value::Null);
    assert_eq!(storage::run(&conn, "b.x", "/p", "get", &json!({ "key": "k" })).unwrap(), Value::Null);
    assert_eq!(storage::run(&conn, "a.x", "/q", "get", &json!({ "key": "g", "scope": "global" })).unwrap(), json!(2));
    assert_eq!(storage::run(&conn, "a.x", "/p", "keys", &json!({})).unwrap(), json!(["k"]));
    assert_eq!(storage::run(&conn, "a.x", "/p", "delete", &json!({ "key": "k" })).unwrap()["deleted"], true);
    assert!(storage::run(&conn, "a.x", "/p", "get", &json!({})).is_err());
    assert!(storage::run(&conn, "a.x", "/p", "get", &json!({ "key": "k", "scope": "mundo" })).is_err());
}

fn ctx(db: &DbConnection, cwd: &Path, permissions: &[&str]) -> Ctx {
    Ctx {
        db: db.clone(),
        id: "acme.db".into(),
        permissions: permissions.iter().map(|p| p.to_string()).collect(),
        cwd: Some(cwd.to_string_lossy().into_owned()),
        workspace: workspace_key(&cwd.to_string_lossy()),
    }
}

#[test]
fn el_globo_de_un_boton_se_pone_se_saca_y_no_sobrevive_al_backend() {
    let db = db();
    let root = temp("globos");
    let mut c = ctx(&db, &root, &[]);
    c.id = "acme.globos".into();
    let ws = c.workspace.clone();
    let badge = || super::api::badge("acme.globos", &ws, "panel");

    c.backend_request("host/ui.badge", &json!({ "view": "panel", "count": 3, "variant": "raro", "label": "3 corriendo" })).unwrap();
    assert_eq!(badge(), Some(json!({ "count": 3, "variant": "accent", "label": "3 corriendo" })));
    // Desde la interfaz también: es su propio botón.
    c.ui_request("ui.badge", &json!({ "view": "panel", "count": 0 })).unwrap();
    assert_eq!(badge(), None, "0 lo saca");
    assert!(c.backend_request("host/ui.badge", &json!({ "view": "panel", "count": -1 })).is_err());

    c.backend_request("host/ui.badge", &json!({ "view": "panel", "count": 1, "variant": "warning" })).unwrap();
    host::stop("acme.globos");
    assert_eq!(badge(), None, "con el backend apagado no dice nada");
}

#[test]
fn fs_pide_permiso_y_no_sale_del_proyecto() {
    let db = db();
    let root = temp("fs");
    std::fs::write(root.join("a.txt"), "hola").unwrap();
    let outside = temp("fs-outside");
    std::fs::write(outside.join("secreto"), "no").unwrap();

    let none = ctx(&db, &root, &[]);
    assert!(none.backend_request("host/fs.read", &json!({ "path": "a.txt" })).unwrap_err().contains("fs:workspace:read"));

    let read = ctx(&db, &root, &["fs:workspace:read"]);
    assert_eq!(read.backend_request("host/fs.read", &json!({ "path": "a.txt" })).unwrap(), "hola");
    assert!(read.backend_request("host/fs.read", &json!({ "path": "../" })).is_err());
    let escape = format!("../{}/secreto", outside.file_name().unwrap().to_string_lossy());
    assert!(read.backend_request("host/fs.read", &json!({ "path": escape })).unwrap_err().contains("afuera"));
    assert!(read.backend_request("host/fs.write", &json!({ "path": "b.txt", "content": "x" })).unwrap_err().contains("fs:workspace:write"));
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(outside.join("secreto"), root.join("link")).unwrap();
        assert!(read.backend_request("host/fs.read", &json!({ "path": "link" })).unwrap_err().contains("afuera"), "un enlace tampoco");
    }

    let write = ctx(&db, &root, &["fs:workspace:write"]);
    write.backend_request("host/fs.write", &json!({ "path": "sub/b.txt", "content": "x" })).unwrap();
    assert_eq!(std::fs::read_to_string(root.join("sub/b.txt")).unwrap(), "x");
    assert!(write.backend_request("host/fs.write", &json!({ "path": "../fuera.txt", "content": "x" })).is_err());
}

#[test]
fn la_interfaz_solo_alcanza_su_parte_de_la_api() {
    let db = db();
    let root = temp("ui-api");
    let c = ctx(&db, &root, &["fs:workspace:write", "secrets"]);
    assert!(c.ui_request("fs.write", &json!({ "path": "x", "content": "y" })).unwrap_err().contains("interfaz"));
    assert!(c.ui_request("secrets.get", &json!({ "key": "x" })).unwrap_err().contains("interfaz"));
    c.ui_request("storage.set", &json!({ "key": "k", "value": 1 })).unwrap();
    assert_eq!(c.ui_request("storage.get", &json!({ "key": "k" })).unwrap(), 1);
    assert_eq!(c.ui_request("workspace.info", &json!({})).unwrap()["cwd"], root.to_string_lossy().as_ref());
    assert!(ctx(&db, &root, &[]).backend_request("host/secrets.get", &json!({ "key": "k" })).unwrap_err().contains("secrets"));
}

// ---------------------------------------------------------------- ccext://

#[test]
fn el_script_del_puente_va_primero_en_el_head() {
    let tag = "<script src=\"/_/bridge.js\"></script>";
    assert_eq!(with_bridge("<html><HEAD lang=x><title>a</title></head>"), format!("<html><HEAD lang=x>{tag}<title>a</title></head>"));
    assert_eq!(with_bridge("<p>hola</p>"), format!("{tag}<p>hola</p>"));
}

#[test]
fn ccext_sirve_solo_lo_de_ui() {
    let db = db();
    let dir = temp("proto");
    write_ext(&dir, json!({ "id": "acme.view", "name": "x", "version": "1" }));
    std::fs::create_dir_all(dir.join("ui")).unwrap();
    std::fs::write(dir.join("ui/index.html"), "<head></head><body>hola</body>").unwrap();
    std::fs::write(dir.join("ui/app.js"), "1").unwrap();
    std::fs::write(dir.join("backend.js"), "secreto").unwrap();
    registry::register(&db.lock().unwrap(), "acme.view", &dir).unwrap();

    let ok = serve(Some(&db), "/acme.view/ui/index.html");
    assert_eq!(ok.status(), 200);
    let body = String::from_utf8(ok.body().clone()).unwrap();
    assert!(body.contains("bridge.js") && body.contains("hola"));
    let csp = ok.headers().get("content-security-policy").unwrap().to_str().unwrap();
    assert!(csp.contains("default-src 'none'") && csp.contains("connect-src 'self' ccext:"), "{csp}");

    assert_eq!(serve(Some(&db), "/acme.view/ui/app.js").headers()["content-type"], "text/javascript; charset=utf-8");
    for bad in ["/acme.view/backend.js", "/acme.view/ui/../backend.js", "/acme.view/ui/%2e%2e/backend.js", "/acme.view/extension.json", "/otra/ui/index.html"] {
        assert_eq!(serve(Some(&db), bad).status(), 404, "{bad}");
    }
    assert!(String::from_utf8_lossy(serve(Some(&db), "/_/bridge.js").body()).contains("window.controlcode"));
}

// ---------------------------------------------------------------- el proceso

/// Un backend que hace lo que dice el nombre de la tool.
const FIXTURE: &str = r#"
const rl = require("node:readline").createInterface({ input: process.stdin });
let next = 1; const waiting = new Map();
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const host = (method, params) => new Promise((resolve, reject) => {
  const id = next++; waiting.set(id, { resolve, reject }); send({ id, method, params });
});
const tools = {
  echo: async (a) => a,
  text: async () => "solo texto",
  result: async () => ({ content: [{ type: "text", text: "ya armado" }], isError: false }),
  fail: async () => { throw new Error("no se puede"); },
  crash: async () => { console.error("me caigo"); process.exit(3); },
  hang: () => new Promise(() => {}),
  pid: async () => ({ pid: process.pid }),
  store: async (a) => { await host("host/storage.set", { key: "k", value: a.value }); return host("host/storage.get", { key: "k" }); },
  denied: async () => host("host/fs.read", { path: "x" }),
  emit: async () => { send({ method: "ui/emit", params: { event: "changed", data: 1 } }); return "ok"; },
};
rl.on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) {
    const w = waiting.get(m.id); waiting.delete(m.id);
    return m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
  }
  if (m.method === "$/cancel") { console.error("cancelado " + m.params.id); return; }
  if (m.method === "exit") process.exit(0);
  if (m.id == null) return;
  try {
    let result;
    if (m.method === "initialize") { if (process.env.CC_SLOW_START) await new Promise(() => {}); result = { capabilities: {} }; }
    else if (m.method === "shutdown") result = {};
    else if (m.method === "tool/call") result = await tools[m.params.name](m.params.arguments, m.params.caller);
    else if (m.method === "command/execute") result = { ran: m.params.id, args: m.params.args };
    else if (m.method === "ui/call") result = { view: m.params.view, method: m.params.method };
    else throw new Error("no sé " + m.method);
    send({ id: m.id, result });
  } catch (e) { send({ id: m.id, error: { code: -32000, message: e.message } }); }
});
"#;

struct Fixture {
    db: DbConnection,
    id: String,
    dir: PathBuf,
    caller: Caller,
}

/// Una extensión `test.<name>` con el backend de arriba, activa en su propio workspace.
fn fixture(name: &str) -> Option<Fixture> {
    if crate::util::find_program("node").is_none() {
        eprintln!("[extensiones] sin node en el PATH: se saltea {name}");
        return None;
    }
    let db = db();
    let base = temp(&format!("proc-{name}"));
    let (dir, workspace) = (base.join("ext"), base.join("proyecto"));
    std::fs::create_dir_all(&workspace).unwrap();
    let tool = |n: &str| json!({ "name": n, "description": "d" });
    let mut tools: Vec<Value> = ["echo", "text", "result", "fail", "crash", "pid", "store", "denied", "emit"].iter().map(|n| tool(n)).collect();
    tools.push(json!({ "name": "hang", "description": "d", "timeoutSecs": 1 }));
    let id = format!("test.{name}");
    write_ext(&dir, json!({
        "id": id, "name": name, "version": "1",
        "backend": { "command": "node", "args": ["${extensionDir}/main.js"] },
        "contributes": { "mcp": { "tools": tools }, "commands": [{ "id": "go", "title": "Go" }] },
    }));
    std::fs::write(dir.join("main.js"), FIXTURE).unwrap();
    {
        let conn = db.lock().unwrap();
        registry::register(&conn, &id, &dir).unwrap();
        registry::set_enabled(&conn, &id, &workspace.to_string_lossy(), true).unwrap();
    }
    let ws = workspace.to_string_lossy().into_owned();
    let caller = Caller { workspace: ws.clone(), cwd: ws, tab: Some("tab-1".into()), task: None };
    Some(Fixture { db, id, dir, caller })
}

impl Fixture {
    fn call(&self, tool: &str, args: Value) -> Result<Value, String> {
        host::call_tool(&self.db, &self.id, &self.caller, tool, args, &|| false)
    }

    fn text(&self, tool: &str, args: Value) -> String {
        let result = self.call(tool, args).unwrap();
        result["content"][0]["text"].as_str().unwrap().to_string()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        host::stop(&self.id);
    }
}

#[test]
fn una_tool_llega_al_backend_y_su_resultado_vuelve_como_mcp() {
    let Some(f) = fixture("call") else { return };
    assert_eq!(serde_json::from_str::<Value>(&f.text("echo", json!({ "a": 1 }))).unwrap(), json!({ "a": 1 }));
    assert_eq!(f.text("text", json!({})), "solo texto");
    assert_eq!(f.call("result", json!({})).unwrap()["content"][0]["text"], "ya armado");
    assert_eq!(f.call("fail", json!({})).unwrap_err(), "no se puede");
    assert!(f.call("nada", json!({})).unwrap_err().contains("no es una tool"));
    assert_eq!(host::state(&f.id), "running");

    let tools = host::tools(&f.db, &f.id, &f.caller).unwrap();
    assert_eq!(tools.as_array().unwrap().len(), 10);
}

#[test]
fn todos_los_agentes_del_workspace_comparten_el_proceso() {
    let Some(f) = fixture("shared") else { return };
    let pid = |f: &Fixture| f.text("pid", json!({}));
    let first = pid(&f);
    let threads: Vec<_> = (0..4)
        .map(|_| {
            let (db, id, caller) = (f.db.clone(), f.id.clone(), f.caller.clone());
            std::thread::spawn(move || host::call_tool(&db, &id, &caller, "pid", json!({}), &|| false).unwrap())
        })
        .collect();
    for t in threads {
        assert_eq!(t.join().unwrap()["content"][0]["text"], first.as_str());
    }
}

#[test]
fn el_backend_usa_la_api_del_host_con_sus_permisos() {
    let Some(f) = fixture("host") else { return };
    assert_eq!(f.text("store", json!({ "value": "guardado" })), "guardado");
    assert!(f.call("denied", json!({})).unwrap_err().contains("fs:workspace:read"));
    assert_eq!(f.text("emit", json!({})), "ok", "un aviso a la interfaz sin app no rompe nada");
}

#[test]
fn si_se_cae_la_llamada_falla_clara_y_la_siguiente_lo_relanza() {
    let Some(f) = fixture("crash") else { return };
    let before = f.text("pid", json!({}));
    let err = f.call("crash", json!({})).unwrap_err();
    assert!(err.contains("se cerró") && err.contains("me caigo"), "{err}");
    let after = f.text("pid", json!({}));
    assert_ne!(before, after, "es otro proceso");
}

#[test]
fn tres_caidas_seguidas_la_dejan_fallada_hasta_reiniciarla() {
    let Some(f) = fixture("failed") else { return };
    for _ in 0..3 {
        assert!(f.call("crash", json!({})).is_err());
    }
    let err = f.call("echo", json!({})).unwrap_err();
    assert!(err.contains("3 veces") && err.contains("ccode ext restart"), "{err}");
    assert_eq!(host::state(&f.id), "failed");
    let logs = host::logs(&f.id, 50);
    assert!(logs[0]["lines"].as_array().unwrap().iter().any(|l| l == "me caigo"));

    host::stop(&f.id);
    assert!(f.call("echo", json!({})).is_ok(), "restart la deja intentar de nuevo");
}

#[test]
fn cambiar_el_codigo_la_relanza_y_le_perdona_las_caidas() {
    let Some(f) = fixture("changed") else { return };
    for _ in 0..3 {
        let _ = f.call("crash", json!({}));
    }
    assert!(f.call("echo", json!({})).is_err());
    // Un mtime distinto: el sistema de archivos puede tener resolución de un segundo.
    let file = std::fs::File::options().write(true).open(f.dir.join("main.js")).unwrap();
    file.set_modified(std::time::SystemTime::now() + Duration::from_secs(5)).unwrap();
    assert!(f.call("echo", json!({})).is_ok());
}

#[test]
fn una_tool_que_no_contesta_vence_y_otra_cancelada_vuelve_enseguida() {
    let Some(f) = fixture("slow") else { return };
    let started = Instant::now();
    assert!(f.call("hang", json!({})).unwrap_err().contains("no contestó en 1"));
    assert!(started.elapsed() < Duration::from_secs(4));

    let cancel_at = Instant::now() + Duration::from_millis(300);
    let cancelled = || Instant::now() >= cancel_at;
    let err = host::call_tool(&f.db, &f.id, &f.caller, "echo", json!({}), &cancelled);
    assert!(err.is_ok(), "lo que contesta enseguida no se ve afectado");
    let started = Instant::now();
    let cancel_at = Instant::now() + Duration::from_millis(300);
    let cancelled = || Instant::now() >= cancel_at;
    let mut slow = f.caller.clone();
    slow.tab = Some("otra".into());
    // `hang` vence a 1 s: cancelar a los 300 ms tiene que volver antes.
    let err = host::call_tool(&f.db, &f.id, &slow, "hang", json!({}), &cancelled).unwrap_err();
    assert_eq!(err, "se canceló");
    assert!(started.elapsed() < Duration::from_millis(900));
    // Y el backend se enteró.
    std::thread::sleep(Duration::from_millis(200));
    let lines = host::logs(&f.id, 50)[0]["lines"].to_string();
    assert!(lines.contains("cancelado"), "{lines}");
    assert!(f.call("echo", json!({})).is_ok(), "un vencimiento no es una caída");
}

#[test]
fn comandos_y_llamadas_de_la_interfaz_van_al_mismo_backend() {
    let Some(f) = fixture("cmd") else { return };
    let out = host::run_command(&f.db, &f.id, &f.caller, "go", json!({ "x": 1 })).unwrap();
    assert_eq!(out, json!({ "ran": "go", "args": { "x": 1 } }));
    assert!(host::run_command(&f.db, &f.id, &f.caller, "nada", json!({})).is_err());
    let ui = host::ui_call(&f.db, &f.id, &f.caller.workspace, "main", "list", json!({})).unwrap();
    assert_eq!(ui, json!({ "view": "main", "method": "list" }));
}

#[test]
fn apagada_en_el_workspace_no_atiende() {
    let Some(f) = fixture("off") else { return };
    registry::set_enabled(&f.db.lock().unwrap(), &f.id, &f.caller.workspace, false).unwrap();
    assert!(f.call("echo", json!({})).unwrap_err().contains("no está activa"));
}

#[test]
fn un_programa_que_no_existe_o_que_no_arranca_da_un_error_claro() {
    let Some(f) = fixture("start") else { return };
    let mut m: Value = serde_json::from_str(&std::fs::read_to_string(f.dir.join("extension.json")).unwrap()).unwrap();
    m["backend"]["command"] = json!("bin/no-existe");
    std::fs::write(f.dir.join("extension.json"), m.to_string()).unwrap();
    assert!(f.call("echo", json!({})).unwrap_err().contains("no existe"));
}

#[test]
fn global_es_un_proceso_para_todos_los_workspaces() {
    let Some(f) = fixture("global") else { return };
    let mut m: Value = serde_json::from_str(&std::fs::read_to_string(f.dir.join("extension.json")).unwrap()).unwrap();
    m["backend"]["scope"] = json!("global");
    std::fs::write(f.dir.join("extension.json"), m.to_string()).unwrap();
    assert_eq!(Manifest::load(&f.dir).unwrap().backend.unwrap().scope, Scope::Global);
    let other = temp("global-otro");
    registry::set_enabled(&f.db.lock().unwrap(), &f.id, EVERYWHERE, true).unwrap();
    let a = f.text("pid", json!({}));
    let caller = Caller { workspace: other.to_string_lossy().into(), cwd: other.to_string_lossy().into(), ..Default::default() };
    let b = host::call_tool(&f.db, &f.id, &caller, "pid", json!({}), &|| false).unwrap();
    assert_eq!(b["content"][0]["text"], a.as_str());
}

// ---------------------------------------------------------------- ccode mcp --ext

#[test]
fn el_puente_mcp_de_una_extension_le_pide_todo_a_la_app() {
    use crate::ipc::mcp::{serve_extension, McpContext};
    let context = McpContext::Cwd { cwd: "/p".into(), tab: Some("t1".into()) };
    let input = [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18" } }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "q", "arguments": { "sql": "1" } } }),
        json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "boom" } }),
    ]
    .iter()
    .map(Value::to_string)
    .collect::<Vec<_>>()
    .join("\n");
    let seen = Mutex::new(Vec::new());
    let mut out = Vec::new();
    serve_extension(&context, "acme.db", input.as_bytes(), &mut out, |command, payload| {
        seen.lock().unwrap().push((command.to_string(), payload.clone()));
        match (command, payload["name"].as_str()) {
            ("ext.tools", _) => Ok(json!({ "tools": [{ "name": "q" }] })),
            ("ext.call", Some("q")) => Ok(json!({ "content": [{ "type": "text", "text": "ok" }] })),
            _ => Err("se cayó".into()),
        }
    })
    .unwrap();

    let replies: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    let by_id = |id: u64| replies.iter().find(|r| r["id"] == id).unwrap();
    assert_eq!(by_id(1)["result"]["serverInfo"]["name"], "acme.db");
    assert_eq!(by_id(2)["result"]["tools"][0]["name"], "q");
    assert_eq!(by_id(3)["result"]["content"][0]["text"], "ok");
    assert_eq!(by_id(4)["result"]["isError"], true);

    let seen = seen.into_inner().unwrap();
    assert!(seen.iter().all(|(c, _)| c.starts_with("ext.")), "initialize no le pregunta a la app: {seen:?}");
    let (_, call) = seen.iter().find(|(c, p)| c == "ext.call" && p["name"] == "q").unwrap();
    assert_eq!(call["ext"], "acme.db");
    assert_eq!(call["cwd"], "/p");
    assert_eq!(call["tabId"], "t1");
    assert_eq!(call["arguments"], json!({ "sql": "1" }));
    assert!(call["callId"].is_string(), "con callId, para poder cancelarla");
}

#[test]
fn sin_la_app_la_lista_de_tools_es_un_error_y_no_una_lista_vacia() {
    use crate::ipc::mcp::{serve_extension, McpContext};
    let input = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }).to_string();
    let mut out = Vec::new();
    serve_extension(&McpContext::Task("t".into()), "acme.db", input.as_bytes(), &mut out, |_, _| Err("la app no está corriendo".into())).unwrap();
    let reply: Value = serde_json::from_slice(out.split(|b| *b == b'\n').next().unwrap()).unwrap();
    assert_eq!(reply["error"]["message"], "la app no está corriendo");
}

// ---------------------------------------------------------------- el ejemplo

#[test]
fn la_extension_de_ejemplo_guarda_lista_y_borra_notas() {
    if crate::util::find_program("node").is_none() {
        eprintln!("[extensiones] sin node en el PATH: se saltea el ejemplo");
        return;
    }
    let db = db();
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/extensions/notes").canonicalize().unwrap();
    let workspace = temp("notes-example");
    let ws = workspace.to_string_lossy().into_owned();
    {
        let conn = db.lock().unwrap();
        registry::register(&conn, "controlcode.notes", &dir).unwrap();
        registry::set_enabled(&conn, "controlcode.notes", &ws, true).unwrap();
    }
    let caller = Caller { workspace: ws.clone(), cwd: ws.clone(), tab: Some("t1".into()), task: None };
    let call = |tool: &str, args: Value| {
        let r = host::call_tool(&db, "controlcode.notes", &caller, tool, args, &|| false).unwrap();
        r["content"][0]["text"].as_str().unwrap().to_string()
    };

    assert_eq!(call("list_notes", json!({})), "No notes yet.");
    assert_eq!(call("add_note", json!({ "text": "hola" })), "Saved note 1.");
    let from_view = host::ui_call(&db, "controlcode.notes", &ws, "notes", "add", json!({ "text": "desde la vista" })).unwrap();
    assert_eq!(from_view, 2);
    assert_eq!(call("list_notes", json!({})), "#2 (you) desde la vista\n#1 (agent) hola");
    assert_eq!(call("delete_note", json!({ "id": 1 })), "Deleted note 1.");
    let listed = host::ui_call(&db, "controlcode.notes", &ws, "notes", "list", json!({})).unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(host::run_command(&db, "controlcode.notes", &caller, "clear", json!({})).unwrap(), json!({ "deleted": true }));
    assert_eq!(call("list_notes", json!({})), "No notes yet.");
    host::stop("controlcode.notes");
}
