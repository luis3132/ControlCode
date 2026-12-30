import { describe, expect, it } from "vitest";

import { toolSummary } from "../toolSummary";
import type { ChatItem, ToolResult } from "../types";

const tool = (name: string, input: Record<string, unknown>, content: string | null, isError = false) =>
  ({
    kind: "tool", id: 1, toolUseId: "t", name, label: name, input, children: [],
    result: content === null ? null : ({ content, isError, images: 0, truncated: false } as ToolResult),
  }) as Extract<ChatItem, { kind: "tool" }>;

describe("el resumen de una herramienta plegada", () => {
  it("dice lo justo según la herramienta", () => {
    expect(toolSummary(tool("Read", { file_path: "a" }, "1\tuno\n2\tdos\n3\ttres\n"))).toEqual({ kind: "lines", count: 3 });
    expect(toolSummary(tool("Grep", { pattern: "x" }, "a.ts\nb.ts"))).toEqual({ kind: "results", count: 2 });
    expect(toolSummary(tool("Glob", { pattern: "*" }, "No files found"))).toEqual({ kind: "results", count: 0 });
    expect(toolSummary(tool("Edit", { file_path: "a", old_string: "x", new_string: "y\nz" }, "ok")))
      .toEqual({ kind: "diff", added: 2, removed: 1 });
    expect(toolSummary(tool("TodoWrite", { todos: [{ status: "completed" }, { status: "pending" }] }, "ok")))
      .toEqual({ kind: "tasks", done: 1, count: 2 });
    expect(toolSummary(tool("Bash", { command: "ls" }, "\n  src\npackage.json"))).toEqual({ kind: "text", text: "src" });
    expect(toolSummary(tool("Bash", { command: "true" }, ""))).toEqual({ kind: "empty" });
  });

  it("un error muestra su primera línea, y lo que corre no dice nada", () => {
    expect(toolSummary(tool("Bash", { command: "x" }, "x: command not found\nmás", true)))
      .toEqual({ kind: "text", text: "x: command not found" });
    expect(toolSummary(tool("Read", { file_path: "a" }, null))).toBeNull();
    expect(toolSummary(tool("Task", {}, "hecho"))).toBeNull();
  });

  it("recorta una línea larga", () => {
    const s = toolSummary(tool("WebFetch", { url: "u" }, "x".repeat(300)));
    expect(s?.kind === "text" && s.text.length).toBe(121);
  });
});
