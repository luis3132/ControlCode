// Lo que comparten el panel lateral (explorer) y la tab (query): textos, íconos y utilidades.

export const TEXT = {
  en: {
    add: "New connection", edit: "Edit connection", refresh: "Reconnect", name: "Name", engine: "Engine",
    host: "Host", port: "Port", user: "User", password: "Password", passwordKeep: "unchanged", database: "Database",
    file: "File", filePh: "/path/to/app.db", ssl: "Use SSL", test: "Test", save: "Save", cancel: "Cancel",
    delete: "Delete", confirm: "Click again to confirm", testing: "Testing…", testOk: "Connected in {ms} ms",
    noConnections: "No connections yet.", noConnectionsHint: "Add one, or pick a database that runs in Docker.",
    docker: "In Docker", addThis: "Add", notPublished: "port not published", tables: "tables", views: "views",
    noTables: "No tables.", newQuery: "New query", retry: "Retry", installing: "Installing the database drivers…",
    installFailed: "Could not install the drivers",
    sql: "SQL", table: "Table", run: "Run", runHint: "Ctrl+Enter · runs the selection if there is one", readOnly: "Read only",
    history: "History", noHistory: "Nothing run yet.", rows: "rows", row: "row", affected: "rows affected", truncated: "Showing the first {n} rows.",
    where: "e.g. total > 100 AND status = 'paid'", filter: "Filter", addRow: "Row", of: "of", copy: "Copy", copied: "Copied",
    setNull: "Set NULL", noPk: "No primary key: edit it with SQL.", saved: "Saved", deleted: "Deleted", inserted: "Inserted",
    pickConnection: "Pick a connection", empty: "Run a query to see results.", noRows: "No rows.",
    selectHint: "Click a cell to see its full value. Double-click to edit.", selectHintRo: "Click a cell to see its full value.",
    agent: "An agent", you: "You", see: "Show", ms: "ms", connection: "Connection",
    acted: { query: "queried", execute: "ran", update: "edited a row of", insert: "added a row to", delete: "deleted a row of" },
    filterTables: "Filter tables", disconnect: "Disconnect", noMatch: "Nothing matches “{q}”.", connections: "Connections",
    formHint: "Saved on this computer. The password goes to the system keychain.", fromDocker: "Detected in Docker",
    fromDockerHint: "Click one to fill in the form.", optional: "optional", back: "Back", newConnectionHint: "Add a connection to browse its tables and run SQL.",
    pickConnectionHint: "Pick one in the explorer, or add a new one.", noResultsYet: "No results yet", runHintShort: "to run",
    queryFailed: "The query failed", statementOk: "Done", nullValue: "NULL", column: "Column", close: "Close", lines: "lines",
    readOnlyHint: "Runs in a read-only transaction", resultTruncatedHint: "Add a LIMIT or narrow the WHERE to see the rest.",
    browseHint: "Double-click a cell to edit it", noPkShort: "Read only: no primary key", clearFilter: "Clear filter", rowsTotal: "{n} rows",
  },
  es: {
    add: "Nueva conexión", edit: "Editar conexión", refresh: "Reconectar", name: "Nombre", engine: "Motor",
    host: "Host", port: "Puerto", user: "Usuario", password: "Contraseña", passwordKeep: "sin cambios", database: "Base",
    file: "Archivo", filePh: "/ruta/a/app.db", ssl: "Usar SSL", test: "Probar", save: "Guardar", cancel: "Cancelar",
    delete: "Borrar", confirm: "Click otra vez para confirmar", testing: "Probando…", testOk: "Conectó en {ms} ms",
    noConnections: "Todavía no hay conexiones.", noConnectionsHint: "Agregá una, o elegí una base que corre en Docker.",
    docker: "En Docker", addThis: "Agregar", notPublished: "puerto no publicado", tables: "tablas", views: "vistas",
    noTables: "No hay tablas.", newQuery: "Nueva consulta", retry: "Reintentar", installing: "Instalando los drivers de bases de datos…",
    installFailed: "No se pudieron instalar los drivers",
    sql: "SQL", table: "Tabla", run: "Ejecutar", runHint: "Ctrl+Enter · ejecuta lo seleccionado si hay algo", readOnly: "Solo lectura",
    history: "Historial", noHistory: "Todavía no se ejecutó nada.", rows: "filas", row: "fila", affected: "filas afectadas", truncated: "Se muestran las primeras {n} filas.",
    where: "p. ej. total > 100 AND status = 'paid'", filter: "Filtrar", addRow: "Fila", of: "de", copy: "Copiar", copied: "Copiado",
    setNull: "Poner NULL", noPk: "Sin clave primaria: editala con SQL.", saved: "Guardado", deleted: "Borrada", inserted: "Agregada",
    pickConnection: "Elegí una conexión", empty: "Ejecutá una consulta para ver resultados.", noRows: "Sin filas.",
    selectHint: "Click en una celda para ver su valor entero. Doble click para editarla.", selectHintRo: "Click en una celda para ver su valor entero.",
    agent: "Un agente", you: "Vos", see: "Ver", ms: "ms", connection: "Conexión",
    acted: { query: "consultó", execute: "ejecutó", update: "editó una fila de", insert: "agregó una fila a", delete: "borró una fila de" },
    filterTables: "Filtrar tablas", disconnect: "Desconectar", noMatch: "Nada coincide con “{q}”.", connections: "Conexiones",
    formHint: "Se guarda en esta computadora. La contraseña va al llavero del sistema.", fromDocker: "Detectadas en Docker",
    fromDockerHint: "Tocá una para completar el formulario.", optional: "opcional", back: "Volver", newConnectionHint: "Agregá una conexión para ver sus tablas y ejecutar SQL.",
    pickConnectionHint: "Elegí una en el explorador, o agregá una nueva.", noResultsYet: "Todavía no hay resultados", runHintShort: "para ejecutar",
    queryFailed: "La consulta falló", statementOk: "Listo", nullValue: "NULL", column: "Columna", close: "Cerrar", lines: "líneas",
    readOnlyHint: "Corre en una transacción de solo lectura", resultTruncatedHint: "Agregá un LIMIT o acotá el WHERE para ver el resto.",
    browseHint: "Doble click en una celda para editarla", noPkShort: "Solo lectura: sin clave primaria", clearFilter: "Sacar filtro", rowsTotal: "{n} filas",
  },
};

