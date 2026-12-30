/** Lo que la ventana le manda a los teléfonos. Ver `src-tauri/src/remote/chat.rs`. */
import { invoke } from "@tauri-apps/api/core";

import type { ChatEvent } from "@/features/chat/types";
import type { ChatPatch, ChatSnapshot } from "./feed";
import type { PhoneWorkspace } from "./workspace";

/** El workspace de esta ventana. `tabIds` son TODAS sus tabs: con eso el backend sabe a qué
 *  ventana preguntarle por una, aunque ya no sea del workspace a la vista. */
export const publishWorkspace = (workspace: PhoneWorkspace | null, tabIds: string[], focused: boolean) =>
  invoke<void>("remote_publish_workspace", { workspace, tabIds, focused });

export const publishChat = (tabId: string, event: "chat.patch" | "chat.reset", data: ChatPatch | ChatSnapshot) =>
  invoke<void>("remote_publish_chat", { tabId, event, data });

export interface TranscriptPage {
  /** Desde qué evento viene `events`: 0 = la conversación entera. */
  from: number;
  total: number;
  digest: string;
  stamp: string;
  events: ChatEvent[];
}

/** Lo nuevo de una sesión desde lo último que se leyó. `null` = nada. */
export const transcriptSince = (args: {
  cwd: string;
  sessionId: string;
  accountId: string | null;
  agentId: string;
  known: { total: number; digest: string; stamp: string } | null;
}) => invoke<TranscriptPage | null>("chat_transcript_since", args);
