/**
 * Dónde va la pantalla nativa en la ventana.
 *
 * La pantalla del dispositivo no es parte de la página: es una vista de macOS por encima del
 * webview, y no sabe nada del DOM. Acá se mide el elemento que le reserva el lugar, qué lo
 * recorta y qué cosas de la app tiene por encima (un menú, un diálogo), para que la pantalla
 * les deje el hueco.
 */

import { intersect, type Box } from "@/shared/nativeSurface";

export interface Place {
  /** El lugar, relativo a la ventana. */
  rect: Box;
  /** El radio de las esquinas. */
  radius: number;
  /** La parte a la vista, relativa a `rect`. `null` = nada. */
  visible: Box | null;
  /** Lo que la app tiene por encima, relativo a `rect`. */
  holes: Box[];
}

/** El lugar de `rect` con lo que lo recorta (`clips`) y lo que lo tapa (`covers`). */
export function placeOf(rect: Box, radius: number, clips: Box[], covers: Box[], shown: boolean): Place {
  const relative = (box: Box): Box => ({ ...box, x: box.x - rect.x, y: box.y - rect.y });
  let visible: Box | null = shown ? rect : null;
  for (const clip of clips) visible = visible && intersect(visible, clip);
  const seen = visible;
  return {
    rect,
    radius,
    visible: seen && relative(seen),
    holes: seen ? covers.map((c) => intersect(c, seen)).filter((c) => c !== null).map(relative) : [],
  };
}

export function sameBox(a: Box | null, b: Box | null): boolean {
  if (!a || !b) return a === b;
  return [a.x - b.x, a.y - b.y, a.width - b.width, a.height - b.height].every((d) => Math.abs(d) < 0.05);
}

/** Si no cambió nada que valga un aviso: se mide en cada cuadro, y casi siempre es lo mismo. */
export function samePlace(a: Place | null, b: Place): boolean {
  return a !== null
    && Math.abs(a.radius - b.radius) < 0.05
    && sameBox(a.rect, b.rect)
    && sameBox(a.visible, b.visible)
    && a.holes.length === b.holes.length
    && a.holes.every((hole, i) => sameBox(hole, b.holes[i]!));
}
