/** Las preguntas de `AskUserQuestion`, como las arma y las espera la herramienta. */

export interface Question {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

export function questionsOf(input: Record<string, unknown>): Question[] {
  const raw = Array.isArray(input.questions) ? input.questions : [];
  return raw.flatMap((q) => {
    if (!q || typeof q !== "object" || typeof q.question !== "string") return [];
    const options = Array.isArray(q.options) ? q.options.filter((o: unknown) => typeof (o as { label?: unknown })?.label === "string") : [];
    return [{ ...q, options } as Question];
  });
}

/** Lo elegido y lo escrito a mano, separado por coma. Las que quedan sin contestar no van. */
export function answersOf(questions: Question[], picked: Record<string, string[]>, other: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of questions) {
    const parts = [...(picked[q.question] ?? []), (other[q.question] ?? "").trim()].filter(Boolean);
    if (parts.length > 0) out[q.question] = parts.join(", ");
  }
  return out;
}

/** Tocar una opción: la agrega o la saca; con una sola respuesta posible, reemplaza. */
export function togglePick(q: Question, now: string[], label: string): string[] {
  if (now.includes(label)) return now.filter((l) => l !== label);
  return q.multiSelect ? [...now, label] : [label];
}
