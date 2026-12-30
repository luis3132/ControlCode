import { useMemo } from "react";

import { useChatStore } from "@/features/chat/store";
import { useNotificationsStore } from "@/features/notifications/store";
import { useRunsStore } from "@/features/runs/store";
import { useTabsStore } from "@/features/tabs/store";
import { useDormant } from "@/features/terminal/hibernation";
import { useTerminalActivity } from "@/features/terminal/terminalActivity";
import { resolveState, type StateInfo } from "@/features/workspaces/agentState";

/** El estado de cada agente abierto en esta ventana, por id de tab. */
export function useAgentStates(): Map<string, StateInfo> {
  const tabs = useTabsStore((s) => s.tabs);
  const chats = useChatStore((s) => s.chats);
  const approvals = useRunsStore((s) => s.approvals);
  const finished = useNotificationsStore((s) => s.finished);
  const dormant = useDormant((s) => s.ids);
  const workingSince = useTerminalActivity((s) => s.workingSince);

  return useMemo(() => {
    const asking = new Set(approvals.map((a) => a.tabId));
    return new Map(tabs.map((tab) => {
      const chat = chats[tab.id];
      const html = tab.mode === "html";
      return [tab.id, resolveState({
        asking: asking.has(tab.id),
        working: html ? !!chat && (chat.running || chat.starting) : tab.id in workingSince,
        workingSince: html ? chat?.startedAt ?? null : workingSince[tab.id] ?? null,
        finished: tab.id in finished,
        dormant: dormant.has(tab.id),
        // El modo HTML no tiene PTY: mientras no haga nada, está esperando.
        launched: html || tab.ptyId != null,
      })];
    }));
  }, [tabs, chats, approvals, finished, dormant, workingSince]);
}
