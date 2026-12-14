/**
 * Respuestas simuladas en una página nativa: sin proxy de por medio, las contesta la propia
 * página. Solo alcanza a `fetch` y XHR —que es lo que usa una API—; una imagen o el HTML van
 * siempre al servidor. Las reglas son las mismas que las del proxy (`preview/mocks.rs`).
 */

export interface PageMock {
  id: string;
  method: string | null;
  url: string;
  status: number;
  body: string;
  contentType: string | null;
  delayMs: number;
  times: number | null;
  hits: number;
}

/** `*\/api/*` contra `/api/login?x=1`. Sin comodín, alcanza con que aparezca. */
export function matchesUrl(pattern: string, url: string): boolean {
  if (!pattern) return false;
  if (!pattern.includes("*")) return url.includes(pattern);
  const escaped = pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${escaped}$`, "s").test(url);
}

/** La regla que contesta este pedido: la última que se agregó, entre las que todavía valen. */
export function mockFor(mocks: PageMock[], method: string, href: string): PageMock | undefined {
  let path = href;
  try {
    const url = new URL(href);
    path = url.pathname + url.search;
  } catch {
    /* ya es una ruta */
  }
  return [...mocks].reverse().find((m) => (m.method === null || m.method === method)
    && (m.times === null || m.hits < m.times)
    && (matchesUrl(m.url, path) || matchesUrl(m.url, href)));
}

/** El tipo que se dijo; si no, JSON cuando lo parece, que es lo que casi siempre es. */
export function mockType(mock: PageMock): string {
  if (mock.contentType) return mock.contentType;
  const start = mock.body.trimStart()[0];
  if (start === "{" || start === "[") return "application/json; charset=utf-8";
  return start === "<" ? "text/html; charset=utf-8" : "text/plain; charset=utf-8";
}

/** Los estados que no admiten cuerpo: `new Response("", { status: 204 })` tira. */
const NO_BODY = new Set([101, 204, 205, 304]);

export function mockResponse(mock: PageMock): Response {
  // `Response` no acepta menos de 200; un 1xx simulado no lo usa nadie de verdad.
  const status = Math.max(200, mock.status);
  return new Response(NO_BODY.has(status) ? null : mock.body, { status, headers: { "content-type": mockType(mock) } });
}

/** Le contesta a un XHR ya enviado, sin que haya salido nada a la red. */
export function answerXhr(xhr: XMLHttpRequest, mock: PageMock, url: string): void {
  const type = mockType(mock);
  const give = (name: string, value: unknown) => Object.defineProperty(xhr, name, { configurable: true, get: () => value });
  give("readyState", 4);
  give("status", mock.status);
  give("statusText", "");
  give("responseURL", url);
  let response: unknown = mock.body;
  if (xhr.responseType === "json") {
    try { response = JSON.parse(mock.body); } catch { response = null; }
  } else if (xhr.responseType === "blob") response = new Blob([mock.body], { type });
  else if (xhr.responseType === "arraybuffer") response = new TextEncoder().encode(mock.body).buffer;
  give("response", response);
  if (xhr.responseType === "" || xhr.responseType === "text") give("responseText", mock.body);
  xhr.getResponseHeader = (name) => (name.toLowerCase() === "content-type" ? type : null);
  xhr.getAllResponseHeaders = () => `content-type: ${type}\r\n`;
  xhr.dispatchEvent(new Event("readystatechange"));
  xhr.dispatchEvent(new ProgressEvent("load"));
  xhr.dispatchEvent(new ProgressEvent("loadend"));
}
