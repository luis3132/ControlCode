import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTheme } from "neogestify-ui-components";

import { resolveGoto, WORKSPACE_PATH } from "@/app/shortcuts";
import { cycleTab, tabsInView } from "@/app/tabCycle";
import { useUiStore } from "@/app/uiStore";
import { frontOf } from "@/features/tabs/browserPages";
import { activateItem } from "@/features/tabs/layout/layoutStore";
import { agentKey, isAgentKey, keyId } from "@/features/tabs/layout/layoutTree";
import { useTabsStore } from "@/features/tabs/store";
import { openAddFolderWizard, openNewAgentWizard, requestCloseItem } from "@/features/tabs/tabActions";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import { useWorkspacesStore } from "@/features/workspaces/store";
import { IS_MAC } from "@/shared/platform";
import { systemLanguage } from "@/shared/systemLanguage";

import { setMenu } from "./ipc";
import { menuLabels } from "./menu";

type Go = (path: string) => void;

/** ⌘W: cierra lo que está más arriba, y la ventana solo cuando ya no queda nada adentro. */
function closeTop(pathname: string, go: Go): void {
  const ui = useUiStore.getState();
  if (ui.settingsOpen) return ui.setSettingsOpen(false);
  if (ui.accountsOpen) return ui.setAccountsOpen(false);
  // Un diálogo espera una respuesta: cerrar la tab que tiene detrás sería cerrar a ciegas.
  if (document.querySelector('[role="dialog"]')) return;

  const { active } = tabsInView();
  if (!active) {
    if (pathname !== "/" && pathname !== WORKSPACE_PATH) return go("/");
    getCurrentWindow().close().catch(console.error);
    return;
  }
  if (pathname !== WORKSPACE_PATH) return go(WORKSPACE_PATH);
  const { views, closeView } = useViewTabsStore.getState();
  // En un navegador con varias páginas se cierra la que se está viendo, no todas.
  const front = isAgentKey(active) ? undefined : frontOf(views, keyId(active));
  if (front?.kind === "browser") closeView(front.id);
  else requestCloseItem(active).catch(console.error);
}

function runMenu(id: string, pathname: string, go: Go): void {
  const ui = useUiStore.getState();
  const hasTabs = useTabsStore.getState().tabs.length > 0;
  if (id.startsWith("goto:")) {
    const target = resolveGoto(id.slice("goto:".length), pathname, hasTabs);
    if (target) go(target);
    return;
  }
  const n = /^tab(\d)$/.exec(id)?.[1];
  if (n) {
    const { items } = tabsInView();
    // ⌘9 va a la última, como en cualquier navegador.
    const key = n === "9" ? items[items.length - 1] : items[Number(n) - 1];
    if (!key) return;
    activateItem(key);
    go(WORKSPACE_PATH);
    return;
  }
  switch (id) {
    case "settings": ui.setSettingsOpen(!ui.settingsOpen); break;
    case "shortcuts": ui.openSettingsAt("shortcuts"); break;
    // Sin carpeta abierta no hay dónde abrir un agente: eso es empezar uno en Home.
    case "newAgent": if (hasTabs) openNewAgentWizard(); else go("/"); break;
    case "newWindow": useWorkspacesStore.getState().openNewWindow().catch(console.error); break;
    case "addFolder": openAddFolderWizard(); break;
    case "closeTab": closeTop(pathname, go); break;
    case "leftPanel": ui.toggleSide("left"); break;
    case "rightPanel": ui.toggleSide("right"); break;
    case "nextTab": if (cycleTab(1)) go(WORKSPACE_PATH); break;
    case "prevTab": if (cycleTab(-1)) go(WORKSPACE_PATH); break;
  }
}

/** Adónde lleva tocar un aviso, tal como lo arma `notifications/watch`. */
function openTarget(target: string, go: Go): void {
  const to = JSON.parse(target) as { tabId: string } | { path: string };
  if ("path" in to) return go(to.path);
  if (!useTabsStore.getState().tabs.some((tab) => tab.id === to.tabId)) return;
  activateItem(agentKey(to.tabId));
  go(WORKSPACE_PATH);
}

/**
 * Lo que la ventana hace por ser de macOS: la barra de menú (textos y acciones), los avisos
 * del sistema que se tocan y el tema de la ventana. En las demás plataformas no hace nada.
 */
export function useMacApp(): void {
  const { i18n } = useTranslation();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const now = useRef({ navigate, pathname });
  now.current = { navigate, pathname };

  useEffect(() => {
    // La barra de menú va en el idioma de la Mac, aunque la app esté en otro: macOS le agrega
    // opciones suyas (Dictado, Emoji) y así no quedan dos idiomas mezclados.
    if (IS_MAC) setMenu(menuLabels(i18n.getFixedT(systemLanguage()))).catch(console.error);
  }, [i18n]);

  // El desenfoque y los menús nativos siguen el tema de la ventana, que sin esto es el del
  // sistema: con la app oscura y el sistema claro, la barra lateral se vería lavada.
  useEffect(() => {
    if (IS_MAC) getCurrentWindow().setTheme(theme === "dark" ? "dark" : "light").catch(console.error);
  }, [theme]);

  useEffect(() => {
    if (!IS_MAC) return;
    const { label } = getCurrentWindow();
    const go: Go = (path) => now.current.navigate(path);
    const offs = [
      listen<{ label: string; id: string }>("cc-menu", (e) => {
        if (e.payload.label === label) runMenu(e.payload.id, now.current.pathname, go);
      }),
      listen<{ label: string; target: string }>("cc-notification-open", (e) => {
        if (e.payload.label === label) openTarget(e.payload.target, go);
      }),
    ];
    return () => { for (const off of offs) off.then((fn) => fn()).catch(() => {}); };
  }, []);
}
