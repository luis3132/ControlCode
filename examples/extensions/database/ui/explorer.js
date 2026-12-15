// El panel lateral: las conexiones, sus schemas y tablas, y las bases que corren en Docker.
// Tocar una tabla la abre en la tab de consultas (`host.ui.openView`); el formulario de una
// conexión también va en esa tab, que tiene lugar.
import { $, call, ENGINE_LABEL, engineBadge, emptyState, fill, h, icon, ICON, setLocale, t, toast } from "./common.js";

/** Lo abierto en el árbol, que sobrevive a cerrar y reabrir el panel. */
let ui = { open: {}, docker: true };
let connections = [];
let docker = [];
/** Por conexión: { schemas } o { error }; por "conn|schema": la lista de tablas. */
const loaded = new Map();
let query = "";

function save() {
  controlcode.state.set(ui);
}

// ------------------------------------------------------------------ árbol

const matches = (name) => !query || name.toLowerCase().includes(query);

/** El nombre con lo buscado resaltado. */
function nameEl(text) {
  const el = h("span", { class: "name" });
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  if (at < 0) el.textContent = text;
  else el.append(text.slice(0, at), h("mark", {}, text.slice(at, at + query.length)), text.slice(at + query.length));
  return el;
}

function render() {
  const nodes = connections.map(connectionNode).filter(Boolean);
  $("tree").replaceChildren(...nodes);
  const empty = $("empty");
  if (!connections.length) {
    empty.hidden = false;
    empty.replaceChildren(
      emptyState({
        glyph: "db",
        title: t.noConnections,
        hint: docker.some((d) => d.port) ? t.noConnectionsHint : t.newConnectionHint,
        actions: [h("button", { class: "primary", onclick: () => openForm() }, h("span", { class: "icon", html: ICON.plus }), t.add)],
      }),
    );
  } else if (!nodes.length) {
    empty.hidden = false;
    empty.replaceChildren(h("div", { class: "note", style: "--depth:0;padding-left:12px" }, fill(t.noMatch, { q: query })));
  } else empty.hidden = true;
}

function row(attrs, ...children) {
  const el = h("div", { class: "row", tabindex: "0", role: "treeitem", ...attrs }, ...children);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      el.click();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const all = [...document.querySelectorAll(".row")];
      all[all.indexOf(el) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
    }
  });
  return el;
}

const action = (name, title, run, cls = "") =>
  h("button", { class: `icon-btn sm ${cls}`, title, html: ICON[name], onclick: (e) => (e.stopPropagation(), run()) });

function connectionNode(c) {
  const key = c.id;
  const state = c.status?.state ?? "unknown";
  const filtering = Boolean(query);
  // Cerrada no se arma (armar sus tablas las pediría).
  const children = filtering || ui.open[key] ? schemaNodes(c) : [];
  // Buscando: se ve si su nombre coincide o tiene tablas que coinciden.
  if (filtering && !matches(c.name) && !children.length) return null;
  const open = filtering ? children.length > 0 : Boolean(ui.open[key]);
  const head = row(
    {
      class: `row conn ${open ? "open" : ""}`,
      "data-conn": c.id,
      "aria-expanded": String(open),
      title: `${ENGINE_LABEL[c.engine]} · ${c.describe}`,
      onclick: () => toggle(key, () => expand(c)),
    },
    h("span", { class: "twisty", html: ICON.chevron }),
    engineBadge(c.engine, { state: state === "ok" || state === "error" ? state : null }),
    nameEl(c.name),
    h("span", { class: "where" }, c.engine === "sqlite" ? c.file?.split(/[\\/]/).pop() : c.database || c.host),
    h(
      "span",
      { class: "actions" },
      action("query", t.newQuery, () => openTab({ conn: c.id, mode: "sql" })),
      action("edit", t.edit, () => openForm(c.id)),
      state === "ok" ? action("unplug", t.disconnect, () => disconnect(c)) : null,
    ),
  );
  const wrap = h("div", { role: "group" }, head);
  if (state === "error" && c.status.error && !filtering) {
    wrap.append(h("div", { class: "conn-error" }, c.status.error, h("br"), h("button", { onclick: () => reconnect(c) }, t.retry)));
  }
  if (open) wrap.append(h("div", {}, ...(children.length || filtering ? children : [h("div", { class: "note", style: "--depth:1" }, t.noTables)])));
  return wrap;
}

