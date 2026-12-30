/**
 * El puente entre la app y la vista de una extensión, sin React: lógica pura, probada en
 * `tests/bridge.test.ts`.
 *
 * La vista corre en un iframe sin `allow-same-origin`: no ve la app ni Tauri. Todo lo que
 * pide llega por `postMessage` (ver `src-tauri/src/extensions/assets/bridge.js`) y acá se
 * decide qué hacer. Quién es la vista lo sabe la app —por el iframe del que vino el
 * mensaje—, nunca lo que diga el mensaje.
 */

import type { UiEmit } from "./types";

/** Lo que la app sabe de la vista y le cuenta al arrancar. */
export interface ViewContext {
  extensionId: string;
  viewId: string;
  /** La carpeta del proyecto. */
  workspace: string;
  locale: string;
}

export type Theme = Record<string, string>;

/** Un mensaje del puente: los demás `postMessage` (de otras librerías) no son nuestros. */
export function isBridgeMessage(data: unknown): data is { __ccext: 1; kind: string } & Record<string, unknown> {
  return typeof data === "object" && data !== null && (data as { __ccext?: unknown }).__ccext === 1
    && typeof (data as { kind?: unknown }).kind === "string";
}

export interface BridgeDeps {
  context: ViewContext;
  getState: () => unknown;
  setState: (state: unknown) => void;
  theme: () => Theme;
  /** Al backend de la extensión (`ui/call`). */
  call: (method: string, params: unknown) => Promise<unknown>;
  /** A la API del host (`ext_ui_host`). */
  host: (method: string, params: unknown) => Promise<unknown>;
  /** `editor.open`: lo resuelve la app. `path` ya está adentro del proyecto. */
  openFile: (path: string, line?: number) => void;
  /** `ui.openView`: abre (o trae al frente) otra vista de pestaña de la misma extensión y le
   *  pasa `data`. Falla si no existe o no es de pestaña. */
  openView: (viewId: string, data: unknown) => void;
  /** Ya le llegó el `init`: desde acá puede recibir eventos. */
  ready: () => void;
  /** A la vista. */
  post: (message: Record<string, unknown>) => void;
}

const reply = (deps: BridgeDeps, id: unknown, work: () => Promise<unknown>) => {
  work().then(
    (result) => deps.post({ __ccext: 1, kind: "reply", id, result: result ?? null }),
    (e: unknown) => deps.post({ __ccext: 1, kind: "reply", id, error: e instanceof Error ? e.message : String(e) }),
  );
};

/** Atiende un mensaje de la vista. Lo que no se entiende se ignora: no es un error de la app. */
export function handleViewMessage(data: unknown, deps: BridgeDeps): void {
  if (!isBridgeMessage(data)) return;
  const method = typeof data.method === "string" ? data.method : "";
  switch (data.kind) {
    case "hello":
      deps.post({ __ccext: 1, kind: "init", context: deps.context, state: deps.getState() ?? null, theme: deps.theme() });
      deps.ready();
      return;
    case "state":
      deps.setState(data.state);
      return;
    case "call":
      reply(deps, data.id, () => (method ? deps.call(method, data.params ?? {}) : Promise.reject(new Error("falta el método"))));
      return;
    case "host":
      reply(deps, data.id, async () => {
        if (method === "ui.openView") {
          const params = (data.params ?? {}) as { view?: unknown; data?: unknown };
          if (typeof params.view !== "string" || !params.view) throw new Error("ui.openView: falta la vista");
          deps.openView(params.view, params.data ?? null);
          return null;
        }
        if (method !== "editor.open") return deps.host(method, data.params ?? {});
        const params = (data.params ?? {}) as { path?: unknown; line?: unknown };
        const path = typeof params.path === "string" ? resolveInside(deps.context.workspace, params.path) : null;
        if (!path) throw new Error("editor.open: la ruta tiene que estar adentro del proyecto");
        deps.openFile(path, typeof params.line === "number" && params.line > 0 ? Math.floor(params.line) : undefined);
        return null;
      });
      return;
  }
}

