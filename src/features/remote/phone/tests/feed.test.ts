/**
 * Lo que arma el escritorio, aplicado con el código de verdad del teléfono: lo que importa
 * es que las dos puntas terminen con la misma conversación.
 */
import { describe, expect, it } from "vitest";

import { reduceChat } from "@/features/chat/reduce";
import { emptyChat, type ChatEvent, type ChatItem, type ChatState } from "@/features/chat/types";

import { applyPatch } from "../../../../../mobile/src/lib/chat/apply";
import type { ChatSnapshot as PhoneSnapshot } from "../../../../../mobile/src/lib/chat/types";
import { bytesOf, changeOf, MAX_ITEM_BYTES, MAX_PAGE_BYTES, page, wireItem, type ChatMeta } from "../feed";

const meta: ChatMeta = {
  view: "chat", working: true, startedAt: null, status: null, usage: null,
  context: { used: null, window: null }, model: null, effort: null, permissionMode: null, queue: [],
};

const reduce = (state: ChatState, event: ChatEvent) => reduceChat(state, event);

const user = (id: number, text: string): ChatItem => ({ kind: "user", id, text, images: 0 });
const tool = (id: number, name: string, input: Record<string, unknown>, content: string, children: ChatItem[] = []) =>
  ({ kind: "tool", id, toolUseId: `t${id}`, name, label: name, input, children,
    result: { content, isError: false, images: 0, truncated: false } }) as Extract<ChatItem, { kind: "tool" }>;

describe("la conversación en el teléfono", () => {
  it("termina igual que en la computadora, con un cambio por evento", () => {
    const p = null;
    const events: ChatEvent[] = [
      { kind: "user", text: "arreglá el bug", images: 0 },
      { kind: "thinkingDelta", text: "a ver", parent: p },
      { kind: "thinkingDelta", text: " qué pasa", parent: p },
      { kind: "thinking", text: "a ver qué pasa", parent: p },
      { kind: "textDelta", text: "Voy a ", parent: p },
      { kind: "textDelta", text: "mirar 🧉", parent: p },
      { kind: "text", text: "Voy a mirar 🧉", parent: p },
      { kind: "toolStart", id: "x", name: "Task", parent: p },
      { kind: "toolUse", id: "x", name: "Task", input: { prompt: "buscá" }, label: "Task(buscá)", parent: p },
      { kind: "toolUse", id: "y", name: "Read", input: { file_path: "a.ts" }, label: "Read(a.ts)", parent: "x" },
      { kind: "toolResult", toolUseId: "y", content: "uno\ndos", isError: false, images: 0, truncated: false, parent: "x", patch: null },
      { kind: "toolResult", toolUseId: "x", content: "listo", isError: false, images: 0, truncated: false, parent: p, patch: null },
      { kind: "textDelta", text: "Hecho.", parent: p },
      { kind: "text", text: "Hecho.", parent: p },
      { kind: "result", ok: true, error: null, costUsd: 0.1, tokensIn: 1, tokensOut: 2, durationMs: 3 },
    ];
    let state = emptyChat();
    let phone = { tabId: "t", epoch: "e", rev: 0, ...page(state.items), meta } as PhoneSnapshot;
    let appended = 0;
    for (const event of events) {
      const next = reduce(state, event);
      const change = changeOf(state.items, next.items);
      state = next;
      if (!change) continue;
      if (change.kind === "reset") throw new Error("no hacía falta empezar de nuevo");
      appended += change.append.length;
      const patch = JSON.parse(JSON.stringify({ tabId: "t", epoch: "e", base: phone.rev, rev: phone.rev + 1, set: change.set, append: change.append }));
      const applied = applyPatch(phone, patch);
      if (applied.kind !== "ok") throw new Error(applied.kind);
      phone = applied.chat;
      expect(phone.items).toEqual(JSON.parse(JSON.stringify(page(state.items).items)));
    }
    expect(phone.items.length).toBeGreaterThan(4);
    expect(appended, "lo que se va escribiendo viaja de a pedacitos").toBeGreaterThanOrEqual(2);
  });

  it("otra conversación es empezar de nuevo", () => {
    expect(changeOf([user(1, "a"), user(2, "b")], [user(1, "a")])).toEqual({ kind: "reset" });
    expect(changeOf([user(1, "a")], [user(7, "z")])).toEqual({ kind: "reset" });
    const same = [user(1, "a")];
    expect(changeOf(same, same)).toBeNull();
    expect(changeOf(same, [...same])).toBeNull();
  });

  it("nada pesa más de lo que entra en un mensaje del relay", () => {
    const huge = "ñ\n".repeat(400_000);
    const children = Array.from({ length: 300 }, (_, i) => tool(1000 + i, "Bash", { command: huge }, huge));
    const items: ChatItem[] = [
      user(1, huge),
      tool(2, "Write", { file_path: "/a", content: huge }, "ok"),
      tool(3, "Bash", { command: huge }, huge),
      tool(4, "Task", { prompt: huge }, huge, children),
      { kind: "text", id: 5, text: huge, streaming: false },
      { kind: "compacted", id: 6, summary: huge },
      tool(7, "ExitPlanMode", { plan: huge }, ""),
      tool(8, "mcp__x", { list: Array.from({ length: 5000 }, () => huge.slice(0, 5000)) }, huge),
    ];
    for (const item of items) expect(bytesOf(wireItem(item)), item.kind).toBeLessThanOrEqual(MAX_ITEM_BYTES);
    const many = Array.from({ length: 60 }, (_, i) => user(i + 1, "x".repeat(10_000)));
    const last = page(many);
    expect(bytesOf(last.items)).toBeLessThanOrEqual(MAX_PAGE_BYTES + 100);
    expect(last.hasMore).toBe(true);
    expect(last.items[last.items.length - 1]!.id).toBe(60);
    // Página por página se llega a todo, sin saltear ni repetir.
    const ids = last.items.map((i) => i.id);
    for (let more = last.hasMore; more;) {
      const older = page(many, many.findIndex((i) => i.id === ids[0]));
      ids.unshift(...older.items.map((i) => i.id));
      more = older.hasMore;
    }
    expect(ids).toEqual(many.map((i) => i.id));
  });

  it("lo que se recorta se cuenta antes de recortarlo", () => {
    const read = wireItem(tool(1, "Read", { file_path: "a" }, "línea\n".repeat(5000)));
    expect(read).toMatchObject({ summary: { kind: "lines", count: 5000 }, result: { truncated: true } });
    const edit = wireItem(tool(2, "Edit", { file_path: "a", old_string: "uno\ndos", new_string: "uno\ntres" }, "ok"));
    expect(edit).toMatchObject({ diff: [" uno", "-dos", "+tres"], input: { file_path: "a" }, summary: { kind: "diff", added: 1, removed: 1 } });
    expect((edit as { input: object }).input).not.toHaveProperty("old_string");
  });
});
