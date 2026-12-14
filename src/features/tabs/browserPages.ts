/**
 * Un navegador es una tab de Control Code con sus propias pestañas adentro.
 *
 * Cada página sigue siendo una vista (`BrowserView`) con su id: es a la que le habla un agente,
 * la que tiene dueño y la que se registra en el depurador. Lo que comparten las de un mismo
 * navegador es el **lugar** (`slot`): el id con el que los grupos de la pantalla dividida y el
 * canvas conocen a la tab. De las que comparten lugar, una está adelante y el resto, detrás
 * (`behind`). Como el lugar no cambia al pasar de una página a otra, quien ubica tabs no se
 * entera de que adentro hay varias.
 *
 * Lógica pura, probada en `tests/browserPages.test.ts`; el store la usa.
 */
import type { BrowserView, ViewTab } from "./viewTabs";

/** El id con que los grupos y el canvas conocen a esta vista. */
export function slotOf(view: ViewTab): string {
  return view.kind === "browser" ? view.window ?? view.id : view.id;
}

/** Las que se ven en la barra de tabs: una por navegador. */
export function isFront(view: ViewTab): boolean {
  return view.kind !== "browser" || !view.behind;
}

/** La vista que ocupa un lugar. */
export function frontOf(views: ViewTab[], slot: string | null | undefined): ViewTab | undefined {
  return views.find((v) => slotOf(v) === slot && isFront(v));
}

/** Las pestañas del navegador que está en `slot`, en orden. */
export function pagesOf(views: ViewTab[], slot: string): BrowserView[] {
  return views.filter((v): v is BrowserView => v.kind === "browser" && slotOf(v) === slot);
}

/** Pone a `id` adelante en su navegador. */
export function bringToFront(views: ViewTab[], id: string): ViewTab[] {
  const page = views.find((v) => v.id === id);
  if (!page || isFront(page)) return views;
  const slot = slotOf(page);
  return views.map((v) => (v.kind === "browser" && slotOf(v) === slot && !!v.behind !== (v.id !== id) ? { ...v, behind: v.id !== id } : v));
}

/** Agrega `page` al navegador de `besideId`, justo a su derecha (como un enlace que se abre en
 *  otra pestaña). `front`: pasa adelante. */
export function addPage(views: ViewTab[], page: BrowserView, besideId: string, front: boolean): ViewTab[] {
  const at = views.findIndex((v) => v.id === besideId);
  const beside = views[at];
  if (!beside || beside.kind !== "browser") return [...views, page];
  const next = [...views.slice(0, at + 1), { ...page, window: slotOf(beside), behind: true }, ...views.slice(at + 1)];
  return front ? bringToFront(next, page.id) : next;
}

/** Quién queda adelante al cerrar `id`: la de la derecha, o la de la izquierda, como en un
 *  navegador. `null` si era la única o no estaba adelante. */
export function heirOf(views: ViewTab[], id: string): BrowserView | null {
  const page = views.find((v) => v.id === id);
  if (page?.kind !== "browser" || !isFront(page)) return null;
  const pages = pagesOf(views, slotOf(page));
  const at = pages.findIndex((v) => v.id === id);
  return pages[at + 1] ?? pages[at - 1] ?? null;
}

/** Mueve una pestaña a `index` adentro de su navegador. */
export function movePage(views: ViewTab[], id: string, index: number): ViewTab[] {
  const page = views.find((v) => v.id === id);
  if (page?.kind !== "browser") return views;
  const slot = slotOf(page);
  const order = pagesOf(views, slot).filter((v) => v.id !== id);
  order.splice(Math.max(0, Math.min(index, order.length)), 0, page);
  let i = 0;
  // Cada una cae en un hueco que ya era de este navegador: las demás vistas no se mueven.
  return views.map((v) => (v.kind === "browser" && slotOf(v) === slot ? order[i++]! : v));
}

/** Saca una pestaña a su propia tab de Control Code. Sola en su navegador, ya lo es. */
export function detachPage(views: ViewTab[], id: string, slot: string): ViewTab[] {
  const page = views.find((v) => v.id === id);
  if (page?.kind !== "browser" || pagesOf(views, slotOf(page)).length < 2) return views;
  const heir = heirOf(views, id);
  return views.map((v) => {
    if (v.id === id) return { ...v, window: slot, behind: false } as BrowserView;
    return v.id === heir?.id ? { ...heir, behind: false } : v;
  });
}
