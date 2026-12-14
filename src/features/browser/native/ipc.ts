/** Las páginas nativas del navegador. Ver `src-tauri/src/pages`. */
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import type { ServerCookie } from "../ipc";
import type { AppMessage } from "../protocol";
import type { Place } from "./surface";

export type PageShortcut =
  | "newTab" | "closeTab" | "nextTab" | "previousTab" | "address" | "find" | "reload" | "back" | "forward"
  | "zoomIn" | "zoomOut" | "zoomReset" | "devtools";

/** Lo que le pasa a una página (ver `Event` en `pages/model.rs`). */
export type PageEvent =
  | { kind: "url"; url: string }
  | { kind: "title"; title: string }
  /** El ícono del sitio, un PNG en base64. */
  | { kind: "icon"; png: string }
  | { kind: "load"; loading: boolean }
  | { kind: "progress"; value: number }
  | { kind: "history"; back: boolean; forward: boolean }
  | { kind: "message"; message: unknown }
  | { kind: "newTab"; url: string; adopt: string | null; background: boolean }
  | { kind: "external"; url: string }
  | { kind: "download"; path: string; ok: boolean }
  | { kind: "shortcut"; shortcut: PageShortcut }
  | { kind: "response"; url: string; status: number; mime: string }
  | { kind: "focus" }
  | { kind: "closed" }
  | { kind: "crashed" };

const listeners = new Map<string, (event: PageEvent) => void>();
/** Lo que pasó antes de que hubiera quien escuche: una página que abrió otra ya está cargando
 *  cuando su tab se monta, y su título y su primer mensaje no se repiten. */
const early = new Map<string, PageEvent[]>();
let supported = false;
let clickThrough = true;

/** ¿Las páginas son nativas? Si no, el navegador usa el proxy. Se sabe desde el arranque. */
export const nativePages = () => supported;

/** ¿Una página que no recibe el mouse se lo deja a la app? En Windows no se puede. */
export const pagesClickThrough = () => clickThrough;

/** Una vez por ventana, antes de mostrar nada. */
export async function initNativePages(): Promise<void> {
  const support = await invoke<{ clickThrough: boolean } | null>("pages_supported");
  if (!support) return;
  clickThrough = support.clickThrough;
  // Si la interfaz se recargó, las páginas de antes siguen abiertas y ya no son de nadie.
  await invoke("pages_reset");
  await getCurrentWebviewWindow().listen<PageEvent & { id: string }>("page-event", ({ payload }) => {
    const handler = listeners.get(payload.id);
    if (handler) handler(payload);
    else early.set(payload.id, [...(early.get(payload.id) ?? []), payload].slice(-200));
  });
  supported = true;
}

export function onPageEvent(id: string, handler: (event: PageEvent) => void): () => void {
  listeners.set(id, handler);
  for (const event of early.get(id) ?? []) handler(event);
  early.delete(id);
  return () => {
    if (listeners.get(id) === handler) listeners.delete(id);
  };
}

/** Los cierres pendientes: si la tab se vuelve a montar enseguida (React en desarrollo, o un
 *  cambio de padre), la página no se llega a cerrar. */
const closing = new Map<string, ReturnType<typeof setTimeout>>();

export function openPage(id: string, url: string, script: string): Promise<void> {
  clearTimeout(closing.get(id));
  closing.delete(id);
  return invoke("pages_open", { id, url, script });
}

export function closePage(id: string): void {
  clearTimeout(closing.get(id));
  closing.set(id, setTimeout(() => {
    closing.delete(id);
    early.delete(id);
    invoke("pages_close", { id }).catch(() => undefined);
  }, 0));
}

export const placePage = (id: string, place: Place) => invoke<void>("pages_place", { id, place });
export const navigatePage = (id: string, url: string) => invoke<void>("pages_navigate", { id, url });
/** -1 atrás, 1 adelante, 0 recargar. */
export const pageHistory = (id: string, delta: -1 | 0 | 1) => invoke<void>("pages_history", { id, delta });
export const stopPage = (id: string) => invoke<void>("pages_stop", { id });
/** Le da el teclado a la página, o se lo saca. */
export const focusPage = (id: string, on: boolean) => invoke<void>("pages_focus", { id, on });
export const postToPage = (id: string, message: AppMessage) => invoke<void>("pages_post", { id, message });
export const pageDevtools = (id: string) => invoke<void>("pages_devtools", { id });
export const findInPage = (id: string, text: string, forward = true) => invoke<void>("pages_find", { id, text, forward });
/** Que el motor cuente las respuestas de lo que pide la página. */
export const watchPage = (id: string, on: boolean) => invoke<void>("pages_watch", { id, on });
export const setPageScript = (id: string, script: string) => invoke<void>("pages_script", { id, script });
export const deletePageCookies = (id: string, url: string, name?: string) =>
  invoke<void>("pages_delete_cookies", { id, url, name: name ?? null });

type PageCookie = Pick<ServerCookie, "name" | "value" | "path" | "httpOnly" | "secure" | "expiresAt">;
export const pageCookies = (id: string, url: string) => invoke<PageCookie[]>("pages_cookies", { id, url });

/** La foto de la página, aunque no esté a la vista. */
export async function capturePage(id: string): Promise<ArrayBuffer> {
  const png = await invoke<ArrayBuffer | number[]>("pages_capture", { id });
  return png instanceof ArrayBuffer ? png : new Uint8Array(png).buffer;
}
