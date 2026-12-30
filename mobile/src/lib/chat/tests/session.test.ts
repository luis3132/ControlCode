import { describe, expect, it } from "bun:test";

import { answersOf, questionsOf, togglePick } from "../questions";
import { ChatSession } from "../session";
import type { ChatItem, ChatMeta, ChatSnapshot } from "../types";

const meta: ChatMeta = {
  view: "chat", working: false, startedAt: null, status: null, usage: null,
  context: { used: null, window: null }, model: null, effort: null, permissionMode: null, queue: [],
};
const user = (id: number, text = `m${id}`): ChatItem => ({ kind: "user", id, text, images: 0 });
const snap = (over: Partial<ChatSnapshot> = {}): ChatSnapshot => ({ tabId: "t", epoch: "e", rev: 0, items: [user(5)], hasMore: false, meta, ...over });
const ids = (s: ChatSession) => s.view.chat?.items.map((i) => i.id);
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("el chat en el teléfono", () => {
  it("aplica un cambio que llegó antes que la foto", async () => {
    let answer!: (s: ChatSnapshot) => void;
    const s = new ChatSession("t", () => new Promise((r) => (answer = r as never)));
    const opening = s.open();
    s.onEvent({ kind: "patch", patch: { tabId: "t", epoch: "e", base: 2, rev: 3, set: [user(6)] } });
    s.onEvent({ kind: "patch", patch: { tabId: "t", epoch: "e", base: 3, rev: 4, set: [user(7)] } });
    answer(snap({ rev: 3, items: [user(5), user(6)] }));
    await opening;
    expect(ids(s)).toEqual([5, 6, 7]);
    expect(s.view.chat?.rev).toBe(4);
  });

  it("si falta uno en el medio, pide todo de nuevo", async () => {
    let opens = 0;
    const s = new ChatSession("t", async () => snap(++opens === 1 ? {} : { rev: 9, items: [user(5), user(9)] }) as never);
    await s.open();
    s.onEvent({ kind: "patch", patch: { tabId: "t", epoch: "e", base: 4, rev: 5, set: [user(8)] } });
    await settle();
    expect(opens).toBe(2);
    expect(ids(s)).toEqual([5, 9]);
  });

  it("carga lo anterior, y un cambio en algo que no se cargó no lo desordena", async () => {
    const s = new ChatSession("t", (async (method: string) =>
      method === "chat.open" ? snap({ hasMore: true }) : { items: [user(3), user(4), user(5)], hasMore: false }) as never);
    await s.open();
    s.onEvent({ kind: "patch", patch: { tabId: "t", epoch: "e", base: 0, rev: 1, set: [user(2)], append: [{ id: 1, text: "x" }] } });
    expect(ids(s)).toEqual([5]);
    await s.earlier();
    expect(ids(s)).toEqual([3, 4, 5]);
    expect(s.view.chat?.hasMore).toBe(false);
  });

  it("un error al abrir se muestra, y al volver la conexión se recupera", async () => {
    let fail = true;
    const s = new ChatSession("t", async () => {
      if (fail) throw new Error("no contestó");
      return snap() as never;
    });
    await s.open();
    expect(s.view.error).toBe("no contestó");
    fail = false;
    s.onEvent({ kind: "reattach" });
    await settle();
    expect(s.view).toMatchObject({ error: null, chat: { epoch: "e" } });
  });
});

describe("las preguntas del agente", () => {
  const questions = questionsOf({ questions: [
    { question: "¿Cuál?", options: [{ label: "A" }, { label: "B" }, { nada: 1 }] },
    { question: "¿Cuáles?", multiSelect: true, options: [{ label: "X" }, { label: "Y" }] },
    "basura",
  ] });

  it("arma la respuesta como la espera la herramienta", () => {
    expect(questions).toHaveLength(2);
    expect(questions[0]!.options).toHaveLength(2);
    expect(togglePick(questions[0]!, ["A"], "B")).toEqual(["B"]);
    expect(togglePick(questions[1]!, ["X"], "Y")).toEqual(["X", "Y"]);
    expect(togglePick(questions[1]!, ["X", "Y"], "X")).toEqual(["Y"]);
    expect(answersOf(questions, { "¿Cuáles?": ["X", "Y"] }, { "¿Cuáles?": " y otra ", "¿Cuál?": " " })).toEqual({ "¿Cuáles?": "X, Y, y otra" });
  });
});
