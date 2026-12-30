/**
 * La conversación como viaja al teléfono. Puro, para poder probarlo.
 *
 * Al teléfono no le llega una imagen de la pantalla sino los datos: los mismos items que
 * dibuja el chat de la app. Va primero una foto con lo último de la conversación y después
 * solo lo que cambia. Dos cosas se cuidan:
 *
 * - **El tamaño.** Un frame del relay tiene tope (256 KiB, ya cifrado y en base64), y la
 *   salida de una herramienta puede pesar megas. Cada item se recorta a lo que se puede
 *   leer en un teléfono, y lo que se deduce del texto entero (cuántas líneas leyó, el diff)
 *   se calcula acá, antes de recortar.
 * - **El orden.** Cada cambio dice sobre qué revisión se aplica. Si el teléfono se perdió
 *   una, lo nota y pide la foto de nuevo en vez de mostrar una conversación con agujeros.
 */
import { toolChange } from "@/features/chat/turnChanges";
import { toolSummary, type ToolSummary } from "@/features/chat/toolSummary";
import type { ChatItem, ContextUse, LiveUsage } from "@/features/chat/types";
import { diffLines } from "@/shared/lineDiff";

type Tool = Extract<ChatItem, { kind: "tool" }>;

export interface WireTool {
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
  children: WireItem[];
}

export type WireItem =
  | Exclude<ChatItem, { kind: "tool" } | { kind: "side" }>
  | WireTool
  | { kind: "side"; id: number; question: string; running: boolean; items: WireItem[] };

export interface ChatMeta {
  /** `chat`: los turnos los corre la app. `terminal`: corre la TUI en su consola y esto se
   *  lee de su archivo de sesión. */
  view: "chat" | "terminal";
  working: boolean;
  startedAt: number | null;
  status: string | null;
  usage: LiveUsage | null;
  context: ContextUse;
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  queue: string[];
}

export interface ChatSnapshot {
  tabId: string;
  epoch: string;
  rev: number;
  items: WireItem[];
  hasMore: boolean;
  meta: ChatMeta;
}

export interface ChatPatch {
  tabId: string;
  epoch: string;
  /** La revisión sobre la que se aplica, y la que queda. */
  base: number;
  rev: number;
  /** Items nuevos o que cambiaron, enteros. */
  set?: WireItem[];
  /** Texto que se agrega al final de uno que se está escribiendo. */
  append?: { id: number; text: string }[];
  meta?: ChatMeta;
}

const MAX_TEXT = 24_000;
const MAX_RESULT = 4_000;
const MAX_INPUT = 1_500;
const MAX_DIFF_LINES = 160;
const MAX_DIFF_LINE = 400;
const MAX_CHILDREN = 40;
/** Lo que pesa como mucho un item, y una página entera. En bytes de JSON. */
export const MAX_ITEM_BYTES = 40_000;
export const MAX_PAGE_BYTES = 100_000;

