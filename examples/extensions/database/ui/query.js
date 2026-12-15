// La tab de la base de datos: un editor de SQL con su historial, el explorador de una tabla
// (orden, filtro, paginado y edición de filas) y el formulario de una conexión. Lo que abre
// el panel lateral llega como "view.open" (de `host.ui.openView`); lo que consulta un agente
// se puede ver acá ("agent-result").
import {
  $, call, callout, closeMenu, confirmButton, copy, emptyState, ENGINE_LABEL, engineBadge, fill, h, icon, ICON,
  isNumericType, openMenu, plural, setLocale, switchEl, t, toast,
} from "./common.js";

const PAGE = 100;
const DEFAULT_PORT = { postgres: 5432, mysql: 3306 };

let st = { conn: null, mode: "sql", sql: "", readOnly: false, history: [], table: null, editorH: 200 };
let connections = [];
let docker = [];
/** Lo que muestra la grilla ahora. */
let current = null;
let selected = null;
let editingCell = false;
/** Desde qué modo se abrió el formulario, para volver ahí. */
let before = "sql";
/** Ancho elegido a mano por columna, mientras dure la vista. */
const widths = new Map();

const save = () => {
  const { mode, ...rest } = st;
  // El formulario no se recuerda: al volver, se vuelve a lo de antes.
  controlcode.state.set({ ...rest, mode: mode === "connection" ? before : mode });
};
const conn = () => connections.find((c) => c.id === st.conn);
const fmt = (n) => new Intl.NumberFormat(document.documentElement.lang).format(n);
const stateOf = (c) => (c?.status?.state === "ok" || c?.status?.state === "error" ? c.status.state : null);

// ------------------------------------------------------------------ conexiones

async function loadConnections() {
  connections = await call("connections");
  if (!conn()) st.conn = connections[0]?.id ?? null;
  renderPicker();
}

function renderPicker() {
  const c = conn();
  renderTableName();
  const btn = $("picker");
  btn.classList.toggle("none", !c);
  btn.replaceChildren(
    ...(c
      ? [engineBadge(c.engine, { state: stateOf(c) }), h("span", { class: "name" }, c.name), h("span", { class: "where" }, c.engine === "sqlite" ? "" : c.database || c.host)]
      : [h("span", { class: "icon", html: ICON.db }), h("span", { class: "name" }, connections.length ? t.pickConnection : t.add)]),
    h("span", { class: "icon caret", html: ICON.caret }),
  );
}

function pickConnection() {
  if (!connections.length) return void openForm();
  openMenu(
    $("picker"),
    [
      { heading: t.connections },
      ...connections.map((c) => ({
        lead: engineBadge(c.engine, { state: stateOf(c) }),
        label: c.name,
        sub: c.describe,
        checked: c.id === st.conn,
        run: () => switchTo(c.id),
      })),
      "sep",
      ...(conn() ? [{ lead: h("span", { class: "icon", html: ICON.edit }), label: t.edit, run: () => void openForm(st.conn) }] : []),
      { lead: h("span", { class: "icon", html: ICON.plus }), label: t.add, run: () => void openForm() },
    ],
    { minWidth: 280 },
  );
}

function switchTo(id) {
  if (id === st.conn) return;
  st.conn = id;
  st.table = null;
  current = null;
  selected = null;
  renderPicker();
  setMode("sql");
  render();
}

// ------------------------------------------------------------------ modos

function renderTableName() {
  $("table-name").textContent = st.table ? `${st.table.schema && conn()?.engine === "postgres" ? st.table.schema + "." : ""}${st.table.table}` : "";
}

function setMode(mode) {
  if (mode === "connection") {
    if (st.mode !== "connection") before = st.mode;
    st.mode = "connection";
  } else st.mode = mode === "table" && st.table ? "table" : "sql";
  save();
  document.body.className = `mode-${st.mode}`;
  for (const b of $("modes").children) b.classList.toggle("on", b.dataset.mode === st.mode);
  $("modes").hidden = st.mode === "connection";
  $("table-mode").hidden = !st.table;
  renderTableName();
  renderStatus();
}

