//! El `extension.json`: qué es una extensión y qué aporta (ver `docs/extensiones.md`).
//!
//! Todo es declarativo: con leer este archivo la app sabe qué tools y comandos hay, sin
//! lanzar el backend. Por eso se valida entero al registrarla: un error acá se ve en la
//! terminal de quien la está escribiendo, y no como una tool que falta en un agente.

use std::collections::{BTreeMap, HashSet};
use std::path::{Component, Path, PathBuf};

use serde::Deserialize;
use serde_json::{json, Value};

pub const FILE: &str = "extension.json";

/// La versión de la API de extensiones que da esta app: mayor y menor.
pub const API_VERSION: (u32, u32) = (1, 0);

/// Tope de lo que una tool puede pedir como espera. La CLI espera un poco más que esto.
pub const MAX_TOOL_SECS: u64 = 1800;
const DEFAULT_TOOL_SECS: u64 = 60;

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    /// `editor.nombre`, único.
    pub id: String,
    pub name: String,
    pub version: String,
    pub engine: Option<String>,
    #[serde(default)]
    pub description: String,
    /// Su logo en el catálogo (un SVG de la extensión, con sus colores). Sin él, el ícono de
    /// su primera vista.
    pub icon: Option<String>,
    pub backend: Option<BackendSpec>,
    /// Lo que pide de la API del host, más allá de lo que tiene cualquiera (ver [`PERMISSIONS`]).
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub contributes: Contributes,
}

/// Los permisos que existen, con lo que habilitan. Lo que no está acá lo tiene cualquiera:
/// `workspace.info`, `storage.*`, `ui.notify`.
pub const PERMISSIONS: &[(&str, &str)] = &[
    ("fs:workspace:read", "leer archivos del proyecto"),
    ("fs:workspace:write", "escribir archivos del proyecto"),
    ("secrets", "guardar y leer secretos en el llavero del sistema"),
];

#[derive(Deserialize, Debug, Clone)]
pub struct BackendSpec {
    pub command: CommandSpec,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub scope: Scope,
}

/// Uno para todos los sistemas, o uno por plataforma (`linux-x64`, `darwin-arm64`…).
#[derive(Deserialize, Debug, Clone)]
#[serde(untagged)]
pub enum CommandSpec {
    Any(String),
    PerPlatform(BTreeMap<String, String>),
}

/// Cuántos procesos tiene: uno por workspace, o uno solo para todos.
#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    #[default]
    Workspace,
    Global,
}

#[derive(Deserialize, Debug, Clone, Default)]
pub struct Contributes {
    pub mcp: Option<Mcp>,
    #[serde(default)]
    pub commands: Vec<Command>,
    #[serde(default)]
    pub views: Vec<View>,
    #[serde(default)]
    pub languages: Vec<Language>,
}

/// Soporte de un lenguaje: un servidor LSP que la app lanza y con el que habla ella (ver
/// `crate::lsp`). La extensión no necesita backend propio: con declarar el servidor alcanza.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Language {
    /// Único dentro de la extensión: `typescript`, `rust`.
    pub id: String,
    pub name: String,
    /// Qué archivos atiende y con qué `languageId` se los presenta al servidor.
    pub documents: Vec<Document>,
    pub server: ServerSpec,
    /// Lo que marca la carpeta raíz de un proyecto de este lenguaje (`Cargo.toml`).
    #[serde(default)]
    pub root_markers: Vec<String>,
    #[serde(default)]
    pub root: RootStrategy,
    pub initialization_options: Option<Value>,
    /// Lo que contesta la app a `workspace/configuration`, por sección (`rust-analyzer.check`).
    pub settings: Option<Value>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub language_id: String,
    /// Con su punto: `.ts`, `.d.ts`.
    pub extensions: Vec<String>,
}

#[derive(Deserialize, Debug, Clone)]
pub struct ServerSpec {
    pub command: CommandSpec,
    #[serde(default)]
    pub args: Vec<String>,
}

