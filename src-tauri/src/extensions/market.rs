//! Instalar extensiones desde un repositorio (`registry.json`) en vez de desde una carpeta.
//!
//! Un repositorio es una carpeta con un `registry.json` que dice dónde está cada extensión:
//!
//! ```json
//! { "name": "Control Code", "extensions": [{ "path": "database" }, { "path": "rust" }] }
//! ```
//!
//! Lo demás (nombre, versión, qué agrega) sale del `extension.json` de cada una, así no hay
//! dos lugares que mantener iguales. El oficial viene de fábrica; la persona suma otros:
//! un repo público de GitHub (`owner/repo`, `owner/repo@rama`, o su URL) o una carpeta.
//!
//! Instalar es copiar su carpeta a `~/.controlcode/extensions/installed/<id>` (de GitHub,
//! archivo por archivo: las oficiales son JS, sin binarios), registrarla y, la primera vez,
//! activarla en todos los proyectos. Lo que se instaló así se actualiza y, al sacarlo, se
//! borra; lo registrado con `ccode ext dev` es de quien lo escribe y nunca se toca.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::manifest::{check_engine, Location, Manifest};
use super::registry::{self, EVERYWHERE};
use crate::database::{get_setting, set_setting, DbConnection};

/// El repositorio de las extensiones oficiales.
pub const OFFICIAL: &str = "luis3132/controlcode-extensions";
/// Los que sumó la persona, como lista JSON.
const SETTING: &str = "extension_registries";
/// Cuánto vale lo que se leyó de los repositorios.
const CACHE_FOR: Duration = Duration::from_secs(600);
/// Al bajar una extensión: ni repos gigantes ni archivos enormes por error.
const MAX_FILES: usize = 2000;
const MAX_BYTES: u64 = 100 * 1024 * 1024;
const MAX_ICON: usize = 64 * 1024;
/// Dentro de la carpeta instalada: de dónde vino, para actualizarla desde el mismo lugar.
const ORIGIN_FILE: &str = ".controlcode-origin.json";

// ── De dónde se lee ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum Source {
    Local(PathBuf),
    GitHub { owner: String, repo: String, branch: String },
}

/// `owner/repo`, `owner/repo@rama`, `https://github.com/owner/repo[.git][/tree/rama]`, o una
/// carpeta (ruta absoluta).
pub fn parse_location(input: &str) -> Result<Source, String> {
    let input = input.trim();
    let absolute = input.starts_with('/') || input.starts_with('~') || input.starts_with("\\\\")
        || input.as_bytes().get(1) == Some(&b':') && input.as_bytes()[0].is_ascii_alphabetic();
    if absolute {
        let path = match input.strip_prefix('~') {
            Some(rest) => dirs::home_dir().ok_or("no hay carpeta personal")?.join(rest.trim_start_matches(['/', '\\'])),
            None => PathBuf::from(input),
        };
        return Ok(Source::Local(path));
    }
    let rest = input
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_start_matches("www.")
        .trim_start_matches("github.com/")
        .trim_start_matches("git@github.com:");
    let rest = rest.split(['?', '#']).next().unwrap_or("").trim_end_matches('/');
    let (path, mut branch) = match rest.split_once('@') {
        Some((p, b)) => (p, Some(b.to_string())),
        None => (rest, None),
    };
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    let ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if parts.len() < 2 || !ok(parts[0]) || !ok(parts[1].trim_end_matches(".git")) {
        return Err(format!("no entiendo '{input}': escribilo como owner/repo, con la URL de GitHub, o la ruta de una carpeta"));
    }
    // `…/tree/<rama>`: la URL que se copia navegando el repo.
    if parts.len() >= 4 && parts[2] == "tree" {
        branch = Some(parts[3..].join("/"));
    } else if parts.len() > 2 {
        return Err(format!("'{input}': el registry.json tiene que estar en la raíz del repo"));
    }
    Ok(Source::GitHub {
        owner: parts[0].to_string(),
        repo: parts[1].trim_end_matches(".git").to_string(),
        branch: branch.filter(|b| !b.is_empty()).unwrap_or_else(|| "HEAD".into()),
    })
}

/// Una ruta de adentro del repo que no se escapa de él.
fn safe_relative(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if path.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("ruta no válida en el repositorio: '{path}'"));
    }
    Ok(p.to_path_buf())
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("ControlCode-App")
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