async function openTable(target) {
  if (target.conn) st.conn = target.conn;
  renderPicker();
  st.table = { schema: target.schema, table: target.table, where: "", orderBy: null, desc: false, offset: 0 };
  $("where").value = "";
  $("clear-filter").hidden = true;
  current = null;
  setMode("table");
  await browse();
}

// ------------------------------------------------------------------ editor de SQL

const KEYWORDS = new Set(
  `select from where and or not in is null as on join left right inner outer full cross natural using group by order having limit offset
  insert into values update set delete create alter drop table view index unique primary key foreign references default constraint
  if exists distinct union all except intersect case when then else end with recursive returning asc desc nulls first last between
  like ilike similar any some cast true false begin commit rollback transaction explain analyze show describe pragma database schema
  grant revoke truncate column add rename to replace temporary temp materialized function procedure trigger returns language
  lateral window over partition rows range unbounded preceding following current row fetch next only for share nowait skip locked
  serial bigserial integer int bigint smallint numeric decimal real double precision float boolean bool text varchar char date
  time timestamp timestamptz interval json jsonb uuid bytea auto_increment engine charset collate check cascade restrict`.split(/\s+/),
);
const TOKEN = /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^']|'')*'?)|("(?:[^"]|"")*"?|`[^`]*`?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w$]*)(?=\s*\()|([A-Za-z_][\w$]*)|([<>=!*+\-/%|:;,.()]+)/g;
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

function highlight(sql) {
  let out = "";
  let last = 0;
  for (const m of sql.matchAll(TOKEN)) {
    out += esc(sql.slice(last, m.index));
    last = m.index + m[0].length;
    const [text, com, str, id, num, fn, word, op] = m;
    const cls = com ? "com" : str ? "str" : id ? "id" : num ? "num" : fn ? (KEYWORDS.has(fn.toLowerCase()) ? "kw" : "fn") : word ? (KEYWORDS.has(word.toLowerCase()) ? "kw" : "") : op ? "op" : "";
    out += cls ? `<span class="tk-${cls}">${esc(text)}</span>` : esc(text);
  }
  // Con un salto al final, la última línea vacía también ocupa lugar (igual que en el textarea).
  return out + esc(sql.slice(last)) + "\n";
}

function paintEditor() {
  const area = $("sql");
  $("hl").innerHTML = highlight(area.value);
  const lines = area.value.split("\n").length;
  $("gutter").textContent = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
  syncScroll();
}

function syncScroll() {
  const area = $("sql");
  $("hl").scrollTop = area.scrollTop;
  $("hl").scrollLeft = area.scrollLeft;
  $("gutter").scrollTop = area.scrollTop;
}

function setSql(text) {
  $("sql").value = text;
  st.sql = text;
  save();
  paintEditor();
}

async function run() {
  if (!st.conn) return toast(t.pickConnection, { kind: "error" });
  const area = $("sql");
  const selection = area.value.slice(area.selectionStart, area.selectionEnd);
  const sql = (selection.trim() ? selection : area.value).trim();
  if (!sql) return area.focus();
  remember(sql);
  busy(true);
  try {
    const r = await call("run", { conn: st.conn, sql, readOnly: st.readOnly });
    busy(false);
    show({ ...r, kind: "sql" });
  } catch (e) {
    busy(false);
    fail(e.message);
  }
}

function remember(sql) {
  st.history = [{ sql, conn: st.conn, at: Date.now() }, ...st.history.filter((x) => x.sql !== sql)].slice(0, 50);
  st.sql = $("sql").value;
  save();
}

function showHistory() {
  const items = st.history.filter((x) => x.conn === st.conn);
  openMenu(
    $("history-btn"),
    items.length
      ? items.slice(0, 30).map((x) => ({
          title: x.sql,
          lead: h("span", { class: "when" }, new Date(x.at).toLocaleTimeString(document.documentElement.lang, { hour: "2-digit", minute: "2-digit" })),
          label: h("span", { class: "sql" }, x.sql.replace(/\s+/g, " ")),
          run: () => {
            setSql(x.sql);
            $("sql").focus();
          },
        }))
      : [{ node: h("div", { class: "muted small", style: "padding:10px 12px" }, t.noHistory) }],
    { align: "right", cls: "history" },
  );
}

// ------------------------------------------------------------------ tabla

