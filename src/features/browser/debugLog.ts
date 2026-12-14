/**
 * El registro de debug de una tab de navegador: consola, red y cookies, juntando lo que
 * cuenta la página (su runtime) con lo que vio el proxy.
 *
 * Vive en la app y no en la página porque tiene que sobrevivir a las recargas: el error
 * que importa suele ser el de la carga anterior, justo antes de que un redirect se lo
 * lleve. Lógica pura, probada en `tests/debugLog.test.ts`; el store y el panel la usan, y
 * el MCP la formatea para un agente con las mismas funciones.
 */
import type { CookieReport, ProxyNetworkPage, ProxyRequest } from "./ipc";
import type { ConsoleEntry, ConsoleLevel, DebugBatch, NetErrorKind, PageNetworkEntry } from "./protocol";

export interface LoggedConsole extends ConsoleEntry {
  id: number;
  doc: string;
}

export interface LoggedRequest extends PageNetworkEntry {
  id: number;
  doc: string;
}

/** Una dirección nueva: lo que separa una página de la siguiente en el log. */
export interface DocMark {
  id: number;
  doc: string;
  url: string;
  /** Cuándo empezó a cargar. */
  at: number;
  /** Cambió de ruta sin cargar otro documento (una SPA). */
  soft?: boolean;
}

export interface EngineResponse {
  url: string;
  status: number;
  mime: string;
  /** Cuándo terminó de llegar. */
  at: number;
}

export interface DebugLog {
  console: LoggedConsole[];
  docs: DocMark[];
  /** Lo que la página pidió a OTROS orígenes. */
  requests: LoggedRequest[];
  /** Lo que pasó por el proxy (el propio servidor). */
  proxy: ProxyRequest[];
  proxyNext: number;
  /** De qué proxy son `proxy` y `proxyNext`: navegar a otro servidor en la misma tab es
   *  otro proxy, que numera desde cero. */
  proxyOrigin: string | null;
  /** Lo que el motor dice de cada respuesta de una página nativa: ella misma no puede saber el
   *  status de sus imágenes, sus scripts ni el del documento. */
  responses: EngineResponse[];
  /** Consola y documentos comparten numeración: así un cursor sirve para las dos. */
  nextId: number;
}

export const MAX_CONSOLE = 2000;
export const MAX_REQUESTS = 1500;

export const EMPTY_LOG: DebugLog = { console: [], docs: [], requests: [], proxy: [], proxyNext: 0, proxyOrigin: null, responses: [], nextId: 1 };

const tail = <T,>(items: T[], max: number) => (items.length > max ? items.slice(items.length - max) : items);

export function startDocument(log: DebugLog, doc: string, url: string, at: number): DebugLog {
  // Cualquiera y no solo el último: lo que el documento anterior manda al irse puede llegar
  // después de que el nuevo se anuncie, y no es una carga más.
  if (log.docs.some((d) => d.doc === doc)) return log;
  return {
    ...log,
    docs: tail([...log.docs, { id: log.nextId, doc, url, at }], 200),
    nextId: log.nextId + 1,
  };
}

/** Lo que identifica a una pantalla. Los parámetros no: filtrar una lista los cambia con cada
 *  tecla. El ancla tampoco, salvo que sea la ruta (`#/pedidos`). */
