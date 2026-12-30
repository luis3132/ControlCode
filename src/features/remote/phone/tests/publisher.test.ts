/** El recorrido entero del lado de la ventana, con el backend de mentira y el teléfono de verdad. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cmd: string; args: any }[] = [];
let transcript: unknown = null;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: any) => {
    calls.push({ cmd, args });
    if (cmd === "chat_transcript_since") {
      const next = transcript;
      transcript = null;
      return next;
    }
    if (cmd === "chat_transcript") return [];
    if (cmd === "chat_running") return false;
    return null;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

vi.hoisted(() => {
  const g = globalThis as any;
  const mem = new Map<string, string>();
  g.localStorage ??= { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v), removeItem: (k: string) => mem.delete(k) };
  g.window ??= g;
  g.document ??= { hidden: false, addEventListener() {}, documentElement: { lang: "" } };
});

import { useChatStore } from "@/features/chat/store";
import { useTabsStore } from "@/features/tabs/store";
import { ChatSession } from "../../../../../mobile/src/lib/chat/session";
import { initPhoneChats, runPhoneChat } from "../publisher";
import { usePhoneState } from "../state";

const setTabs = (tabs: object[]) => useTabsStore.setState({ tabs: tabs as never });
const tab = (over: object) => ({ id: "t1", cwd: "/x", agentId: "claude-code", agentLabel: "Claude Code", title: "x", ptyId: null, sessionId: "s1", ...over });

let stop = () => {};
let phone: ChatSession;

/** Le pasa al teléfono lo que la ventana publicó desde la última vez. */
function deliver() {
  for (const { cmd, args } of calls.splice(0)) {
    if (cmd !== "remote_publish_chat") continue;
    const data = JSON.parse(JSON.stringify(args.data));
    phone.onEvent(args.event === "chat.patch" ? { kind: "patch", patch: data } : { kind: "reset", chat: data });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  transcript = null;
  useChatStore.setState({ chats: {} });
  usePhoneState.setState({ connected: true, online: true, tabs: ["t1"] });
  stop = initPhoneChats();
  phone = new ChatSession("t1", async (method, params) =>
    JSON.parse(JSON.stringify(await runPhoneChat({ ...(params as object), op: method.replace("chat.", "") }))));
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe("un chat abierto en el teléfono", () => {
  it("en modo chat, sigue lo que se va escribiendo y sus ajustes", async () => {
    setTabs([tab({ mode: "html" })]);
    await phone.open();
    expect(phone.view.chat).toMatchObject({ items: [], meta: { view: "chat", permissionMode: "default" } });

    const store = useChatStore.getState();
    const say = (text: string) => store.onEnvelope("t1", { type: "events", side: false, events: [{ kind: "textDelta", text, parent: null }] });
    say("Hola");
    say(", qué");
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.filter((c) => c.cmd === "remote_publish_chat"), "lo que llega junto sale junto").toHaveLength(1);
    deliver();
    say(" tal");
    await vi.advanceTimersByTimeAsync(200);
    deliver();
    expect(phone.view.chat?.items).toMatchObject([{ kind: "text", text: "Hola, qué tal" }]);

    await runPhoneChat({ op: "set", tabId: "t1", permissionMode: "plan" });
    await vi.advanceTimersByTimeAsync(200);
    deliver();
    expect(phone.view.chat?.meta.permissionMode).toBe("plan");
    await expect(runPhoneChat({ op: "set", tabId: "t1", permissionMode: "bypassPermissions" })).rejects.toThrow();
  });

  it("un cambio perdido se nota y se vuelve a pedir todo", async () => {
    setTabs([tab({ mode: "html" })]);
    await phone.open();
    const store = useChatStore.getState();
    const say = async (text: string) => {
      store.onEnvelope("t1", { type: "events", side: false, events: [{ kind: "textDelta", text, parent: null }] });
      await vi.advanceTimersByTimeAsync(200);
    };
    await say("uno ");
    calls.length = 0; // este no llegó
    await say("dos");
    deliver();
    await vi.advanceTimersByTimeAsync(10);
    expect(phone.view.chat?.items).toMatchObject([{ text: "uno dos" }]);
  });

  it("en la consola, lee lo nuevo de su archivo de sesión", async () => {
    setTabs([tab({ ptyId: 3 })]);
    transcript = { from: 0, total: 1, digest: "a", stamp: "1", events: [{ kind: "user", text: "hola", images: 0 }] };
    await phone.open();
    expect(phone.view.chat).toMatchObject({ items: [{ kind: "user", text: "hola" }], meta: { view: "terminal" } });

    transcript = { from: 1, total: 2, digest: "b", stamp: "2", events: [{ kind: "text", text: "buenas", parent: null }] };
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls.find((c) => c.cmd === "chat_transcript_since" && c.args.known)?.args.known).toEqual({ total: 1, digest: "a", stamp: "1" });
    deliver();
    expect(phone.view.chat?.items).toMatchObject([{ text: "hola" }, { text: "buenas" }]);
  });

  it("cuando nadie mira, no se lee ni se manda nada más", async () => {
    setTabs([tab({ ptyId: 3 })]);
    await phone.open();
    usePhoneState.setState({ tabs: [] });
    calls.length = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual([]);
  });
});