/// Cuál de las carpetas con un marcador es la raíz: la más cercana al archivo (un proyecto
/// por `package.json`) o la más lejana (un workspace de Cargo con varios crates es UN
/// proyecto para rust-analyzer). Nunca por encima de la carpeta del workspace.
#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum RootStrategy {
    #[default]
    Nearest,
    Outermost,
}

/// Una pantalla de la extensión: HTML suyo, en un iframe aislado.
#[derive(Deserialize, Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: String,
    pub title: String,
    /// El HTML, adentro de `ui/`.
    pub entry: String,
    #[serde(default)]
    pub location: Location,
    /// Un SVG adentro de `ui/`, para su botón en las barras y su pestaña.
    pub icon: Option<String>,
    /// En qué barra aparece su botón de fábrica: `left`, `right`, `top` o `bottom`. Una vista
    /// lateral sin `zone` va a la izquierda; una de pestaña sin `zone` no pone botón hasta que
    /// la persona la fije.
    pub zone: Option<String>,
    /// El icono toma el color de la barra, como los de la app (lo de fábrica). `false`: se ve
    /// con sus propios colores, para un logo.
    #[serde(default = "yes")]
    pub tint: bool,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Default, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Location {
    #[default]
    Tab,
    Sidebar,
}

/// La carpeta de la interfaz: lo único que sirve `ccext://`.
pub const UI_DIR: &str = "ui";

/// Una ruta adentro de `ui/`, sin salir de ahí.
pub fn is_ui_path(path: &str) -> bool {
    path.strip_prefix("ui/").is_some_and(|rest| !rest.is_empty() && stays_inside(rest))
}

#[derive(Deserialize, Debug, Clone)]
pub struct Mcp {
    /// Con qué nombre la ve el agente. Por defecto, la última parte del id.
    pub server: Option<String>,
    #[serde(default)]
    pub tools: Vec<Tool>,
    /// Un servidor MCP que ya existe. Lo lanza el agente, no la app.
    pub external: Option<External>,
}

#[derive(Deserialize, Debug, Clone)]
pub struct External {
    pub command: CommandSpec,
    #[serde(default)]
    pub args: Vec<String>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub name: String,
    pub description: String,
    #[serde(default = "empty_schema")]
    pub input_schema: Value,
    /// Solo mira: no cambia nada.
    #[serde(default)]
    pub read_only: bool,
    /// Puede romper algo que no vuelve solo.
    #[serde(default)]
    pub destructive: bool,
    pub timeout_secs: Option<u64>,
}

#[derive(Deserialize, Debug, Clone)]
pub struct Command {
    pub id: String,
    pub title: String,
}

fn empty_schema() -> Value {
    json!({ "type": "object", "properties": {} })
}

impl Tool {
    pub fn timeout(&self) -> std::time::Duration {
        std::time::Duration::from_secs(self.timeout_secs.unwrap_or(DEFAULT_TOOL_SECS).clamp(1, MAX_TOOL_SECS))
    }

    /// Como la publica `tools/list`.
    pub fn schema(&self) -> Value {
        let mut annotations = json!({ "readOnlyHint": self.read_only, "openWorldHint": true });
        if !self.read_only {
            annotations["destructiveHint"] = json!(self.destructive);
        }
        json!({
            "name": self.name,
            "description": self.description,
            "inputSchema": self.input_schema,
            "annotations": annotations,
        })
    }
}

impl CommandSpec {
    fn for_this_platform(&self) -> Result<&str, String> {
        match self {
            CommandSpec::Any(command) => Ok(command),
            CommandSpec::PerPlatform(all) => {
                let key = platform();
                all.get(&key).map(String::as_str).ok_or_else(|| {
                    let have = all.keys().cloned().collect::<Vec<_>>().join(", ");
                    format!("no tiene backend para {key} (tiene: {have})")
                })
            }
        }
    }

    fn all(&self) -> Vec<&str> {
        match self {
            CommandSpec::Any(command) => vec![command],
            CommandSpec::PerPlatform(all) => all.values().map(String::as_str).collect(),
        }
    }