export let t = TEXT.en;
export let locale = "en";

export function setLocale(value) {
  locale = value || "en";
  t = locale.toLowerCase().startsWith("es") ? TEXT.es : TEXT.en;
  document.documentElement.lang = locale;
  for (const el of document.querySelectorAll("[data-t]")) el.textContent = t[el.dataset.t];
  for (const el of document.querySelectorAll("[data-ph]")) el.placeholder = t[el.dataset.ph];
  for (const el of document.querySelectorAll("[data-title]")) el.title = t[el.dataset.title];
}

export const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => values[k] ?? "");

export const ICON = {
  db: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13"/><path d="M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/></svg>',
  table: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9.5 9.5v10"/></svg>',
  view: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></svg>',
  schema: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L8.5 4.64A1 1 0 0 0 7 5.5z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>',
  query: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7l4 4-4 4M11 17h8"/></svg>',
  docker: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12.5h17.2c.7-1 1-2 1.3-3 .6.1 1.3.4 1.6.9-.4.9-1.2 1.4-2 1.5-1.2 4.4-5 7.6-10.6 7.6-4.3 0-6.9-2.7-7.5-7z"/><path d="M5 12.5V10h2.6v2.5M7.6 12.5V10h2.6v2.5M10.2 12.5V10h2.6v2.5M7.6 10V7.5h2.6V10M10.2 10V7.5h2.6V10M12.8 12.5V10h2.6v2.5"/></svg>',
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  sortUp: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 7l5 7H7z"/></svg>',
  sortDown: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 17l5-7H7z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>',
  caret: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10l5 5 5-5"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5v.01"/></svg>',
  agent: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/></svg>',
  unplug: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4"/><path d="M3 3l18 18"/></svg>',
  plug: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/></svg>',
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5"/><path d="M3.5 3.5v5h5M12 7.5V12l3 2"/></svg>',
  filter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
};

