import { describe, expect, it } from "vitest";

import type { Tab } from "@/features/tabs/types";
import { phoneWorkspace } from "../workspace";

const tab = (id: string, cwd: string, over: Partial<Tab> = {}) =>
  ({ id, cwd, title: id, agentId: "claude-code", agentLabel: "Claude Code", ptyId: null, sessionId: null, ...over }) as Tab;

describe("el workspace del teléfono", () => {
  it("muestra solo las sesiones de la carpeta de la tab activa", () => {
    const tabs = [
      tab("a", "/code/uno", { mode: "html" }),
      tab("b", "/code/dos"),
      tab("c", "/code/uno", { agentId: "bash", agentLabel: "bash" }),
    ];
    const w = phoneWorkspace(tabs, "a", new Map([["a", { state: "working", since: 5 }]]));
    expect(w?.name).toBe("uno");
    expect(w?.sessions.map((s) => [s.id, s.chat, s.view, s.approvals, s.state])).toEqual([
      ["a", true, "chat", true, "working"],
      ["c", false, "terminal", false, "idle"],
    ]);
    expect(phoneWorkspace(tabs, "b", new Map())?.sessions.map((s) => s.id)).toEqual(["b"]);
  });

  it("sin tabs no hay workspace", () => {
    expect(phoneWorkspace([], null, new Map())).toBeNull();
  });
});
