/**
 * En qué anda un agente, en lo que le importa a quien mira la lista:
 *
 * - `waiting`: pidió un permiso y está parado hasta que alguien conteste.
 * - `working`: está haciendo algo.
 * - `done`: terminó y todavía no se lo miró.
 * - `starting`: se está abriendo.
 * - `idle`: abierto, esperando que le escribas.
 * - `asleep`: quedó de la vez anterior y no se lanzó; arranca al entrar.
 */
export type AgentState = "waiting" | "working" | "done" | "starting" | "idle" | "asleep";

export interface StateInfo {
  state: AgentState;
  /** Desde cuándo trabaja (epoch ms). Solo con `working`, y solo si se sabe. */
  since: number | null;
}

export function resolveState(facts: {
  asking: boolean;
  workingSince: number | null;
  working: boolean;
  finished: boolean;
  dormant: boolean;
  launched: boolean;
}): StateInfo {
  if (facts.asking) return { state: "waiting", since: null };
  if (facts.working) return { state: "working", since: facts.workingSince };
  if (facts.finished) return { state: "done", since: null };
  if (facts.launched) return { state: "idle", since: null };
  return { state: facts.dormant ? "asleep" : "starting", since: null };
}

/** El orden en que un estado le gana a otro al resumir una carpeta en una sola marca. */
const PRIORITY: AgentState[] = ["waiting", "working", "done", "starting", "idle", "asleep"];

/** Lo más urgente de una carpeta: es lo que se ve con ella plegada. */
export function summarize(states: AgentState[]): AgentState | null {
  return PRIORITY.find((s) => states.includes(s)) ?? null;
}

/** El título sin la carpeta: adentro de ella, «Claude Code — Proyecto» repite el nombre que
 *  está dos renglones más arriba y deja sin lugar lo que sí distingue a un agente de otro. */
export function shortTitle(title: string, folder: string): string {
  const suffix = ` — ${folder}`;
  return title.endsWith(suffix) && title.length > suffix.length ? title.slice(0, -suffix.length) : title;
}
