import { useMemo } from "react";

import { arrange, sideOf, type Side, type Zone } from "@/app/activities/model";
import { currentZones, useActivities, zoneOf, type Activity } from "@/app/activities/registry";
import { useUiStore } from "@/app/uiStore";

/** Los paneles laterales: cuál se ve en cada lado, según dónde está su botón. */

export type PanelActivity = Extract<Activity, { kind: "panel" }>;

/** Los paneles que se abren de ese lado, en el orden de sus botones. */
function panelsOf(side: Side, activities: Activity[], zones: Record<Zone, string[]>): PanelActivity[] {
  const byId = new Map(activities.map((a) => [a.id, a]));
  return (Object.entries(zones) as [Zone, string[]][]).flatMap(([zone, ids]) =>
    ids.flatMap((id) => {
      const a = byId.get(id);
      return a?.kind === "panel" && sideOf(zone, a.zone) === side ? [a] : [];
    })
  );
}

/** El panel abierto de ese lado, o `null` si está plegado (o no le quedó ninguno). */
export function useOpenPanel(side: Side): PanelActivity | null {
  const activities = useActivities((s) => s.activities);
  const placement = useActivities((s) => s.placement);
  const { collapsed, panel } = useUiStore((s) => s.sides[side]);
  const panels = useMemo(() => panelsOf(side, activities, arrange(activities, placement)), [side, activities, placement]);
  if (collapsed) return null;
  return panels.find((p) => p.id === panel) ?? panels[0] ?? null;
}

/** ¿Hay algún panel de ese lado? Sin ninguno no hay nada que desplegar. */
export function useHasPanels(side: Side): boolean {
  const activities = useActivities((s) => s.activities);
  const placement = useActivities((s) => s.placement);
  return useMemo(() => panelsOf(side, activities, arrange(activities, placement)).length > 0, [side, activities, placement]);
}

function openIn(side: Side): string | null {
  const { collapsed, panel } = useUiStore.getState().sides[side];
  if (collapsed) return null;
  const panels = panelsOf(side, useActivities.getState().activities, currentZones());
  return (panels.find((p) => p.id === panel) ?? panels[0])?.id ?? null;
}

const sideFor = (a: PanelActivity): Side => sideOf(zoneOf(a.id), a.zone);

/** Muestra el panel de una actividad; si ya es el que se ve, lo pliega: es el gesto de
 *  cualquier barra de actividades, y ahorra ir a buscar otro botón para cerrarlo. */
export function togglePanel(a: PanelActivity): void {
  const side = sideFor(a);
  if (openIn(side) === a.id) useUiStore.getState().closeSide(side);
  else useUiStore.getState().showPanel(side, a.id);
}

/** Lleva una actividad a otra barra. Un panel que estaba a la vista se sigue viendo, del lado
 *  nuevo; y el lado que se queda sin ninguno se pliega. */
export function moveActivity(id: string, zone: Zone, index?: number): void {
  const a = useActivities.getState().activities.find((x) => x.id === id);
  const wasOpen = a?.kind === "panel" && openIn(sideFor(a)) === id;
  useActivities.getState().move(id, zone, index);
  if (a?.kind === "panel" && wasOpen) useUiStore.getState().showPanel(sideFor(a), id);
  foldEmpty();
}

export function hideActivity(id: string): void {
  useActivities.getState().hide(id);
  foldEmpty();
}

/** Pone un atajo en su barra de fábrica, o lo saca. */
export function setPinned(id: string, pinned: boolean): void {
  const a = useActivities.getState().activities.find((x) => x.id === id);
  if (!a) return;
  if (pinned) moveActivity(id, a.zone);
  else hideActivity(id);
}

function foldEmpty(): void {
  const zones = currentZones();
  for (const side of ["left", "right"] as const) {
    if (panelsOf(side, useActivities.getState().activities, zones).length === 0) useUiStore.getState().closeSide(side);
  }
}
