// La pantalla de Docker: contenedores (agrupados por proyecto de Compose), imágenes,
// volúmenes y Docker Hub. Todo lo pide a su backend con controlcode.call(), y se actualiza
// sola con lo que el backend avisa: lo que cambia en Docker ("changed"), lo que hizo cada
// uno ("activity"), los logs en vivo ("log") y el progreso de cada descarga ("pull").

// ------------------------------------------------------------------ textos

const TEXT = {
  en: {
    containers: "Containers", images: "Images", volumes: "Volumes", hub: "Docker Hub",
    filter: "Filter…", onlyRunning: "Only running", running: "running", of: "of",
    name: "Name", image: "Image", ports: "Ports", cpu: "CPU", memory: "Memory", status: "Status",
    size: "Size", created: "Created", inUse: "In use", unused: "Unused", driver: "Driver",
    start: "Start", stop: "Stop", restart: "Restart", logs: "Logs", inspect: "Details", delete: "Delete",
    confirm: "Click again to confirm", run: "Run", runTitle: "Run a container", env: "Environment (KEY=value per line)",
    command: "Command", optional: "optional", cancel: "Cancel", pull: "Pull", pullPh: "Image to pull, e.g. redis:7-alpine",
    search: "Search", hubPh: "Search Docker Hub…", official: "Official", stars: "stars", pulls: "pulls",
    tags: "Tags", updated: "updated", noContainers: "No containers.", noImages: "No images.", noVolumes: "No volumes.",
    noResults: "No results.", hubHint: "Search images on Docker Hub, pick a tag and pull it.",
    loading: "Loading…", retry: "Retry", notRunning: "Docker is not available", follow: "Live", clear: "Clear",
    copy: "Copy", stack: "Compose project", noProject: "Standalone", startAll: "Start all", stopAll: "Stop all",
    pulling: "Pulling", pulled: "Pulled", pullFailed: "Pull failed",
    you: "You", agent: "An agent",
    acted: { start: "started", stop: "stopped", restart: "restarted", remove: "deleted", run: "started", exec: "ran a command in",
      pull: "pulled", pause: "paused", unpause: "resumed", "remove image": "deleted the image", "remove volume": "deleted the volume", "stop all": "stopped" },
    fields: { state: "State", exitCode: "Exit code", error: "Error", health: "Health", lastHealthCheck: "Last health check",
      restartCount: "Restarts", restartPolicy: "Restart policy", startedAt: "Started", finishedAt: "Finished", command: "Command",
      workingDir: "Working dir", ports: "Ports", mounts: "Mounts", networks: "Networks", env: "Environment", project: "Compose project",
      service: "Service", image: "Image", id: "ID" },
  },
  es: {
    containers: "Contenedores", images: "Imágenes", volumes: "Volúmenes", hub: "Docker Hub",
    filter: "Filtrar…", onlyRunning: "Solo en ejecución", running: "en ejecución", of: "de",
    name: "Nombre", image: "Imagen", ports: "Puertos", cpu: "CPU", memory: "Memoria", status: "Estado",
    size: "Tamaño", created: "Creada", inUse: "En uso", unused: "Sin usar", driver: "Driver",
    start: "Iniciar", stop: "Detener", restart: "Reiniciar", logs: "Logs", inspect: "Detalles", delete: "Borrar",
    confirm: "Click otra vez para confirmar", run: "Ejecutar", runTitle: "Ejecutar un contenedor", env: "Variables (CLAVE=valor por línea)",
    command: "Comando", optional: "opcional", cancel: "Cancelar", pull: "Descargar", pullPh: "Imagen a descargar, p. ej. redis:7-alpine",
    search: "Buscar", hubPh: "Buscar en Docker Hub…", official: "Oficial", stars: "estrellas", pulls: "descargas",
    tags: "Tags", updated: "actualizada", noContainers: "No hay contenedores.", noImages: "No hay imágenes.", noVolumes: "No hay volúmenes.",
    noResults: "Sin resultados.", hubHint: "Buscá imágenes en Docker Hub, elegí un tag y descargalo.",
    loading: "Cargando…", retry: "Reintentar", notRunning: "Docker no está disponible", follow: "En vivo", clear: "Limpiar",
    copy: "Copiar", stack: "Proyecto Compose", noProject: "Sueltos", startAll: "Iniciar todos", stopAll: "Detener todos",
    pulling: "Descargando", pulled: "Descargada", pullFailed: "Falló la descarga",
    you: "Vos", agent: "Un agente",
    acted: { start: "inició", stop: "detuvo", restart: "reinició", remove: "borró", run: "lanzó", exec: "corrió un comando en",
      pull: "descargó", pause: "pausó", unpause: "reanudó", "remove image": "borró la imagen", "remove volume": "borró el volumen", "stop all": "detuvo" },
    fields: { state: "Estado", exitCode: "Código de salida", error: "Error", health: "Salud", lastHealthCheck: "Último chequeo",
      restartCount: "Reinicios", restartPolicy: "Política de reinicio", startedAt: "Inició", finishedAt: "Terminó", command: "Comando",
      workingDir: "Carpeta", ports: "Puertos", mounts: "Montajes", networks: "Redes", env: "Variables", project: "Proyecto Compose",
      service: "Servicio", image: "Imagen", id: "ID" },
  },
};
let t = TEXT.en;
let locale = "en";

