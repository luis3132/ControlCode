---
name: controlcode-extensions
description: How to write, test and debug a Control Code extension — a folder with an `extension.json` that adds MCP tools for every agent of a project (backed by a small JSON-RPC process), commands, its own screens (sandboxed HTML views with a button in the app's bars and a badge), and language support (declare an LSP server and the editor gets errors, autocomplete, hover, go-to-definition and formatting, and agents get lsp_* tools). Use it whenever the user asks to make, change or fix an extension or plugin for Control Code, add a language to its editor, or when `ccode ext` reports an extension failing.
version: 1.0.0
categories: [extensions, tooling]
compatible_agents: [claude-code, gemini-cli, codex, opencode, kimi-code]
license: MIT
---

# Writing a Control Code extension

An extension is a **folder** with an `extension.json`. It can contribute any mix of:

| Contribution | What the user gets | Needs a backend? |
|---|---|---|
| `mcp.tools` | Tools for every agent of the project, as `mcp__<server>__<tool>` | yes |
| `commands` | Actions run from the Extensions page or `ccode ext run` | yes |
| `views` | Its own screens (HTML in a sandboxed iframe), each with a button in the app's bars | usually |
| `languages` | An LSP server: errors while typing, autocomplete, hover, F12, format, the Problems panel, and `lsp_*` tools for agents | no |
| `mcp.external` | An existing MCP server (`npx -y @acme/mcp`), launched by each agent | no |

The backend is **one process per project** (or one for all, `scope: "global"`), shared by
every agent and every open view of that project: what an agent does through a tool, the
user sees live in the view. That is the point of most extensions — design the tools and
the screen around the same state.

> An extension's processes run with the user's permissions. `permissions` only limit what
> it asks *the app* for.

## The loop

```sh
ccode ext dev path/to/my-ext         # register it and enable it in the current project
ccode ext dev path/to/my-ext --all   # …in every project
ccode ext list                       # installed ones, state, and manifest errors
ccode ext logs <id>                  # its stderr, crash reasons, LSP server output
ccode ext restart <id>               # stop it; the next call starts it again
ccode ext run <id>.<command> --flag value
```

- Editing `extension.json`, the backend program or a file in its `args` restarts the process
  on the next call by itself. A view picks up changes when it's closed and opened again.
- **New tools reach tabs opened after enabling it.** To try your tools as an agent, ask the
  user to open a new tab (or open one with `ccode tab create`).
- You can call the backend without the app's UI: write a tiny script that spawns it and
  speaks the protocol below over stdin/stdout. It's the fastest way to test tools.
- Language extensions: `ccode lsp diagnostics <file>`, `ccode lsp definition <file> <line> <col>`.

## `extension.json`

Plain JSON, no comments. Unknown fields are ignored.

```json
{
  "id": "acme.tasks",
  "name": "Tasks",
  "version": "0.1.0",
  "engine": "^1.0",
  "description": "A shared task board for you and your agents",
  "backend": { "command": "node", "args": ["${extensionDir}/backend.mjs"], "scope": "workspace" },
  "permissions": ["fs:workspace:read"],
  "contributes": {
    "mcp": {
      "server": "tasks",
      "tools": [
        {
          "name": "add_task",
          "description": "Add a task to this project's board. The user sees it live.",
          "inputSchema": { "type": "object", "properties": { "title": { "type": "string" } }, "required": ["title"] }
        },
        { "name": "list_tasks", "description": "List the board's open tasks with their ids.", "readOnly": true },
        {
          "name": "delete_task", "description": "Delete a task by id.", "destructive": true,
          "inputSchema": { "type": "object", "properties": { "id": { "type": "integer" } }, "required": ["id"] }
        }
      ]
    },
    "commands": [{ "id": "clear", "title": "Tasks: delete all" }],
    "views": [
      { "id": "board", "title": "Tasks", "entry": "ui/index.html", "location": "tab", "icon": "ui/icon.svg", "zone": "left" }
    ]
  }
}
```

| Field | Rules |
|---|---|
| `id` | `publisher.name`: lowercase letters, digits, hyphens. Unique. |
| `engine` | API version needed. Today the app provides `1.0`: use `^1.0`. |
| `icon` | Optional logo for the catalog: an SVG inside the extension, shown with its own colors. Without it, the first view's icon. |
| `backend.command` | A file inside the extension (relative path) or a program on `PATH` (`node`, `python3`). Or one per platform: `{ "linux-x64": "bin/linux/x", "darwin-arm64": "…", "windows-x64": "bin/win/x.exe" }` (also `linux-arm64`, `darwin-x64`, `windows-arm64`). |
| `backend.args` | `${extensionDir}` becomes the extension's folder. The process runs with that folder as cwd. |
| `backend.scope` | `workspace` (default): one process per project. `global`: one for all (e.g. Docker). |
| `permissions` | `fs:workspace:read`, `fs:workspace:write`, `secrets`. The rest of the API needs none. |
| `mcp.server` | The name agents see. Defaults to the id's last part. Never `controlcode`. |
| `mcp.tools[]` | `name` (letters, digits, `-`, `_`, ≤64), `description` (**this is what the agent reads to decide when to call it** — say what it does, what it returns, and when to use it), `inputSchema` (JSON Schema of type `object`; omit for no parameters), `readOnly`, `destructive`, `timeoutSecs` (default 60, max 1800). |
| `commands[]` | `id`, `title`. |
| `views[]` | `id`, `title`, `entry` (HTML inside `ui/`), `location` (`tab` or `sidebar`), `icon` (SVG inside `ui/`), `zone` (`left`, `right`, `top`, `bottom`), `tint` (default `true`). |

Conventions: tool names and descriptions in English (agents read them); mark every
read-only tool `readOnly` and every one that deletes or overwrites `destructive`. Tools are
never auto-approved: the agent asks the user first.

If the backend is Node and the extension sits inside a repo whose `package.json` says
`"type": "module"` (or not), name it **`.mjs`** so it's always an ES module.

## The backend protocol: JSON-RPC 2.0, one message per line

stdin/stdout, **one JSON object per line**. stderr goes to `ccode ext logs`. **Never print
debug output to stdout** — it's the protocol channel.

Environment: `CONTROLCODE_EXT_ID`, and `CONTROLCODE_EXT_DATA` — a writable folder of its
own (`~/.controlcode/extensions/data/<id>`) for downloads, drivers, caches. The extension
folder itself may be read-only.

**The app asks the backend** (answer each `id`):

| Method | Params | Return |
|---|---|---|
| `initialize` | `apiVersion`, `extensionId`, `workspace` (`{ cwd }` or `null` if global), `platform` | any object, e.g. `{ "capabilities": {} }`. 15 s limit. |
| `initialized` | (notification) | — |
| `tool/call` | `name`, `arguments`, `caller` (`tabId`, `taskId`, `cwd`) | an MCP `CallToolResult`: `{ "content": [{ "type": "text", "text": "…" }], "isError": false }`. Anything else is wrapped as text. A JSON-RPC error reaches the agent as a tool error — make its message actionable. |
| `command/execute` | `id`, `args` | anything. 60 s. |
| `ui/call` | `view`, `method`, `params` | whatever its view asked for with `controlcode.call()`. 120 s. |
| `$/cancel` | `id` (notification) | stop working on that request. |
| `shutdown` | — | `{}`; then `exit` arrives and it has 5 s to quit. |

**The backend asks the app** (send with an `id`, wait for the reply):

| Method | Params | Returns |
|---|---|---|
| `host/workspace.info` | — | `{ cwd, name }` or `null` |
| `host/storage.get` / `.set` / `.delete` / `.keys` | `key`, `value` (any JSON ≤1 MB), `scope?` (`workspace` default, or `global`) | the value / `{}` / `{ deleted }` / keys |
| `host/fs.read` / `.list` / `.stat` | `path` relative to the project (can't escape it) | text ≤5 MB / `[{ name, dir }]` / `{ size, dir, modified }` — needs `fs:workspace:read` |
| `host/fs.write` | `path`, `content` | `{ path }` — needs `fs:workspace:write` |
| `host/secrets.get` / `.set` / `.delete` | `key`, `value` | in the OS keychain — needs `secrets` |
| `host/ui.notify` | `message`, `level` (`info`, `success`, `warning`, `error`) | a toast in the app |
| `host/ui.badge` | `view`, `count` (0 removes it), `variant?` (`accent`, `warning`), `label?` | the badge on that view's button |

**Notifications from the backend** (no `id`):
- `ui/emit { event, data, view? }` — to its open views in this project. Emit after every
  change an agent makes, so the screen updates live.
- `log { level, message }` — a line in its log.

Supervision: started on the first call; if it crashes, pending calls fail with its last
stderr and the next call relaunches it; **3 crashes in a minute** → "failed" until
`ccode ext restart` or a file change. Idle 10 min with no open views → stopped (not global).

### Minimal backend (Node, no dependencies)

```js
// backend.mjs
import readline from "node:readline";

let nextId = 1;
const waiting = new Map();
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const notify = (method, params) => send({ method, params });
const host = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    send({ id, method: `host/${method}`, params });
  });

const load = async () => (await host("storage.get", { key: "tasks" })) ?? [];
const save = async (tasks) => {
  await host("storage.set", { key: "tasks", value: tasks });
  notify("ui/emit", { event: "changed", data: tasks }); // open views update live
};
const text = (t) => ({ content: [{ type: "text", text: t }] });

async function tool(name, args) {
  const tasks = await load();
  switch (name) {
    case "add_task": {
      const id = tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1;
      await save([...tasks, { id, title: args.title }]);
      return text(`Added task ${id}.`);
    }
    case "list_tasks":
      return text(tasks.map((t) => `#${t.id} ${t.title}`).join("\n") || "No tasks.");
    case "delete_task":
      await save(tasks.filter((t) => t.id !== args.id));
      return text(`Deleted task ${args.id}.`);
  }
  throw new Error(`unknown tool ${name}`);
}