function schemaNodes(c) {
  const info = loaded.get(c.id);
  if (!info) return query ? [] : [h("div", { class: "skeleton", style: "--depth:1" }), h("div", { class: "skeleton short", style: "--depth:1" })];
  if (info.error) return [];
  // Con un solo schema (SQLite, o una base de MySQL), las tablas van directo.
  if (info.schemas.length === 1) return tableNodes(c, info.schemas[0], 1);
  return info.schemas.flatMap((schema) => {
    const key = `${c.id}|${schema}`;
    const list = loaded.get(key);
    const tables = query ? tableNodes(c, schema, 2) : [];
    if (query && !tables.length && !matches(schema)) return [];
    const open = query ? tables.length > 0 : Boolean(ui.open[key]);
    const head = row(
      { class: `row ${open ? "open" : ""}`, style: "--depth:1", "aria-expanded": String(open), onclick: () => toggle(key, () => loadTables(c, schema)) },
      h("span", { class: "twisty", html: ICON.chevron }),
      icon("schema", "icon kind"),
      nameEl(schema),
      Array.isArray(list) ? h("span", { class: "count" }, list.length) : null,
    );
    return [h("div", { role: "group" }, head, open ? h("div", {}, ...(query ? tables : tableNodes(c, schema, 2))) : null)];
  });
}

function tableNodes(c, schema, depth) {
  const key = `${c.id}|${schema}`;
  const list = loaded.get(key);
  if (list === undefined) {
    void loadTables(c, schema);
    return query ? [] : [h("div", { class: "skeleton", style: `--depth:${depth}` })];
  }
  if (list.error) return query ? [] : [h("div", { class: "note", style: `--depth:${depth}` }, list.error)];
  if (!list.length) return query ? [] : [h("div", { class: "note", style: `--depth:${depth}` }, t.noTables)];
  // Primero las tablas, después las vistas.
  const sorted = [...list].sort((a, b) => (a.type === "table") === (b.type === "table") ? 0 : a.type === "table" ? -1 : 1);
  return sorted
    .filter((tb) => matches(tb.name))
    .map((tb) =>
      row(
        {
          class: "row leaf",
          style: `--depth:${depth}`,
          "data-table": `${c.id}|${schema}|${tb.name}`,
          title: `${schema}.${tb.name}${tb.rows != null ? ` · ~${tb.rows} ${t.rows}` : ""}`,
          onclick: () => openTab({ conn: c.id, schema, table: tb.name, mode: "table" }),
        },
        h("span", { class: "twisty" }),
        icon(tb.type === "table" ? "table" : "view", `icon kind ${tb.type === "table" ? "" : "view"}`),
        nameEl(tb.name),
        tb.rows != null && tb.rows > 0 ? h("span", { class: "count" }, compact(tb.rows)) : null,
      ),
    );
}

const compact = (n) => new Intl.NumberFormat(document.documentElement.lang, { notation: "compact", maximumFractionDigits: 1 }).format(n);

function toggle(key, onOpen) {
  if (query) return;
  ui.open[key] = !ui.open[key];
  if (!ui.open[key]) delete ui.open[key];
  save();
  render();
  if (ui.open[key]) void onOpen();
}

async function expand(c) {
  if (loaded.has(c.id) && !loaded.get(c.id).error) return;
  try {
    const { schemas } = await call("connect", { conn: c.id });
    loaded.set(c.id, { schemas });
  } catch (e) {
    loaded.set(c.id, { error: e.message });
  }
  render();
}

/** Lo que se está pidiendo: no se pide dos veces. */
const inFlight = new Set();

async function loadTables(c, schema) {
  const key = `${c.id}|${schema}`;
  const have = loaded.get(key);
  if ((have && !have.error) || inFlight.has(key)) return;
  inFlight.add(key);
  try {
    loaded.set(key, await call("tables", { conn: c.id, schema }));
  } catch (e) {
    loaded.set(key, { error: e.message });
  } finally {
    inFlight.delete(key);
  }
  render();
}

function forget(id) {
  for (const key of [...loaded.keys()]) if (key === id || key.startsWith(`${id}|`)) loaded.delete(key);
}

async function reconnect(c) {
  forget(c.id);
  ui.open[c.id] = true;
  save();
  render();
  await expand(c);
}

async function disconnect(c) {
  try {
    await call("disconnect", { conn: c.id });
  } catch (e) {
    toast(e.message, { kind: "error" });
  }
  forget(c.id);
  delete ui.open[c.id];
  save();
  render();
}

/** Abre (o trae al frente) la tab de consultas y le dice qué mostrar. */
async function openTab(target) {
  try {
    await controlcode.host.ui.openView("query", target);
  } catch (e) {
    toast(e.message, { kind: "error" });
  }
}

