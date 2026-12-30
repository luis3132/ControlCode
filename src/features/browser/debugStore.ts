import { useMemo } from "react";
import { create } from "zustand";

import { appendProxy, EMPTY_LOG, sinceNavigation, type DebugLog } from "./debugLog";
import { previewNetwork } from "./ipc";

interface DebugState {
  /** Por id de tab de navegador. */
  logs: Record<string, DebugLog>;
  apply: (viewId: string, fn: (log: DebugLog) => DebugLog) => void;
  drop: (viewId: string) => void;
}

/**
 * El log de debug de cada tab de navegador. En un store y no en el estado del componente
 * porque lo leen tres lados que no se conocen: el panel, el contador de la barra y el
 * agente que pregunta por el MCP.
 */
export const useDebugStore = create<DebugState>((set) => ({
  logs: {},
  apply: (viewId, fn) =>
    set((s) => {
      const prev = s.logs[viewId] ?? EMPTY_LOG;
      const next = fn(prev);
      return next === prev ? s : { logs: { ...s.logs, [viewId]: next } };
    }),
  drop: (viewId) =>
    set((s) => {
      if (!(viewId in s.logs)) return s;
      const { [viewId]: _dropped, ...rest } = s.logs;
      return { logs: rest };
    }),
}));

export function debugLogOf(viewId: string): DebugLog {
  return useDebugStore.getState().logs[viewId] ?? EMPTY_LOG;
}

/** Trae lo que el proxy anotó desde la última vez. */
export async function refreshProxyLog(viewId: string, proxyOrigin: string): Promise<void> {
  const log = debugLogOf(viewId);
  const page = await previewNetwork(proxyOrigin, log.proxyOrigin === proxyOrigin ? log.proxyNext : 0);
  useDebugStore.getState().apply(viewId, (current) => appendProxy(current, page, proxyOrigin));
}

const PRESERVE_KEY = "cc-browser-preserve-log";

function savedPreserve(): boolean {
  try {
    return localStorage.getItem(PRESERVE_KEY) === "1";
  } catch {
    return false;
  }
}

/** "Conservar el registro": el panel sigue mostrando lo de las direcciones anteriores. Uno
 *  solo para la consola y la red de todas las pestañas, como la opción que es. */
export const usePreserveLog = create<{ on: boolean; toggle: () => void }>((set) => ({
  on: savedPreserve(),
  toggle: () => set((s) => {
    try {
      localStorage.setItem(PRESERVE_KEY, s.on ? "0" : "1");
    } catch {
      /* recordarlo es cortesía */
    }
    return { on: !s.on };
  }),
}));

/** Lo que muestra el panel de una página. */
export function useShownLog(viewId: string): DebugLog {
  const log = useDebugStore((s) => s.logs[viewId] ?? EMPTY_LOG);
  const preserve = usePreserveLog((s) => s.on);
  return useMemo(() => (preserve ? log : sinceNavigation(log)), [log, preserve]);
}