const encoder = new TextEncoder();
export const bytesOf = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function clipDeep(value: unknown, max: number, depth = 0): unknown {
  if (typeof value === "string") return clip(value, max);
  if (value === null || typeof value !== "object") return value;
  if (depth > 5) return null;
  if (Array.isArray(value)) return value.slice(0, 40).map((v) => clipDeep(v, max, depth + 1));
  return Object.fromEntries(Object.entries(value).slice(0, 40).map(([k, v]) => [k, clipDeep(v, max, depth + 1)]));
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

function diffOf(tool: Tool): string[] | null {
  if (!["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(tool.name) || !tool.input) return null;
  const input = tool.input;
  let lines: string[];
  if (tool.result?.patch?.length) {
    lines = tool.result.patch.flatMap((hunk, i) => (i > 0 ? ["…", ...hunk.lines] : hunk.lines));
  } else if (tool.name === "Write") {
    lines = str(input.content).split("\n").map((l) => `+${l}`);
  } else {
    const edits = tool.name === "MultiEdit" && Array.isArray(input.edits)
      ? (input.edits as Record<string, unknown>[])
      : [input];
    lines = edits.flatMap((e, i) => {
      const diff = diffLines(str(e?.old_string), str(e?.new_string)).map((l) => `${l.sign}${l.text}`);
      return i > 0 ? ["…", ...diff] : diff;
    });
  }
  if (lines.length === 0) return null;
  const shown = lines.slice(0, MAX_DIFF_LINES).map((l) => clip(l, MAX_DIFF_LINE));
  return lines.length > MAX_DIFF_LINES ? [...shown, "…"] : shown;
}

function wireTool(tool: Tool): WireTool {
  const diff = diffOf(tool);
  // Lo que ya va en el diff no se manda otra vez en el input.
  const input = tool.input && diff
    ? Object.fromEntries(Object.entries(tool.input).filter(([k]) => !["content", "old_string", "new_string", "edits"].includes(k)))
    : tool.input;
  // `ExitPlanMode` trae el plan entero: es lo que se lee para aprobarlo.
  const maxInput = tool.name === "ExitPlanMode" ? MAX_TEXT : MAX_INPUT;
  return {
    kind: "tool",
    id: tool.id,
    toolUseId: tool.toolUseId,
    name: tool.name,
    label: clip(tool.label, 300),
    input: input ? (clipDeep(input, maxInput) as Record<string, unknown>) : null,
    result: tool.result && {
      content: clip(tool.result.content ?? "", MAX_RESULT),
      isError: tool.result.isError,
      images: tool.result.images,
      truncated: tool.result.truncated || (tool.result.content ?? "").length > MAX_RESULT,
    },
    summary: toolChange(tool) || tool.result ? toolSummary(tool) : null,
    diff,
    children: tool.children.slice(-MAX_CHILDREN).map(wireItem),
  };
}

/** Una herramienta que igual quedó enorme (un subagente con cientos de pasos): queda lo
 *  que dice qué fue, sin el detalle. */
function shrink(item: WireItem): WireItem {
  if (bytesOf(item) <= MAX_ITEM_BYTES) return item;
  if (item.kind === "tool") {
    const slim = (t: WireTool): WireTool => ({
      ...t,
      input: t.input ? (clipDeep(t.input, 300) as Record<string, unknown>) : null,
      result: t.result && { ...t.result, content: clip(t.result.content, 600), truncated: true },
      diff: t.diff ? t.diff.slice(0, 30) : null,
      children: [],
    });
    const children = item.children.slice(-12).map((c) =>
      c.kind === "tool" ? { ...slim(c), input: null, diff: null } : "text" in c ? { ...c, text: clip(c.text, 600) } : c
    );
    return { ...slim(item), children: children as WireItem[] };
  }
  if (item.kind === "side") return { ...item, items: item.items.slice(-4) };
  if (item.kind === "compacted") return { ...item, summary: item.summary && clip(item.summary, 6_000) };
  if ("text" in item) return { ...item, text: clip(item.text, 6_000) };
  return item;
}

/** Los items no mutan: el mismo objeto da siempre lo mismo. */
const cache = new WeakMap<ChatItem, WireItem>();

export function wireItem(item: ChatItem): WireItem {
  const known = cache.get(item);
  if (known) return known;
  const wire = shrink(build(item));
  cache.set(item, wire);
  return wire;
}

function build(item: ChatItem): WireItem {
  switch (item.kind) {
    case "tool":
      return wireTool(item);
    case "side":
      return { kind: "side", id: item.id, question: item.question, running: item.running, items: item.inner.items.map(wireItem) };
    case "command":
      return { ...item, args: clip(item.args, MAX_RESULT), output: item.output && clip(item.output, MAX_RESULT) };
    case "compacted":
      return { ...item, summary: item.summary && clip(item.summary, MAX_TEXT) };
    case "result":
      return { ...item, error: item.error && clip(item.error, MAX_RESULT) };
    default:
      return { ...item, text: clip(item.text, MAX_TEXT) };
  }
}

/** Los últimos items que entran en una página, terminando antes de `end`. Al menos uno. */
export function page(items: ChatItem[], end = items.length): { items: WireItem[]; hasMore: boolean } {
  const out: WireItem[] = [];
  let size = 0;
  let i = end - 1;
  for (; i >= 0; i--) {
    const wire = wireItem(items[i]!);
    size += bytesOf(wire);
    if (out.length > 0 && size > MAX_PAGE_BYTES) break;
    out.push(wire);
  }
  return { items: out.reverse(), hasMore: i >= 0 };
}

export type FeedChange =
  /** No se puede contar como un agregado (otra conversación, o un cambio enorme). */
  | { kind: "reset" }
  | { kind: "patch"; set: WireItem[]; append: { id: number; text: string }[] };

/** Qué cambió entre dos momentos de la conversación. `null` = nada que contar. */
export function changeOf(prev: ChatItem[], next: ChatItem[]): FeedChange | null {
  if (prev === next) return null;
  if (next.length < prev.length) return { kind: "reset" };
  const set: WireItem[] = [];
  const append: { id: number; text: string }[] = [];
  let size = 0;
  for (let i = 0; i < next.length; i++) {
    const a = prev[i];
    const b = next[i]!;
    if (a === b) continue;
    if (a && a.id !== b.id) return { kind: "reset" };
    const now = wireItem(b);
    if (a) {
      const before = wireItem(a);
      if (
        (now.kind === "text" || now.kind === "thinking") && before.kind === now.kind
        && now.streaming && now.text.startsWith(before.text)
      ) {
        const text = now.text.slice(before.text.length);
        if (text) append.push({ id: now.id, text });
        size += text.length;
        continue;
      }
    }
    set.push(now);
    size += bytesOf(now);
    if (size > MAX_PAGE_BYTES) return { kind: "reset" };
  }
  return set.length > 0 || append.length > 0 ? { kind: "patch", set, append } : null;
}
