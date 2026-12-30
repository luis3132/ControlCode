/**
 * Lo que hay que mirar del DOM para ubicar una vista nativa que se dibuja encima de la interfaz:
 * una página del navegador, la pantalla de un iPhone. Cada una arma con esto el aviso que le
 * sirve a su lado nativo.
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function intersect(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function boxOf(el: Element): Box {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/** Los ancestros que recortan lo que se les sale. */
export function clippingAncestors(el: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.overflowX !== "visible" || s.overflowY !== "visible") out.push(p);
  }
  return out;
}

/** Lo que flota y la grilla podría no encontrar: es más chico que una celda, o deja pasar el
 *  mouse (un tooltip, la marca de dónde cae una tab). `data-over-page` lo declara; en un marco
 *  que ocupa todo y deja ver, `data-over-page-children` declara a los de adentro. */
const FLOATING = "[role=dialog],[role=menu],[role=listbox],[role=tooltip],[role=alert],[role=status],[data-over-page],[data-over-page-children]>*";
const COLS = 12;
const ROWS = 8;

/** Lo que la app tiene por encima de `el`. Se busca con una grilla de puntos: así aparece
 *  cualquier cosa —otro nodo del canvas, un panel nuevo— sin que nadie tenga que anotarse. */
export function coversOf(el: HTMLElement, rect: Box, interactive: boolean): Box[] {
  const found = new Set<Element>();
  for (const floating of document.querySelectorAll(FLOATING)) {
    if (!floating.contains(el) && !el.contains(floating) && floating.checkVisibility({ visibilityProperty: true })) found.add(floating);
  }
  // Sin recibir el mouse, los puntos darían en lo que tiene debajo.
  for (let i = 0; interactive && i < COLS; i++) {
    for (let j = 0; j < ROWS; j++) {
      // Lo que se pone encima de todo mientras se arrastra un borde no tapa nada: ocultar la
      // página justo cuando se le está cambiando el tamaño sería no poder verla acomodarse.
      const hit = document
        .elementsFromPoint(rect.x + ((i + 0.5) * rect.width) / COLS, rect.y + ((j + 0.5) * rect.height) / ROWS)
        .find((e) => !e.hasAttribute("data-drag-shield"));
      if (!hit || hit.contains(el) || el.contains(hit)) continue;
      // El bloque entero y no el pedacito que tocó el punto: lo más alto que no contiene a la página.
      let top = hit;
      while (top.parentElement && !top.parentElement.contains(el)) top = top.parentElement;
      found.add(top);
    }
  }
  return [...found].map(boxOf).filter((b) => b.width > 0 && b.height > 0);
}