export const ENGINE_LABEL = { postgres: "PostgreSQL", mysql: "MySQL", sqlite: "SQLite" };
const ENGINE_SHORT = { postgres: "Pg", mysql: "My", sqlite: "Lt" };

/** El cuadrito de color de un motor; con `state`, el punto de su estado en la esquina. */
export function engineBadge(engine, { state, large } = {}) {
  const el = h("span", { class: `engine ${engine}${large ? " lg" : ""}`, title: ENGINE_LABEL[engine] }, ENGINE_SHORT[engine] ?? "?");
  if (state) el.append(h("span", { class: `state ${state}` }));
  return el;
}

export const $ = (id) => document.getElementById(id);
export const call = (method, params) => controlcode.call(method, params);

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export const icon = (name, cls = "icon") => h("span", { class: cls, html: ICON[name] });

/** Un aviso chico abajo a la derecha. `action`: un botón opcional { label, run }. */
export function toast(message, { kind = "info", action, ms = 4000 } = {}) {
  let box = document.getElementById("toasts");
  if (!box) document.body.append((box = h("div", { id: "toasts", class: "toasts" })));
  const glyph = { error: "alert", success: "check", agent: "agent" }[kind] ?? "info";
  const el = h("div", { class: `toast ${kind}` }, icon(glyph), h("span", { class: "msg" }, message));
  if (action) el.append(h("button", { class: "link", onclick: () => (action.run(), el.remove()) }, action.label));
  box.append(el);
  setTimeout(() => el.remove(), ms);
}

/** Copiar sin depender del permiso de portapapeles, que un iframe aislado no tiene. */
export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h("textarea", { style: "position:fixed;opacity:0;left:-9999px" });
    area.value = text;
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

/** Un botón que pide un segundo click antes de hacer algo que no se deshace. */
export function confirmButton(content, title, onConfirm, cls = "icon-btn danger") {
  let armed = null;
  const btn = h("button", {
    class: cls,
    title,
    onclick: (e) => {
      e.stopPropagation();
      if (armed) {
        clearTimeout(armed);
        armed = null;
        btn.classList.remove("armed");
        onConfirm();
        return;
      }
      btn.classList.add("armed");
      btn.title = t.confirm;
      armed = setTimeout(() => {
        armed = null;
        btn.classList.remove("armed");
        btn.title = title;
      }, 3000);
    },
  });
  if (typeof content === "string") btn.innerHTML = content;
  else btn.append(content);
  return btn;
}

export const isNumericType = (type) => /^(int|integer|bigint|smallint|tinyint|mediumint|serial|bigserial|numeric|decimal|real|double|float|money|oid|int2|int4|int8|float4|float8|long|longlong|short|newdecimal)/i.test(type ?? "");

export const plural = (n, one, many) => `${new Intl.NumberFormat(locale).format(n)} ${n === 1 ? one : many}`;

/** Un interruptor accesible, en vez del checkbox que GTK dibuja a su manera. */
export function switchEl(label, checked, onChange, cls = "") {
  const el = h("span", { class: `switch focusable ${cls}`, role: "switch", tabindex: "0", "aria-checked": String(Boolean(checked)) }, h("span", { class: "track" }), h("span", {}, label));
  const flip = () => {
    const on = el.getAttribute("aria-checked") !== "true";
    el.setAttribute("aria-checked", String(on));
    onChange(on);
  };
  el.addEventListener("click", flip);
  el.addEventListener("keydown", (e) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      flip();
    }
  });
  el.set = (on) => el.setAttribute("aria-checked", String(Boolean(on)));
  el.get = () => el.getAttribute("aria-checked") === "true";
  return el;
}

