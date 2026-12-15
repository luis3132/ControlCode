/**
 * Lo que se dice de una herramienta al lado de su título, plegada, como Claude Code
 * (`⎿ Read 120 lines`): lo justo para saber qué pasó sin abrirla.
 *
 * Puro, para poder probarlo. La traducción la pone quien lo dibuja.
 */
import { toolChange } from "./turnChanges";
import type { ChatItem } from "./types";

type Tool = Extract<ChatItem, { kind: "tool" }>;

export type ToolSummary =
  | { kind: "lines"; count: number }
  | { kind: "results"; count: number }
  | { kind: "tasks"; done: number; count: number }
  | { kind: "diff"; added: number; removed: number }
  | { kind: "text"; text: string }
  | { kind: "empty" };

const MAX_TEXT = 120;

const nonEmpty = (text: string) => text.split("\n").filter((l) => l.trim() !== "");

function firstLine(text: string): string | null {
  const line = nonEmpty(text)[0]?.trim();
  if (!line) return null;
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}…` : line;
}

/** `null` = no hay nada que agregar (todavía corre, o el título ya lo dice todo). */
export function toolSummary(tool: Tool): ToolSummary | null {
  const result = tool.result;
  if (!result) return null;
  const content = result.content ?? "";
  if (result.isError) {
    const line = firstLine(content);
    return line ? { kind: "text", text: line } : null;
  }
  switch (tool.name) {
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit": {
      const change = toolChange(tool);
      return change ? { kind: "diff", added: change.added, removed: change.removed } : null;
    }
    case "Read":
      return { kind: "lines", count: nonEmpty(content).length };
    case "Grep":
    case "Glob":
      return { kind: "results", count: /^no (files|matches) found/i.test(content.trim()) ? 0 : nonEmpty(content).length };
    case "TodoWrite": {
      const todos = Array.isArray(tool.input?.todos) ? (tool.input!.todos as { status?: string }[]) : [];
      return { kind: "tasks", done: todos.filter((t) => t?.status === "completed").length, count: todos.length };
    }
    case "Task":
    case "Agent":
    case "AskUserQuestion":
    case "ExitPlanMode":
      // Lo que importa está adentro (los pasos, las respuestas, el plan).
      return null;
    case "Bash": {
      const line = firstLine(content);
      return line ? { kind: "text", text: line } : { kind: "empty" };
    }
    default: {
      const line = firstLine(content);
      return line ? { kind: "text", text: line } : null;
    }
  }
}
