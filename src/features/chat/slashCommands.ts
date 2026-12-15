/**
 * Los comandos de `/` del menú, preguntados a la CLI instalada.
 *
 * Se piden una vez por carpeta y cuenta en cada arranque de la app (la CLI pudo
 * actualizarse, o instalarse una skill), y mientras llegan se muestra la última lista
 * guardada. Si falla, el menú sigue con lo que avisen los `init` de los turnos.
 */
import { useEffect, useState } from "react";

import { accountEnv } from "@/features/accounts/ipc";
import { resolvePrelaunch } from "@/features/prelaunch/ipc";
import type { Tab } from "@/features/tabs/types";

import { chatCommands } from "./ipc";
import type { SlashCommand } from "./message";
import { loadCommandList, saveCommandList } from "./prefs";

const asked = new Map<string, Promise<SlashCommand[]>>();

const keyOf = (tab: Tab) => `${tab.cwd}\u0000${tab.accountId ?? ""}`;

async function ask(tab: Tab): Promise<SlashCommand[]> {
  const env = tab.accountId ? await accountEnv(tab.accountId) : {};
  const prelaunch = tab.prelaunch?.length ? await resolvePrelaunch(tab.prelaunch) : [];
  return chatCommands(tab.cwd, env, prelaunch);
}

/** `enabled = false`: la CLI no sabe describir sus comandos (solo Claude Code sabe). */
export function useDescribedCommands(tab: Tab, enabled = true): SlashCommand[] {
  const key = keyOf(tab);
  const [list, setList] = useState<SlashCommand[]>(() => (enabled ? loadCommandList(key) : []));
  useEffect(() => {
    if (!enabled) {
      setList([]);
      return;
    }
    setList(loadCommandList(key));
    let pending = asked.get(key);
    if (!pending) {
      pending = ask(tab);
      asked.set(key, pending);
      // Un fallo no se queda guardado: la próxima vez que se abra el chat se reintenta.
      pending.catch(() => asked.delete(key));
    }
    let stale = false;
    pending
      .then((fresh) => {
        if (fresh.length === 0) return;
        saveCommandList(key, fresh);
        if (!stale) setList(fresh);
      })
      .catch((e) => console.warn("chat_commands:", e));
    return () => { stale = true; };
    // `tab` entra por su clave: otro objeto con la misma carpeta y cuenta es la misma lista.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  return list;
}