async function browse() {
  if (!st.table) return;
  busy(true);
  try {
    const r = await call("browse", { conn: st.conn, schema: st.table.schema, table: st.table.table, where: st.table.where, orderBy: st.table.orderBy, desc: st.table.desc, offset: st.table.offset, limit: PAGE });
    st.table.orderBy = r.orderBy;
    save();
    busy(false);
    show({ ...r, kind: "table" }, true);
  } catch (e) {
    busy(false);
    fail(e.message);
  }
}

function applyFilter() {
  if (!st.table) return;
  st.table.where = $("where").value.trim();
  st.table.offset = 0;
  $("clear-filter").hidden = !st.table.where;
  void browse();
}

function pkOf(row) {
  const pk = {};
  for (const k of current.info.primaryKey) pk[k] = row[current.columns.findIndex((c) => c.name === k)];
  return pk;
}

async function edit(kind, payload, done) {
  try {
    await call(kind, { conn: st.conn, schema: st.table.schema, table: st.table.table, ...payload });
    toast(done, { kind: "success", ms: 2000 });
    await browse();
  } catch (e) {
    toast(e.message, { kind: "error", ms: 7000 });
  }
}

const editable = () => current?.kind === "table" && !current.error && current.info?.primaryKey.length > 0;

function startEdit(td, rowIndex, colIndex) {
  if (editingCell || !editable()) return;
  editingCell = true;
  const row = current.rows[rowIndex];
  const col = current.columns[colIndex];
  const was = row[colIndex] == null ? "" : String(row[colIndex]);
  const input = h("input", { value: was, spellcheck: "false" });
  const finish = async (commit) => {
    if (!editingCell) return;
    editingCell = false;
    if (commit && input.value !== was) await edit("update", { pk: pkOf(row), set: { [col.name]: input.value } }, t.saved);
    else render();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") void finish(true);
    if (e.key === "Escape") void finish(false);
  });
  input.addEventListener("blur", () => void finish(false));
  td.style.width = `${td.offsetWidth}px`;
  td.className = "editing";
  td.replaceChildren(input);
  input.focus();
  input.select();
}

function addRow() {
  if (!current || current.kind !== "table" || current.error) return;
  const tbody = $("results").querySelector("tbody");
  if (!tbody || tbody.querySelector("tr.new")) return;
  const inputs = current.columns.map((c) => {
    const info = current.info.columns.find((x) => x.name === c.name);
    return h("input", { placeholder: info?.default != null ? String(info.default) : info?.nullable ? "NULL" : "", "data-col": c.name, spellcheck: "false" });
  });
  const insert = () => {
    const values = {};
    for (const input of inputs) if (input.value !== "") values[input.dataset.col] = input.value;
    void edit("insert", { values }, t.inserted);
  };
  const tr = h(
    "tr",
    { class: "new" },
    h(
      "td",
      { class: "rownum" },
      h(
        "span",
        { class: "row-actions" },
        h("button", { class: "icon-btn sm ok", title: t.save, html: ICON.check, onclick: insert }),
        h("button", { class: "icon-btn sm", title: t.cancel, html: ICON.close, onclick: () => tr.remove() }),
      ),
    ),
    ...inputs.map((input, i) => h("td", { class: `c${i} editing` }, input)),
    h("td", { class: "fill" }),
  );
  for (const input of inputs) {
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") insert();
      if (e.key === "Escape") tr.remove();
    });
  }
  tbody.prepend(tr);
  $("results").scrollTop = 0;
  inputs[0]?.focus();
}

// ------------------------------------------------------------------ grilla

function show(result, keepScroll = false) {
  const scroll = keepScroll && current?.kind === "table" && result.offset === current.offset ? $("results").scrollTop : 0;
  current = result;
  selected = null;
  render();
  $("results").scrollTop = scroll;
}

function fail(message) {
  // Lo de antes no es el resultado de esto: se saca, para no leerlo como si lo fuera.
  current = { error: message, kind: st.mode };
  selected = null;
  render();
}

let busyOn = false;
function busy(on) {
  busyOn = on;
  $("run").disabled = on;
  document.body.style.cursor = on ? "progress" : "";
  if (on) $("stats").replaceChildren(h("span", { class: "spinner" }));
  else renderStatus();
}

