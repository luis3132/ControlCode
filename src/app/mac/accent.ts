import { accentScale } from "@/shared/accent";

import { accentColor } from "./ipc";

const KEY = "cc-mac-accent";
let applied: string | null = null;

function apply(hex: string): void {
  const scale = hex === applied ? null : accentScale(hex);
  if (!scale) return;
  applied = hex;
  for (const [step, color] of Object.entries(scale)) {
    document.documentElement.style.setProperty(`--color-accent-${step}`, color);
  }
}

/**
 * El acento de la app es el de Ajustes del Sistema. El último se recuerda para pintar ya con
 * él, y se vuelve a preguntar al enfocar la ventana: cambiarlo es ir a Ajustes y volver.
 */
export function followSystemAccent(): void {
  const saved = localStorage.getItem(KEY);
  if (saved) apply(saved);
  const refresh = () => {
    accentColor().then((hex) => {
      if (!hex) return;
      apply(hex);
      localStorage.setItem(KEY, hex);
    }).catch(console.error);
  };
  refresh();
  window.addEventListener("focus", refresh);
}
