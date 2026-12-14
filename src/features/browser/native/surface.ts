/**
 * Dónde está una página nativa y qué se ve de ella.
 *
 * La página se dibuja por encima de la interfaz (ver `src-tauri/src/pages`), así que
 * la interfaz tiene que decirle tres cosas: el rectángulo del hueco que le dejó, la parte que
 * no está recortada (el canvas, un panel), y lo que la app tiene por encima de ese hueco —un
 * menú, un diálogo—, para que ahí no se pinte ni reciba el mouse.
 */

import { intersect, type Box } from "@/shared/nativeSurface";

export interface Place {
  /** En la ventana. */
  rect: Box;
  zoom: number;
  /** Relativos a la página. `visible: null` = no se ve nada; la página sigue viva. */
  visible: Box | null;
  holes: Box[];
  /** Recibe el mouse. En el canvas con zoom se ve pero no: el click es para el nodo. */
  interactive: boolean;
}

/**
 * `rect`, como se ve (con las escalas del canvas y del marco de dispositivo ya aplicadas);
 * `layoutWidth`, lo que mide sin ellas. La relación es cuánto hay que achicar la página para que
 * siga midiendo lo mismo por dentro: las media queries ven el ancho que se pidió.
 */
export function placeOf(rect: Box, layoutWidth: number, zoom: number, clips: Box[], covers: Box[], shown: boolean, interactive = true): Place {
  const scale = layoutWidth > 0 ? rect.width / layoutWidth : 1;
  const visible = shown ? clips.reduce<Box | null>((left, clip) => left && intersect(left, clip), rect) : null;
  const inside = (box: Box): Box => ({ ...box, x: box.x - rect.x, y: box.y - rect.y });
  return {
    rect,
    zoom: Math.round(scale * zoom * 1000) / 1000,
    visible: visible && inside(visible),
    holes: visible ? covers.flatMap((c) => intersect(c, visible) ?? []).map(inside) : [],
    interactive,
  };
}

/** El lugar de una página de la que se muestra una foto: escondida y en su tamaño de siempre, sin
 *  el zoom del canvas ni su posición. Así mover el canvas no la vuelve a maquetar con cada paso de
 *  la rueda, y la foto sale nítida. */
export function hiddenPlace(width: number, height: number, zoom: number): Place {
  return { rect: { x: 0, y: 0, width, height }, zoom, visible: null, holes: [], interactive: false };
}

/** ¿Lo de encima la tapa (casi) entera? Es un diálogo con su fondo, y no un menú. */
export function isCovered({ visible, holes }: Place): boolean {
  if (!visible) return false;
  return holes.some((h) => h.width * h.height >= visible.width * visible.height * 0.9);
}

export const samePlace = (a: Place | null, b: Place) => a !== null && JSON.stringify(a) === JSON.stringify(b);
