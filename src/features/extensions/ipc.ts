import { invoke } from "@tauri-apps/api/core";

import type { ExtList, ExtLogs, ExtViews } from "./types";

/** Lo mismo que `ccode ext …`, desde la interfaz. */
function command<T>(command: string, args: Record<string, unknown>): Promise<T> {
  return invoke<T>("ext_command", { command, args });
}

export const extList = (cwd: string) => command<ExtList>("ext.list", { cwd });
/** Registra la extensión de `path` y la activa en `cwd` (o en todos con `all`). */
export const extDev = (cwd: string, path: string, all = false) => command<unknown>("ext.dev", { cwd, path, all });
export const extSetEnabled = (id: string, cwd: string, enabled: boolean, all = false) =>
  command<unknown>(enabled ? "ext.enable" : "ext.disable", { id, cwd, all });
export const extRemove = (id: string) => command<unknown>("ext.remove", { id });
export const extRestart = (id: string) => command<unknown>("ext.restart", { id });
export const extLogs = (id: string, lines = 300) => command<ExtLogs>("ext.logs", { id, lines });
/** `<extensión>.<comando>`. */
export const extRun = (id: string, cwd: string, args: Record<string, unknown> = {}) =>
  command<{ result: unknown }>("ext.run", { id, cwd, args });

export const extViews = (cwd: string) => invoke<ExtViews>("ext_views", { cwd });
export const extUiCall = (id: string, cwd: string, view: string, method: string, params: unknown) =>
  invoke<unknown>("ext_ui_call", { id, cwd, view, method, params });
export const extUiHost = (id: string, cwd: string, method: string, params: unknown) =>
  invoke<unknown>("ext_ui_host", { id, cwd, method, params });
export const extViewOpened = (id: string, cwd: string, global: boolean, open: boolean) =>
  invoke<void>("ext_view_opened", { id, cwd, global, open });