fn block_on<T>(future: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(future)
}

impl Source {
    /// Un archivo, por su ruta dentro del repo.
    fn read(&self, path: &str) -> Result<Vec<u8>, String> {
        let rel = safe_relative(path)?;
        match self {
            Source::Local(root) => std::fs::read(root.join(&rel)).map_err(|e| format!("{path}: {e}")),
            Source::GitHub { owner, repo, branch } => block_on(async {
                let url = format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{path}");
                let resp = client()?.get(&url).send().await.map_err(|e| format!("{owner}/{repo}: {e}"))?;
                if !resp.status().is_success() {
                    return Err(format!("{owner}/{repo}: no se pudo bajar {path} ({})", resp.status()));
                }
                resp.bytes().await.map(|b| b.to_vec()).map_err(|e| e.to_string())
            }),
        }
    }

    /// Los archivos de una carpeta del repo (rutas relativas a esa carpeta), y si son
    /// ejecutables.
    fn files(&self, dir: &str) -> Result<Vec<(String, bool)>, String> {
        let rel = safe_relative(dir)?;
        match self {
            Source::Local(root) => {
                let base = root.join(&rel);
                let mut out = Vec::new();
                walk(&base, &base, &mut out)?;
                Ok(out)
            }
            Source::GitHub { owner, repo, branch } => block_on(async {
                #[derive(serde::Deserialize)]
                struct Tree {
                    tree: Vec<Item>,
                    #[serde(default)]
                    truncated: bool,
                }
                #[derive(serde::Deserialize)]
                struct Item {
                    path: String,
                    #[serde(rename = "type")]
                    kind: String,
                    mode: String,
                }
                let url = format!("https://api.github.com/repos/{owner}/{repo}/git/trees/{branch}?recursive=1");
                let resp = client()?.get(&url).send().await.map_err(|e| format!("{owner}/{repo}: {e}"))?;
                if !resp.status().is_success() {
                    let hint = if resp.status().as_u16() == 403 { " (GitHub limita las consultas sin cuenta: probá en un rato)" } else { "" };
                    return Err(format!("{owner}/{repo}: no se pudo listar ({}){hint}", resp.status()));
                }
                let tree: Tree = resp.json().await.map_err(|e| e.to_string())?;
                if tree.truncated {
                    return Err(format!("{owner}/{repo} es demasiado grande para leerlo entero"));
                }
                let prefix = format!("{dir}/");
                Ok(tree
                    .tree
                    .into_iter()
                    // Solo archivos comunes: ni enlaces (120000) ni submódulos.
                    .filter(|i| i.kind == "blob" && (i.mode == "100644" || i.mode == "100755"))
                    .filter_map(|i| i.path.strip_prefix(&prefix).map(|p| (p.to_string(), i.mode == "100755")))
                    .collect())
            }),
        }
    }
}

fn walk(base: &Path, dir: &Path, out: &mut Vec<(String, bool)>) -> Result<(), String> {
    for entry in std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        let path = entry.path();
        if kind.is_dir() {
            walk(base, &path, out)?;
        } else if kind.is_file() {
            let rel = path.strip_prefix(base).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            out.push((rel, executable(&path)));
        }
    }
    Ok(())
}

#[cfg(unix)]
fn executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
}
#[cfg(not(unix))]
fn executable(_: &Path) -> bool {
    false
}

// ── Los repositorios ────────────────────────────────────────────────────────

/// El oficial. En las pruebas no hay (no se sale a internet), salvo que se pida.
fn official() -> Option<String> {
    if cfg!(test) {
        return std::env::var("CC_TEST_OFFICIAL_REGISTRY").ok();
    }
    Some(OFFICIAL.into())
}

fn added(db: &DbConnection) -> Vec<String> {
    get_setting(db, SETTING).ok().flatten().and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default()
}

/// Todos, el oficial primero: si dos tienen la misma extensión, gana el de más arriba.
pub fn registries(db: &DbConnection) -> Vec<(String, bool)> {
    official().into_iter().map(|o| (o, true)).chain(added(db).into_iter().map(|a| (a, false))).collect()
}

