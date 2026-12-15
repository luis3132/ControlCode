import type React from "react";
import { create } from "zustand";

import { arrange, hide, moveTo, parsePlacement, EMPTY, type Placement, type Zone } from "@/app/activities/model";
import type { RepoInfo } from "@/features/explorer/types";
import type { RepoGroup } from "@/features/workspaces/workspaceTree";

/**
 * Las actividades: todo lo que tiene un botón en las barras de la app.
 *
 * Las de la app (`core.tsx`) y, cuando existan, las de las extensiones se registran igual,
 * con `registerActivity`. Quien dibuja las barras no conoce a ninguna por su nombre.
 */

/** Lo que el shell ya sabe del workspace activo, para que cada panel no lo vuelva a buscar. */
export interface ActivityContext {
  groups: RepoGroup[];
  /** La carpeta del agente activo. */
  cwd: string | null;
  repo: RepoInfo | null;
}

export interface ActivityBadge {
  count: number;
  variant?: "accent" | "warning";
  /** Alguien te está esperando, no es un simple conteo: late. */
  urgent?: boolean;
  /** Reemplaza al título en el globo mientras haya algo que contar. */
  label?: string;
}

interface ActivityBase {
  /** Único y estable: es lo que se guarda. Las de la app son `core.…`; las de una extensión,
   *  `<editor>.<extensión>.…`. */
  id: string;
  /** Clave de i18n, o el texto tal cual. */
  title: string;
  Icon: React.ComponentType<{ className?: string }>;
  /** La barra donde aparece si la persona no la movió. */
  zone: Zone;
  /** Un atajo: no está en ninguna barra hasta que la persona lo fije (ver `model.ts`). */
  optional?: boolean;
  /** Un hook: se llama en cada dibujo del botón. */
  useBadge?: (ctx: ActivityContext) => ActivityBadge | null;
}

export type Activity = ActivityBase & (
  /** Abre un panel del lado en que está su botón. */
  | { kind: "panel"; Panel: React.ComponentType<ActivityContext> }
  /** Lleva a una pantalla. */
  | { kind: "page"; path: string }
  /** Hace algo. `path` es solo para buscar su atajo de teclado. */
  | { kind: "action"; run: () => void; useActive?: () => boolean; path?: string }
);

const KEY = "cc-activities";

function load(): Placement {
  try {
    return parsePlacement(localStorage.getItem(KEY));
  } catch {
    return EMPTY;
  }
}

interface ActivitiesState {
  activities: Activity[];
  placement: Placement;
  move: (id: string, zone: Zone, index?: number) => void;
  hide: (id: string) => void;
  reset: () => void;
}

export const useActivities = create<ActivitiesState>((set, get) => {
  const save = (placement: Placement) => {
    set({ placement });
    try {
      localStorage.setItem(KEY, JSON.stringify(placement));
    } catch {
      /* no poder recordarlo no es motivo para no moverlo */
    }
  };
  return {
    activities: [],
    placement: load(),
    move: (id, zone, index) => save(moveTo(get().activities, get().placement, id, zone, index)),
    hide: (id) => save(hide(get().activities, get().placement, id)),
    reset: () => save(EMPTY),
  };
});

/** Suma una actividad. Devuelve cómo sacarla; su lugar se recuerda para cuando vuelva. */
export function registerActivity(activity: Activity): () => void {
  useActivities.setState((s) => ({ activities: [...s.activities.filter((a) => a.id !== activity.id), activity] }));
  return () => useActivities.setState((s) => ({ activities: s.activities.filter((a) => a !== activity) }));
}

/** Qué lleva cada barra ahora mismo. */
export function currentZones(): Record<Zone, string[]> {
  const { activities, placement } = useActivities.getState();
  return arrange(activities, placement);
}

export function zoneOf(id: string): Zone | null {
  const found = Object.entries(currentZones()).find(([, ids]) => ids.includes(id));
  return (found?.[0] as Zone | undefined) ?? null;
}
