import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";

import { isInside } from "./convert";
import { lspDiagnostics, lspServers } from "./ipc";
import type { LspDiagnostic, LspFileDiagnostics, LspServerInfo } from "./types";

/**
 * Lo que saben los servidores de lenguaje: los problemas de cada archivo y en qué anda cada
 * servidor. Lo usan el editor (subrayados) y el panel de Problemas, de la misma fuente que la
 * tool `lsp_diagnostics` de los agentes: la persona y el agente ven lo mismo.
 *
 * El backend avisa cada cambio (`lsp-diagnostics`, `lsp-status`); `load` es solo para
 * ponerse al día al cambiar de carpeta o abrir una ventana.
 */
interface LspState {
  /** Por ruta absoluta. Un archivo sin problemas no está. */
  diagnostics: Record<string, LspDiagnostic[]>;
  /** Por `serverKey`. */
  servers: Record<string, LspServerInfo>;
  load: (cwd: string) => Promise<void>;
}

export const serverKey = (s: Pick<LspServerInfo, "extensionId" | "language" | "root">) => `${s.extensionId}|${s.language}|${s.root}`;

export const useLspStore = create<LspState>((set) => ({
  diagnostics: {},
  servers: {},
  load: async (cwd) => {
    startLspEvents();
    try {
      const [files, servers] = await Promise.all([lspDiagnostics(cwd), lspServers(cwd)]);
      set((s) => {
        // Lo de esta carpeta se reemplaza entero: lo que ya no está, se resolvió.
        const diagnostics = Object.fromEntries(Object.entries(s.diagnostics).filter(([path]) => !isInside(path, cwd)));
        for (const f of files) if (f.diagnostics.length) diagnostics[f.path] = f.diagnostics;
        const next = Object.fromEntries(Object.entries(s.servers).filter(([, sv]) => !isInside(sv.root, cwd)));
        for (const sv of servers) next[serverKey(sv)] = sv;
        return { diagnostics, servers: next };
      });
    } catch (e) {
      // Sin cliente LSP (o sin extensiones de lenguaje) no hay nada que mostrar.
      console.debug("[lsp]", e);
    }
  },
}));

let started = false;

/** Una vez por ventana. */
export function startLspEvents(): void {
  if (started) return;
  started = true;
  void listen<LspFileDiagnostics>("lsp-diagnostics", (e) => {
    const { path, diagnostics } = e.payload;
    useLspStore.setState((s) => {
      const next = { ...s.diagnostics };
      if (diagnostics.length) next[path] = diagnostics;
      else delete next[path];
      return { diagnostics: next };
    });
  }).catch((e) => console.debug("[lsp]", e));
  void listen<LspServerInfo>("lsp-status", (e) => {
    useLspStore.setState((s) => ({ servers: { ...s.servers, [serverKey(e.payload)]: e.payload } }));
  }).catch((e) => console.debug("[lsp]", e));
}

/** Cuántos errores y advertencias hay en `cwd`. */
export function countIn(diagnostics: Record<string, LspDiagnostic[]>, cwd: string | null, severity: LspDiagnostic["severity"]): number {
  if (!cwd) return 0;
  let n = 0;
  for (const [path, list] of Object.entries(diagnostics)) {
    if (isInside(path, cwd)) for (const d of list) if (d.severity === severity) n++;
  }
  return n;
}