function routeOf(url: string): string {
  try {
    const { origin, pathname, hash } = new URL(url);
    return origin + pathname + (/^#!?\//.test(hash) ? hash.split("?")[0] : "");
  } catch {
    return url;
  }
}

/** La página está en `url`. Si es otra pantalla, empieza un tramo nuevo, como con una carga. */
export function changeRoute(log: DebugLog, url: string, at: number): DebugLog {
  const last = log.docs[log.docs.length - 1];
  if (!last || routeOf(last.url) === routeOf(url)) return log;
  return {
    ...log,
    docs: tail([...log.docs, { id: log.nextId, doc: last.doc, url, at: Math.max(at, last.at), soft: true }], 200),
    nextId: log.nextId + 1,
  };
}

/**
 * Solo lo de la dirección en la que está la página, que es lo que muestra el panel (como las
 * DevTools sin "Preserve log"). Nada se borra: el registro entero sigue ahí para "Conservar" y
 * para los agentes, que leen con un cursor. Por hora y no por orden de llegada: la página manda
 * en tandas.
 */
export function sinceNavigation(log: DebugLog): DebugLog {
  const mark = log.docs[log.docs.length - 1];
  if (!mark) return log;
  const now = (e: { at: number; doc?: string }) => e.at >= mark.at && (e.doc === undefined || e.doc === mark.doc);
  return { ...log, docs: [mark], console: log.console.filter(now), requests: log.requests.filter(now), proxy: log.proxy.filter(now) };
}

/** Un mensaje, y cuántas veces seguidas salió. */
export interface ConsoleGroup {
  entry: LoggedConsole;
  count: number;
}

/** Junta los repetidos seguidos: un error en un bucle es un renglón con un número. */
export function groupRepeats(entries: LoggedConsole[]): ConsoleGroup[] {
  const groups: ConsoleGroup[] = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    const same = last && last.entry.text === entry.text && last.entry.level === entry.level && last.entry.kind === entry.kind
      && last.entry.source === entry.source && last.entry.doc === entry.doc && entry.kind !== "input" && entry.kind !== "result";
    if (same) last.count += 1;
    else groups.push({ entry, count: 1 });
  }
  return groups;
}

export function appendBatch(log: DebugLog, batch: DebugBatch): DebugLog {
  if (batch.console.length === 0 && batch.network.length === 0) return log;
  const first = batch.console[0]?.at ?? batch.network[0]?.at ?? Date.now();
  let next = startDocument(log, batch.doc, batch.url, first);
  let id = next.nextId;
  const console = batch.console.map((entry) => ({ ...entry, id: id++, doc: batch.doc }));
  const requests = batch.network.map((entry) => ({ ...entry, id: id++, doc: batch.doc }));
  next = {
    ...next,
    console: tail([...next.console, ...console], MAX_CONSOLE),
    requests: tail([...next.requests, ...requests], MAX_REQUESTS),
    nextId: id,
  };
  return next;
}

/**
 * Suma lo que trajo el proxy. Un pedido que ya estaba vuelve a llegar cuando cambia (le
 * llegó la respuesta, terminó el cuerpo): reemplaza al anterior, no se duplica.
 */
export function appendProxy(log: DebugLog, page: ProxyNetworkPage, origin: string | null = log.proxyOrigin): DebugLog {
  // Otro servidor: lo anotado era del proxy anterior, con otra numeración. Mezclarlo daría
  // dos `p1` distintos, y el detalle de uno se buscaría en el proxy del otro.
  if (origin !== log.proxyOrigin) log = { ...log, proxy: [], proxyNext: 0, proxyOrigin: origin };
  if (page.entries.length === 0 && page.next === log.proxyNext) return log;
  if (page.entries.length === 0) return { ...log, proxyNext: Math.max(log.proxyNext, page.next) };
  const bySeq = new Map(log.proxy.map((e) => [e.seq, e]));
  for (const entry of page.entries) {
    const known = bySeq.get(entry.seq);
    // Dos lecturas que se pisan (el panel y un agente) pueden traer una versión vieja
    // después de una nueva.
    if (!known || (known.rev ?? 0) <= (entry.rev ?? 0)) bySeq.set(entry.seq, entry);
  }
  const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return { ...log, proxy: tail(merged, MAX_REQUESTS), proxyNext: Math.max(log.proxyNext, page.next) };
}

export function addResponse(log: DebugLog, { url, status, mime, at }: EngineResponse): DebugLog {
  if (status === 0) return log;
  return { ...log, responses: tail([...log.responses, { url, status, mime, at }], MAX_REQUESTS) };
}

/** Lejos de esto, la respuesta es de otro pedido a la misma dirección. */
const SAME_RESPONSE_MS = 2000;

/** La respuesta de este pedido: la de su dirección que llegó cuando él terminó. El motor y la
 *  página lo cuentan por separado, así que la hora es lo único que los une. */
export function responseOf(responses: EngineResponse[], e: PageNetworkEntry): EngineResponse | undefined {
  const end = e.at + (e.durationMs ?? 0);
  let best: EngineResponse | undefined;
  for (const r of responses) {
    if (r.url !== e.url || Math.abs(r.at - end) > SAME_RESPONSE_MS) continue;
    if (!best || Math.abs(r.at - end) < Math.abs(best.at - end)) best = r;
  }
  return best;
}