    /// El programa a lanzar: un archivo de la extensión, o el nombre de uno del `PATH`.
    pub fn resolve(&self, dir: &Path) -> Result<PathBuf, String> {
        let command = self.for_this_platform()?;
        let inside = dir.join(command);
        if inside.is_file() {
            return Ok(inside);
        }
        if is_path(command) {
            return Err(format!("no existe {}", inside.display()));
        }
        crate::util::find_program(command).ok_or_else(|| format!("no se encontró '{command}' en el PATH"))
    }
}

/// `linux-x64`, `darwin-arm64`, `windows-x64`…
pub fn platform() -> String {
    let os = if cfg!(target_os = "macos") { "darwin" } else { std::env::consts::OS };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    format!("{os}-{arch}")
}

fn is_path(command: &str) -> bool {
    command.contains(['/', '\\'])
}

/// Una ruta que queda adentro de la extensión, o un nombre suelto.
fn stays_inside(command: &str) -> bool {
    // A mano y no con `is_absolute`: el manifest es el mismo en todos los sistemas, y en
    // Linux `C:\x` o `..\x` son nombres de archivo válidos.
    let drive = command.as_bytes().get(1) == Some(&b':');
    !command.is_empty()
        && !drive
        && !command.starts_with(['/', '\\'])
        && Path::new(&command.replace('\\', "/")).components().all(|c| !matches!(c, Component::ParentDir))
}

/// `${extensionDir}` en un argumento: la carpeta de la extensión.
/// La carpeta donde una extensión puede guardar lo suyo (un servidor descargado, drivers):
/// `~/.controlcode/extensions/data/<id>`. Le llega a su backend y a sus servidores de
/// lenguaje en `CONTROLCODE_EXT_DATA`.
pub fn data_dir(id: &str) -> PathBuf {
    // Las pruebas lanzan procesos de extensiones de mentira: que no dejen carpetas en el
    // home de quien las corre.
    if cfg!(test) {
        // Las de verdad (`lsp::test::con_los_servidores_de_verdad`) reusan lo que ya bajaron.
        if let Some(root) = std::env::var_os("CC_TEST_EXT_DATA") {
            return PathBuf::from(root).join(id);
        }
        return std::env::temp_dir().join(format!("cc-ext-data-{}", std::process::id())).join(id);
    }
    let home = dirs::home_dir().unwrap_or_else(std::env::temp_dir);
    home.join(".controlcode").join("extensions").join("data").join(id)
}

/// Las variables con las que se lanza todo proceso de una extensión.
pub fn process_env(id: &str) -> Vec<(&'static str, String)> {
    let data = data_dir(id);
    let _ = std::fs::create_dir_all(&data);
    vec![("CONTROLCODE_EXT_DATA", data.to_string_lossy().into_owned()), ("CONTROLCODE_EXT_ID", id.to_string())]
}

pub fn expand(args: &[String], dir: &Path) -> Vec<String> {
    args.iter().map(|a| a.replace("${extensionDir}", &dir.to_string_lossy())).collect()
}

fn matches(text: &str, max: usize, allowed: impl Fn(char) -> bool) -> bool {
    !text.is_empty() && text.len() <= max && text.chars().all(allowed)
}

