/**
 * Las pestañas de navegador de UN agente, numeradas como él las ve.
 *
 * Un agente puede tener varias pestañas suyas en el mismo proyecto (las abre con
 * `browser_navigate { new_tab }`, o la persona le da una). Sin un número que las nombre,
 * cada tool caía en "la última que usó" y el agente no sabía en cuál estaba: un ref de la
 * pestaña 1 terminaba clickeado en la 2, y un `browser_resize` cambiaba la que no era.
 *
 * El número es la posición en la barra, desde 1, entre las suyas de esa carpeta: es lo que
 * la persona ve, así que "la pestaña 2" quiere decir lo mismo para los dos.
 */
import type { BrowserView } from "@/features/tabs/viewTabs";

/** Lo que se dice de una pestaña además de su página. */
export interface TabExtra {
  /** El tamaño emulado, `null` = ocupa toda la pestaña. */
  viewport?: { width: number; height: number } | null;
  touch?: boolean;
}

/** La pestaña número `n` (desde 1), o un error que dice cuáles hay. */
export function pickTab(tabs: BrowserView[], n: number, prefix = ""): BrowserView {
  const view = Number.isInteger(n) ? tabs[n - 1] : undefined;
  if (view) return view;
  if (tabs.length === 0) {
    throw new Error(`You have no browser tab in this project yet. Open one with ${prefix}browser_navigate.`);
  }
  throw new Error(
    `There is no tab ${n}: you have ${tabs.length} (${tabs.map((_, i) => i + 1).join(", ")}). `
    + `See them with ${prefix}browser_tabs.`
  );
}

/** `2` si es la segunda de la lista, `null` si no está. */
export function tabNumber(tabs: BrowserView[], viewId: string): number | null {
  const i = tabs.findIndex((v) => v.id === viewId);
  return i < 0 ? null : i + 1;
}

/**
 * La línea con que empieza cada respuesta cuando el agente tiene más de una pestaña: así
 * nunca tiene que adivinar dónde pasó lo que le cuentan. Con una sola no hace falta.
 */
export function tabHeader(tabs: BrowserView[], viewId: string, url: string): string {
  if (tabs.length < 2) return "";
  const n = tabNumber(tabs, viewId);
  if (n === null) return "";
  return `[Your tab ${n} of ${tabs.length}${url ? ` · ${url}` : ""}]`;
}

/** La respuesta de `browser_tabs`. */
export function tabsList(
  tabs: BrowserView[],
  currentId: string | null,
  extra: (view: BrowserView) => TabExtra,
  prefix = ""
): string {
  if (tabs.length === 0) {
    return `You have no browser tab in this project. Open one with ${prefix}browser_navigate.`;
  }
  const lines = tabs.map((view, i) => {
    const { viewport, touch } = extra(view);
    const parts = [`${i + 1}. ${view.url || "(blank)"}`];
    if (view.title && view.title !== view.url) parts.push(`"${view.title}"`);
    if (viewport) parts.push(`${viewport.width}×${viewport.height}${touch ? " touch" : ""}`);
    else if (touch) parts.push("touch");
    if (view.id === currentId) parts.push("← current");
    return `  ${parts.join(" · ")}`;
  });
  const current = currentId ? tabNumber(tabs, currentId) : null;
  return [
    `Your browser tabs in this project (${tabs.length}):`,
    ...lines,
    "",
    current
      ? `Every ${prefix}browser_* tool acts on tab ${current} unless you pass \`tab\`. Refs from a snapshot only work in the tab they came from.`
      : `Pass \`tab\` to choose one. Refs from a snapshot only work in the tab they came from.`,
  ].join("\n");
}
