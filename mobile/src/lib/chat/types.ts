/**
 * La conversación como la manda Control Code. Espeja `src/features/remote/phone/feed.ts`
 * del escritorio (que es quien la arma); ver también `docs/remote-protocol.md`.
 */

export type ToolSummary =
  | { kind: "lines"; count: number }
  | { kind: "results"; count: number }
  | { kind: "tasks"; done: number; count: number }
  | { kind: "diff"; added: number; removed: number }
  | { kind: "text"; text: string }
  | { kind: "empty" };

export interface ToolItem {
  kind: "tool";
  id: number;
  toolUseId: string;
  name: string;
  label: string;
  input: Record<string, unknown> | null;
  result: { content: string; isError: boolean; images: number; truncated: boolean } | null;
  summary: ToolSummary | null;
  /** Las líneas de una edición, cada una con su signo adelante. */
  diff: string[] | null;
  /** Lo que hizo el subagente. */
  children: ChatItem[];
}

export type ChatItem =
  | { kind: "user"; id: number; text: string; images: number }
  | { kind: "text"; id: number; text: string; streaming: boolean }
  | { kind: "thinking"; id: number; text: string; streaming: boolean }
  | ToolItem
  | { kind: "command"; id: number; name: string; args: string; output: string | null }
  | { kind: "compacted"; id: number; summary: string | null }
  | { kind: "result"; id: number; ok: boolean; error: string | null; costUsd: number | null;
      tokensIn: number | null; tokensOut: number | null; durationMs: number | null }
  | { kind: "notice"; id: number; tone: "info" | "error"; text: string }
  | { kind: "side"; id: number; question: string; running: boolean; items: ChatItem[] };

export interface ChatMeta {
  /** `chat`: la maneja la app. `terminal`: corre la TUI en su consola. */
  view: "chat" | "terminal";
  working: boolean;
  startedAt: number | null;
  status: string | null;
  usage: { input: number | null; output: number | null } | null;
  context: { used: number | null; window: number | null };
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  /** Mensajes que esperan a que termine el turno. */
  queue: string[];
}

export interface ChatSnapshot {
  tabId: string;
  epoch: string;
  rev: number;
  items: ChatItem[];
  hasMore: boolean;
  meta: ChatMeta;
}

export interface ChatPatch {
  tabId: string;
  epoch: string;
  base: number;
  rev: number;
  set?: ChatItem[];
  append?: { id: number; text: string }[];
  meta?: ChatMeta;
}

export interface ChatOptions {
  models: { id: string; label: string }[];
  efforts: string[];
  modes: string[];
}
