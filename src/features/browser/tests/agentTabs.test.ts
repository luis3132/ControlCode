import { describe, expect, it } from "vitest";

import { pickTab, tabHeader, tabNumber, tabsList } from "../agentTabs";
import type { BrowserView } from "@/features/tabs/viewTabs";

const tab = (id: string, url: string, title = ""): BrowserView => ({
  id, kind: "browser", cwd: "/p", url, title, owner: { kind: "tab", id: "a1", label: "claude" },
});

const tabs = [tab("v1", "http://localhost:5173/login", "Login"), tab("v2", "http://localhost:5173/admin")];

describe("las pestañas de un agente", () => {
  it("se nombran por su número desde 1", () => {
    expect(pickTab(tabs, 2).id).toBe("v2");
    expect(tabNumber(tabs, "v1")).toBe(1);
    expect(tabNumber(tabs, "otra")).toBeNull();
  });

  it("un número que no existe dice cuáles hay", () => {
    expect(() => pickTab(tabs, 3)).toThrow("There is no tab 3: you have 2 (1, 2)");
    expect(() => pickTab([], 1, "controlcode_")).toThrow("controlcode_browser_navigate");
  });

  it("con varias, cada respuesta dice en cuál pasó", () => {
    expect(tabHeader(tabs, "v2", "http://localhost:5173/admin"))
      .toBe("[Your tab 2 of 2 · http://localhost:5173/admin]");
    // Con una sola no hay nada que distinguir.
    expect(tabHeader([tabs[0]], "v1", "http://x")).toBe("");
  });

  it("la lista marca la actual y el tamaño emulado", () => {
    const text = tabsList(tabs, "v2", (v) => (v.id === "v2" ? { viewport: { width: 390, height: 844 }, touch: true } : {}));
    expect(text).toContain('1. http://localhost:5173/login · "Login"');
    expect(text).toContain("2. http://localhost:5173/admin · 390×844 touch · ← current");
    expect(text).toContain("acts on tab 2 unless you pass `tab`");
  });
});
