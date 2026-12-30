/**
 * El chat de una sesión, abierto en este teléfono: pide la foto, le aplica los cambios que
 * van llegando, y si se perdió uno (o se rehízo la conexión) pide la foto otra vez.
 *
 * Sin React ni red propia: recibe quién hace los pedidos, y así se prueba entero.
 */
import { applyPatch, prepend } from "./apply";
import type { ChatItem, ChatPatch, ChatSnapshot } from "./types";

export type ChatEvent =
  | { kind: "patch"; patch: ChatPatch }
  | { kind: "reset"; chat: ChatSnapshot }
  /** La conexión se rehízo: el PC ya no se acuerda de que estábamos mirando. */
  | { kind: "reattach" };

export interface ChatView {
  chat: ChatSnapshot | null;
  error: string | null;
  loadingEarlier: boolean;
}

type Request = <T>(method: string, params: unknown) => Promise<T>;

export class ChatSession {
  view: ChatView = { chat: null, error: null, loadingEarlier: false };
  private listeners = new Set<() => void>();
  /** Los cambios que llegaron mientras se pedía la foto: pueden venir antes que ella. */
  private early: ChatPatch[] = [];
  private opening = false;
  private again = false;

  constructor(readonly tabId: string, private readonly request: Request) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getView = () => this.view;

  private set(patch: Partial<ChatView>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  async open(): Promise<void> {
    if (this.opening) {
      this.again = true;
      return;
    }
    this.opening = true;
    this.early = [];
    try {
      let chat = await this.request<ChatSnapshot>("chat.open", { tabId: this.tabId });
      for (const patch of this.early) {
        const next = applyPatch(chat, patch);
        if (next.kind === "ok") chat = next.chat;
        // De otra época (de antes de esta foto) no importa; un hueco en la misma, sí.
        else if (next.kind === "gap" && patch.epoch === chat.epoch) this.again = true;
      }
      this.set({ chat, error: null });
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      this.opening = false;
      this.early = [];
      if (this.again) {
        this.again = false;
        void this.open();
      }
    }
  }

  onEvent = (e: ChatEvent) => {
    if (e.kind === "reattach") {
      void this.open();
      return;
    }
    if (e.kind === "reset") {
      // Si justo se está pidiendo la foto, no se sabe cuál de las dos es más nueva.
      if (this.opening) this.again = true;
      else this.set({ chat: e.chat, error: null });
      return;
    }
    if (this.opening) {
      this.early.push(e.patch);
      return;
    }
    if (!this.view.chat) return;
    const next = applyPatch(this.view.chat, e.patch);
    if (next.kind === "ok") this.set({ chat: next.chat });
    else if (next.kind === "gap") void this.open();
  };

  /** Trae lo anterior a lo primero que se ve. */
  async earlier(): Promise<void> {
    const chat = this.view.chat;
    const first = chat?.items[0];
    if (!chat?.hasMore || !first || this.view.loadingEarlier) return;
    this.set({ loadingEarlier: true });
    try {
      const older = await this.request<{ items: ChatItem[]; hasMore: boolean }>("chat.earlier", { tabId: this.tabId, before: first.id });
      const now = this.view.chat;
      // Mientras tanto pudo empezar otra conversación: eso ya no va arriba de esta.
      if (now && now.epoch === chat.epoch) this.set({ chat: prepend(now, older) });
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      this.set({ loadingEarlier: false });
    }
  }
}
