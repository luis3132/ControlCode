/**
 * Los chats que un teléfono tiene abiertos, en vivo.
 *
 * El backend dice cuáles son (`usePhoneState`), y por cada uno que sea de esta ventana hay
 * un `Feed`: guarda lo último que se mandó, y cuando algo cambia manda la diferencia.
 *
 * De dónde sale la conversación depende de cómo corre la tab:
 * - en modo chat, del store del chat, que ya la tiene y la va escribiendo en vivo;
 * - en la consola, del archivo de sesión del agente, que se mira cada tanto. La TUI escribe
 *   ahí cada mensaje cuando lo termina, así que se ve por mensajes y no letra por letra.
 */
import { modelChoices, modelShownAs, parseSlash, slashAction } from "@/features/chat/message";
import { agentEfforts, chatModels } from "@/features/chat/ipc";
import { loadCommands, loadContextWindow, loadSeenModels } from "@/features/chat/prefs";
import { chatCaps, CHAT_AGENTS } from "@/features/chat/harness";
import { reduceAll } from "@/features/chat/reduce";
import { switchToHtml, switchToTerminal } from "@/features/chat/switchMode";
import { useChatStore } from "@/features/chat/store";
import { EFFORTS, emptyChat, type ChatState, type Effort, type PermissionMode } from "@/features/chat/types";
import { useTabsStore } from "@/features/tabs/store";
import type { Tab } from "@/features/tabs/types";
import { rouse } from "@/features/terminal/hibernation";
import { useTerminalActivity } from "@/features/terminal/terminalActivity";
import { pasteIntoTab, sendWhenReady } from "@/features/terminal/terminalRegistry";

import { changeOf, page, type ChatMeta, type ChatSnapshot } from "./feed";
import { publishChat, transcriptSince, type TranscriptPage } from "./ipc";
import { usePhoneState } from "./state";

/** Lo que se junta antes de mandar: el texto llega de a pedacitos, y cada mensaje se cifra
 *  y cuenta para el límite del relay. */
const FLUSH_MS = 150;
/** Cada cuánto se mira el archivo de una sesión que corre en la consola. */
const POLL_MS = 1500;

const tabOf = (tabId: string) => useTabsStore.getState().tabs.find((t) => t.id === tabId);

/** Por modelo, cómo se lo muestra ("Opus 5.5"), con las mismas reglas que el selector. */
const modelName = (model: string | null) => (model ? modelShownAs(model, []) : null);

class Feed {
  private epoch: string = crypto.randomUUID();
  private rev = 0;
  private sent: ChatState["items"] = [];
  private sentMeta = "";
  private source = "";
  private timer: number | undefined;
  private poll: number | undefined;
  private polling: Promise<void> | null = null;
  private transcript = emptyChat();
  private known: Pick<TranscriptPage, "total" | "digest" | "stamp"> | null = null;
  private transcriptOf = "";
  private closed = false;
  /** Mientras no haya una foto pedida, no hay a quién contarle cambios. */
  private opened = false;

  constructor(readonly tabId: string) {
    this.poll = window.setInterval(() => void this.read(), POLL_MS);
  }

  close() {
    this.closed = true;
    window.clearTimeout(this.timer);
    window.clearInterval(this.poll);
  }

