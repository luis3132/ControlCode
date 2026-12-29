import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** Lo que tarda macOS en terminar la animación de pantalla completa, con margen. */
const SETTLE_MS = 1000;

/**
 * Si la ventana está maximizada o a pantalla completa.
 *
 * Se vuelve a mirar un rato después del último cambio de tamaño: al salir con el botón
 * nativo de macOS, la ventana recién deja de figurar a pantalla completa cuando termina la
 * animación, y para entonces ya no llega otro aviso.
 */
export function useWindowMode() {
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      win.isMaximized().then((on) => { if (alive) setMaximized(on); }).catch(() => {});
      win.isFullscreen().then((on) => { if (alive) setFullscreen(on); }).catch(() => {});
    };
    refresh();
    const unlisten = win.onResized(() => {
      refresh();
      clearTimeout(timer);
      timer = setTimeout(refresh, SETTLE_MS);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  return { maximized, fullscreen };
}
