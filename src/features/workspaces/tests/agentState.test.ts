import { describe, expect, it } from "vitest";

import { resolveState, shortTitle, summarize } from "../agentState";

const facts = { asking: false, working: false, workingSince: null, finished: false, dormant: false, launched: true };

describe("resolveState", () => {
  it("un permiso pendiente le gana a todo", () => {
    expect(resolveState({ ...facts, asking: true, working: true }).state).toBe("waiting");
  });

  it("una tab restaurada sin lanzar está dormida, no arrancando", () => {
    expect(resolveState({ ...facts, launched: false, dormant: true }).state).toBe("asleep");
    expect(resolveState({ ...facts, launched: false }).state).toBe("starting");
  });

  it("trabajando lleva desde cuándo", () => {
    expect(resolveState({ ...facts, working: true, workingSince: 5 })).toEqual({ state: "working", since: 5 });
  });
});

describe("summarize", () => {
  it("muestra lo más urgente de la carpeta", () => {
    expect(summarize(["idle", "working", "waiting"])).toBe("waiting");
    expect(summarize(["asleep", "done"])).toBe("done");
    expect(summarize([])).toBeNull();
  });
});

describe("shortTitle", () => {
  it("saca la carpeta, que ya está arriba", () => {
    expect(shortTitle("Claude Code — ControlCode", "ControlCode")).toBe("Claude Code");
    expect(shortTitle("Arreglar el login", "ControlCode")).toBe("Arreglar el login");
  });
});