  /** Algo pudo haber cambiado: se mira dentro de un momento, junto con lo que siga. */
  touch = () => {
    if (this.closed || this.timer !== undefined) return;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, FLUSH_MS);
  };

  /** Lee lo nuevo del archivo de sesión (solo si la tab corre en la consola). */
  private read(): Promise<void> {
    this.polling ??= this.readOnce().finally(() => { this.polling = null; });
    return this.polling;
  }

  private async readOnce() {
    const tab = tabOf(this.tabId);
    if (!tab || tab.mode === "html" || !CHAT_AGENTS.includes(tab.agentId)) return;
    const of = tab.sessionId ?? "";
    if (of !== this.transcriptOf) {
      this.transcriptOf = of;
      this.transcript = emptyChat();
      this.known = null;
      this.touch();
    }
    if (!tab.sessionId) return;
    const news = await transcriptSince({
      cwd: tab.cwd, sessionId: tab.sessionId, accountId: tab.accountId ?? null, agentId: tab.agentId, known: this.known,
    }).catch((e) => {
      console.error(e);
      return null;
    });
    // Mientras se leía pudo cambiar de sesión: eso ya no es de esta.
    if (!news || this.closed || this.transcriptOf !== of) return;
    this.known = { total: news.total, digest: news.digest, stamp: news.stamp };
    this.transcript = reduceAll(news.from === 0 ? emptyChat() : this.transcript, news.events);
    this.touch();
  }

  private now(tab: Tab): { items: ChatState["items"]; meta: ChatMeta; source: string } {
    if (tab.mode === "html") {
      const c = useChatStore.getState().get(tab.id);
      const model = c.model ?? c.chat.info?.model ?? null;
      return {
        items: c.chat.items,
        source: "chat",
        meta: {
          view: "chat",
          working: c.running || c.starting,
          startedAt: c.startedAt,
          status: c.chat.status,
          usage: c.chat.usage,
          context: { used: c.chat.context.used, window: c.chat.context.window ?? loadContextWindow(c.chat.info?.model ?? null) },
          model: modelName(model),
          effort: c.effort,
          permissionMode: c.mode,
          queue: c.queue.map((q) => (q.text.length > 500 ? `${q.text.slice(0, 500)}…` : q.text)),
        },
      };
    }
    const since = useTerminalActivity.getState().workingSince[tab.id] ?? null;
    return {
      items: this.transcript.items,
      source: `terminal:${tab.sessionId ?? ""}`,
      meta: {
        view: "terminal",
        working: since !== null,
        startedAt: since,
        status: null,
        usage: null,
        context: this.transcript.context,
        model: modelName(this.transcript.info?.model ?? null),
        effort: null,
        permissionMode: null,
        queue: [],
      },
    };
  }

  private snapshot(items: ChatState["items"], meta: ChatMeta): ChatSnapshot {
    return { tabId: this.tabId, epoch: this.epoch, rev: this.rev, ...page(items), meta };
  }

  flush() {
    const tab = tabOf(this.tabId);
    if (this.closed || !tab || !this.opened) return;
    const { items, meta, source } = this.now(tab);
    const change = source === this.source ? changeOf(this.sent, items) : ({ kind: "reset" } as const);
    const metaJson = JSON.stringify(meta);
    const metaChanged = metaJson !== this.sentMeta;
    if (!change && !metaChanged) {
      this.sent = items;
      return;
    }
    this.sent = items;
    this.sentMeta = metaJson;
    this.source = source;
    if (change?.kind === "reset") {
      this.epoch = crypto.randomUUID();
      this.rev = 0;
      publishChat(this.tabId, "chat.reset", this.snapshot(items, meta)).catch(console.error);
      return;
    }
    const base = this.rev++;
    publishChat(this.tabId, "chat.patch", {
      tabId: this.tabId,
      epoch: this.epoch,
      base,
      rev: this.rev,
      ...(change?.set.length ? { set: change.set } : {}),
      ...(change?.append.length ? { append: change.append } : {}),
      ...(metaChanged ? { meta } : {}),
    }).catch(console.error);
  }

  /** La foto para un teléfono que recién abre el chat. Lo que estaba por mandarse sale
   *  antes, así la foto y los cambios que sigan son de la misma cuenta. */
  async open(): Promise<ChatSnapshot> {
    const tab = tabOf(this.tabId);
    if (!tab) throw new Error("Esa sesión ya no está abierta.");
    if (tab.mode === "html") await useChatStore.getState().load(tab);
    else await this.read();
    const current = tabOf(this.tabId) ?? tab;
    if (this.opened) this.flush();
    const { items, meta, source } = this.now(current);
    this.opened = true;
    this.sent = items;
    this.sentMeta = JSON.stringify(meta);
    this.source = source;
    return this.snapshot(items, meta);
  }

  earlier(before: number) {
    const end = this.sent.findIndex((i) => i.id === before);
    return end <= 0 ? { items: [], hasMore: false } : page(this.sent, end);
  }
}

const feeds = new Map<string, Feed>();

function feedFor(tabId: string): Feed {
  let feed = feeds.get(tabId);
  if (!feed) feeds.set(tabId, (feed = new Feed(tabId)));
  return feed;
}

/** Mantiene un `Feed` por cada chat abierto en un teléfono que sea de esta ventana. */
export function initPhoneChats(): () => void {
  const sync = () => {
    const wanted = new Set(usePhoneState.getState().tabs);
    for (const [id, feed] of feeds) {
      if (wanted.has(id) && tabOf(id)) continue;
      feed.close();
      feeds.delete(id);
    }
  };
  const touchAll = () => feeds.forEach((feed) => feed.touch());
  const stops = [
    usePhoneState.subscribe(sync),
    useTabsStore.subscribe((s, prev) => {
      if (s.tabs === prev.tabs) return;
      sync();
      touchAll();
    }),
    useChatStore.subscribe((s, prev) => {
      for (const [id, feed] of feeds) if (s.chats[id] !== prev.chats[id]) feed.touch();
    }),
    useTerminalActivity.subscribe(touchAll),
  ];
  return () => {
    stops.forEach((stop) => stop());
    feeds.forEach((feed) => feed.close());
    feeds.clear();
  };
}

