# Escribir una extensión

Guía de lo que ya funciona (fases 1, 2 y lenguajes del [plan](extensiones.md)).

- [`examples/extensions/notes`](../examples/extensions/notes): lo mínimo. Notas compartidas entre la persona y sus agentes, con tools, un comando y una vista que se actualiza en vivo.
- Las oficiales están en su propio repositorio, [luis3132/controlcode-extensions](https://github.com/luis3132/controlcode-extensions): Database (PostgreSQL, MySQL/MariaDB y SQLite), Docker, y TypeScript/JavaScript, Rust y Java, que solo declaran su servidor de lenguaje (ver [Lenguajes](#lenguajes-un-servidor-lsp)).

> **Una extensión con backend corre con los permisos del usuario.** Los `permissions` limitan lo que le pide a la app, no lo que hace su proceso por su cuenta. Instalá solo extensiones en las que confíes.

Los agentes tienen la skill `controlcode-extensions`, que viene con la app: pediles "haceme una extensión que…" y saben el formato, el protocolo y cómo probarla.

## Instalar desde un repositorio

La app trae configurado el repositorio oficial. **Extensiones → Explorar** muestra lo que ofrece, con lo que pide cada una antes de instalarla:

```sh
ccode ext search [texto]                    # el catálogo
ccode ext install controlcode.database      # la baja y la activa en todos los proyectos
ccode ext update [<id>]                     # a la última versión (sin id: todas)
ccode ext registries --add acme/mis-extensiones   # sumar otro repositorio
```

Un repositorio es una carpeta (o un repo público de GitHub) con un `registry.json` que dice qué carpetas son extensiones. Lo demás sale del `extension.json` de cada una:

```json
{ "name": "Acme", "extensions": [{ "path": "db" }, { "path": "rust" }] }
```

- Se instalan en `~/.controlcode/extensions/installed/<id>`. Al sacarlas, esa carpeta se borra (lo que guardaron con `storage` y sus descargas quedan).
- Hay versión nueva cuando el `version` del repositorio es mayor que el instalado. Actualizar no cambia en qué proyectos está activa.
- Lo registrado con `ccode ext dev` es de quien lo escribe: nunca se pisa ni se borra. Para instalar la del repositorio, primero `ccode ext remove`.
- `icon` en el manifest: su logo en el catálogo (un SVG con sus colores). Sin él, el ícono de su primera vista.

## Probarla mientras la escribís

```sh
ccode ext dev ruta/a/mi-extension     # la registra y la activa en la carpeta donde corrés esto
ccode ext dev ruta/a/mi-extension --all   # activa en todos los proyectos
ccode ext list                        # cuáles hay, su estado y sus errores
ccode ext logs acme.db                # lo que escribió en stderr, y por qué se cayó
ccode ext restart acme.db             # la apaga; la próxima llamada la vuelve a lanzar
ccode ext run acme.db.connect --host localhost   # corre uno de sus comandos
```

También desde la app: el botón **Extensiones** de la barra izquierda, con "Agregar desde carpeta…".

- Si cambiás el `extension.json`, el programa o un archivo de sus `args`, la próxima llamada relanza el proceso sola (si no está atendiendo otra).
- Un agente recibe sus servidores MCP al abrirse: **las tools nuevas llegan a las tabs que se abran después** de activarla.

## `extension.json`

JSON puro, sin comentarios. Lo que la app no conoce se ignora.

```json
{
  "id": "acme.db",
  "name": "Base de datos",
  "version": "0.1.0",
  "engine": "^1.0",
  "description": "Explorar y consultar bases de datos",
  "backend": {
    "command": { "linux-x64": "bin/linux/db", "darwin-arm64": "bin/mac/db", "windows-x64": "bin/win/db.exe" },
    "args": ["--config", "${extensionDir}/config.toml"],
    "scope": "workspace"
  },
  "permissions": ["fs:workspace:read", "secrets"],
  "contributes": {
    "mcp": {
      "server": "db",
      "tools": [
        {
          "name": "query",
          "description": "Run a read-only SQL query on a saved connection",
          "inputSchema": { "type": "object", "properties": { "sql": { "type": "string" } }, "required": ["sql"] },
          "readOnly": true,
          "timeoutSecs": 120
        }
      ]
    },
    "commands": [{ "id": "connect", "title": "Base de datos: nueva conexión" }],
    "views": [{ "id": "explorer", "title": "Base de datos", "entry": "ui/index.html", "location": "sidebar", "icon": "ui/icon.svg", "zone": "left" }]
  }
}
```

| Campo | Reglas |
|---|---|
| `id` | `editor.nombre`, en minúsculas, números y guiones. Único. |
| `engine` | La API que necesita. Hoy la app da la `1.0`: vale `1`, `1.0` o `^1.0`. |
| `backend.command` | Un archivo de la extensión (ruta relativa, sin salir de su carpeta) o un programa del `PATH` (`node`, `python3`). Un texto, o uno por plataforma: `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `windows-x64`, `windows-arm64`. |
| `backend.args` | `${extensionDir}` se reemplaza por la carpeta de la extensión. |
| `backend.scope` | `workspace` (por defecto): un proceso por proyecto, compartido por todos sus agentes y sus vistas. `global`: uno solo para todos. |
| `permissions` | `fs:workspace:read`, `fs:workspace:write`, `secrets`. Lo demás de la API no pide permiso. |
| `mcp.server` | Con qué nombre lo ve el agente (`mcp__db__query`). Por defecto, la última parte del id. Minúsculas, números y guiones; nunca `controlcode`. Si dos extensiones activas piden el mismo, la segunda lleva `-2`. |
| `mcp.tools[]` | `name` (letras, números, `-` y `_`, hasta 64), `description` (es lo que lee el agente para decidir cuándo usarla), `inputSchema` (un JSON Schema de tipo `object`; si falta, sin parámetros), `readOnly`, `destructive`, `timeoutSecs` (60 por defecto, 1800 como máximo). |
| `mcp.external` | En vez de `tools`: un servidor MCP que ya existe, `{ "command": "npx", "args": ["-y", "@acme/mcp"] }`. Lo lanza el agente, no la app. `${setting:…}` y `${secret:…}` todavía no se reemplazan. |
| `commands[]` | `id` y `title`. Se corren desde la página de extensiones o con `ccode ext run <id>.<comando>`. |
| `views[]` | `id`, `title`, `entry` (un HTML adentro de `ui/`), `location` (`tab` o `sidebar`), `icon` (un SVG adentro de `ui/`), `zone` (la barra de su botón: `left`, `right`, `top` o `bottom`), `tint` (por defecto `true`). Ver [El botón de una vista](#el-botón-de-una-vista). |

Las tools nunca se aprueban solas: el agente pregunta antes de usar cualquiera, salvo que la persona las permita en su configuración. Codex deja pasar sin preguntar las que declaran `readOnly`. En una tarea de OpenCode de la flota, que no tiene a quién preguntarle, quedan rechazadas.

## El backend: JSON-RPC por stdin y stdout

Cualquier programa que lea y escriba **un mensaje JSON-RPC 2.0 por línea**. Lo que escriba en stderr va a su log (`ccode ext logs`). Corre con la carpeta de la extensión como directorio actual.

Recibe dos variables de entorno: `CONTROLCODE_EXT_ID` y `CONTROLCODE_EXT_DATA`, una carpeta suya donde puede escribir (`~/.controlcode/extensions/data/<id>`): ahí van drivers o programas que baje la primera vez, en vez de en la carpeta de la extensión, que puede ser de solo lectura.

> Nada de `print` de depuración en stdout: es el canal del protocolo. Una línea que no es JSON-RPC se descarta y se anota en el log.

### Lo que le pide la app

| Método | Parámetros | Qué devolver |
|---|---|---|
| `initialize` | `apiVersion`, `extensionId`, `workspace` (`{ cwd }`, o `null` si es global), `platform` | Cualquier objeto, por ejemplo `{ "capabilities": {} }`. Tiene 15 s. |
| `initialized` | — (aviso) | — |
| `tool/call` | `name`, `arguments`, `caller` (`tabId`, `taskId`, `cwd`) | Un `CallToolResult` de MCP (`{ "content": [...], "isError": false }`). Cualquier otra cosa (un texto, un objeto) se envuelve como texto. Un error JSON-RPC llega al agente como error de la tool. |
| `command/execute` | `id`, `args` | Lo que quiera. Tiene 60 s. |
| `ui/call` | `view`, `method`, `params` | Lo que pidió su vista con `controlcode.call()`. Tiene 120 s. |
| `$/cancel` | `id` (aviso) | Dejá de trabajar en ese pedido: ya nadie espera la respuesta (se canceló o venció). |
| `shutdown` | — | `{}`. Después llega `exit` y tiene 5 s para irse. |

### Lo que le puede pedir a la app

Pedidos con `id`, que la app contesta:

| Método | Parámetros | Devuelve |
|---|---|---|
| `host/workspace.info` | — | `{ cwd, name }`, o `null` si es global |
| `host/storage.get` | `key`, `scope?` | El valor guardado, o `null` |
| `host/storage.set` | `key`, `value` (cualquier JSON, hasta 1 MB), `scope?` | `{}` |
| `host/storage.delete` | `key`, `scope?` | `{ deleted }` |
| `host/storage.keys` | `scope?` | Las claves |
| `host/fs.read` | `path` (relativa al proyecto) | El texto (hasta 5 MB). Pide `fs:workspace:read`. |
| `host/fs.list` | `path` | `[{ name, dir }]`. Pide `fs:workspace:read`. |
| `host/fs.stat` | `path` | `{ size, dir, modified }`, o `null`. Pide `fs:workspace:read`. |
| `host/fs.write` | `path`, `content` | `{ path }`. Pide `fs:workspace:write`. |
| `host/secrets.get` / `.set` / `.delete` | `key`, `value` | En el llavero del sistema. Pide `secrets`. |
| `host/ui.notify` | `message`, `level` (`info`, `success`, `warning`, `error`) | Un aviso en la app. |
| `host/ui.badge` | `view`, `count`, `variant?` (`accent` o `warning`), `label?` | El globo del botón de esa vista. `count` 0 lo saca. |

`scope` de storage: `workspace` (por defecto, lo de este proyecto) o `global`. Las rutas de `fs` no pueden salir del proyecto, ni siguiendo un enlace.

Avisos sin `id`:

- `ui/emit { event, data, view? }`: a sus vistas abiertas en este proyecto (sin `view`, a todas). Es lo que hace que lo que corre un agente aparezca en vivo en la pantalla.
- `log { level, message }`: una línea en su log.

### Supervisión

- El proceso se lanza en la primera llamada y lo comparten todos los agentes y vistas del proyecto.
- Si se cae, lo que estaba esperando falla con un error que incluye lo último que escribió en stderr, y la próxima llamada lo relanza. **Tres caídas en un minuto** lo dejan en estado "falló" hasta `ccode ext restart` o hasta que cambien sus archivos.
- Sin llamadas ni vistas abiertas por **10 minutos**, se apaga (salvo `scope: global`).
- Al cerrar la app recibe `shutdown` y `exit`, y lo que siga vivo se mata con todo lo que haya lanzado.

## La interfaz: `ui/`

Una vista es un HTML de `ui/` que la app muestra en un iframe aislado (`ccext://localhost/<id>/ui/…`). Sirve cualquier framework ya compilado: Vite, React o lo que sea. Usá rutas relativas.

- **No ve la app ni Tauri**, ni puede conectarse a ningún servidor: la CSP solo deja cargar lo de su propia carpeta. Lo que necesite de afuera, pedíselo a su backend.
- **`localStorage` y las cookies no funcionan** (el iframe no tiene origen propio). Para guardar, `controlcode.state` o `controlcode.host.storage`.
- `<link rel="stylesheet" href="/_/base.css">` da botones, inputs y tablas con el aspecto de la app. Los colores del tema llegan como variables CSS y cambian con él: `--cc-bg`, `--cc-bg-soft`, `--cc-fg`, `--cc-fg-muted`, `--cc-accent`, `--cc-accent-fg`, `--cc-border`, `--cc-font`, `--cc-font-mono` y `--cc-scheme` (`dark` o `light`).

La app agrega a cada HTML el script de `window.controlcode`:

```js
const context = await controlcode.ready;          // { extensionId, viewId, workspace, locale }

const rows = await controlcode.call("query", { sql: "select 1" });   // a su backend (ui/call)
const off = controlcode.on("changed", (data) => render(data));       // lo que manda con ui/emit

controlcode.state.get();                          // lo que sobrevive a cerrar y reabrir la vista
controlcode.state.set({ selected: "users" });

await controlcode.host.storage.get("last", { scope: "global" });
await controlcode.host.ui.notify("Guardado", "success");
await controlcode.host.fs.read("schema.sql");     // con fs:workspace:read
await controlcode.host.editor.open("src/db.ts", { line: 12 });   // lo abre en el editor de la app
await controlcode.host.ui.openView("query", { table: "users" }); // abre otra vista de pestaña suya
controlcode.on("view.open", (data) => show(data.table));          // …y así le llega, aunque recién cargue
await controlcode.host.ui.badge(3);                // el globo del botón de esta vista (0 lo saca)
await controlcode.host.workspace.info();
```

Desde la interfaz no se escriben archivos ni se leen secretos: eso lo hace su backend.

## El botón de una vista

Cada vista tiene un botón en las barras de la app, como Extensiones o Git, y lo describe su manifest:

- **`icon`**: un SVG de `ui/`. Con `tint` (lo de fábrica) se usa como silueta y toma el color de la barra, igual que los iconos de la app: gris, blanco al pasar el mouse o cuando está abierta, y sigue al tema. Dibujalo en una grilla de 24 con trazo de 1.5–1.8 y sin fondo. Con `"tint": false` se ve con sus propios colores, para un logo.
- **`title`**: el texto del globo al pasar el mouse.
- **`zone`**: la barra donde aparece de fábrica. Una vista `sidebar` siempre tiene botón (es la forma de abrirla), a la izquierda si no dice. Una vista `tab` **con** `zone` llega con su botón puesto; **sin** `zone` es un atajo que la persona fija si quiere, con la chincheta de su tarjeta en Extensiones o con click derecho en una barra.
- **El globo**: el backend lo pone con `host/ui.badge` (o la vista con `controlcode.host.ui.badge(3)`), por ejemplo cuántos contenedores corren. Se borra solo cuando el backend se apaga.

Tocar el botón de una vista `tab` abre su tab en el proyecto actual, o la trae al frente si ya está abierta; el de una `sidebar` abre y cierra su panel. La persona los mueve arrastrando, los saca y los vuelve a poner, y la app recuerda dónde los dejó aunque la extensión se desactive.

## Lenguajes: un servidor LSP

Una extensión puede sumar un lenguaje sin escribir nada de la integración: declara su servidor LSP y la app es el cliente. Con eso el editor subraya errores mientras se escribe, autocompleta, muestra tipos y documentación al pasar el mouse, va a la definición (F12 o Ctrl+click) y formatea (Shift+Alt+F). Los problemas de todo el proyecto se juntan en el panel **Problemas**. Los agentes reciben `lsp_diagnostics`, `lsp_definition`, `lsp_references`, `lsp_hover` y `lsp_symbols` en el servidor `controlcode`, iguales para cualquier lenguaje. No hace falta backend.

```json
"languages": [{
  "id": "rust",
  "name": "Rust",
  "documents": [{ "languageId": "rust", "extensions": [".rs"] }],
  "server": { "command": "node", "args": ["${extensionDir}/server.mjs"] },
  "rootMarkers": ["Cargo.toml"],
  "root": "outermost",
  "initializationOptions": { "files": { "watcher": "server" } },
  "settings": { "rust-analyzer": { "check": { "command": "clippy" } } }
}]
```

| Campo | Reglas |
|---|---|
| `id`, `name` | Un slug único dentro de la extensión, y el nombre que ve la persona. |
| `documents[]` | `languageId` (el que espera el servidor: `typescriptreact`, `rust`) y `extensions`, con su punto. Si dos extensiones atienden el mismo archivo gana la extensión más larga (`.d.ts` antes que `.ts`). |
| `server` | Como `backend`: `command` (un texto o uno por plataforma) y `args` con `${extensionDir}`. Habla LSP por stdio, con la raíz del proyecto como directorio actual y `CONTROLCODE_EXT_DATA` en el entorno. |
| `rootMarkers`, `root` | Qué archivos marcan la raíz de un proyecto. `nearest` (por defecto): la carpeta con marcador más cercana al archivo, un servidor por proyecto. `outermost`: la más lejana, para un workspace de Cargo o un multi-módulo de Maven. Nunca se sube por encima del workspace; sin marcador, la raíz es el workspace. |
| `initializationOptions` | Va tal cual en `initialize`. |
| `settings` | Lo que la app contesta a `workspace/configuration`, por sección con puntos (`rust-analyzer.check`). También se manda en `workspace/didChangeConfiguration` al arrancar. |

Cómo los maneja la app:

- **Un servidor por (extensión, lenguaje, raíz)**, lanzado cuando se abre el primer archivo que le toca (o cuando un agente pregunta por el proyecto). Se apaga a los 10 minutos sin archivos abiertos, y con la app.
- **El arranque no frena el editor.** `initialize` puede tardar minutos la primera vez (el lanzador descarga el servidor); lo que se escriba mientras tanto se le pasa apenas está listo. Lo que el servidor escriba en stderr mientras arranca se ve en el panel Problemas ("descargando rust-analyzer…").
- **Si se cae, se relanza** con los archivos que tenía abiertos. Tres caídas en un minuto lo dejan en "falló" hasta reiniciar la extensión.
- **Le avisa lo que cambia en disco** (`didChangeWatchedFiles`) según lo que el servidor registre: los agentes escriben archivos todo el tiempo sin pasar por el editor. Se ignoran `.git`, `node_modules`, `target` y parecidas.
- **No aplica cambios pedidos por el servidor** (`workspace/applyEdit`), y todavía no hay renombrar ni code actions.

Lo práctico es que `server` sea un lanzador chico (los ejemplos son Node sin dependencias): busca el servidor en el `PATH`, si no lo baja a `CONTROLCODE_EXT_DATA` la primera vez, y lo lanza con `stdio: "inherit"`, así no copia nada. Todo lo suyo va a stderr: stdout es el canal de LSP.

Para probar lo que ve un agente desde la terminal: `ccode lsp diagnostics src/main.rs`, `ccode lsp definition src/main.rs 12 5`.

## Lo que todavía no está

Ver la sección 13 del [plan](extensiones.md): `settings`, `events`, `editors`, vistas en el panel, el canvas o la barra de estado, temas, tools dinámicas, renombrar y code actions de LSP, el SDK de Rust, los paquetes `.ccext` y el marketplace.