fn same(a: &str, b: &str) -> bool {
    match (parse_location(a), parse_location(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

pub fn add_registry(db: &DbConnection, location: &str) -> Result<(), String> {
    let location = location.trim();
    if let Source::Local(dir) = parse_location(location)?
        && !dir.join("registry.json").is_file()
    {
        return Err(format!("{} no tiene un registry.json", dir.display()));
    }
    if registries(db).iter().any(|(l, _)| same(l, location)) {
        return Err(format!("{location} ya está"));
    }
    let mut list = added(db);
    list.push(location.to_string());
    set_setting(db, SETTING, &json!(list).to_string())?;
    forget_cache();
    Ok(())
}

pub fn remove_registry(db: &DbConnection, location: &str) -> Result<(), String> {
    if official().is_some_and(|o| same(&o, location)) {
        return Err("el repositorio oficial no se puede sacar".into());
    }
    let mut list = added(db);
    let before = list.len();
    list.retain(|l| !same(l, location));
    if list.len() == before {
        return Err(format!("{location} no está en la lista"));
    }
    set_setting(db, SETTING, &json!(list).to_string())?;
    forget_cache();
    Ok(())
}

// ── El catálogo ─────────────────────────────────────────────────────────────

#[derive(Clone)]
pub struct Remote {
    pub registry: String,
    /// Su carpeta dentro del repo.
    pub path: String,
    pub manifest: Result<Manifest, String>,
    pub compatible: bool,
    /// El id y la versión aunque el manifest no valga para esta app.
    pub id: String,
    pub name: String,
    pub version: String,
    pub icon: Option<(String, bool)>,
}

#[derive(Clone)]
struct Fetched {
    location: String,
    name: Option<String>,
    result: Result<Vec<Remote>, String>,
}

static CACHE: Mutex<Option<(Instant, Vec<Fetched>)>> = Mutex::new(None);

fn forget_cache() {
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn fetch_registry(location: &str) -> Fetched {
    let mut fetched = Fetched { location: location.to_string(), name: None, result: Ok(Vec::new()) };
    let source = match parse_location(location) {
        Ok(s) => s,
        Err(e) => {
            fetched.result = Err(e);
            return fetched;
        }
    };
    let index: Value = match source.read("registry.json").and_then(|raw| serde_json::from_slice(&raw).map_err(|e| format!("registry.json no es JSON válido: {e}"))) {
        Ok(v) => v,
        Err(e) => {
            fetched.result = Err(e);
            return fetched;
        }
    };
    fetched.name = index.get("name").and_then(Value::as_str).map(str::to_string);
    let entries = index.get("extensions").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out = Vec::new();
    for entry in entries {
        // `{ "path": "database" }`, o directamente `"database"`.
        let Some(path) = entry.get("path").and_then(Value::as_str).or(entry.as_str()).map(|p| p.trim_matches('/').to_string()) else { continue };
        if safe_relative(&path).is_err() {
            continue;
        }
        let raw = source.read(&format!("{path}/extension.json"));
        let value: Option<Value> = raw.as_ref().ok().and_then(|r| serde_json::from_slice(r).ok());
        let text = |k: &str| value.as_ref().and_then(|v| v.get(k)).and_then(Value::as_str).unwrap_or("").to_string();
        let compatible = value.as_ref().and_then(|v| v.get("engine")).and_then(Value::as_str).is_none_or(|e| check_engine(e).is_ok());
        let manifest = raw.and_then(|r| Manifest::parse(&String::from_utf8_lossy(&r)));
        // Su logo, con sus colores; si no tiene, el ícono de su primera vista.
        let icon = manifest.as_ref().ok().and_then(|m| {
            let (file, tint) = match m.logo() {
                Some(icon) => (icon.to_string(), false),
                None => {
                    let view = m.contributes.views.iter().find(|v| v.icon.is_some())?;
                    (view.icon.clone()?, view.tint)
                }
            };
            let svg = source.read(&format!("{path}/{file}")).ok().filter(|b| b.len() <= MAX_ICON)?;
            Some((String::from_utf8_lossy(&svg).into_owned(), tint))
        });
        let id = text("id");
        if id.is_empty() {
            continue;
        }
        out.push(Remote {
            registry: location.to_string(),
            name: Some(text("name")).filter(|n| !n.is_empty()).unwrap_or_else(|| id.clone()),
            version: text("version"),
            id,
            path,
            manifest,
            compatible,
            icon,
        });
    }
    fetched.result = Ok(out);
    fetched
}

fn catalog(db: &DbConnection, refresh: bool) -> Vec<Fetched> {
    let wanted: Vec<String> = registries(db).into_iter().map(|(l, _)| l).collect();
    {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if !refresh
            && let Some((at, list)) = cache.as_ref()
            && at.elapsed() < CACHE_FOR
            && list.iter().map(|f| &f.location).eq(wanted.iter())
        {
            return list.clone();
        }
    }
    let list: Vec<Fetched> = wanted.iter().map(|l| fetch_registry(l)).collect();
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), list.clone()));
    list
}

// ── Lo instalado ────────────────────────────────────────────────────────────

/// Donde van las que se instalan desde un repositorio.
pub fn installed_root() -> PathBuf {
    if cfg!(test) {
        if let Some(root) = std::env::var_os("CC_TEST_EXT_INSTALLED") {
            return PathBuf::from(root);
        }
        return std::env::temp_dir().join(format!("cc-ext-installed-{}", std::process::id()));
    }
    let home = dirs::home_dir().unwrap_or_else(std::env::temp_dir);
    home.join(".controlcode").join("extensions").join("installed")
}

/// ¿Esta carpeta la puso la app (y entonces la actualiza y la borra)?
pub fn is_managed(dir: &Path) -> bool {
    let root = installed_root();
    let canon = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    canon(dir).starts_with(canon(&root)) && dir.join(ORIGIN_FILE).is_file()
}

pub fn origin_of(dir: &Path) -> Option<String> {
    let raw = std::fs::read(dir.join(ORIGIN_FILE)).ok()?;
    serde_json::from_slice::<Value>(&raw).ok()?.get("registry")?.as_str().map(str::to_string)
}

/// `1.2.3` contra `1.10.0`, número por número; una versión con `-beta` va antes que la misma sin.
pub fn newer(candidate: &str, current: &str) -> bool {
    let key = |v: &str| {
        let (core, pre) = match v.trim().trim_start_matches('v').split_once('-') {
            Some((c, p)) => (c.to_string(), Some(p.to_string())),
            None => (v.trim().trim_start_matches('v').to_string(), None),
        };
        let mut nums: Vec<u64> = core.split('.').map(|n| n.parse().unwrap_or(0)).collect();
        nums.resize(3, 0);
        (nums, pre.is_none())
    };
    key(candidate) > key(current)
}

struct Installed {
    version: String,
    managed: bool,
    registry: Option<String>,
}

fn installed(db: &DbConnection) -> Result<HashMap<String, Installed>, String> {
    let conn = db.lock().map_err(|e| e.to_string())?;
    Ok(registry::all(&conn)?
        .into_iter()
        .map(|e| {
            let managed = is_managed(&e.dir);
            let info = Installed {
                version: e.manifest.as_ref().map(|m| m.version.clone()).unwrap_or_default(),
                registry: if managed { origin_of(&e.dir) } else { None },
                managed,
            };
            (e.id, info)
        })
        .collect())
}

/// Lo que agrega, para decidir antes de instalarla.
fn kinds(m: &Manifest) -> Vec<&'static str> {
    let c = &m.contributes;
    let mut out = Vec::new();
    if c.mcp.is_some() {
        out.push("tools");
    }
    if !c.views.is_empty() {
        out.push("views");
    }
    if !c.commands.is_empty() {
        out.push("commands");
    }
    if !c.languages.is_empty() {
        out.push("languages");
    }
    out
}

