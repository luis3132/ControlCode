import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { WORKSPACE_PATH } from "@/app/shortcuts";
import { activateItem } from "@/features/tabs/layout/layoutStore";
import { agentKey } from "@/features/tabs/layout/layoutTree";
import { useTabsStore } from "@/features/tabs/store";

type Go = (path: string) => void;

/** Adónde lleva tocar un aviso, tal como lo arma `notifications/watch`. */
export function openTarget(target: string, go: Go): void {
  const to = JSON.parse(target) as { tabId: string } | { path: string };
  if ("path" in to) return go(to.path);
  if (!useTabsStore.getState().tabs.some((tab) => tab.id === to.tabId)) return;
  activateItem(agentKey(to.tabId));
  go(WORKSPACE_PATH);
}

/**
 * Tocar un aviso del sistema trae su ventana al frente (eso lo hace Rust) y la lleva a lo
 * que avisó. El evento llega a todas las ventanas: lo atiende la que lo mandó.
 */
export function useNotificationOpen(): void {
  const navigate = useNavigate();
  const go = useRef<Go>(navigate);
  go.current = navigate;

  useEffect(() => {
    const { label } = getCurrentWindow();
    const off = listen<{ label: string; target: string }>("cc-notification-open", (e) => {
      if (e.payload.label === label) openTarget(e.payload.target, (path) => go.current(path));
    });
    return () => { off.then((fn) => fn()).catch(() => {}); };
  }, []);
}