/** El formulario de una conexión, en la tab: nueva (con `preset`, de Docker) o la de `conn`. */
const openForm = (conn = null, preset = null) => openTab({ mode: "connection", conn, preset });

// ------------------------------------------------------------------ carga

async function loadConnections() {
  connections = await call("connections");
  render();
  // Lo que estaba abierto la última vez se vuelve a abrir.
  for (const c of connections) if (ui.open[c.id]) void expand(c);
}

async function loadDocker() {
  try {
    docker = (await call("docker")).filter((d) => !d.added);
  } catch {
    docker = [];
  }
  renderDocker();
  if (!connections.length) render();
}

function renderDocker() {
  $("docker-section").hidden = docker.length === 0;
  $("docker-count").textContent = docker.length || "";
  $("docker-toggle").setAttribute("aria-expanded", String(ui.docker !== false));
  $("docker").hidden = ui.docker === false;
  $("docker").replaceChildren(
    ...docker.map((d) => {
      const preset = { name: d.container, engine: d.engine, host: d.host, port: d.port, user: d.user, database: d.database, password: d.password ?? "" };
      return row(
        {
          class: `row suggestion ${d.port ? "can" : ""}`,
          tabindex: d.port ? "0" : "-1",
          title: d.port ? `${d.image}${d.project ? ` · ${d.project}` : ""}` : `${d.image} · ${t.notPublished}`,
          onclick: d.port ? () => openForm(null, preset) : null,
        },
        engineBadge(d.engine, { state: "ok" }),
        h(
          "span",
          { class: "text" },
          h("span", { class: "name" }, d.container),
          h("span", { class: "sub" }, `${ENGINE_LABEL[d.engine]} · ${d.port ? `127.0.0.1:${d.port}` : t.notPublished}`),
        ),
        d.port ? h("span", { class: "actions" }, h("button", { onclick: (e) => (e.stopPropagation(), openForm(null, preset)) }, h("span", { class: "icon", html: ICON.plus }), t.addThis)) : null,
      );
    }),
  );
}

// ------------------------------------------------------------------ arranque

async function main() {
  const ctx = await controlcode.ready;
  setLocale(ctx.locale);
  ui = { open: {}, docker: true, ...(controlcode.state.get() ?? {}) };
  for (const el of document.querySelectorAll("[data-icon]")) {
    el.innerHTML = ICON[el.dataset.icon];
    if (!el.classList.contains("twisty") && el.tagName !== "BUTTON") el.classList.add("icon");
  }

  $("add").addEventListener("click", () => openForm());
  $("refresh").addEventListener("click", async () => {
    loaded.clear();
    await loadConnections();
    void loadDocker();
  });
  $("docker-toggle").addEventListener("click", () => {
    ui.docker = ui.docker === false;
    save();
    renderDocker();
  });
  $("filter").addEventListener("input", (e) => {
    query = e.target.value.trim().toLowerCase();
    // Para buscar en todas, se piden las tablas de las conexiones que ya andan.
    if (query) for (const c of connections) if (c.status?.state === "ok" || loaded.has(c.id)) void expand(c);
    render();
  });
  $("filter").addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.target.value = "";
      query = "";
      render();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      document.querySelector(".row.leaf")?.focus();
    }
  });

  controlcode.on("connections", () => {
    loaded.clear();
    void loadConnections().then(loadDocker);
  });
  controlcode.on("status", ({ id, state, error }) => {
    const c = connections.find((x) => x.id === id);
    if (!c) return;
    c.status = { state, error };
    render();
  });
  controlcode.on("changed", ({ conn }) => {
    // Un CREATE o un DROP cambia la lista de tablas: se vuelve a pedir lo que está abierto.
    if (!connections.some((x) => x.id === conn)) return;
    for (const key of [...loaded.keys()]) if (key.startsWith(`${conn}|`)) loaded.delete(key);
    render();
  });
  controlcode.on("activity", ({ conn }) => {
    const el = document.querySelector(`[data-conn="${conn}"]`);
    el?.classList.add("flash");
    setTimeout(() => el?.classList.remove("flash"), 1700);
  });
  controlcode.on("install", ({ state, error }) => {
    const box = $("install");
    box.hidden = state === "done";
    box.classList.toggle("failed", state === "failed");
    box.firstElementChild.hidden = state === "failed";
    $("install-text").textContent = state === "failed" ? `${t.installFailed}: ${error}` : t.installing;
  });

  await loadConnections();
  await loadDocker();
}

void main();
