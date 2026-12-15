/**
 * Dónde va cada botón de las barras: lógica pura, probada en `tests/model.test.ts`.
 *
 * Un botón (una "actividad") no sabe en qué barra está. Declara cuál es la suya si nadie
 * opinó, y la persona lo lleva a la que quiera. Así, sumar una barra o un botón —uno de la
 * app o uno que traiga una extensión— no toca a los demás.
 */

/** Las barras. Las laterales tienen dos grupos: el de arriba y, al fondo, el `…End`. */
export type Zone = "left" | "leftEnd" | "right" | "rightEnd" | "top" | "bottom";

export const ZONES: Zone[] = ["left", "leftEnd", "right", "rightEnd", "top", "bottom"];

/** De qué lado se abre un panel. */
export type Side = "left" | "right";

/** Lo que eligió la persona. Solo guarda ids: puede nombrar actividades que ahora no están
 *  (una extensión desactivada), y al volver caen donde estaban. */
export interface Placement {
  zones: Partial<Record<Zone, string[]>>;
  hidden: string[];
}

export const EMPTY: Placement = { zones: {}, hidden: [] };

/** Lo que hace falta saber de una actividad para ubicarla. */
export interface Placeable {
  id: string;
  zone: Zone;
  /** No aparece hasta que alguien la ponga en una barra: un atajo que se fija, no un botón
   *  más que llega solo. `zone` es dónde cae al fijarla. */
  optional?: boolean;
}

/** Qué lleva cada barra. Las que la persona nunca movió van al final de la suya, en el orden
 *  en que se registraron: una función nueva aparece sola, sin pisar lo que ya se acomodó. */
export function arrange(activities: Placeable[], saved: Placement): Record<Zone, string[]> {
  const known = new Set(activities.map((a) => a.id));
  const out = Object.fromEntries(ZONES.map((z) => [z, (saved.zones[z] ?? []).filter((id) => known.has(id))])) as Record<Zone, string[]>;
  const placed = new Set([...ZONES.flatMap((z) => saved.zones[z] ?? []), ...saved.hidden]);
  for (const a of activities) if (!placed.has(a.id) && !a.optional) out[a.zone].push(a.id);
  return out;
}

/** Las que no están en ninguna barra: las escondidas y los atajos sin fijar. */
export function unplaced(activities: Placeable[], saved: Placement): string[] {
  const shown = new Set(Object.values(arrange(activities, saved)).flat());
  return activities.filter((a) => !shown.has(a.id)).map((a) => a.id);
}

/**
 * Lleva `id` a la posición `index` de `zone` (contada sin él; ausente = al final).
 *
 * Se escribe la barra de origen y la de destino como se ven AHORA: si solo se guardara la
 * movida, el orden de las demás seguiría siendo "el de fábrica" y la posición elegida
 * dependería de él.
 */
export function moveTo(activities: Placeable[], saved: Placement, id: string, zone: Zone, index?: number): Placement {
  const zones: Placement["zones"] = {};
  const shown = arrange(activities, saved);
  const known = new Set(activities.map((a) => a.id));
  for (const z of ZONES) {
    const absent = (saved.zones[z] ?? []).filter((x) => !known.has(x) && x !== id);
    const list = shown[z].filter((x) => x !== id);
    if (z === zone) list.splice(Math.max(0, Math.min(index ?? list.length, list.length)), 0, id);
    zones[z] = [...list, ...absent];
  }
  return { zones, hidden: saved.hidden.filter((x) => x !== id) };
}

export function hide(activities: Placeable[], saved: Placement, id: string): Placement {
  const moved = moveTo(activities, saved, id, "left");
  return {
    zones: { ...moved.zones, left: moved.zones.left!.filter((x) => x !== id) },
    hidden: [...moved.hidden, id],
  };
}

/** De qué lado se abre el panel de una actividad que está en `zone`. Desde la barra de arriba
 *  o la de abajo no hay un lado evidente: se abre en el suyo de fábrica. */
export function sideOf(zone: Zone | null, home: Zone): Side {
  for (const z of [zone, home]) {
    if (z === "left" || z === "leftEnd") return "left";
    if (z === "right" || z === "rightEnd") return "right";
  }
  return "left";
}

/** En qué lugar de la barra cae el puntero: antes del primero cuya mitad todavía no pasó. */
export function slotAt(pos: number, items: { start: number; size: number }[]): number {
  const i = items.findIndex((it) => pos < it.start + it.size / 2);
  return i === -1 ? items.length : i;
}

/** Lo leído de disco, con lo que no sea un id descartado. */
export function parsePlacement(raw: string | null): Placement {
  if (!raw) return EMPTY;
  try {
    const data = JSON.parse(raw) as Partial<Placement> | null;
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const zones: Placement["zones"] = {};
    for (const z of ZONES) if (data?.zones && z in data.zones) zones[z] = ids(data.zones[z]);
    return { zones, hidden: ids(data?.hidden) };
  } catch {
    return EMPTY;
  }
}
