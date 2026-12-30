/** El workspace que se ve en el teléfono: la carpeta de la tab activa, con sus sesiones. */
import { chatCaps, CHAT_AGENTS } from "@/features/chat/harness";
import { comparablePath } from "@/features/tabs/viewTabs";
import type { Tab } from "@/features/tabs/types";
import { shortTitle, type StateInfo } from "@/features/workspaces/agentState";

export interface PhoneSession {
  id: string;
  title: string;
  agentId: string;
  agentLabel: string;
  /** La app sabe leer su conversación. Si no (una terminal, una TUI propia), solo se la
   *  puede ver como terminal. */
  chat: boolean;
  view: "chat" | "terminal";
  /** Manda sus permisos a la app, así que se contestan desde el chat. */
  approvals: boolean;
  state: StateInfo["state"];
  since: number | null;
}

export interface PhoneWorkspace {
  cwd: string;
  name: string;
  sessions: PhoneSession[];
}

const folderOf = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;

export function phoneWorkspace(tabs: Tab[], activeTabId: string | null, states: Map<string, StateInfo>): PhoneWorkspace | null {
  const active = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  if (!active) return null;
  const key = comparablePath(active.cwd);
  const name = folderOf(active.cwd);
  return {
    cwd: active.cwd,
    name,
    sessions: tabs.filter((t) => comparablePath(t.cwd) === key).map((t) => {
      const info = states.get(t.id);
      const html = t.mode === "html";
      return {
        id: t.id,
        title: shortTitle(t.title, name),
        agentId: t.agentId,
        agentLabel: t.agentLabel,
        chat: CHAT_AGENTS.includes(t.agentId),
        view: html ? "chat" : "terminal",
        approvals: html && chatCaps(t.agentId).approvals,
        state: info?.state ?? "idle",
        since: info?.since ?? null,
      };
    }),
  };
}
