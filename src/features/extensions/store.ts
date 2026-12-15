import { listen } from "@tauri-apps/api/event";
import { AlertaToast } from "neogestify-ui-components";
import { create } from "zustand";

import type { FrameTarget } from "./bridge";
import { badgeKey, shouldDeliver } from "./bridge";
import { extViews } from "./ipc";
import type { ExtBadge, ExtBadgeEvent, ExtNotify, ExtViews, UiEmit } from "./types";

/**
 * Las vistas de las extensiones activas, por carpeta, y los avisos que manda el backend.
 *
 * Se vuelven a pedir cuando algo cambia (`ext-changed`: una extensión registrada, activada o
 * quitada desde la app o desde `ccode ext`), así la barra y las tabs muestran lo de ahora.
 */
interface ExtensionsState {
  /** Por la carpeta tal cual la usa la interfaz. */
  byCwd: Record<string, ExtViews>;
  /** Sube con cada `ext-changed`: la página de extensiones vuelve a pedir la lista. */
  version: number;
  /** Los globos de los botones, por `badgeKey`. */
  badges: Record<string, ExtBadge>;
  load: (cwd: string) => Promise<void>;
}

export const useExtensionsStore = create<ExtensionsState>((set, get) => ({
  byCwd: {},
  version: 0,
  badges: {},
  load: async (cwd) => {
    try {
      const views = await extViews(cwd);
      // La lista trae los globos de ahora: así los ve también una ventana que recién abre.
      const badges = { ...get().badges };
      for (const v of views.views) {
        const key = badgeKey(v.extensionId, v.global ? "" : views.workspace, v.viewId);
        if (v.badge) badges[key] = v.badge;
        else delete badges[key];
      }
      set((s) => ({ byCwd: { ...s.byCwd, [cwd]: views }, badges }));
    } catch (e) {
      // Sin la lista, no hay vistas que mostrar: lo de la app sigue igual.
      console.error("[extensiones]", e);
      if (!get().byCwd[cwd]) set((s) => ({ byCwd: { ...s.byCwd, [cwd]: { workspace: "", views: [] } } }));
    }
  },
}));

/** Una vista montada y cómo hacerle llegar un aviso. */
interface Frame {
  target: FrameTarget;
  deliver: (event: string, data: unknown) => void;
}

const frames = new Set<Frame>();

/** La vista se anota para recibir los `ui/emit` de su extensión. Devuelve cómo borrarse. */
export function registerFrame(frame: Frame): () => void {
  frames.add(frame);
  return () => frames.delete(frame);
}

/** Reparte un `ui/emit` a las vistas que les toca. */
export function dispatchUiEmit(emit: UiEmit): void {
  for (const frame of frames) if (shouldDeliver(frame.target, emit)) frame.deliver(emit.event, emit.data);
}

let started = false;

/** Una vez por ventana: los eventos del backend de extensiones. */
export function startExtensionEvents(): void {
  if (started) return;
  started = true;
  void listen<UiEmit>("ext-ui-emit", (e) => dispatchUiEmit(e.payload));
  void listen<ExtNotify>("ext-notify", (e) => {
    const { extensionId, message, level } = e.payload;
    const name = Object.values(useExtensionsStore.getState().byCwd)
      .flatMap((w) => w.views)
      .find((v) => v.extensionId === extensionId)?.extensionName ?? extensionId;
    void AlertaToast(name, message, level, level === "error" ? 8000 : 5000);
  });
  void listen<ExtBadgeEvent>("ext-badge", (e) => {
    const { extensionId, workspace, view, badge } = e.payload;
    const key = badgeKey(extensionId, workspace, view);
    useExtensionsStore.setState((s) => {
      const badges = { ...s.badges };
      if (badge) badges[key] = badge;
      else delete badges[key];
      return { badges };
    });
  });
  void listen("ext-changed", () => {
    const { byCwd, load } = useExtensionsStore.getState();
    useExtensionsStore.setState((s) => ({ version: s.version + 1 }));
    for (const cwd of Object.keys(byCwd)) void load(cwd);
  });
}

// ── `ui.openView`: lo que una vista le manda a otra que quizás todavía no cargó ──

/** Una vista de pestaña en una carpeta. */
export const openKey = (extensionId: string, viewId: string, cwd: string) => `${extensionId}|${viewId}|${cwd}`;

const pendingOpens = new Map<string, unknown[]>();
const readyViews = new Map<string, (data: unknown) => void>();

/** Le hace llegar `data` (como evento `view.open`) a esa vista: ya, si está cargada; si no,
 *  apenas cargue. */
export function deliverOpen(key: string, data: unknown): void {
  const deliver = readyViews.get(key);
  if (deliver) return deliver(data);
  pendingOpens.set(key, [...(pendingOpens.get(key) ?? []), data]);
}

/** La vista ya recibió su `init`. Devuelve cómo borrarse. */
export function viewReady(key: string, deliver: (data: unknown) => void): () => void {
  readyViews.set(key, deliver);
  const queued = pendingOpens.get(key) ?? [];
  pendingOpens.delete(key);
  for (const data of queued) deliver(data);
  return () => {
    if (readyViews.get(key) === deliver) readyViews.delete(key);
  };
}
