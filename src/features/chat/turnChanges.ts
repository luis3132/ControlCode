/**
 * Lo que cambió cada turno, para el resumen del final: qué archivos tocó y cuántas líneas
 * entraron y salieron de cada uno, como el "N files changed" de Claude Code.
 *
 * Puro, para poder probarlo. Cuenta lo que hicieron las herramientas que escriben y
 * terminaron bien, también las de un subagente.
 */
import { diffLines, type PatchHunk } from "@/shared/lineDiff";

import type { ChatItem } from "./types";

export interface FileChange {
  path: string;
  added: number;
  removed: number;
}

const WRITERS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

type Tool = Extract<ChatItem, { kind: "tool" }>;

const str = (v: unknown) => (typeof v === "string" ? v : "");

function countPatch(hunks: PatchHunk[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const h of hunks) {
    for (const line of h.lines) {
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
    }
  }
  return { added, removed };
}

function countDiff(before: string, after: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diffLines(before, after)) {
    if (line.sign === "+") added++;
    else if (line.sign === "-") removed++;
  }
  return { added, removed };
}

/** Lo que cambió UNA herramienta. `null` si no escribe, falló o no terminó. */
export function toolChange(tool: Tool): FileChange | null {
  if (!WRITERS.has(tool.name) || !tool.result || tool.result.isError) return null;
  const input = tool.input ?? {};
  const path = str(input.file_path) || str(input.notebook_path);
  if (!path) return null;
  // El diff que hizo la CLI contra el archivo real es lo más fiel; sin él, lo que pidió.
  if (tool.result.patch?.length) return { path, ...countPatch(tool.result.patch) };
  if (tool.name === "Write") return { path, added: str(input.content).split("\n").length, removed: 0 };
  if (tool.name === "MultiEdit" && Array.isArray(input.edits)) {
    const sum = { added: 0, removed: 0 };
    for (const e of input.edits as Record<string, unknown>[]) {
      const c = countDiff(str(e?.old_string), str(e?.new_string));
      sum.added += c.added;
      sum.removed += c.removed;
    }
    return { path, ...sum };
  }
  return { path, ...countDiff(str(input.old_string), str(input.new_string)) };
}

function collect(items: ChatItem[], into: Map<string, FileChange>): void {
  for (const item of items) {
    if (item.kind !== "tool") continue;
    const change = toolChange(item);
    if (change) {
      const prev = into.get(change.path);
      into.set(change.path, prev
        ? { path: change.path, added: prev.added + change.added, removed: prev.removed + change.removed }
        : change);
    }
    collect(item.children, into);
  }
}

/**
 * Por cada cierre de turno (su `id`), los archivos que cambió ese turno: lo que hay entre
 * el cierre anterior y este. Los turnos sin cambios no aparecen.
 */
export function changesByTurn(items: ChatItem[]): Map<number, FileChange[]> {
  const out = new Map<number, FileChange[]>();
  let turn: ChatItem[] = [];
  for (const item of items) {
    if (item.kind !== "result") {
      turn.push(item);
      continue;
    }
    const files = new Map<string, FileChange>();
    collect(turn, files);
    if (files.size > 0) out.set(item.id, [...files.values()]);
    turn = [];
  }
  return out;
}