/// `ext.catalog`: lo que ofrecen los repositorios, contra lo instalado.
pub fn catalog_json(db: &DbConnection, refresh: bool, query: Option<&str>) -> Result<Value, String> {
    let fetched = catalog(db, refresh);
    let have = installed(db)?;
    let builtin: Vec<bool> = registries(db).into_iter().map(|(_, b)| b).collect();
    let query = query.map(str::to_lowercase).filter(|q| !q.trim().is_empty());
    let mut seen = std::collections::HashSet::new();
    let mut extensions = Vec::new();
    for f in &fetched {
        for r in f.result.as_ref().map(|v| v.as_slice()).unwrap_or_default() {
            // El mismo id en dos repositorios: vale el primero (el oficial va primero).
            if !seen.insert(r.id.clone()) {
                continue;
            }
            let description = r.manifest.as_ref().map(|m| m.description.clone()).unwrap_or_default();
            if let Some(q) = &query
                && ![&r.id, &r.name, &description].iter().any(|t| t.to_lowercase().contains(q.as_str()))
            {
                continue;
            }
            let mine = have.get(&r.id);
            let m = r.manifest.as_ref().ok();
            extensions.push(json!({
                "id": r.id,
                "name": r.name,
                "version": r.version,
                "description": Some(description).filter(|d| !d.is_empty()),
                "registry": r.registry,
                "icon": r.icon.as_ref().map(|(svg, _)| svg),
                "tint": r.icon.as_ref().is_none_or(|(_, t)| *t),
                "kinds": m.map(kinds).unwrap_or_default(),
                "languages": m.map(|m| m.contributes.languages.iter().map(|l| l.name.clone()).collect::<Vec<_>>()).unwrap_or_default(),
                "views": m.map(|m| m.contributes.views.iter().map(|v| json!({ "title": v.title, "tab": v.location == Location::Tab })).collect::<Vec<_>>()).unwrap_or_default(),
                "tools": m.map(|m| m.tools().iter().map(|t| t.name.clone()).collect::<Vec<_>>()).unwrap_or_default(),
                "permissions": m.map(|m| m.permissions.clone()).unwrap_or_default(),
                "backend": m.is_some_and(|m| m.backend.is_some()),
                "installed": mine.map(|i| &i.version),
                "dev": mine.is_some_and(|i| !i.managed),
                "update": r.compatible && r.manifest.is_ok() && mine.is_some_and(|i| i.managed && newer(&r.version, &i.version)),
                "compatible": r.compatible,
                "error": if r.compatible { r.manifest.as_ref().err() } else { None },
            }));
        }
    }
    let registries: Vec<Value> = fetched
        .iter()
        .zip(builtin)
        .map(|(f, builtin)| json!({ "location": f.location, "name": f.name, "builtin": builtin, "error": f.result.as_ref().err() }))
        .collect();
    Ok(json!({ "registries": registries, "extensions": extensions }))
}

