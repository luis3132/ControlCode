import { getCurrentWindow } from "@tauri-apps/api/window";

import { systemNotify } from "@/app/mac/ipc";
import { useTabsStore } from "@/features/tabs/store";
import { IS_MAC } from "@/shared/platform";

import type { Notice } from "./store";

/**
 * El mismo aviso de la campana en el Centro de Notificaciones de macOS, para enterarse
 * estando en otra app. Con la ventana enfocada no: ya se ve la campana.
 */
export function notifySystem(key: string, title: string, { text, target }: Pick<Notice, "text" | "target">): void {
  if (!IS_MAC || document.hasFocus()) return;
  // Los permisos llegan a todas las ventanas: de una tab avisa solo la que la tiene, que es
  // la que sabe cómo se llama y a la que hay que volver.
  if ("tabId" in target && !useTabsStore.getState().tabs.some((tab) => tab.id === target.tabId)) return;
  systemNotify({ key, title, body: text, window: getCurrentWindow().label, target: JSON.stringify(target) })
    .catch(console.error);
}
