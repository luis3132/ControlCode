/**
 * Dónde va la pantalla nativa en la ventana.
 *
 * La pantalla del dispositivo no es parte de la página: es una vista de macOS por encima del
 * webview, y no sabe nada del DOM. Acá se mide el elemento que le reserva el lugar, qué lo
 * recorta y qué cosas de la app tiene por encima (un menú, un diálogo), para que la pantalla
 * les deje el hueco.
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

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

export function intersect(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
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

/** Lo que la app puede poner por encima: menús, diálogos, rótulos. */
const OVERLAYS = '[role="dialog"], [role="menu"], [role="listbox"], [role="tooltip"], [data-over-webview]';
/** La grilla de puntos con que se busca lo que no dice qué es (un panel desplegado, un aviso). */
const GRID = { cols: 12, rows: 8 };

export function boxOf(el: Element): Box {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/** Los ancestros que recortan lo que se les sale. */
export function clippingAncestors(el: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let p = el.parentElement; p; p = p.parentElement) {
    const style = getComputedStyle(p);
    if (style.overflowX !== "visible" || style.overflowY !== "visible") out.push(p);
  }
  return out;
}

/** Lo de la app que está por encima de `el`: de cada cosa, el bloque más grande que no lo
 *  contiene. */
export function coversOf(el: HTMLElement, rect: Box): Box[] {
  const found = new Set<Element>();
  for (const overlay of document.querySelectorAll(OVERLAYS)) {
    if (!overlay.contains(el) && !el.contains(overlay)) found.add(overlay);
  }
  for (let i = 0; i < GRID.cols; i++) {
    for (let j = 0; j < GRID.rows; j++) {
      const hit = document.elementFromPoint(rect.x + ((i + 0.5) * rect.width) / GRID.cols, rect.y + ((j + 0.5) * rect.height) / GRID.rows);
      if (!hit || el.contains(hit) || hit.contains(el)) continue;
      let top = hit;
      while (top.parentElement && !top.parentElement.contains(el)) top = top.parentElement;
      found.add(top);
    }
  }
  return [...found].map(boxOf).filter((b) => b.width > 0 && b.height > 0);
}
