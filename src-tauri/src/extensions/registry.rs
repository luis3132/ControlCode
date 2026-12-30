//! Qué extensiones hay y en qué workspaces están activas.
//!
//! La base guarda solo la carpeta de cada una; el manifest se lee de ahí cada vez, porque
//! quien la escribe lo cambia con la app abierta. Se activan por workspace: un proyecto sin
//! base de datos no le suma a su agente las tools del gestor de base de datos.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};

use super::manifest::{expand, Manifest};

/// En todos los workspaces.
pub const EVERYWHERE: &str = "*";

#[derive(Debug)]
pub struct Entry {
    pub id: String,
    pub dir: PathBuf,
    /// Un manifest roto no esconde la extensión: se lista con su error.
    pub manifest: Result<Manifest, String>,
}

/// La carpeta de un workspace en forma comparable.
pub fn workspace_key(cwd: &str) -> String {
    if cfg!(windows) {
        return cwd.replace('\\', "/").trim_end_matches('/').to_lowercase();
    }
    match cwd.trim_end_matches('/') {
        "" => "/".into(),
        path => path.into(),
    }
}

fn sql(e: rusqlite::Error) -> String {
    e.to_string()
}

fn entry(id: String, path: String) -> Entry {
    let dir = PathBuf::from(path);
    let manifest = Manifest::load(&dir).and_then(|m| {
        if m.id == id { Ok(m) } else { Err(format!("ahora dice ser '{}': registrala de nuevo con `ccode ext dev`", m.id)) }
    });
    Entry { id, dir, manifest }
}

pub fn all(conn: &Connection) -> Result<Vec<Entry>, String> {
    let mut stmt = conn.prepare("SELECT id, path FROM extensions ORDER BY id").map_err(sql)?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(sql)?;
    rows.map(|r| r.map(|(id, path)| entry(id, path)).map_err(sql)).collect()
}

/// Por su id entero, o por la última parte si no hay dos que la compartan.
pub fn find(conn: &Connection, wanted: &str) -> Result<Entry, String> {
    let all = all(conn)?;
    let short = |e: &Entry| e.id.rsplit('.').next().is_some_and(|s| s == wanted);
    let by_short = all.iter().filter(|e| short(e)).count();
    all.into_iter()
        .find(|e| e.id == wanted || (by_short == 1 && short(e)))
        .ok_or_else(|| match by_short {
            0 => format!("no hay ninguna extensión '{wanted}' (mirá `ccode ext list`)"),
            _ => format!("hay más de una extensión '{wanted}': usá el id entero"),
        })
}

pub fn register(conn: &Connection, id: &str, dir: &Path) -> Result<(), String> {
    conn.execute(
        "INSERT INTO extensions (id, path, created_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET path = excluded.path",
        params![id, dir.to_string_lossy(), crate::util::now_ts()],
    )
    .map_err(sql)?;
    Ok(())
}

pub fn unregister(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM extensions WHERE id = ?1", [id]).map_err(sql)?;
    Ok(())
}

/// `workspace`: una carpeta, o [`EVERYWHERE`], que además olvida lo dicho carpeta por carpeta.
pub fn set_enabled(conn: &Connection, id: &str, workspace: &str, enabled: bool) -> Result<(), String> {
    let key = if workspace == EVERYWHERE {
        conn.execute("DELETE FROM extension_workspaces WHERE extension_id = ?1", [id]).map_err(sql)?;
        EVERYWHERE.to_string()
    } else {
        workspace_key(workspace)
    };
    conn.execute(
        "INSERT INTO extension_workspaces (extension_id, workspace, enabled) VALUES (?1, ?2, ?3)
         ON CONFLICT(extension_id, workspace) DO UPDATE SET enabled = excluded.enabled",
        params![id, key, enabled],
    )
    .map_err(sql)?;
    Ok(())
}

pub fn is_enabled(conn: &Connection, id: &str, workspace: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT enabled FROM extension_workspaces WHERE extension_id = ?1 AND workspace IN (?2, ?3)
         ORDER BY workspace = ?3 LIMIT 1",
        params![id, workspace_key(workspace), EVERYWHERE],
        |r| r.get(0),
    )
    .optional()
    .map(|found| found.unwrap_or(false))
    .map_err(sql)
}

/// Un servidor MCP que una extensión le suma a los agentes de un workspace.
#[derive(Debug, Clone, PartialEq)]
pub struct Server {
    pub extension: String,
    /// Con qué nombre lo ve el agente.
    pub name: String,
    /// Programa y argumentos, si es un MCP que ya existía. `None`: va por la app.
    pub external: Option<(String, Vec<String>)>,
}

/// Los de las extensiones activas en `workspace`. Una con el manifest roto, o sin su
/// programa, no aporta nada: el agente arranca igual con las demás.
pub fn servers(conn: &Connection, workspace: &str) -> Vec<Server> {
    let mut taken: HashSet<String> = HashSet::from([crate::ipc::mcp::SERVER_NAME.to_string()]);
    let mut out = Vec::new();
    for entry in all(conn).unwrap_or_default() {
        if !is_enabled(conn, &entry.id, workspace).unwrap_or(false) {
            continue;
        }
        let Ok(manifest) = &entry.manifest else { continue };
        let (Some(wanted), Some(mcp)) = (manifest.server_name(), &manifest.contributes.mcp) else { continue };
        let external = match &mcp.external {
            None => None,
            Some(external) => match external.command.resolve(&entry.dir) {
                Ok(program) => Some((program.to_string_lossy().into_owned(), expand(&external.args, &entry.dir))),
                Err(e) => {
                    eprintln!("[extensiones] {}: {e}", entry.id);
                    continue;
                }
            },
        };
        // Dos que quieren el mismo nombre: la segunda lleva un número.
        let name = (1..)
            .map(|n| if n == 1 { wanted.to_string() } else { format!("{wanted}-{n}") })
            .find(|name| !taken.contains(name))
            .unwrap_or_default();
        taken.insert(name.clone());
        out.push(Server { extension: entry.id, name, external });
    }
    out
}
