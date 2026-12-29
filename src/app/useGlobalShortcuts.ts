import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { pageShortcutOf } from "@/features/browser/pageShortcuts";
import { useTabsStore } from "@/features/tabs/store";
import { useUiStore } from "@/app/uiStore";

import { WORKSPACE_PATH, matchShortcut, resolveGoto } from "./shortcuts";
import { cycleTab } from "./tabCycle";

/**
 * Engancha los atajos globales. Se monta una sola vez, en `AppShell`.
 *
 * Cada ventana de Tauri tiene su propio webview, así que este listener ya es por ventana
 * sin hacer nada especial: Ctrl+Tab cicla las tabs de la ventana enfocada y de ninguna otra.
 */
export function useGlobalShortcuts() {
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const shortcut = matchShortcut(e);
      if (!shortcut) return;
      // Con el teclado en la barra de un navegador, Ctrl+F busca y Ctrl+Tab cambia de pestaña,
      // como en cualquiera.
      if (e.target instanceof Element && e.target.closest("[data-browser-chrome]") && pageShortcutOf(e)) return;

      // Se corta acá SIEMPRE que el acorde sea nuestro, aunque después no haya nada que
      // hacer (ciclar sin tabs): si no, el acorde seguiría viaje hasta la terminal y el
      // agente recibiría un Ctrl+M suelto que no pidió nadie.
      e.preventDefault();
      e.stopPropagation();

      // El estado se lee al APRETAR, no al montar: así el handler se registra una sola vez
      // en vez de volver a suscribirse cada vez que se abre o se cierra una tab.
      const { tabs } = useTabsStore.getState();

      if (shortcut.action.kind === "openSettings") {
        // Interruptor, igual que los de sección: si ya está abierto, se cierra.
        const { settingsOpen, setSettingsOpen } = useUiStore.getState();
        setSettingsOpen(!settingsOpen);
        return;
      }

      if (shortcut.action.kind === "goto") {
        const target = resolveGoto(shortcut.action.path, location.pathname, tabs.length > 0);
        if (target) navigate(target);
        return;
      }

      if (shortcut.action.kind === "fullscreen") {
        const win = getCurrentWindow();
        win.isFullscreen().then((on) => win.setFullscreen(!on)).catch(console.error);
        return;
      }

      // Cambiar de tab sin mostrarla sería cambiar a ciegas: si estabas en una sección, el
      // atajo te lleva a la tab a la que acabás de moverte.
      if (cycleTab(shortcut.action.delta)) navigate(WORKSPACE_PATH);
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [navigate, location.pathname]);
}