fn find_remote(db: &DbConnection, id: &str, registry: Option<&str>, refresh: bool) -> Result<Remote, String> {
    let prefer = registry.map(str::to_string).or_else(|| installed(db).ok()?.remove(id)?.registry);
    let fetched = catalog(db, refresh);
    let all: Vec<&Remote> = fetched.iter().filter_map(|f| f.result.as_ref().ok()).flatten().filter(|r| r.id == id).collect();
    let found = match &prefer {
        Some(p) => all.iter().find(|r| same(&r.registry, p)).or(if registry.is_some() { None } else { all.first() }),
        None => all.first(),
    };
    match found {
        Some(r) => Ok((*r).clone()),
        None if !refresh => find_remote(db, id, registry, true),
        None => {
            let errors: Vec<String> = fetched.iter().filter_map(|f| f.result.as_ref().err().map(|e| format!("{}: {e}", f.location))).collect();
            let why = if errors.is_empty() { String::new() } else { format!(" ({})", errors.join("; ")) };
            Err(format!("ningún repositorio tiene la extensión '{id}'{why}"))
        }
    }
}

// ── Instalar ────────────────────────────────────────────────────────────────

/// `ext.install`: la baja, la reemplaza si ya estaba y la deja registrada.
pub fn install(db: &DbConnection, id: &str, registry: Option<&str>) -> Result<Value, String> {
    let remote = find_remote(db, id, registry, false)?;
    if !remote.compatible {
        return Err(format!("{} {} necesita una versión más nueva de Control Code", remote.name, remote.version));
    }
    if let Err(e) = &remote.manifest {
        return Err(format!("{} no se puede instalar: {e}", remote.name));
    }
    let before = installed(db)?.remove(id);
    if let Some(b) = &before
        && !b.managed
    {
        return Err(format!(
            "'{id}' ya está registrada desde una carpeta propia (ccode ext dev): sacala con `ccode ext remove {id}` para instalarla del repositorio"
        ));
    }

    let source = parse_location(&remote.registry)?;
    let files = source.files(&remote.path)?;
    if files.is_empty() {
        return Err(format!("{}: la carpeta {} está vacía", remote.registry, remote.path));
    }
    if files.len() > MAX_FILES {
        return Err(format!("{} tiene demasiados archivos ({})", remote.name, files.len()));
    }

    let root = installed_root();
    std::fs::create_dir_all(&root).map_err(|e| format!("{}: {e}", root.display()))?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let tmp = root.join(format!(".tmp-{id}-{stamp}"));
    let result = (|| {
        let mut total = 0u64;
        for (rel, exec) in &files {
            let rel_path = safe_relative(rel)?;
            let bytes = source.read(&format!("{}/{rel}", remote.path))?;
            total += bytes.len() as u64;
            if total > MAX_BYTES {
                return Err(format!("{} pesa más de {} MB", remote.name, MAX_BYTES / 1024 / 1024));
            }
            let dest = tmp.join(rel_path);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(&dest, bytes).map_err(|e| format!("{}: {e}", dest.display()))?;
            #[cfg(unix)]
            if *exec {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755));
            }
            #[cfg(not(unix))]
            let _ = exec;
        }
        let manifest = Manifest::load(&tmp)?;
        if manifest.id != id {
            return Err(format!("el repositorio dice '{id}' pero la extensión dice ser '{}'", manifest.id));
        }
        let origin = json!({ "registry": remote.registry, "path": remote.path, "version": manifest.version });
        std::fs::write(tmp.join(ORIGIN_FILE), origin.to_string()).map_err(|e| e.to_string())?;
        Ok(manifest)
    })();
    let manifest = match result {
        Ok(m) => m,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&tmp);
            return Err(e);
        }
    };

    // Lo que esté corriendo de la versión anterior se apaga antes de cambiarle los archivos.
    super::host::stop(id);
    let dest = root.join(id);
    let old = root.join(format!(".old-{id}-{stamp}"));
    if dest.exists() {
        std::fs::rename(&dest, &old).map_err(|e| format!("no se pudo reemplazar {}: {e}", dest.display()))?;
    }
    if let Err(e) = std::fs::rename(&tmp, &dest) {
        let _ = std::fs::rename(&old, &dest);
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(format!("no se pudo instalar en {}: {e}", dest.display()));
    }
    let _ = std::fs::remove_dir_all(&old);

    {
        let conn = db.lock().map_err(|e| e.to_string())?;
        registry::register(&conn, id, &dest)?;
        if before.is_none() {
            registry::set_enabled(&conn, id, EVERYWHERE, true)?;
        }
    }
    Ok(json!({
        "id": id,
        "name": manifest.name,
        "version": manifest.version,
        "from": before.as_ref().map(|b| b.version.clone()),
        "path": dest.to_string_lossy(),
        "registry": remote.registry,
        "updated": before.is_some(),
        "note": "Los agentes ven sus tools en las tabs que se abran desde ahora.",
    }))
}

