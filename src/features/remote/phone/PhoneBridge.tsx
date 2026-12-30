import { useEffect, useMemo, useRef } from "react";

import { useTabsStore } from "@/features/tabs/store";
import { useAgentStates } from "@/features/workspaces/useAgentStates";

import { publishWorkspace } from "./ipc";
import { initPhoneChats } from "./publisher";
import { initPhoneState, usePhoneState } from "./state";
import { phoneWorkspace } from "./workspace";

/**
 * Le cuenta a los teléfonos emparejados en qué workspace está esta ventana, qué sesiones
 * tiene y en qué anda cada una, y les manda los chats que tengan abiertos. Sin conexión con
 * el relay no hace nada.
 */
export function PhoneBridge() {
  const connected = usePhoneState((s) => s.connected);
  useEffect(() => initPhoneState(), []);
  useEffect(() => initPhoneChats(), []);
  return connected ? <WorkspacePublisher /> : null;
}

function WorkspacePublisher() {
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const states = useAgentStates();
  // Como texto: los estados se recalculan con cada letra que escribe un agente, y así solo
  // se publica cuando cambió algo de lo que se muestra.
  const json = useMemo(
    () => JSON.stringify({ workspace: phoneWorkspace(tabs, activeTabId, states), tabIds: tabs.map((t) => t.id) }),
    [tabs, activeTabId, states]
  );
  const latest = useRef(json);

  useEffect(() => {
    latest.current = json;
    const { workspace, tabIds } = JSON.parse(json);
    publishWorkspace(workspace, tabIds, document.hasFocus()).catch(console.error);
  }, [json]);

  // "El workspace actual" es el de la última ventana que se usó.
  useEffect(() => {
    const onFocus = () => {
      const { workspace, tabIds } = JSON.parse(latest.current);
      publishWorkspace(workspace, tabIds, true).catch(console.error);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  return null;
}