async function handle(method, params) {
  switch (method) {
    case "initialize": return { capabilities: {} };
    case "tool/call": return tool(params.name, params.arguments ?? {});
    case "ui/call":
      if (params.method === "list") return load();
      throw new Error(`unknown method ${params.method}`);
    case "command/execute": await save([]); return { cleared: true };
    case "shutdown": return {};
  }
  throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
}

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.id != null && !m.method) { // a reply to one of our host/ requests
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    m.error ? w?.reject(new Error(m.error.message)) : w?.resolve(m.result);
    return;
  }
  if (m.method === "exit") process.exit(0);
  if (m.id == null) return; // notifications: initialized, $/cancel
  try { send({ id: m.id, result: await handle(m.method, m.params ?? {}) }); }
  catch (e) { send({ id: m.id, error: { code: e.code ?? -32000, message: e.message } }); }
});
```

Any language works (Python, Rust, Go…) as long as it speaks this. For a compiled binary,
ship one per platform under `bin/` and use the per-platform `command`.

## Views: `ui/`

A view is an HTML file in `ui/` shown in a **sandboxed iframe**. Any framework works if it's
built to static files with relative paths.

- **It can't reach the app, Tauri or the network**: the CSP only loads files from its own
  folder. Anything external (HTTP APIs, databases, the filesystem) goes through its backend.
- **No `localStorage` or cookies** (no origin). Use `controlcode.state` or `host.storage`.
- `<link rel="stylesheet" href="/_/base.css">` gives app-like buttons, inputs and tables.
  Theme colors come as CSS variables that follow light/dark: `--cc-bg`, `--cc-bg-soft`,
  `--cc-fg`, `--cc-fg-muted`, `--cc-accent`, `--cc-accent-fg`, `--cc-border`, `--cc-font`,
  `--cc-font-mono`, `--cc-scheme`. Use only these for colors so both themes work.

The app injects `window.controlcode`:

```js
const ctx = await controlcode.ready;                  // { extensionId, viewId, workspace, locale }
const rows = await controlcode.call("list", {});      // → its backend (ui/call)
const off = controlcode.on("changed", render);        // ← backend's ui/emit; events that arrive
                                                      //   before you subscribe are kept for you
