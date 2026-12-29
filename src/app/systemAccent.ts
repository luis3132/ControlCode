import { accentScale } from "@/shared/accent";
import { systemAccentColor } from "@/shared/ipc/system";

const KEY = "cc-system-accent";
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
 * El acento de la app es el del sistema: Ajustes del Sistema en macOS, Personalización en
 * Windows, el portal en GNOME y KDE. Si el sistema no tiene uno, queda el de la app. El último
 * se recuerda para pintar ya con él, y se vuelve a preguntar al enfocar la ventana: cambiarlo
 * es ir a la configuración del sistema y volver.
 */
export function followSystemAccent(): void {
  const saved = localStorage.getItem(KEY);
  if (saved) apply(saved);
  const refresh = () => {
    systemAccentColor().then((hex) => {
      if (!hex) return;
      apply(hex);
      localStorage.setItem(KEY, hex);
    }).catch(console.error);
  };
  refresh();
  window.addEventListener("focus", refresh);
}