/** `path` (relativa a `root`, o absoluta) si queda adentro de `root`; `null` si no. */
export function resolveInside(root: string, path: string): string | null {
  const windows = /^[A-Za-z]:/.test(root) || root.includes("\\");
  const sep = windows ? "\\" : "/";
  const split = (p: string) => p.split(/[\\/]+/).filter(Boolean);
  const absolute = /^([A-Za-z]:)?[\\/]/.test(path);
  const base = split(root);
  const parts = absolute ? split(path) : [...base, ...split(path)];
  const out: string[] = [];
  for (const part of parts) {
    if (part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (out.length < base.length || !base.every((p, i) => same(p, out[i]))) return null;
  const lead = windows ? "" : "/";
  return lead + out.join(sep);
}

/** Una vista montada, para saber a quién le llega cada `ui/emit`. */
export interface FrameTarget {
  extensionId: string;
  viewId: string;
  /** La clave comparable del workspace de la ventana (la que da `ext_views`). */
  workspace: string;
  global: boolean;
}

/** ¿Este aviso es para esta vista? De su extensión, de su workspace (o de su proceso único
 *  si es global) y, si nombra una vista, de esa. */
export function shouldDeliver(frame: FrameTarget, emit: UiEmit): boolean {
  if (frame.extensionId !== emit.extensionId) return false;
  if (emit.view && emit.view !== frame.viewId) return false;
  return frame.global ? emit.workspace === "" : emit.workspace === frame.workspace;
}

/** Las variables de la app que se le pasan a una vista. `read` devuelve el valor de una
 *  variable CSS del documento (vacío si no existe). */
export function buildTheme(dark: boolean, read: (name: string) => string, fonts: { sans: string; mono: string }): Theme {
  const v = (name: string, fallback: string) => read(name).trim() || fallback;
  return dark
    ? {
      "--cc-scheme": "dark",
      "--cc-bg": v("--color-surface", "#1c1c1e"),
      "--cc-bg-soft": v("--color-surface-raised", "#2c2c2e"),
      "--cc-fg": v("--color-gray-50", "#fafafa"),
      "--cc-fg-muted": v("--color-gray-400", "#a1a1aa"),
      "--cc-accent": v("--color-accent-400", "#60a5fa"),
      "--cc-accent-fg": "#ffffff",
      "--cc-border": "rgba(255, 255, 255, 0.1)",
      "--cc-font": fonts.sans,
      "--cc-font-mono": fonts.mono,
    }
    : {
      "--cc-scheme": "light",
      "--cc-bg": v("--color-gray-50", "#fafafa"),
      "--cc-bg-soft": "#ffffff",
      "--cc-fg": v("--color-gray-900", "#18181b"),
      "--cc-fg-muted": v("--color-gray-500", "#71717a"),
      "--cc-accent": v("--color-accent-600", "#2563eb"),
      "--cc-accent-fg": "#ffffff",
      "--cc-border": v("--color-gray-200", "#e4e4e7"),
      "--cc-font": fonts.sans,
      "--cc-font-mono": fonts.mono,
    };
}

/** El id del botón de una vista en las barras: `<editor>.<extensión>.<vista>`. */
export function viewActivityId(extensionId: string, viewId: string): string {
  return `${extensionId}.${viewId}`;
}

/** La barra de fábrica del botón de una vista, en las zonas de la app. */
export function viewZone(zone: string | null | undefined): "left" | "right" | "top" | "bottom" {
  return zone === "right" || zone === "top" || zone === "bottom" ? zone : "left";
}

/** Una vista de pestaña sin `zone` es un atajo que se fija a mano; una lateral siempre tiene
 *  botón, que es la única forma de abrirla. */
export function isOptionalButton(view: { location: string; zone?: string | null }): boolean {
  return view.location === "tab" && !view.zone;
}

/** La clave de un globo: el de un backend global vale en cualquier carpeta. */
export function badgeKey(extensionId: string, workspace: string, viewId: string): string {
  return `${extensionId}|${workspace}|${viewId}`;
}

/** Un SVG como `data:`, para usarlo de máscara sin depender de CORS. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