// ── Lo que pide el teléfono ──────────────────────────────────────

const PHONE_MODES: PermissionMode[] = ["default", "acceptEdits", "plan"];

async function send(tab: Tab, text: string): Promise<void> {
  if (!text.trim()) throw new Error("El mensaje está vacío.");
  if (tab.mode !== "html") {
    // Una que todavía no se lanzó (quedó de la vez anterior): se lanza, y el mensaje sale
    // cuando la TUI termina de arrancar.
    if (tab.ptyId == null) {
      rouse(tab.id);
      sendWhenReady(tab.id, text);
      return;
    }
    if (!pasteIntoTab(tab.id, text, true)) throw new Error("Esa sesión no tiene una terminal abierta.");
    return;
  }
  const store = useChatStore.getState();
  // Con la conversación ya cargada: si no, la carga llegaría después y taparía el mensaje.
  await store.load(tab);
  const seen = loadCommands(tab.cwd);
  const known = seen.slash.map((name) => ({ name, description: "", argumentHint: "", aliases: [], builtin: false }));
  const action = slashAction(text, { known, terminal: seen.terminal });
  if (action.kind === "console") throw new Error(`/${action.name} solo existe en la consola: pasá la sesión a la consola para usarlo.`);
  if (action.kind === "send") return store.send(tab.id, { text, images: [] });
  const args = parseSlash(text)?.args ?? "";
  switch (action.name) {
    case "clear": return void store.newConversation(tab.id);
    case "btw":
      if (!args) throw new Error("Escribí la pregunta después de /btw.");
      return store.askSide(tab.id, args);
    case "model":
      if (!args) throw new Error("Elegí el modelo desde los ajustes de la sesión.");
      return store.setModel(tab.id, args === "default" ? null : args);
    case "effort":
      if (args !== "default" && !(EFFORTS as string[]).includes(args)) throw new Error(`Esfuerzo desconocido. Hay: ${EFFORTS.join(", ")}.`);
      return store.setEffort(tab.id, args === "default" ? null : (args as Effort));
    case "mode": throw new Error("Elegí el modo de permisos desde los ajustes de la sesión.");
  }
}

function set(tab: Tab, args: Record<string, unknown>) {
  if (tab.mode !== "html") throw new Error("Eso se cambia en modo chat.");
  const store = useChatStore.getState();
  if ("model" in args) store.setModel(tab.id, typeof args.model === "string" ? args.model : null);
  if ("effort" in args) {
    const effort = args.effort;
    if (effort !== null && !(EFFORTS as unknown[]).includes(effort)) throw new Error("Ese esfuerzo no existe.");
    store.setEffort(tab.id, effort as Effort | null);
  }
  if ("permissionMode" in args) {
    // Saltarse los permisos se elige sentado en la computadora, no desde el teléfono.
    if (!(PHONE_MODES as unknown[]).includes(args.permissionMode)) throw new Error("Ese modo no se puede elegir desde el teléfono.");
    store.setMode(tab.id, args.permissionMode as PermissionMode);
  }
}

async function options(tab: Tab) {
  const [models, efforts] = await Promise.all([
    chatModels(tab.accountId ?? null, tab.agentId).catch(() => []),
    agentEfforts(tab.agentId).catch(() => []),
  ]);
  return {
    models: modelChoices(models, loadSeenModels(tab.cwd)),
    efforts: efforts.filter((e) => (EFFORTS as string[]).includes(e)),
    modes: chatCaps(tab.agentId).modes ? PHONE_MODES : [],
  };
}

/** Un pedido del teléfono sobre el chat de una tab (ver `remote::chat` en Rust). */
export async function runPhoneChat(args: Record<string, unknown>): Promise<unknown> {
  const tab = tabOf(String(args.tabId ?? ""));
  if (!tab) throw new Error("Esa sesión ya no está abierta.");
  switch (args.op) {
    case "open": return feedFor(tab.id).open();
    case "earlier": return feedFor(tab.id).earlier(Number(args.before));
    case "send": await send(tab, String(args.text ?? "")); return {};
    case "stop":
      if (tab.mode !== "html") throw new Error("Eso se para desde la terminal.");
      await useChatStore.getState().stop(tab.id);
      return {};
    case "set": set(tab, args); return {};
    case "options": return options(tab);
    case "view":
      if (!CHAT_AGENTS.includes(tab.agentId)) throw new Error("Ese agente no tiene modo chat.");
      if (args.view === "chat" && tab.mode !== "html") await switchToHtml(tab);
      else if (args.view === "terminal" && tab.mode === "html") await switchToTerminal(tab);
      return {};
    default: throw new Error(`No sé hacer '${String(args.op)}' con un chat`);
  }
}