export function clearConsole(log: DebugLog): DebugLog {
  return { ...log, console: [], docs: log.docs.slice(-1) };
}

export function clearNetwork(log: DebugLog): DebugLog {
  return { ...log, requests: [], proxy: [], responses: [] };
}

/** Errores y avisos de la dirección actual: los de páginas anteriores ya no dicen cómo está
 *  la que se ve. */
export function currentCounts(log: DebugLog): { errors: number; warnings: number } {
  const mark = log.docs[log.docs.length - 1];
  let errors = 0;
  let warnings = 0;
  for (const entry of log.console) {
    if (mark && (entry.at < mark.at || entry.doc !== mark.doc)) continue;
    if (entry.level === "error") errors += 1;
    else if (entry.level === "warn") warnings += 1;
  }
  return { errors, warnings };
}

// ── Red ─────────────────────────────────────────────────────────

export type RequestType = "document" | "script" | "style" | "image" | "font" | "fetch" | "websocket" | "media" | "other";

export interface RequestRow {
  /** `p<seq>` si lo vio el proxy, `g<id>` si la página. Es lo que se le pasa a un agente
   *  para pedir el detalle. */
  key: string;
  at: number;
  method: string;
  url: string;
  status: number | null;
  statusText: string | null;
  type: RequestType;
  ttfbMs: number | null;
  durationMs: number | null;
  size: number | null;
  error: string | null;
  errorKind: NetErrorKind | null;
  contentType: string | null;
  /** Todavía no terminó. */
  pending: boolean;
  /** Cambia cuando cambia el pedido: sirve para volver a traer su detalle. */
  version: number;
  /** Quién lo vio: el proxy (mismo servidor) o la página (otro origen). */
  via: "proxy" | "page";
}

const EXTENSIONS: [RegExp, RequestType][] = [
  [/\.(m?js|cjs|jsx|tsx?|vue|svelte)$/i, "script"],
  [/\.(css|scss|sass|less)$/i, "style"],
  [/\.(png|jpe?g|gif|webp|avif|svg|ico|bmp)$/i, "image"],
  [/\.(woff2?|ttf|otf|eot)$/i, "font"],
  [/\.(mp4|webm|ogg|mp3|wav|m4a)$/i, "media"],
  [/\.html?$/i, "document"],
];

export function typeOf(contentType: string | null | undefined, url: string, websocket = false): RequestType {
  if (websocket) return "websocket";
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    /* ya es una ruta */
  }
  // La extensión manda sobre el content-type: un `/logo.png` que da 404 llega como
  // `text/html` o `text/plain`, y listarlo como documento o fetch escondería qué faltó.
  const byExtension = EXTENSIONS.find(([re]) => re.test(path))?.[1];
  if (byExtension) return byExtension;
  const ct = (contentType ?? "").toLowerCase();
  if (ct.startsWith("text/html")) return "document";
  if (ct.includes("javascript") || ct.includes("ecmascript")) return "script";
  if (ct.startsWith("text/css")) return "style";
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("font/") || ct.includes("font-woff")) return "font";
  if (ct.startsWith("video/") || ct.startsWith("audio/")) return "media";
  if (ct.includes("json") || ct.includes("xml") || ct.startsWith("text/plain") || ct.includes("event-stream")) return "fetch";
  return "other";
}

const INITIATOR: Record<string, RequestType> = {
  fetch: "fetch", xhr: "fetch", xmlhttprequest: "fetch", beacon: "fetch", script: "script",
  link: "style", css: "style", img: "image", image: "image", video: "media", audio: "media",
};

function pageType(e: LoggedRequest, response: EngineResponse | undefined): RequestType {
  if (e.type === "document") return "document";
  // Un `<link>` puede traer una hoja de estilos, un ícono o una fuente: si se sabe qué llegó, manda.
  const any = e.type === "link" || e.type === "css";
  if (any && (response || /\.\w+$/.test(e.url))) return typeOf(response?.mime, e.url);
  return INITIATOR[e.type] ?? typeOf(response?.mime, e.url);
}