// ------------------------------------------------------------------ íconos

const ICON = {
  whale: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12.5h17.2c.7-1 1-2 1.3-3 .6.1 1.3.4 1.6.9-.4.9-1.2 1.4-2 1.5-1.2 4.4-5 7.6-10.6 7.6-4.3 0-6.9-2.7-7.5-7z"/><path d="M5 12.5V10h2.6v2.5M7.6 12.5V10h2.6v2.5M10.2 12.5V10h2.6v2.5M7.6 10V7.5h2.6V10M10.2 10V7.5h2.6V10M12.8 12.5V10h2.6v2.5M10.2 7.5V5h2.6v2.5"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L8.5 4.64A1 1 0 0 0 7 5.5z"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  restart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  logs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>',
  run: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l5.5-3.5z" fill="currentColor"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg>',
};

// ------------------------------------------------------------------ utilidades

const $ = (id) => document.getElementById(id);
const call = (method, params) => controlcode.call(method, params);

function h(tag, attrs = {}, ...children) {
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

const compact = (n) => (n == null ? "" : new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(n));
const bytes = (n) => (n == null ? "" : n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.round(n / 1e3)} kB`);

function ago(iso) {
  if (!iso) return "";
  const secs = (new Date(iso).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (const [unit, size] of [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]]) {
    if (Math.abs(secs) >= size) return rtf.format(Math.round(secs / size), unit);
  }
  return rtf.format(Math.round(secs), "second");
}

function toast(text, kind = "") {
  const el = h("div", { class: `toast ${kind}` }, text);
  $("toasts").append(el);
  setTimeout(() => el.remove(), 4500);
}

const fail = (e) => toast(String(e?.message ?? e), "error");

// Un botón que pide un segundo click antes de hacer algo que no vuelve.
function dangerButton(title, onConfirm) {
  const btn = h("button", { class: "icon-btn danger", title, html: ICON.trash });
  let timer;
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!btn.classList.contains("armed")) {
      btn.classList.add("armed");
      btn.title = t.confirm;
      timer = setTimeout(() => {
        btn.classList.remove("armed");
        btn.title = title;
      }, 3000);
      return;
    }
    clearTimeout(timer);
    btn.classList.add("busy");
    try {
      await onConfirm();
    } catch (err) {
      fail(err);
    } finally {
      btn.classList.remove("busy", "armed");
    }
  });
  return btn;
}

function iconButton(icon, title, action) {
  const btn = h("button", { class: "icon-btn", title, html: ICON[icon] });
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    btn.classList.add("busy");
    try {
      await action();
    } catch (err) {
      fail(err);
    } finally {
      btn.classList.remove("busy");
    }
  });
  return btn;
}

// ------------------------------------------------------------------ estado

const state = {
  page: "containers",
  filter: "",
  onlyRunning: false,
  closed: [], // proyectos de Compose plegados
  selected: null, // contenedor del panel de detalle
  detailTab: "logs",
  containers: [],
  stats: {},
  images: [],
  volumes: [],
  hub: [],
  hubQuery: "",
  hubOpen: null,
  hubTags: {},
  pulls: {}, // imagen → { line, done, ok }
  flash: new Set(), // contenedores que tocó un agente hace un momento
  logs: [],
};

function save() {
  const { page, onlyRunning, closed, selected, detailTab, hubQuery } = state;
  controlcode.state.set({ page, onlyRunning, closed, selected, detailTab, hubQuery });
}

// ------------------------------------------------------------------ páginas

const PAGES = ["containers", "images", "volumes", "hub"];

function renderNav() {
  const counts = {
    containers: state.containers.length ? `${state.containers.filter((c) => c.state === "running").length}/${state.containers.length}` : "",
    images: state.images.length || "",
    volumes: state.volumes.length || "",
    hub: "",
  };
  $("pages").replaceChildren(
    ...PAGES.map((p) =>
      h("button", { class: state.page === p ? "on" : "", onclick: () => go(p) }, t[p], counts[p] ? h("span", { class: "count" }, counts[p]) : null),
    ),
  );
  for (const section of document.querySelectorAll(".page")) section.hidden = section.dataset.page !== state.page;
  $("filter").hidden = state.page === "hub";
}

function go(page) {
  state.page = page;
  save();
  renderNav();
  refresh();
}

async function refresh() {
  try {
    if (state.page === "containers") {
      state.containers = await call("containers");
      renderContainers();
      refreshStats();
    } else if (state.page === "images") {
      state.images = await call("images");
      renderImages();
    } else if (state.page === "volumes") {
      state.volumes = await call("volumes");
      renderVolumes();
    } else if (state.page === "hub") {
      renderHub();
    }
    renderNav();
  } catch (e) {
    fail(e);
  }
}

// ------------------------------------------------------------------ contenedores

const matches = (...fields) => {
  const q = state.filter.trim().toLowerCase();
  return !q || fields.some((f) => String(f ?? "").toLowerCase().includes(q));
};

function ports(text) {
  // "0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp" → 5432:5432 (sin repetir IPv4/IPv6)
  const seen = new Set();
  for (const part of String(text ?? "").split(",")) {
    const m = part.trim().match(/:(\d+(?:-\d+)?)->(\d+(?:-\d+)?)\/(\w+)/);
    if (m) seen.add(`${m[1]}:${m[2]}${m[3] === "udp" ? "/udp" : ""}`);
  }
  return [...seen];
}

// Una imagen sin tag es un `sha256:<64 hex>`: con 12 alcanza, como `docker ps`.
const shortImage = (image) => (/^sha256:[0-9a-f]{64}$/.test(image) ? image.slice(7, 19) : image);

function containerRow(c, child) {
  const running = c.state === "running";
  const s = state.stats[c.id];
  const tr = h(
    "tr",
    {
      class: ["clickable", child && "child", state.selected === c.name && "selected", state.flash.has(c.name) && "flash"].filter(Boolean).join(" "),
      onclick: () => select(c.name),
    },
    h("td", {}, h("div", { class: "name" }, h("span", { class: `dot ${c.state}` }), h("span", { title: c.name }, child && c.service ? c.service : c.name), h("span", { class: "id muted" }, c.id))),
    h("td", { title: c.image }, shortImage(c.image)),
    h("td", {}, ports(c.ports).map((p) => h("span", { class: "chip" }, p))),
    h("td", {}, running && s ? s.cpu : h("span", { class: "muted" }, "—")),
    h("td", { title: s?.mem ?? "" }, running && s ? s.mem.split(" / ")[0] : h("span", { class: "muted" }, "—")),
    h("td", { class: "muted", title: c.status }, c.status),
    h(
      "td",
      {},
      h(
        "div",
        { class: "row-actions" },
        running
          ? iconButton("stop", t.stop, () => call("action", { action: "stop", id: c.name }))
          : iconButton("play", t.start, () => call("action", { action: "start", id: c.name })),
        iconButton("restart", t.restart, () => call("action", { action: "restart", id: c.name })),
        iconButton("logs", t.logs, async () => select(c.name, "logs")),
        dangerButton(t.delete, async () => {
          await call("action", { action: "remove", id: c.name, force: true });
          if (state.selected === c.name) closeDetail();
        }),
      ),
    ),
  );
  return tr;
}

function renderContainers() {
  const list = state.containers.filter((c) => (!state.onlyRunning || c.state === "running") && matches(c.name, c.image, c.project, c.id, c.ports));
  const running = state.containers.filter((c) => c.state === "running").length;
  $("containers-summary").textContent = `${running} ${t.running} ${t.of} ${state.containers.length}`;
  if (!list.length) {
    $("containers").replaceChildren(h("p", { class: "empty muted" }, t.noContainers));
    return;
  }
  // Los de un proyecto de Compose van juntos, como en Docker Desktop.
  const groups = new Map();
  for (const c of list) {
    const key = c.project || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  // Primero lo que está corriendo; después por nombre, y los sueltos al final.
  const up = (key) => groups.get(key).some((c) => c.state === "running");
  const keys = [...groups.keys()].sort((a, b) => up(b) - up(a) || (a === "") - (b === "") || a.localeCompare(b));
  for (const items of groups.values()) items.sort((a, b) => (b.state === "running") - (a.state === "running") || a.name.localeCompare(b.name));
  const body = h("tbody");
  for (const key of keys) {
    const items = groups.get(key);
    if (!key) {
      if (groups.size > 1) body.append(h("tr", { class: "group" }, h("td", { colspan: 7, class: "muted" }, t.noProject)));
      for (const c of items) body.append(containerRow(c, false));
      continue;
    }
    const closed = state.closed.includes(key);
    const up = items.filter((c) => c.state === "running").length;
    body.append(
      h(
        "tr",
        {
          class: `group clickable ${closed ? "closed" : ""}`,
          onclick: () => {
            state.closed = closed ? state.closed.filter((k) => k !== key) : [...state.closed, key];
            save();
            renderContainers();
          },
        },
        h("td", { colspan: 5 }, h("span", { class: "caret" }, "▾"), h("span", { class: `dot ${up ? "running" : "exited"}` }), key, " ", h("span", { class: "muted small" }, `${up}/${items.length}`)),
        h("td", {}),
        h(
          "td",
          {},
          h(
            "div",
            { class: "row-actions" },
            up
              ? iconButton("stop", t.stopAll, () => Promise.all(items.filter((c) => c.state === "running").map((c) => call("action", { action: "stop", id: c.name }))))
              : iconButton("play", t.startAll, () => Promise.all(items.map((c) => call("action", { action: "start", id: c.name })))),
          ),
        ),
      ),
    );
    if (!closed) for (const c of items) body.append(containerRow(c, true));
  }
  $("containers").replaceChildren(
    h(
      "table",
      {},
      h("colgroup", {}, h("col", { style: "width:28%" }), h("col", { style: "width:20%" }), h("col", { style: "width:14%" }), h("col", { style: "width:8%" }), h("col", { style: "width:10%" }), h("col", { style: "width:12%" }), h("col", { style: "width:120px" })),
      h("thead", {}, h("tr", {}, [t.name, t.image, t.ports, t.cpu, t.memory, t.status, ""].map((x) => h("th", {}, x)))),
      body,
    ),
  );
}

let statsBusy = false;
async function refreshStats() {
  if (statsBusy || state.page !== "containers" || document.hidden) return;
  if (!state.containers.some((c) => c.state === "running")) return;
  statsBusy = true;
  try {
    state.stats = await call("stats");
    renderContainers();
  } catch {
  } finally {
    statsBusy = false;
  }
}

// ------------------------------------------------------------------ detalle

let following = null;

async function select(name, tab) {
  if (state.selected === name && !tab) return closeDetail();
  state.selected = name;
  if (tab) state.detailTab = tab;
  save();
  renderContainers();
  await renderDetail();
}

function closeDetail() {
  stopFollowing();
  state.selected = null;
  save();
  $("detail").hidden = true;
  renderContainers();
}

function stopFollowing() {
  if (following) call("unfollow", { id: following }).catch(() => {});
  following = null;
}

async function renderDetail() {
  const name = state.selected;
  const detail = $("detail");
  detail.hidden = false;
  const tabs = ["logs", "inspect"];
  const body = h("div", { class: "detail-body" }, h("p", { class: "muted" }, t.loading));
  const head = h(
    "div",
    { class: "detail-head" },
    h("h2", {}, name),
    iconButton("close", t.cancel, async () => closeDetail()),
  );
  const tabBar = h(
    "div",
    { class: "detail-tabs" },
    tabs.map((tab) =>
      h("button", {
        class: state.detailTab === tab ? "on" : "",
        onclick: () => {
          state.detailTab = tab;
          save();
          renderDetail();
        },
      }, t[tab]),
    ),
  );
  detail.replaceChildren(head, tabBar, body);
  stopFollowing();

  if (state.detailTab === "logs") {
    state.logs = [];
    const pre = h("pre", { class: "logs" });
    const filter = h("input", { class: "grow", placeholder: t.filter, oninput: () => paintLogs(pre, filter.value) });
    const bar = h("div", { class: "logs-bar" }, h("span", { class: "dot running" }), h("span", { class: "small muted" }, t.follow), filter,
      h("button", { onclick: () => { state.logs = []; paintLogs(pre, filter.value); } }, t.clear));
    body.replaceWith(bar, h("div", { class: "detail-body", id: "logs-scroll" }, pre));
    logsView = { pre, filter };
    // `follow` trae las últimas 300 líneas y sigue mandando las nuevas por el evento `log`.
    following = name;
    call("follow", { id: name }).catch(fail);
    return;
  }
  logsView = null;
  try {
    const info = await call("inspect", { id: name });
    const rows = Object.entries(t.fields)
      .filter(([k]) => info[k] != null && info[k] !== "" && !(Array.isArray(info[k]) && !info[k].length))
      .flatMap(([k, label]) => [h("dt", {}, label), h("dd", {}, Array.isArray(info[k]) ? info[k].join("\n") : String(info[k]))]);
    body.replaceChildren(h("dl", { class: "kv" }, rows));
    for (const dd of body.querySelectorAll("dd")) dd.style.whiteSpace = "pre-wrap";
  } catch (e) {
    body.replaceChildren(h("p", { class: "muted" }, e.message));
  }
}

let logsView = null;

function paintLogs(pre, filter) {
  const q = filter.trim().toLowerCase();
  const scroller = $("logs-scroll");
  const atBottom = !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
  const lines = state.logs.filter((l) => !q || l.toLowerCase().includes(q)).slice(-2000);
  pre.replaceChildren(
    ...lines.map((line) => {
      const m = line.match(/^(\S+Z) (.*)$/);
      const text = m ? m[2] : line;
      const bad = /\b(error|fatal|exception|panic|failed)\b/i.test(text);
      return h("div", { class: bad ? "err" : "" }, m ? h("span", { class: "ts" }, m[1].slice(11, 19) + " ") : null, text);
    }),
  );
  if (atBottom && scroller) scroller.scrollTop = scroller.scrollHeight;
}

// ------------------------------------------------------------------ imágenes

function renderImages() {
  const list = state.images.filter((i) => matches(i.name, i.id));
  if (!list.length) {
    $("images").replaceChildren(h("p", { class: "empty muted" }, t.noImages));
    return;
  }
  $("images").replaceChildren(
    h(
      "table",
      {},
      h("colgroup", {}, h("col", { style: "width:40%" }), h("col", { style: "width:14%" }), h("col", { style: "width:12%" }), h("col", { style: "width:14%" }), h("col", { style: "width:10%" }), h("col", { style: "width:90px" })),
      h("thead", {}, h("tr", {}, [t.name, "ID", t.size, t.created, "", ""].map((x) => h("th", {}, x)))),
      h(
        "tbody",
        {},
        list.map((i) =>
          h(
            "tr",
            {},
            h("td", { title: i.name }, i.name),
            h("td", { class: "muted" }, h("span", { class: "id" }, i.id)),
            h("td", {}, i.size),
            h("td", { class: "muted" }, i.created),
            h("td", {}, i.inUse ? h("span", { class: "badge" }, t.inUse) : null),
            h(
              "td",
              {},
              h(
                "div",
                { class: "row-actions" },
                iconButton("run", t.run, async () => openRun(i.tag && i.tag !== "<none>" ? i.name : i.id)),
                dangerButton(t.delete, () => call("removeImage", { id: i.tag && i.tag !== "<none>" ? i.name : i.id })),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

function renderPulls() {
  const rows = Object.entries(state.pulls).map(([image, p]) =>
    h("div", { class: "progress" }, p.done ? null : h("span", { class: "spinner" }),
      h("strong", {}, `${p.done ? (p.ok ? t.pulled : t.pullFailed) : t.pulling} ${image}`),
      h("span", { class: "line muted" }, p.line ?? ""),
      p.done && p.ok ? h("button", { onclick: () => openRun(image) }, t.run) : null),
  );
  $("pulls").replaceChildren(...rows);
  $("hub-pulls").replaceChildren(...rows.map((r) => r.cloneNode(true)));
  // El botón clonado pierde su handler: se le vuelve a poner.
  for (const [i, [image, p]] of Object.entries(Object.entries(state.pulls))) {
    const btn = $("hub-pulls").children[i]?.querySelector("button");
    if (btn && p.done && p.ok) btn.onclick = () => openRun(image);
  }
}

async function pull(image) {
  if (!image.trim()) return;
  state.pulls[image.trim()] = { line: "…" };
  renderPulls();
  await call("pull", { image: image.trim() });
}

// ------------------------------------------------------------------ volúmenes

function renderVolumes() {
  const list = state.volumes.filter((v) => matches(v.name, v.driver));
  if (!list.length) {
    $("volumes").replaceChildren(h("p", { class: "empty muted" }, t.noVolumes));
    return;
  }
  $("volumes").replaceChildren(
    h(
      "table",
      {},
      h("colgroup", {}, h("col", { style: "width:60%" }), h("col", { style: "width:15%" }), h("col", { style: "width:15%" }), h("col", { style: "width:60px" })),
      h("thead", {}, h("tr", {}, [t.name, t.driver, "", ""].map((x) => h("th", {}, x)))),
      h(
        "tbody",
        {},
        list.map((v) =>
          h(
            "tr",
            {},
            h("td", { title: v.name }, v.name),
            h("td", { class: "muted" }, v.driver),
            h("td", {}, v.inUse ? h("span", { class: "badge" }, t.inUse) : h("span", { class: "muted small" }, t.unused)),
            h("td", {}, h("div", { class: "row-actions" }, v.inUse ? null : dangerButton(t.delete, () => call("removeVolume", { name: v.name })))),
          ),
        ),
      ),
    ),
  );
}

// ------------------------------------------------------------------ Docker Hub

async function searchHub(query) {
  state.hubQuery = query.trim();
  state.hubOpen = null;
  save();
  if (!state.hubQuery) {
    state.hub = [];
    return renderHub();
  }
  $("hub").replaceChildren(h("p", { class: "muted" }, t.loading));
  try {
    state.hub = await call("searchHub", { query: state.hubQuery });
  } catch (e) {
    state.hub = [];
    fail(e);
  }
  renderHub();
}

async function openHub(name) {
  state.hubOpen = state.hubOpen === name ? null : name;
  renderHub();
  if (state.hubOpen && !state.hubTags[name]) {
    try {
      state.hubTags[name] = await call("hubTags", { name });
    } catch (e) {
      state.hubTags[name] = e.message;
    }
    renderHub();
  }
}

function renderHub() {
  if (!state.hubQuery) {
    $("hub").replaceChildren(h("p", { class: "empty muted", style: "grid-column:1/-1" }, t.hubHint));
    return;
  }
  if (!state.hub.length) {
    $("hub").replaceChildren(h("p", { class: "empty muted", style: "grid-column:1/-1" }, t.noResults));
    return;
  }
  $("hub").replaceChildren(
    ...state.hub.map((r) => {
      const open = state.hubOpen === r.name;
      const tags = state.hubTags[r.name];
      return h(
        "div",
        { class: `card ${open ? "open" : ""}` },
        h(
          "div",
          { class: "card-head clickable", style: "cursor:pointer", onclick: () => openHub(r.name) },
          h("strong", { title: r.name }, r.name),
          r.official ? h("span", { class: "badge official" }, t.official) : null,
          iconButton("download", `${t.pull} ${r.name}:latest`, () => pull(`${r.name}:latest`)),
        ),
        h("p", {}, r.description || ""),
        h("div", { class: "meta" }, h("span", { html: `${ICON.star} ${compact(r.stars)}` }), r.pulls != null ? h("span", {}, `${compact(r.pulls)} ${t.pulls}`) : null),
        open
          ? h(
              "div",
              { class: "tags" },
              typeof tags === "string"
                ? h("p", { class: "muted" }, tags)
                : !tags
                  ? h("p", { class: "muted" }, t.loading)
                  : h(
                      "table",
                      {},
                      h("thead", {}, h("tr", {}, [t.tags, t.updated, t.size, "", ""].map((x) => h("th", {}, x)))),
                      h(
                        "tbody",
                        {},
                        tags.map((tag) =>
                          h(
                            "tr",
                            {},
                            h("td", {}, h("span", { class: "chip" }, tag.tag)),
                            h("td", { class: "muted" }, ago(tag.updated)),
                            h("td", { class: "muted" }, bytes(tag.size)),
                            h("td", { class: "muted small" }, tag.archs.join(", ")),
                            h("td", {}, h("div", { class: "row-actions" }, iconButton("download", `${t.pull} ${r.name}:${tag.tag}`, () => pull(`${r.name}:${tag.tag}`)))),
                          ),
                        ),
                      ),
                    ),
            )
          : null,
      );
    }),
  );
}

// ------------------------------------------------------------------ ejecutar

function openRun(image) {
  const form = $("run-form");
  form.reset();
  form.image.value = image;
  $("run-dialog").showModal();
}

$("run-cancel").onclick = () => $("run-dialog").close();
$("run-form").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const list = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);
  const env = Object.fromEntries(
    f.env.value
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  try {
    await call("run", {
      image: f.image.value.trim(),
      name: f.name.value.trim() || undefined,
      ports: list(f.ports.value),
      volumes: list(f.volumes.value),
      env,
      command: f.command.value.trim() ? f.command.value.trim().split(/\s+/) : undefined,
    });
    $("run-dialog").close();
    go("containers");
  } catch (err) {
    fail(err);
  }
};

// ------------------------------------------------------------------ en vivo

let changeTimer;
controlcode.on("changed", () => {
  clearTimeout(changeTimer);
  changeTimer = setTimeout(refresh, 150);
});

controlcode.on("activity", (a) => {
  if (a.action === "pull" && a.phase === "start") return;
  const who = a.by === "agent" ? t.agent : t.you;
  const verb = t.acted[a.action] ?? a.action;
  if (a.by === "agent") {
    toast(`${who} ${verb} ${a.target}`, "agent");
    state.flash.add(a.target);
    setTimeout(() => state.flash.delete(a.target), 1700);
  }
});

controlcode.on("log", ({ container, lines }) => {
  if (container !== following || !logsView) return;
  state.logs.push(...lines);
  if (state.logs.length > 5000) state.logs.splice(0, state.logs.length - 5000);
  paintLogs(logsView.pre, logsView.filter.value);
});

controlcode.on("pull", (p) => {
  state.pulls[p.image] = { line: p.line, done: p.done, ok: p.ok };
  renderPulls();
  if (p.done) {
    if (!p.ok) toast(`${t.pullFailed}: ${p.image}`, "error");
    setTimeout(() => {
      if (state.pulls[p.image]?.done) {
        delete state.pulls[p.image];
        renderPulls();
      }
    }, 15000);
  }
});

setInterval(refreshStats, 4000);

// ------------------------------------------------------------------ arranque

async function checkDocker() {
  const status = await call("status").catch((e) => ({ ok: false, error: e.message }));
  $("banner").hidden = status.ok;
  $("banner-text").textContent = `${t.notRunning}: ${status.error ?? ""}`;
  $("engine").textContent = status.ok ? `${status.bin} ${status.version}` : "";
  return status.ok;
}

controlcode.ready.then(async (context) => {
  locale = context.locale || "en";
  t = TEXT[locale.slice(0, 2)] ?? TEXT.en;
  for (const el of document.querySelectorAll("[data-t]")) el.textContent = t[el.dataset.t];
  for (const el of document.querySelectorAll("[data-ph]")) el.placeholder = t[el.dataset.ph];
  for (const el of document.querySelectorAll("[data-icon]")) el.innerHTML = ICON[el.dataset.icon];
  $("filter").placeholder = t.filter;
  $("pull-input").placeholder = t.pullPh;
  $("hub-input").placeholder = t.hubPh;
  $("retry").textContent = t.retry;

  Object.assign(state, controlcode.state.get() ?? {});
  $("only-running").checked = state.onlyRunning;
  $("hub-input").value = state.hubQuery ?? "";

  $("filter").oninput = (e) => {
    state.filter = e.target.value;
    ({ containers: renderContainers, images: renderImages, volumes: renderVolumes })[state.page]?.();
  };
  $("only-running").onchange = (e) => {
    state.onlyRunning = e.target.checked;
    save();
    renderContainers();
  };
  $("pull-button").onclick = () => pull($("pull-input").value).then(() => ($("pull-input").value = "")).catch(fail);
  $("pull-input").onkeydown = (e) => e.key === "Enter" && $("pull-button").click();
  $("hub-form").onsubmit = (e) => {
    e.preventDefault();
    searchHub($("hub-input").value);
  };
  $("retry").onclick = async () => (await checkDocker()) && refresh();

  // Las descargas que ya estaban en curso al abrir la vista.
  for (const image of await call("pulls").catch(() => [])) state.pulls[image] = { line: "…" };
  renderPulls();

  renderNav();
  if (await checkDocker()) {
    await refresh();
    if (state.selected && state.page === "containers") renderDetail();
    if (state.page === "hub" && state.hubQuery) searchHub(state.hubQuery);
    // Para que los contadores de las pestañas estén desde el principio.
    call("images").then((i) => ((state.images = i), renderNav())).catch(() => {});
  }
});