/// Un nombre que sirve en todos los agentes: minúsculas, números y guiones. Sin guion bajo,
/// que Gemini y OpenCode usan para separar el servidor de la tool.
fn is_slug(text: &str) -> bool {
    matches(text, 32, |c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !text.starts_with('-')
        && !text.ends_with('-')
}

impl Manifest {
    pub fn load(dir: &Path) -> Result<Self, String> {
        let path = dir.join(FILE);
        let raw = std::fs::read_to_string(&path).map_err(|e| format!("no se pudo leer {}: {e}", path.display()))?;
        Self::parse(&raw).map_err(|e| format!("{}: {e}", path.display()))
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        let manifest: Manifest = serde_json::from_str(raw).map_err(|e| e.to_string())?;
        manifest.validate()?;
        Ok(manifest)
    }

    /// El nombre del servidor MCP que pide, si aporta uno.
    pub fn server_name(&self) -> Option<&str> {
        let mcp = self.contributes.mcp.as_ref()?;
        Some(mcp.server.as_deref().unwrap_or_else(|| self.short_id()))
    }

    pub fn short_id(&self) -> &str {
        self.id.rsplit('.').next().unwrap_or(&self.id)
    }

    pub fn allows(&self, permission: &str) -> bool {
        self.permissions.iter().any(|p| p == permission)
    }

    /// Su logo, si es un SVG de adentro de la extensión. Uno que no lo es se ignora: no
    /// vale romper la extensión entera por su dibujo.
    pub fn logo(&self) -> Option<&str> {
        self.icon.as_deref().filter(|i| i.ends_with(".svg") && stays_inside(i))
    }

    pub fn tools(&self) -> &[Tool] {
        self.contributes.mcp.as_ref().map(|m| m.tools.as_slice()).unwrap_or_default()
    }

    fn validate(&self) -> Result<(), String> {
        match self.id.split_once('.') {
            Some((publisher, name)) if is_slug(publisher) && is_slug(name) => {}
            _ => return Err(format!("el id '{}' tiene que ser 'editor.nombre', en minúsculas, números y guiones", self.id)),
        }
        if self.name.trim().is_empty() || self.version.trim().is_empty() {
            return Err("'name' y 'version' no pueden estar vacíos".into());
        }
        if let Some(engine) = &self.engine {
            check_engine(engine)?;
        }
        if let Some(backend) = &self.backend {
            check_command("backend.command", &backend.command)?;
        }

        if let Some(mcp) = &self.contributes.mcp {
            let server = self.server_name().unwrap_or_default();
            if !is_slug(server) {
                return Err(format!("el servidor MCP '{server}' tiene que ir en minúsculas, números y guiones"));
            }
            if server == crate::ipc::mcp::SERVER_NAME {
                return Err(format!("'{server}' es el servidor de la app: usá otro nombre"));
            }
            match (&mcp.external, mcp.tools.is_empty()) {
                (Some(_), false) => return Err("'mcp' lleva 'tools' o 'external', no los dos".into()),
                (None, true) => return Err("'mcp' no declara ninguna tool".into()),
                (None, false) if self.backend.is_none() => return Err("hay tools pero no 'backend' que las atienda".into()),
                (Some(external), true) => {
                    check_command("mcp.external.command", &external.command)?;
                    // Pasarlo sin reemplazar conectaría con un texto literal, y el error
                    // aparecería adentro del agente.
                    if external.args.iter().any(|a| a.contains("${setting:") || a.contains("${secret:")) {
                        return Err("esta versión de la app todavía no reemplaza ${setting:…} ni ${secret:…}".into());
                    }
                }
                _ => {}
            }
            let mut seen = HashSet::new();
            for tool in &mcp.tools {
                let name = &tool.name;
                if !matches(name, 64, |c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
                    return Err(format!("la tool '{name}' solo puede llevar letras, números, guiones y guiones bajos"));
                }
                if !seen.insert(name) {
                    return Err(format!("la tool '{name}' está dos veces"));
                }
                if tool.description.trim().is_empty() {
                    return Err(format!("la tool '{name}' no tiene descripción: es lo que lee el agente para saber cuándo usarla"));
                }
                if tool.input_schema.get("type").and_then(Value::as_str) != Some("object") {
                    return Err(format!("el 'inputSchema' de '{name}' tiene que ser de tipo object"));
                }
                if tool.read_only && tool.destructive {
                    return Err(format!("la tool '{name}' no puede ser 'readOnly' y 'destructive' a la vez"));
                }
            }
        }

        let mut seen = HashSet::new();
        for command in &self.contributes.commands {
            if !matches(&command.id, 64, |c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
                return Err(format!("el comando '{}' solo puede llevar letras, números, guiones y guiones bajos", command.id));
            }
            if !seen.insert(&command.id) {
                return Err(format!("el comando '{}' está dos veces", command.id));
            }
        }
        if !self.contributes.commands.is_empty() && self.backend.is_none() {
            return Err("hay comandos pero no 'backend' que los atienda".into());
        }

        let mut seen = HashSet::new();
        for view in &self.contributes.views {
            if !is_slug(&view.id) {
                return Err(format!("la vista '{}' tiene que ir en minúsculas, números y guiones", view.id));
            }
            if !seen.insert(&view.id) {
                return Err(format!("la vista '{}' está dos veces", view.id));
            }
            for path in std::iter::once(&view.entry).chain(&view.icon) {
                if !is_ui_path(path) {
                    return Err(format!("'{path}' (vista '{}') tiene que estar adentro de ui/", view.id));
                }
            }
            if let Some(zone) = &view.zone
                && !["left", "right", "top", "bottom"].contains(&zone.as_str())
            {
                return Err(format!("la vista '{}' pide la barra '{zone}': left, right, top o bottom", view.id));
            }
        }

        let mut seen = HashSet::new();
        for language in &self.contributes.languages {
            if !is_slug(&language.id) {
                return Err(format!("el lenguaje '{}' tiene que ir en minúsculas, números y guiones", language.id));
            }
            if !seen.insert(&language.id) {
                return Err(format!("el lenguaje '{}' está dos veces", language.id));
            }
            if language.documents.iter().all(|d| d.extensions.is_empty()) {
                return Err(format!("el lenguaje '{}' no dice qué archivos atiende (documents[].extensions)", language.id));
            }
            for document in &language.documents {
                if document.language_id.trim().is_empty() {
                    return Err(format!("el lenguaje '{}' tiene un document sin languageId", language.id));
                }
                if let Some(bad) = document.extensions.iter().find(|e| !e.starts_with('.') || e.len() < 2 || e.contains(['/', '\\'])) {
                    return Err(format!("'{bad}' (lenguaje '{}') no es una extensión de archivo: va con su punto, como '.ts'", language.id));
                }
            }
            if language.root_markers.iter().any(|m| m.contains(['/', '\\']) || m.is_empty()) {
                return Err(format!("los rootMarkers del lenguaje '{}' son nombres de archivo, sin carpetas", language.id));
            }
            for arg in &language.server.args {
                if arg.contains("${setting:") || arg.contains("${secret:") {
                    return Err(format!("el servidor del lenguaje '{}' usa {arg}: todavía no hay settings ni secretos en los argumentos", language.id));
                }
            }
        }

        for permission in &self.permissions {
            if !PERMISSIONS.iter().any(|(name, _)| name == permission) {
                let known = PERMISSIONS.iter().map(|(n, _)| *n).collect::<Vec<_>>().join(", ");
                return Err(format!("no existe el permiso '{permission}' (hay: {known})"));
            }
        }
        Ok(())
    }
}

fn check_command(field: &str, spec: &CommandSpec) -> Result<(), String> {
    match spec.all().into_iter().find(|c| !stays_inside(c)) {
        Some(bad) => Err(format!("'{field}' tiene que ser un archivo de la extensión o un programa del PATH, y '{bad}' no lo es")),
        None => Ok(()),
    }
}

/// `1`, `1.0`, `^1.0`: la mayor tiene que ser la de la app, y la menor no puede ser más nueva.
pub(crate) fn check_engine(engine: &str) -> Result<(), String> {
    let mut parts = engine.trim().trim_start_matches('^').split('.');
    let major = parts.next().and_then(|p| p.parse::<u32>().ok());
    let minor = parts.next().map_or(Some(0), |p| p.parse::<u32>().ok());
    let (Some(major), Some(minor)) = (major, minor) else {
        return Err(format!("no se entiende 'engine': '{engine}' (por ejemplo: \"^1.0\")"));
    };
    let (have_major, have_minor) = API_VERSION;
    if major != have_major || minor > have_minor {
        return Err(format!("necesita la API de extensiones {engine}, y esta app tiene la {have_major}.{have_minor}"));
    }
    Ok(())
}