export function requestRows(log: DebugLog): RequestRow[] {
  const byUrl = new Map<string, EngineResponse[]>();
  for (const r of log.responses) {
    const known = byUrl.get(r.url);
    if (known) known.push(r);
    else byUrl.set(r.url, [r]);
  }
  const rows: RequestRow[] = [
    ...log.proxy.map((e): RequestRow => ({
      key: `p${e.seq}`, at: e.at, method: e.method, url: e.url, status: e.status, statusText: e.statusText ?? null,
      type: typeOf(e.contentType, e.url, e.websocket), ttfbMs: e.ttfbMs ?? null, durationMs: e.durationMs, size: e.size,
      error: e.error, errorKind: e.errorKind ?? null, contentType: e.contentType,
      // Una entrada vieja (sin `finished`) ya había terminado: el proxy anotaba al final.
      pending: e.finished === false && !e.error, version: e.rev ?? 0, via: "proxy",
    })),
    ...log.requests.map((e): RequestRow => {
      const response = responseOf(byUrl.get(e.url) ?? [], e);
      return {
        key: `g${e.id}`, at: e.at, method: e.method, url: e.url,
        status: e.status ?? response?.status ?? null, statusText: e.statusText ?? null,
        type: pageType(e, response),
        ttfbMs: e.ttfbMs ?? null, durationMs: e.durationMs, size: e.size,
        error: e.error ?? null, errorKind: e.errorKind ?? null,
        contentType: e.responseBody?.contentType ?? e.responseHeaders?.find((h) => h.name === "content-type")?.value
          ?? response?.mime ?? null,
        pending: false, version: 0, via: "page",
      };
    }),
  ];
  return rows.sort((a, b) => a.at - b.at);
}

export function isFailed(row: RequestRow): boolean {
  return row.error !== null || (row.status !== null && row.status >= 400);
}

export function filterRequests(
  rows: RequestRow[],
  { text, type, failedOnly }: { text: string; type: RequestType | "all"; failedOnly: boolean }
): RequestRow[] {
  const needle = text.trim().toLowerCase();
  return rows.filter((r) => (type === "all" || r.type === type)
    && (!failedOnly || isFailed(r))
    && (!needle || r.url.toLowerCase().includes(needle) || String(r.status ?? "").startsWith(needle)));
}

// ── Cookies ─────────────────────────────────────────────────────

export interface CookieRow {
  name: string;
  value: string;
  path: string | null;
  /** `null` = no se sabe (nadie vio el `Set-Cookie`). */
  httpOnly: boolean | null;
  secure: boolean | null;
  sameSite: string | null;
  expiresAt: number | null;
  /** El navegador se la mandó al servidor en el último pedido. */
  sent: boolean;
  /** `document.cookie` la ve. */
  visibleToPage: boolean;
}

/**
 * Junta las tres miradas sobre las cookies: lo que la página ve, lo que el servidor puso
 * y lo que el navegador le devuelve. Las diferencias entre las tres son justamente los
 * bugs: una cookie que el servidor puso y el navegador no manda (Path, Secure, SameSite).
 */
