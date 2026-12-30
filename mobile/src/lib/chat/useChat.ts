import { useEffect, useMemo, useSyncExternalStore } from "react";

import type { DesktopConnection } from "@/lib/connection";
import { ChatSession } from "./session";

/** El chat de una sesión, en vivo mientras la pantalla esté abierta. */
export function useChat(conn: DesktopConnection | null, tabId: string, online: boolean) {
  const session = useMemo(
    () => new ChatSession(tabId, (method, params) => (conn ? conn.request(method, params, 30_000) : Promise.reject(new Error("Sin conexión.")))),
    [conn, tabId],
  );
  const view = useSyncExternalStore(session.subscribe, session.getView);

  useEffect(() => {
    if (!conn || !online) return;
    const off = conn.onChat(tabId, session.onEvent);
    void session.open();
    return off;
  }, [conn, online, tabId, session]);

  return { session, ...view };
}