controlcode.state.get(); controlcode.state.set({ selected: 3 });   // survives close/reopen
await controlcode.host.storage.get("k", { scope: "global" });
await controlcode.host.ui.notify("Saved", "success");
await controlcode.host.fs.read("schema.sql");         // needs fs:workspace:read
await controlcode.host.editor.open("src/db.ts", { line: 12 });     // opens it in the app's editor
await controlcode.host.ui.openView("detail", { id: 3 });           // open another tab view of
controlcode.on("view.open", (data) => show(data.id));              //   this extension and pass data
await controlcode.host.ui.badge(3);                   // this view's button badge (0 removes)
```

Views can't write files or read secrets: their backend does that.

**Make it look native.** The Linux app renders views with WebKitGTK, where native
`<select>`, checkboxes, radio buttons, `type=number` spinners, `<dialog>` and scrollbars
are drawn as GTK widgets and look foreign. Build custom ones (`appearance: none`, a button +
menu for dropdowns, a switch for booleans, `inputmode="numeric"` text inputs,
`::-webkit-scrollbar` styles). The app's own fonts aren't visible inside the iframe: if you
need a specific monospace font, ship it in `ui/` with `@font-face`. Respect `ctx.locale` for
the UI text. Keep sidebars usable at ~280px wide; put forms and big tables in a `tab` view.

### The view's button

Every view gets a button in the app's bars, described by its manifest:
- `icon`: an SVG in `ui/`. With `tint` (default) it's used as a silhouette and takes the bar's
  color like the app's icons — draw it on a 24 grid, 1.5–1.8 stroke, `stroke="currentColor"`,
  no background. `"tint": false` shows its own colors (for a logo).
- `title`: the tooltip.
- `zone`: where it appears by default. A `sidebar` view always has a button (left if no
  zone). A `tab` view **with** `zone` arrives pinned; **without** it, the user can pin it
  from the Extensions page or by right-clicking a bar.
- The badge: `host/ui.badge` from the backend (e.g. running containers); cleared when the
  backend stops.

## Languages: an LSP server, no backend

```json
"contributes": {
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
}
```

| Field | Rules |
|---|---|
| `documents[]` | `languageId` as the server expects it (`typescriptreact`, `rust`) and `extensions` with their dot. The longest match wins across extensions (`.d.ts` before `.ts`). |
| `server` | Like `backend`: `command` (string or per-platform) + `args` with `${extensionDir}`. Speaks LSP over stdio, cwd = the project root, `CONTROLCODE_EXT_DATA` in env. |
| `rootMarkers`, `root` | Files that mark a project root. `nearest` (default): one server per closest marked folder. `outermost`: the farthest one (a Cargo workspace, a Maven multi-module). Never above the workspace; no marker → the workspace. |
| `initializationOptions` | Sent as is in `initialize`. Some servers (jdtls, rust-analyzer) read settings from here too — duplicate them. |
| `settings` | What the app answers to `workspace/configuration` (dotted sections) and sends in `didChangeConfiguration` at start. |

What the app does: one server per (extension, language, root), started on the first file
it serves (or when an agent asks), stopped after 10 min with no open files; relaunched with
its open files if it crashes (3 crashes/min → failed); forwards `didChangeWatchedFiles` for
what the server registers, so it notices files agents change on disk. It does **not** apply
`workspace/applyEdit`, and there's no rename or code actions yet.

The practical `server` is a **small launcher** (Node, no deps): find the real server on
`PATH` and check it actually runs; otherwise download it once into `CONTROLCODE_EXT_DATA`
(use a lock file and download-then-rename, so two projects starting at once don't clash);
then `spawn(cmd, args, { stdio: "inherit" })` and forward `SIGTERM`/`SIGINT`. Everything the
launcher prints goes to **stderr** — the user sees it in the Problems panel while it starts
("downloading rust-analyzer…"); stdout is the LSP channel.

## Publishing

Users install from **repositories**: a public GitHub repo (or a folder) with a
`registry.json` at its root listing which folders are extensions; everything else comes
from each `extension.json`.

```json
{ "name": "Acme", "extensions": [{ "path": "tasks" }, { "path": "db" }] }
```

- Users add it in **Extensions → Explore → Repositories**, or `ccode ext registries --add owner/repo`;
  then `ccode ext search`, `ccode ext install <id>`, `ccode ext update`.
- To ship a new version, bump `version` in `extension.json`: the app offers the update when
  the repo's version is higher than the installed one.
- Installs are copied file by file (no build step), so commit the built UI and keep the
  backend dependency-free or download its dependencies at runtime into `CONTROLCODE_EXT_DATA`.
- The official ones live in `luis3132/controlcode-extensions`; that repo's
  `scripts/validate.mjs` is a good pre-publish check to copy.

## Checklist before handing it over

1. `ccode ext list` shows it without manifest errors.
2. Every tool works when called through the protocol, including bad arguments (clear error).
3. An agent in a **new tab** sees and uses the tools; the view updates live when it does.
4. The view looks right in dark and light, at the sizes it will really have.
5. `ccode ext logs <id>` is quiet in normal use; nothing but JSON-RPC on stdout.
6. A `README.md` saying what it does, what it needs installed, and what each tool does.