export function mergeCookies(pageCookies: { name: string; value: string }[], report: CookieReport | null): CookieRow[] {
  const sentNames = new Set(report?.sent?.cookies.map((c) => c.name) ?? []);
  const pageByName = new Map(pageCookies.map((c) => [c.name, c.value]));
  const rows: CookieRow[] = [];
  const seen = new Set<string>();

  for (const c of report?.set ?? []) {
    seen.add(c.name);
    rows.push({
      name: c.name, value: pageByName.get(c.name) ?? c.value, path: c.path, httpOnly: c.httpOnly, secure: c.secure,
      sameSite: c.sameSite, expiresAt: c.expiresAt, sent: sentNames.has(c.name), visibleToPage: pageByName.has(c.name),
    });
  }
  for (const c of pageCookies) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    rows.push({
      name: c.name, value: c.value, path: null, httpOnly: false, secure: null, sameSite: null, expiresAt: null,
      sent: sentNames.has(c.name), visibleToPage: true,
    });
  }
  for (const c of report?.sent?.cookies ?? []) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    // Llega al servidor pero la página no la ve: es HttpOnly, aunque su Set-Cookie sea de
    // antes de que la app empezara a mirar.
    rows.push({
      name: c.name, value: c.value, path: null, httpOnly: true, secure: null, sameSite: null, expiresAt: null,
      sent: true, visibleToPage: false,
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

// ── Formato ─────────────────────────────────────────────────────

export function formatBytes(n: number | null): string {
  if (n === null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatClock(at: number): string {
  const d = new Date(at);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

const LEVELS_FOR: Record<"all" | "errors" | "warnings", ConsoleLevel[] | null> = {
  all: null,
  errors: ["error"],
  warnings: ["error", "warn"],
};

/**
 * La consola para un agente: una línea por mensaje, las cargas de página como
 * separadores, y un cursor para pedir solo lo nuevo la próxima vez.
 */
export function consoleForAgent(
  log: DebugLog,
  { since = 0, level = "all", limit = 100 }: { since?: number; level?: "all" | "errors" | "warnings"; limit?: number }
): { text: string; next: number } {
  const levels = LEVELS_FOR[level];
  const entries = log.console.filter((e) => e.id > since && (!levels || levels.includes(e.level)));
  const shown = entries.slice(-limit);
  // De las cargas anteriores al primer mensaje mostrado solo va la última: dice en qué
  // página se logueó, sin arrastrar las recargas cuyos mensajes quedaron afuera.
  const firstShown = shown[0]?.id;
  const allMarks = log.docs.filter((d) => d.id > since);
  const marks = firstShown === undefined ? allMarks : [
    ...allMarks.filter((d) => d.id < firstShown).slice(-1),
    ...allMarks.filter((d) => d.id > firstShown),
  ];

  const items: { id: number; line: string }[] = [
    ...marks.map((d) => ({ id: d.id, line: `── ${formatClock(d.at)} ${d.soft ? "cambió de ruta" : "página cargada"}: ${d.url} ──` })),
    ...shown.map((e) => {
      const prefix = e.kind === "exception" ? "Uncaught " : "";
      let line = `${formatClock(e.at)} ${e.level.toUpperCase().padEnd(5)} ${prefix}${e.text}`;
      if (e.source) line += `  (${e.source})`;
      if (e.stack && e.kind !== "console") {
        // Los marcos del propio runtime (el envoltorio de la consola) no son código del proyecto.
        const frames = e.stack.split("\n").map((l) => l.trim())
          .filter((l) => l && !e.text.includes(l) && !l.includes("/__controlcode__/")).slice(0, 4);
        line += frames.map((f) => `\n      ${f}`).join("");
      }
      return { id: e.id, line };
    }),
  ].sort((a, b) => a.id - b.id);

  const omitted = entries.length - shown.length;
  const lines = items.map((i) => i.line);
  if (omitted > 0) lines.unshift(`… ${omitted} mensajes anteriores omitidos (pasá limit para ver más)`);
  const next = log.nextId - 1;
  return { text: lines.length ? lines.join("\n") : "(sin mensajes de consola)", next };
}

export function networkForAgent(
  rows: RequestRow[],
  { since = 0, failedOnly = false, limit = 80 }: { since?: number; failedOnly?: boolean; limit?: number }
): { text: string; next: number } {
  const fresh = rows.filter((r) => r.at > since && (!failedOnly || isFailed(r)));
  const shown = fresh.slice(-limit);
  const lines = shown.map((r) => {
    const status = r.error ? `ERR` : r.pending ? "…" : String(r.status ?? "—");
    const extra = [r.durationMs !== null ? `${r.durationMs}ms` : null, r.size !== null ? formatBytes(r.size) : null]
      .filter(Boolean).join(" ");
    const failure = r.error ? `  — ${r.errorKind ? `${r.errorKind}: ` : ""}${r.error}` : "";
    return `${formatClock(r.at)} [${r.key}] ${r.method.padEnd(6)} ${status.padEnd(3)} ${r.type.padEnd(9)} ${r.url}${extra ? `  ${extra}` : ""}${failure}`;
  });
  if (fresh.length > shown.length) lines.unshift(`… ${fresh.length - shown.length} pedidos anteriores omitidos`);
  const next = rows.length ? Math.max(since, ...rows.map((r) => r.at)) : since;
  return { text: lines.length ? lines.join("\n") : failedOnly ? "(ningún pedido falló)" : "(sin pedidos)", next };
}
