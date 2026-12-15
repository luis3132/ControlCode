import { describe, expect, it } from "vitest";

import { changesByTurn } from "../turnChanges";
import type { ChatItem, ToolResult } from "../types";

let id = 0;
const ok = (extra: Partial<ToolResult> = {}): ToolResult =>
  ({ content: "", isError: false, images: 0, truncated: false, ...extra }) as ToolResult;
const tool = (name: string, input: Record<string, unknown>, result: ToolResult | null = ok(), children: ChatItem[] = []): ChatItem =>
  ({ kind: "tool", id: ++id, toolUseId: `t${id}`, name, label: name, input, result, children });
const result = (): ChatItem =>
  ({ kind: "result", id: ++id, ok: true, error: null, costUsd: null, tokensIn: null, tokensOut: null, durationMs: null });

describe("lo que cambió cada turno", () => {
  it("suma por archivo, con el diff de la CLI si lo hay", () => {
    const items: ChatItem[] = [
      { kind: "user", id: ++id, text: "arreglá", images: 0 },
      tool("Edit", { file_path: "/p/a.ts", old_string: "x", new_string: "y\nz" }),
      tool("Edit", { file_path: "/p/a.ts" }, ok({ patch: [{ oldStart: 1, newStart: 1, lines: [" igual", "-sale", "+entra", "+otra"] }] })),
      tool("Write", { file_path: "/p/nuevo.md", content: "uno\ndos\ntres" }),
      tool("Read", { file_path: "/p/b.ts" }),
      // Falló: no cambió nada.
      tool("Edit", { file_path: "/p/c.ts", old_string: "a", new_string: "b" }, ok({ isError: true })),
    ];
    const end = result();
    const turns = changesByTurn([...items, end]);
    expect(turns.get(end.id)).toEqual([
      { path: "/p/a.ts", added: 4, removed: 2 },
      { path: "/p/nuevo.md", added: 3, removed: 0 },
    ]);
  });

  it("cada turno cuenta lo suyo, subagentes incluidos, y uno sin cambios no aparece", () => {
    const first = result();
    const quiet = result();
    const second = result();
    const turns = changesByTurn([
      tool("Edit", { file_path: "/p/a.ts", old_string: "a", new_string: "b" }),
      first,
      tool("Bash", { command: "ls" }),
      quiet,
      tool("Task", {}, ok(), [tool("MultiEdit", { file_path: "/p/b.ts", edits: [{ old_string: "1", new_string: "2" }, { old_string: "", new_string: "3" }] })]),
      second,
    ]);
    expect(turns.get(first.id)).toEqual([{ path: "/p/a.ts", added: 1, removed: 1 }]);
    expect(turns.has(quiet.id)).toBe(false);
    expect(turns.get(second.id)).toEqual([{ path: "/p/b.ts", added: 2, removed: 1 }]);
  });
});
