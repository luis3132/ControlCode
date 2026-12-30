import type { KeyChord } from "@/app/shortcuts";
import { keyName } from "@/shared/keyboard";

import type { PageShortcut } from "./native/ipc";

/**
 * Los atajos de un navegador, con el teclado en su barra. Con el foco en la página los reconoce
 * el motor (ver `shortcut` en `pages/linux.rs` y `shortcut_of` en `pages/model.rs`): son los mismos.
 */
export function pageShortcutOf(e: KeyChord): PageShortcut | null {
  const key = keyName(e).toLowerCase();
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.altKey) {
    if (ctrl || e.shiftKey) return null;
    return key === "arrowleft" ? "back" : key === "arrowright" ? "forward" : null;
  }
  if (!ctrl) return e.shiftKey ? null : key === "f5" ? "reload" : key === "f12" ? "devtools" : null;
  if (key === "tab") return e.shiftKey ? "previousTab" : "nextTab";
  if (key === "+" || key === "=") return "zoomIn";
  if (key === "-" || key === "_") return "zoomOut";
  if (e.shiftKey) return key === "i" ? "devtools" : null;
  const plain: Record<string, PageShortcut> = {
    t: "newTab", w: "closeTab", l: "address", r: "reload", f: "find", "0": "zoomReset",
  };
  return plain[key] ?? null;
}

const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** El zoom que sigue, en los mismos pasos que cualquier navegador. */
export function nextZoom(zoom: number, way: 1 | -1): number {
  const next = way > 0 ? ZOOMS.find((z) => z > zoom + 0.001) : [...ZOOMS].reverse().find((z) => z < zoom - 0.001);
  return next ?? zoom;
}
