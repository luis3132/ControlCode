/** Aplicar los cambios que manda el PC sobre lo que el teléfono ya tiene. Puro. */
import type { ChatItem, ChatPatch, ChatSnapshot } from "./types";

/**
 * - `ignore`: ya estaba contado, o es de una conversación que se dejó atrás.
 * - `gap`: falta uno en el medio; hay que pedir la foto de nuevo.
 */
export type Applied = { kind: "ok"; chat: ChatSnapshot } | { kind: "ignore" } | { kind: "gap" };

export function applyPatch(chat: ChatSnapshot, patch: ChatPatch): Applied {
  if (patch.epoch !== chat.epoch) return { kind: "gap" };
  if (patch.rev <= chat.rev) return { kind: "ignore" };
  if (patch.base !== chat.rev) return { kind: "gap" };

  let items = chat.items;
  if (patch.append?.length || patch.set?.length) {
    items = [...items];
    const at = new Map(items.map((item, i) => [item.id, i]));
    for (const { id, text } of patch.append ?? []) {
      const i = at.get(id);
      const item = i === undefined ? undefined : items[i];
      if (item && (item.kind === "text" || item.kind === "thinking")) items[i!] = { ...item, text: item.text + text };
      // Uno que no tenemos: o es de más arriba de lo que se cargó, o algo se perdió.
      else if (!isEarlier(chat, id)) return { kind: "gap" };
    }
    for (const item of patch.set ?? []) {
      const i = at.get(item.id);
      if (i !== undefined) items[i] = item;
      else if (!isEarlier(chat, item.id)) {
        at.set(item.id, items.length);
        items.push(item);
      }
    }
  }
  return { kind: "ok", chat: { ...chat, items, rev: patch.rev, meta: patch.meta ?? chat.meta } };
}

/** Los ids crecen: uno menor que el primero que tenemos es de una página que no se pidió. */
function isEarlier(chat: ChatSnapshot, id: number): boolean {
  const first = chat.items[0];
  return first !== undefined && id < first.id;
}

/** Agrega arriba una página más vieja, sin repetir lo que ya está. */
export function prepend(chat: ChatSnapshot, older: { items: ChatItem[]; hasMore: boolean }): ChatSnapshot {
  const have = new Set(chat.items.map((i) => i.id));
  return { ...chat, items: [...older.items.filter((i) => !have.has(i.id)), ...chat.items], hasMore: older.hasMore };
}