const cellClass = (value, numeric) =>
  value == null ? "null" : typeof value === "boolean" ? `bool-${value}` : numeric ? "num" : typeof value === "string" && /^[[{]/.test(value) ? "json" : "";

function widthStyle() {
  let style = document.getElementById("widths");
  if (!style) document.head.append((style = h("style", { id: "widths" })));
  if (!current?.columns) return void (style.textContent = "");
  style.textContent = current.columns
    .map((c, i) => (widths.has(c.name) ? `.grid .c${i}{width:${widths.get(c.name)}px;min-width:${widths.get(c.name)}px;max-width:${widths.get(c.name)}px}` : ""))
    .join("");
}

function startResize(e, i, th) {
  e.preventDefault();
  e.stopPropagation();
  const handle = e.currentTarget;
  handle.classList.add("dragging");
  const name = current.columns[i].name;
  const x0 = e.clientX;
  const w0 = th.offsetWidth;
  const move = (ev) => {
    widths.set(name, Math.max(60, Math.min(900, w0 + ev.clientX - x0)));
    widthStyle();
  };
  const up = () => {
    handle.classList.remove("dragging");
    removeEventListener("mousemove", move);
    removeEventListener("mouseup", up);
  };
  addEventListener("mousemove", move);
  addEventListener("mouseup", up);
}

function render() {
  const box = $("results");
  renderStatus();
  renderInspector();
  widthStyle();
  $("add-row").disabled = !editable();
  $("ro-badge").hidden = !(current?.kind === "table" && !current.error && !editable());
  if (!st.conn) {
    box.replaceChildren(
      emptyState({
        glyph: "db",
        title: connections.length ? t.pickConnection : t.noConnections,
        hint: connections.length ? t.pickConnectionHint : t.newConnectionHint,
        actions: [h("button", { class: "primary", onclick: () => void openForm() }, h("span", { class: "icon", html: ICON.plus }), t.add)],
      }),
    );
    return;
  }
  if (!current) {
    box.replaceChildren(
      st.mode === "table"
        ? h("div")
        : emptyState({ glyph: "query", title: t.noResultsYet, hint: h("span", {}, h("kbd", {}, "Ctrl"), " + ", h("kbd", {}, "Enter"), ` ${t.runHintShort}`) }),
    );
    return;
  }
  if (current.error) {
    box.replaceChildren(callout("error", h("div", { class: "error-title" }, t.queryFailed), h("div", { class: "error-text" }, current.error)));
    return;
  }
  if (!current.columns.length) {
    box.replaceChildren(
      emptyState({
        glyph: "check",
        title: current.command && current.command !== "SCRIPT" ? `${current.command} · ${t.statementOk}` : t.statementOk,
        hint: current.affected != null ? `${fmt(current.affected)} ${t.affected}` : null,
      }),
    );
    return;
  }
  const table = current.kind === "table";
  const canEdit = editable();
  const pk = new Set(table ? current.info.primaryKey : []);
  const numeric = current.columns.map((c, i) => isNumericType(c.type) || current.rows.some((r) => typeof r[i] === "number"));
  const head = h(
    "tr",
    {},
    h("th", { class: "rownum" }, ""),
    ...current.columns.map((c, i) => {
      const sorted = table && st.table.orderBy === c.name;
      const th = h(
        "th",
        {
          class: `c${i} ${table ? "sortable" : ""} ${numeric[i] ? "num" : ""}`,
          title: `${c.name} · ${c.type}`,
          onclick: table
            ? () => {
                st.table.desc = sorted ? !st.table.desc : false;
                st.table.orderBy = c.name;
                st.table.offset = 0;
                void browse();
              }
            : null,
        },
        h(
          "span",
          { class: "h" },
          pk.has(c.name) ? h("span", { class: "icon pk", html: ICON.key, title: "PRIMARY KEY" }) : null,
          h("span", {}, c.name),
          h("span", { class: "type" }, c.type),
          sorted ? h("span", { class: "icon sort", html: st.table.desc ? ICON.sortDown : ICON.sortUp }) : null,
        ),
      );
      th.append(h("span", { class: "resizer", onmousedown: (e) => startResize(e, i, th), onclick: (e) => e.stopPropagation() }));
      return th;
    }),
    h("th", { class: "fill" }),
  );
  const offset = table ? current.offset : 0;
  const body = current.rows.map((row, r) =>
    h(
      "tr",
      {},
      h(
        "td",
        { class: "rownum" },
        canEdit ? confirmButton(ICON.trash, t.delete, () => void edit("delete", { pk: pkOf(row) }, t.deleted), "icon-btn sm danger del") : null,
        h("span", { class: "n" }, offset + r + 1),
      ),
      ...row.map((value, c) =>
        h(
          "td",
          {
            class: `c${c} ${cellClass(value, numeric[c])}`,
            "data-r": r,
            "data-c": c,
            onclick: (e) => select(e.currentTarget, r, c),
            ondblclick: canEdit ? (e) => startEdit(e.currentTarget, r, c) : null,
          },
          value == null ? "NULL" : String(value),
        ),
      ),
      h("td", { class: "fill" }),
    ),
  );
  const parts = [];
  if (current.byAgent) parts.push(callout("agent", h("span", { class: "mono" }, `${t.agent}: ${current.byAgent.replace(/\s+/g, " ")}`)));
  if (current.truncated && current.kind === "sql") parts.push(callout("info", `${fill(t.truncated, { n: fmt(current.rows.length) })} ${t.resultTruncatedHint}`));
  parts.push(h("table", { class: "grid" }, h("thead", {}, head), h("tbody", {}, body)));
  if (!current.rows.length) parts.push(emptyState({ glyph: table ? "table" : "query", title: t.noRows, hint: table && st.table.where ? `WHERE ${st.table.where}` : null }));
  box.replaceChildren(...parts);
}

function renderStatus() {
  const stats = $("stats");
  if (!stats || busyOn) return;
  const bits = [];
  if (current && !current.error) {
    if (current.columns?.length) bits.push(plural(current.rows.length, t.row, t.rows));
    else if (current.affected != null) bits.push(`${fmt(current.affected)} ${t.affected}`);
    if (current.ms != null) bits.push(`${fmt(current.ms)} ${t.ms}`);
  }
  stats.replaceChildren(...bits.flatMap((b, i) => (i ? [h("span", { class: "sep" }, "·"), h("span", {}, b)] : [h("span", {}, b)])));
  const hint = current?.columns?.length && !selected && editable() ? t.browseHint : "";
  $("hint").textContent = st.mode === "sql" && st.readOnly ? t.readOnlyHint : hint;
  if (current?.kind === "table" && !current.error) {
    const from = current.rows.length ? current.offset + 1 : 0;
    const to = current.offset + current.rows.length;
    $("page").textContent = `${fmt(from)}–${fmt(to)}${current.total != null ? ` ${t.of} ${fmt(current.total)}` : ""}`;
    $("prev").disabled = current.offset === 0;
    $("next").disabled = current.total != null ? to >= current.total : current.rows.length < PAGE;
  } else {
    $("page").textContent = "";
    $("prev").disabled = $("next").disabled = true;
  }
}

function select(td, r, c) {
  if (editingCell) return;
  $("results").querySelector("td.selected")?.classList.remove("selected");
  if (!td) {
    selected = null;
  } else {
    td.classList.add("selected");
    selected = { r, c };
  }
  renderInspector();
  renderStatus();
}

/** Mueve la celda elegida con las flechas. */
function moveSelection(dr, dc) {
  if (!selected || !current?.rows) return;
  const r = Math.max(0, Math.min(current.rows.length - 1, selected.r + dr));
  const c = Math.max(0, Math.min(current.columns.length - 1, selected.c + dc));
  const td = $("results").querySelector(`td[data-r="${r}"][data-c="${c}"]`);
  if (!td) return;
  select(td, r, c);
  td.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function pretty(value) {
  if (typeof value === "string" && /^[[{]/.test(value)) {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {}
  }
  return String(value);
}

function renderInspector() {
  const value = selected && current?.rows ? current.rows[selected.r]?.[selected.c] : undefined;
  const has = value !== undefined;
  $("inspector").hidden = !has;
  if (!has) return;
  const col = current.columns[selected.c];
  $("cell-col").textContent = col.name;
  $("cell-type").textContent = col.type ?? "";
  const pre = $("cell-value");
  pre.textContent = value == null ? "NULL" : pretty(value);
  pre.classList.toggle("null", value == null);
  $("set-null").hidden = !(editable() && value != null);
}

// ------------------------------------------------------------------ formulario de conexión

let editing = null;
let engine = "postgres";
let ssl = null;

function setEngine(next) {
  const form = $("form");
  const was = engine;
  engine = next;
  for (const b of $("engines").children) b.setAttribute("aria-checked", String(b.dataset.engine === next));
  for (const el of form.querySelectorAll(".net")) el.hidden = next === "sqlite";
  for (const el of form.querySelectorAll(".file")) el.hidden = next !== "sqlite";
  // El puerto de fábrica sigue al motor, salvo que alguien haya puesto otro.
  if (next !== "sqlite" && (!form.port.value || Number(form.port.value) === DEFAULT_PORT[was])) form.port.value = DEFAULT_PORT[next];
  renderPicks();
}

function fillForm(v) {
  const form = $("form");
  for (const k of ["name", "host", "port", "database", "user", "file"]) form[k].value = v[k] ?? "";
  form.password.value = v.password ?? "";
  ssl.set(Boolean(v.ssl));
  setEngine(v.engine ?? engine);
}

/** Abre el formulario: el de `id`, o uno nuevo (con `preset`, si viene de Docker). */
async function openForm(id = null, preset = null) {
  closeMenu();
  if (id) await loadConnections().catch(() => {});
  editing = id ? (connections.find((c) => c.id === id) ?? null) : null;
  const form = $("form");
  form.reset();
  $("form-title").textContent = editing ? t.edit : t.add;
  engine = "postgres";
  fillForm({ host: "127.0.0.1", ...(editing ?? {}), ...(preset ?? {}) });
  form.password.placeholder = editing ? t.passwordKeep : "";
  $("test-result").replaceChildren();
  $("delete-slot").replaceChildren(editing ? confirmButton(h("span", { style: "display:inline-flex;gap:6px;align-items:center" }, icon("trash"), t.delete), t.delete, () => void remove(editing), "ghost danger") : "");
  setMode("connection");
  if (!editing) void loadDocker();
  else renderPicks();
  setTimeout(() => form.name.focus(), 0);
}

function closeForm() {
  setMode(before === "connection" ? "sql" : before);
  render();
}

async function loadDocker() {
  try {
    docker = (await call("docker")).filter((d) => !d.added);
  } catch {
    docker = [];
  }
  renderPicks();
}

function renderPicks() {
  const list = docker.filter((d) => d.engine === engine);
  $("picks").hidden = Boolean(editing) || engine === "sqlite" || !list.length;
  $("picks-list").replaceChildren(
    ...list.map((d) =>
      h(
        "button",
        {
          type: "button",
          disabled: !d.port,
          title: d.port ? d.image : `${d.image} · ${t.notPublished}`,
          onclick: () => {
            fillForm({ name: d.container, engine: d.engine, host: d.host, port: d.port, user: d.user, database: d.database, password: d.password ?? "" });
            $("test-result").replaceChildren();
          },
        },
        engineBadge(d.engine, { state: "ok" }),
        h("span", { class: "text" }, h("b", {}, d.container), h("span", {}, d.port ? `127.0.0.1:${d.port}` : t.notPublished)),
      ),
    ),
  );
}

function formValues() {
  const form = $("form");
  const v = { engine, name: form.name.value.trim() };
  if (editing) v.id = editing.id;
  if (engine === "sqlite") v.file = form.file.value.trim();
  else {
    Object.assign(v, { host: form.host.value.trim(), port: Number(form.port.value) || DEFAULT_PORT[engine], database: form.database.value.trim(), user: form.user.value.trim(), ssl: ssl.get() });
    // Editando, vacío es "no la cambies".
    if (form.password.value || !editing) v.password = form.password.value;
  }
  return v;
}

async function test() {
  const out = $("test-result");
  out.replaceChildren(callout("info", h("span", { style: "display:inline-flex;gap:8px;align-items:center" }, h("span", { class: "spinner" }), t.testing)));
  try {
    const r = await call("test", formValues());
    out.replaceChildren(callout("ok", fill(t.testOk, { ms: r.ms })));
  } catch (e) {
    out.replaceChildren(callout("error", e.message));
  }
}

async function submit(e) {
  e.preventDefault();
  try {
    const saved = await call("save", formValues());
    toast(t.saved, { kind: "success", ms: 2000 });
    await loadConnections();
    if (!editing) {
      st.conn = null;
      before = "sql";
      switchTo(saved.id);
    }
    closeForm();
  } catch (err) {
    $("test-result").replaceChildren(callout("error", err.message));
  }
}

async function remove(c) {
  try {
    await call("remove", { id: c.id });
  } catch (e) {
    return toast(e.message, { kind: "error" });
  }
  if (st.conn === c.id) {
    st.conn = null;
    st.table = null;
    current = null;
  }
  await loadConnections();
  before = "sql";
  closeForm();
}

// ------------------------------------------------------------------ eventos del backend

/** Lo que pidió abrir el panel lateral: una tabla, el editor o el formulario de una conexión. */
let opened = false;
function onOpen(target) {
  opened = true;
  if (target?.mode === "connection") return void openForm(target.conn ?? null, target.preset ?? null);
  if (target?.table) return void openTable(target);
  if (target?.conn && target.conn !== st.conn) switchTo(target.conn);
  setMode("sql");
  render();
  $("sql").focus();
}

// ------------------------------------------------------------------ arranque

function wire() {
  const area = $("sql");
  area.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void run();
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      document.execCommand("insertText", false, "  ");
    }
  });
  area.addEventListener("input", () => {
    st.sql = area.value;
    save();
    paintEditor();
  });
  area.addEventListener("scroll", syncScroll);
  $("run").addEventListener("click", run);
  $("history-btn").addEventListener("click", showHistory);
  $("picker").addEventListener("click", pickConnection);
  $("ro-slot").replaceWith(
    switchEl(
      t.readOnly,
      st.readOnly,
      (on) => {
        st.readOnly = on;
        save();
        renderStatus();
      },
      "warn",
    ),
  );
  for (const b of $("modes").children) {
    b.addEventListener("click", () => {
      setMode(b.dataset.mode);
      if (st.mode === "table") void browse();
      else {
        current = null;
        render();
      }
    });
  }

  // El alto del editor se arrastra.
  $("splitter").addEventListener("mousedown", (e) => {
    e.preventDefault();
    const split = e.currentTarget;
    split.classList.add("dragging");
    const y0 = e.clientY;
    const h0 = $("sql-pane").offsetHeight;
    const move = (ev) => {
      st.editorH = Math.max(90, Math.min(innerHeight - 160, h0 + ev.clientY - y0));
      document.body.style.setProperty("--editor-h", `${st.editorH}px`);
    };
    const up = () => {
      split.classList.remove("dragging");
      save();
      removeEventListener("mousemove", move);
      removeEventListener("mouseup", up);
    };
    addEventListener("mousemove", move);
    addEventListener("mouseup", up);
  });

  $("filter").addEventListener("click", applyFilter);
  $("where").addEventListener("keydown", (e) => e.key === "Enter" && applyFilter());
  $("clear-filter").addEventListener("click", (e) => {
    e.preventDefault();
    $("where").value = "";
    applyFilter();
  });
  $("prev").addEventListener("click", () => {
    st.table.offset = Math.max(0, st.table.offset - PAGE);
    void browse();
  });
  $("next").addEventListener("click", () => {
    st.table.offset += PAGE;
    void browse();
  });
  $("reload").addEventListener("click", () => void browse());
  $("add-row").addEventListener("click", addRow);
  $("copy").addEventListener("click", async () => {
    const v = current.rows[selected.r][selected.c];
    if (await copy(v == null ? "" : String(v))) toast(t.copied, { kind: "success", ms: 1500 });
  });
  $("set-null").addEventListener("click", () => {
    const row = current.rows[selected.r];
    void edit("update", { pk: pkOf(row), set: { [current.columns[selected.c].name]: null } }, t.saved);
  });
  $("close-inspector").addEventListener("click", () => select(null));

  // Las flechas mueven la celda elegida; Enter la edita; Escape la suelta.
  document.addEventListener("keydown", (e) => {
    if (!selected || editingCell || st.mode === "connection") return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (moves[e.key]) {
      e.preventDefault();
      moveSelection(...moves[e.key]);
    } else if (e.key === "Enter" && editable()) {
      e.preventDefault();
      const td = $("results").querySelector("td.selected");
      if (td) startEdit(td, selected.r, selected.c);
    } else if (e.key === "Escape") select(null);
    else if ((e.ctrlKey || e.metaKey) && e.key === "c" && !String(getSelection())) {
      const v = current.rows[selected.r][selected.c];
      void copy(v == null ? "" : String(v));
    }
  });

  // Formulario
  ssl = switchEl(t.ssl, false, () => {});
  $("ssl-slot").replaceChildren(ssl);
  $("engines").replaceChildren(
    ...["postgres", "mysql", "sqlite"].map((e) =>
      h(
        "button",
        { type: "button", role: "radio", "data-engine": e, onclick: () => setEngine(e) },
        engineBadge(e, { large: true }),
        h("span", { class: "label" }, h("b", {}, ENGINE_LABEL[e]), h("span", {}, e === "sqlite" ? t.file : `:${DEFAULT_PORT[e]}`)),
      ),
    ),
  );
  $("form").port.addEventListener("input", (e) => (e.target.value = e.target.value.replace(/\D/g, "")));
  $("back").addEventListener("click", closeForm);
  $("cancel").addEventListener("click", closeForm);
  $("test").addEventListener("click", test);
  $("form").addEventListener("submit", submit);
  $("form").addEventListener("keydown", (e) => e.key === "Escape" && closeForm());

  controlcode.on("connections", () => void loadConnections().then(() => st.mode !== "connection" && render()));
  controlcode.on("status", ({ id, state, error }) => {
    const c = connections.find((x) => x.id === id);
    if (!c) return;
    c.status = { state, error };
    if (id === st.conn) renderPicker();
  });
  controlcode.on("agent-result", ({ conn: id, sql, result, ms }) => {
    const c = connections.find((x) => x.id === id);
    toast(`${t.agent} ${t.acted.query} ${c?.name ?? ""}: ${sql.replace(/\s+/g, " ").slice(0, 60)}`, {
      kind: "agent",
      ms: 8000,
      action: {
        label: t.see,
        run: () => {
          // La tabla abierta es de otra conexión: no tiene sentido al lado de esta.
          if (id !== st.conn) st.table = null;
          st.conn = id;
          renderPicker();
          if (!$("sql").value.trim()) setSql(sql);
          setMode("sql");
          show({ ...result, ms, kind: "sql", byAgent: sql });
        },
      },
    });
  });
  controlcode.on("activity", ({ by, action, target, conn: id }) => {
    if (by !== "agent" || action === "query") return;
    const c = connections.find((x) => x.id === id);
    toast(`${t.agent} ${t.acted[action] ?? action} ${c?.name ?? ""}: ${target}`, { kind: "agent", ms: 6000 });
  });
  controlcode.on("changed", ({ conn: id, table }) => {
    if (st.mode !== "table" || id !== st.conn || editingCell || $("results").querySelector("tr.new")) return;
    if (table && table !== st.table?.table) return;
    void browse().then(() => $("results").querySelector("table")?.classList.add("flash"));
  });
}

async function main() {
  const ctx = await controlcode.ready;
  setLocale(ctx.locale);
  st = { ...st, ...(controlcode.state.get() ?? {}) };
  if (st.mode === "connection") st.mode = "sql";
  document.body.style.setProperty("--editor-h", `${st.editorH ?? 200}px`);
  for (const el of document.querySelectorAll("[data-icon]")) {
    el.innerHTML = ICON[el.dataset.icon];
    if (el.tagName !== "BUTTON") el.classList.add("icon");
  }
  $("sql").value = st.sql ?? "";
  paintEditor();
  wire();

  // Si la tab se abrió por un openView, su "view.open" pudo llegar antes de que cargara este
  // módulo: el puente lo guarda y lo entrega acá, apenas se escucha.
  controlcode.on("view.open", onOpen);
  await loadConnections();
  // Abierta por un openView: lo pedido ya se está mostrando.
  if (opened) return;
  setMode(st.mode);
  render();
  if (st.mode === "table" && st.table) await browse();
}

void main();
