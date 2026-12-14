import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";

import { useRunsStore } from "@/features/runs/store";
import { useTabsStore } from "@/features/tabs/store";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import { comparablePath } from "@/features/tabs/viewTabs";

import { iosReset, iosStatus, type IosStatus, type MirrorStatus } from "./ipc";

/** Un gesto de un agente, como lo manda el backend. Las posiciones son proporciones (0..1). */
export interface AgentTouch {
  udid: string;
  kind: "tap" | "hold" | "swipe" | "key" | "text";
  x: number | null;
  y: number | null;
  x2: number | null;
  y2: number | null;
  label: string | null;
}

export interface ShownTouch {
  id: number;
  touch: AgentTouch;
  /** El id de la tab o tarea que lo hizo. Da el color. */
  ownerId: string | null;
  ownerLabel: string;
  at: number;
}

/** Cuánto queda a la vista quién hizo un gesto. */
export const TOUCH_MS = 2500;

interface IosState {
  /** `null` = todavía no se preguntó. */
  status: IosStatus | null;
  touches: ShownTouch[];
  /** La orientación de cada simulador que se giró. */
  orientations: Record<string, string>;
  /** La conexión de cada aparato físico. */
  mirrors: Record<string, MirrorStatus>;
  /** `devices`: también qué hay (levanta los servicios de CoreSimulator). */
  refresh: (devices?: boolean) => Promise<IosStatus | null>;
  addTouch: (touch: AgentTouch, ownerId: string | null, ownerLabel: string) => void;
  setOrientation: (udid: string, orientation: string) => void;
  setMirror: (status: MirrorStatus) => void;
}

let nextTouch = 1;

export const useIosStore = create<IosState>((set) => ({
  status: null,
  touches: [],
  orientations: {},
  mirrors: {},
  refresh: async (devices = true) => {
    try {
      const status = await iosStatus(devices);
      set({ status });
      return status;
    } catch (e) {
      console.error("ios_status", e);
      return null;
    }
  },
  addTouch: (touch, ownerId, ownerLabel) => {
    const shown: ShownTouch = { id: nextTouch++, touch, ownerId, ownerLabel, at: Date.now() };
    set((s) => ({ touches: [...s.touches, shown] }));
    setTimeout(() => set((s) => ({ touches: s.touches.filter((t) => t.id !== shown.id) })), TOUCH_MS);
  },
  setOrientation: (udid, orientation) => set((s) => ({ orientations: { ...s.orientations, [udid]: orientation } })),
  setMirror: (status) => set((s) => ({ mirrors: { ...s.mirrors, [status.device]: status } })),
}));

/** Si este equipo puede usar dispositivos Apple: es lo que decide si se ofrece la vista. */
export const useHasIos = () => useIosStore((s) => s.status?.available ?? false);

interface Owner {
  kind?: string;
  id?: string;
}

/** Cómo se llama en la interfaz quien hizo el gesto. */
function ownerLabel(owner: Owner | null | undefined): string {
  if (!owner?.id) return "";
  if (owner.kind === "task") return useRunsStore.getState().tasks.find((t) => t.id === owner.id)?.title ?? owner.id;
  return useTabsStore.getState().tabs.find((t) => t.id === owner.id)?.title ?? owner.id;
}

/**
 * Engancha la ventana a lo que pasa en los dispositivos: los gestos de los agentes, los giros
 * y la conexión de los aparatos físicos. La vista del proyecto aparece sola cuando un agente
 * usa uno, sin sacar a la persona de lo que mira. Devuelve la función para desengancharla.
 */
export function initIosEvents(): () => void {
  const store = useIosStore.getState;
  const unlisteners: Promise<() => void>[] = [];
  iosReset().catch(() => {});
  // Solo si hay Xcode: los dispositivos los pide la vista cuando se abre.
  store().refresh(false);

  unlisteners.push(
    listen<{ cwd: string | null; udid: string }>("ios-agent", ({ payload }) => {
      const cwd = payload.cwd;
      if (!cwd) return;
      // Solo la ventana que tiene ese proyecto: el evento puede llegar a todas.
      const mine = useTabsStore.getState().tabs.some((t) => comparablePath(t.cwd) === comparablePath(cwd));
      if (!mine) return;
      const views = useViewTabsStore.getState();
      const id = views.openIos(cwd, { activate: false });
      const view = useViewTabsStore.getState().views.find((v) => v.id === id);
      if (view?.kind === "ios" && !view.udid) views.updateView(id, { udid: payload.udid });
    }),
    listen<{ touch: AgentTouch; owner: Owner | null }>("ios-touch", ({ payload }) => {
      store().addTouch(payload.touch, payload.owner?.id ?? null, ownerLabel(payload.owner));
    }),
    listen<{ udid: string; orientation: string }>("ios-orientation", ({ payload }) => {
      store().setOrientation(payload.udid, payload.orientation);
    }),
    listen<MirrorStatus>("ios-mirror-status", ({ payload }) => store().setMirror(payload))
  );

  return () => {
    for (const p of unlisteners) p.then((off) => off()).catch(() => {});
  };
}