let openMenuEl = null;
/** Un menú bajo `anchor`. `items`: { label, sub, lead (un nodo), checked, run } | "sep" | { heading }.
 *  Se cierra al elegir, con Escape o tocando afuera. */
export function openMenu(anchor, items, { align = "left", minWidth, cls = "" } = {}) {
  // Tocar otra vez el mismo botón lo cierra.
  if (openMenuEl?.anchor === anchor) return closeMenu();
  closeMenu();
  const menu = h("div", { class: `menu ${cls}`, role: "menu" });
  const buttons = [];
  for (const it of items) {
    if (it === "sep") menu.append(h("div", { class: "sep" }));
    else if (it.heading) menu.append(h("div", { class: "label" }, it.heading));
    else if (it.node) menu.append(it.node);
    else {
      const b = h(
        "button",
        { class: "item", role: "menuitem", title: it.title ?? null, onclick: () => (closeMenu(), it.run()) },
        it.lead ?? null,
        h("span", { style: "display:flex;flex-direction:column;min-width:0" }, h("span", {}, it.label), it.sub ? h("span", { class: "sub" }, it.sub) : null),
        it.checked ? h("span", { class: "icon check", html: ICON.check }) : null,
      );
      buttons.push(b);
      menu.append(b);
    }
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  if (minWidth) menu.style.minWidth = `${minWidth}px`;
  const w = menu.offsetWidth;
  const left = align === "right" ? r.right - w : r.left;
  menu.style.left = `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`;
  const below = r.bottom + 4;
  menu.style.top = below + menu.offsetHeight > innerHeight - 8 ? `${Math.max(8, r.top - menu.offsetHeight - 4)}px` : `${below}px`;
  openMenuEl = menu;
  menu.anchor = anchor;
  anchor.setAttribute("aria-expanded", "true");
  let at = buttons.findIndex((b) => b.querySelector(".check"));
  const focus = (i) => buttons[(at = (i + buttons.length) % buttons.length)]?.focus();
  menu.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") (e.preventDefault(), focus(at + 1));
    if (e.key === "ArrowUp") (e.preventDefault(), focus(at - 1));
  });
  setTimeout(() => focus(Math.max(0, at)), 0);
  return menu;
}
export function closeMenu() {
  openMenuEl?.anchor?.removeAttribute("aria-expanded");
  openMenuEl?.remove();
  openMenuEl = null;
}
document.addEventListener("mousedown", (e) => {
  if (openMenuEl && !openMenuEl.contains(e.target) && !openMenuEl.anchor.contains(e.target)) closeMenu();
});
document.addEventListener("keydown", (e) => e.key === "Escape" && closeMenu());
window.addEventListener("blur", closeMenu);
window.addEventListener("resize", closeMenu);

/** Un vacío que se ve a propósito: ícono, título, explicación y acciones. */
export function emptyState({ glyph = "db", title, hint, actions = [] }) {
  return h(
    "div",
    { class: "empty-state" },
    h("div", { class: "glyph", html: ICON[glyph] }),
    title ? h("div", { class: "title" }, title) : null,
    hint ? h("div", { class: "hint" }, hint) : null,
    actions.length ? h("div", { class: "actions" }, ...actions) : null,
  );
}

/** Un aviso en línea: error, info, del agente o ok. */
export function callout(kind, ...body) {
  const glyph = { error: "alert", agent: "agent", ok: "check" }[kind] ?? "info";
  return h("div", { class: `callout ${kind === "error" ? "" : kind}` }, icon(glyph), h("div", { class: "body" }, ...body));
}
