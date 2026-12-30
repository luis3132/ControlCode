import { invoke } from "@tauri-apps/api/core";

import type {
  LspCompletionList, LspFileDiagnostics, LspHover, LspLocation, LspOpened, LspServerInfo, LspTextEdit,
} from "./types";

/** El cliente LSP de la app. Todo por ruta absoluta; `cwd` es la carpeta del workspace de la
 *  tab, que decide qué extensiones de lenguaje están activas. */
export const lspOpen = (cwd: string, path: string, text: string) => invoke<LspOpened>("lsp_open", { cwd, path, text });
export const lspChange = (path: string, text: string) => invoke<null>("lsp_change", { path, text });
export const lspSave = (path: string, text: string) => invoke<null>("lsp_save", { path, text });
export const lspClose = (path: string) => invoke<null>("lsp_close", { path });

export const lspCompletion = (path: string, line: number, character: number, trigger?: string) =>
  invoke<LspCompletionList>("lsp_completion", { path, line, character, trigger });
export const lspHover = (path: string, line: number, character: number) =>
  invoke<LspHover | null>("lsp_hover", { path, line, character });
export const lspDefinition = (path: string, line: number, character: number) =>
  invoke<LspLocation[]>("lsp_definition", { path, line, character });
export const lspReferences = (path: string, line: number, character: number) =>
  invoke<LspLocation[]>("lsp_references", { path, line, character });
export const lspFormat = (path: string, tabSize: number, insertSpaces: boolean) =>
  invoke<LspTextEdit[]>("lsp_format", { path, tabSize, insertSpaces });

export const lspDiagnostics = (cwd: string) => invoke<LspFileDiagnostics[]>("lsp_diagnostics", { cwd });
export const lspServers = (cwd: string) => invoke<LspServerInfo[]>("lsp_servers", { cwd });
