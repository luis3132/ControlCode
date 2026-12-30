/** Textos cortos del chat. */
import type { ToolSummary } from "./types";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function summaryText(s: ToolSummary): string {
  switch (s.kind) {
    case "lines": return count(s.count, "línea", "líneas");
    case "results": return count(s.count, "resultado", "resultados");
    case "tasks": return `${s.done}/${s.count} hechas`;
    case "diff": return `+${s.added} −${s.removed}`;
    case "text": return s.text;
    case "empty": return "Sin salida";
  }
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** "hace 5 min", para saber hace cuánto que una sesión está en lo que está. */
export function ago(since: number, now = Date.now()): string {
  const m = Math.floor((now - since) / 60_000);
  if (m < 1) return "recién";
  if (m < 60) return `hace ${m} min`;
  if (m < 60 * 24) return `hace ${Math.floor(m / 60)} h`;
  return `hace ${Math.floor(m / (60 * 24))} d`;
}

export const MODE_LABEL: Record<string, [string, string]> = {
  default: ["Preguntar", "Pide permiso para editar y ejecutar"],
  acceptEdits: ["Aceptar ediciones", "Edita archivos sin preguntar; los comandos sí"],
  plan: ["Planificar", "Solo lee y propone un plan, no cambia nada"],
  bypassPermissions: ["Sin preguntar", "Hace todo sin pedir permiso"],
};

export const EFFORT_LABEL: Record<string, string> = { low: "Bajo", medium: "Medio", high: "Alto", xhigh: "Muy alto", max: "Máximo" };
