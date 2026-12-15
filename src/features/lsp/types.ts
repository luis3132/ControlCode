/** Lo que devuelve el cliente LSP de la app (ver `src-tauri/src/lsp`).
 *
 *  Las posiciones son las del protocolo: línea desde 0 y `character` en unidades UTF-16, que
 *  es también como cuentan JS y CodeMirror: se pasan sin convertir nada. */

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspTextEdit {
  range: LspRange;
  newText: string;
}

export interface LspLocation {
  path: string;
  range: LspRange;
}

export type LspSeverity = "error" | "warning" | "info" | "hint";

export interface LspDiagnostic {
  range: LspRange;
  severity: LspSeverity;
  message: string;
  source?: string | null;
  code?: string | null;
}

/** Los de un archivo. Cada aviso reemplaza la lista entera de ese archivo. */
export interface LspFileDiagnostics {
  path: string;
  diagnostics: LspDiagnostic[];
}

export interface LspCompletionItem {
  label: string;
  /** `CompletionItemKind` del protocolo. */
  kind?: number | null;
  detail?: string | null;
  /** Markdown. */
  documentation?: string | null;
  insertText?: string | null;
  /** `insertText`/`edit.newText` vienen con `$1`, `${1:x}`… */
  isSnippet?: boolean | null;
  edit?: LspTextEdit | null;
  filterText?: string | null;
  sortText?: string | null;
}

export interface LspCompletionList {
  /** El servidor no mandó todo: con cada letra nueva hay que volver a preguntar. */
  incomplete: boolean;
  items: LspCompletionItem[];
}

export interface LspHover {
  /** Markdown. */
  contents: string;
  range?: LspRange | null;
}

export interface LspOpened {
  /** El `languageId` si alguna extensión activa atiende este archivo; `null`: ninguna. */
  language: string | null;
  server: string | null;
}

export type LspServerState = "starting" | "indexing" | "ready" | "failed" | "stopped";

/** Un servidor de lenguaje: uno por extensión, lenguaje y raíz de proyecto. */
export interface LspServerInfo {
  extensionId: string;
  /** El id del lenguaje en el manifest (`rust`, `typescript`…). */
  language: string;
  name: string;
  root: string;
  state: LspServerState;
  /** Lo que está haciendo (indexando…) o por qué falló. */
  message?: string | null;
}
