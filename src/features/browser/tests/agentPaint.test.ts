import { beforeEach, describe, expect, it } from "vitest";

import {
  AGENT_PAINTS, agentPaint, forgetAgentPaints, preferredPaint, releaseAgentPaint, syncAgentTabs,
} from "../agentPaint";

/** Dos ids que el hash manda al mismo color: era justo el caso que pintaba igual a dos agentes. */
function collidingIds(): [string, string] {
  const seen = new Map<number, string>();
  for (let i = 0; ; i++) {
    const id = `tab-${i}`;
    const other = seen.get(preferredPaint(id));
    if (other) return [other, id];
    seen.set(preferredPaint(id), id);
  }
}

describe("agentPaint", () => {
  beforeEach(() => forgetAgentPaints());

  /// El mismo agente tiene que pintarse igual en su tab y en la de su navegador.
  it("el color de un id no cambia", () => {
    expect(agentPaint("tab-1")).toBe(agentPaint("tab-1"));
  });

  /// Con el hash solo, dos agentes podían caer en el mismo color y el color no decía nada.
  it("dos agentes abiertos nunca comparten color, aunque el hash coincida", () => {
    const [a, b] = collidingIds();
    syncAgentTabs([a, b]);
    expect(agentPaint(a)).not.toBe(agentPaint(b));
    // Y siguen así al volver a preguntar, en cualquier orden.
    expect(agentPaint(b)).not.toBe(agentPaint(a));
  });

  it("hasta llenar la paleta, cada agente tiene el suyo", () => {
    const ids = AGENT_PAINTS.map((_, i) => `agente-${i}`);
    syncAgentTabs(ids);
    expect(new Set(ids.map((id) => agentPaint(id).name)).size).toBe(AGENT_PAINTS.length);
  });

  it("el color de un agente cerrado queda libre", () => {
    const [a, b] = collidingIds();
    syncAgentTabs([a]);
    const first = agentPaint(a);
    releaseAgentPaint(a);
    syncAgentTabs([b]);
    expect(agentPaint(b)).toBe(first);
  });

  /// Al cambiar de workspace las tabs salen del store; al volver tienen que tener su color.
  it("cambiar de workspace no le cambia el color a nadie", () => {
    const [a, b] = collidingIds();
    syncAgentTabs([a, b]);
    const before = [agentPaint(a), agentPaint(b)];
    syncAgentTabs([]);
    syncAgentTabs([a, b]);
    expect([agentPaint(a), agentPaint(b)]).toEqual(before);
  });

  it("siempre devuelve un color de la paleta", () => {
    for (const id of ["", "x", "muy-largo-".repeat(20)]) {
      expect(AGENT_PAINTS).toContain(agentPaint(id));
    }
  });
});
