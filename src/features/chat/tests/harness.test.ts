import { describe, expect, it } from "vitest";

import { CHAT_AGENTS, chatCaps } from "../harness";

describe("lo que puede cada CLI en el chat", () => {
  it("el chat maneja las CLIs que tienen modo headless", () => {
    expect(CHAT_AGENTS).toEqual(expect.arrayContaining(["claude-code", "opencode", "codex", "gemini-cli", "kimi-code"]));
    expect(CHAT_AGENTS).not.toContain("bash");
  });

  it("solo Claude Code describe sus comandos, pregunta al margen y pide permisos", () => {
    expect(chatCaps("claude-code")).toEqual({ commands: true, side: true, sessionSettings: true, modes: true, approvals: true });
    for (const id of ["opencode", "codex", "gemini-cli"]) {
      expect(chatCaps(id)).toMatchObject({ commands: false, side: false, approvals: false, modes: true });
    }
    // Kimi con `--prompt` no acepta otro modo.
    expect(chatCaps("kimi-code").modes).toBe(false);
  });
});