/// `ext.update`: esa, o todas las que tengan una versión nueva.
pub fn update(db: &DbConnection, id: Option<&str>) -> Result<Value, String> {
    forget_cache();
    let have = installed(db)?;
    let targets: Vec<String> = match id {
        Some(id) => {
            let mine = have.get(id).ok_or_else(|| format!("'{id}' no está instalada"))?;
            if !mine.managed {
                return Err(format!("'{id}' es una carpeta propia (ccode ext dev): se actualiza sola al cambiar sus archivos"));
            }
            vec![id.to_string()]
        }
        None => have.iter().filter(|(_, i)| i.managed).map(|(id, _)| id.clone()).collect(),
    };
    let mut updated = Vec::new();
    let mut errors = Vec::new();
    for id in targets {
        let current = have[&id].version.clone();
        match find_remote(db, &id, None, false) {
            Ok(r) if r.compatible && newer(&r.version, &current) => match install(db, &id, Some(&r.registry)) {
                Ok(_) => updated.push(json!({ "id": id, "from": current, "to": r.version })),
                Err(e) => errors.push(json!({ "id": id, "error": e })),
            },
            Ok(_) => {}
            Err(e) => errors.push(json!({ "id": id, "error": e })),
        }
    }
    Ok(json!({ "updated": updated, "errors": errors }))
}

/// Al sacar una instalada desde un repositorio, su carpeta se va con ella.
pub fn delete_managed(dir: &Path) -> bool {
    is_managed(dir) && std::fs::remove_dir_all(dir).is_ok()
}
