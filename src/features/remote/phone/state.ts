/**
 * Lo que los teléfonos están haciendo ahora, como lo cuenta el backend (`remote::chat`):
 * si hay conexión con el relay, si hay alguno mirando y qué chats tienen abiertos.
 *
 * Aparte del resto para que lo pueda leer cualquiera sin arrastrar el chat ni las tabs.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";

export interface PhoneState {
  /** Hay conexión con el relay: un teléfono puede aparecer en cualquier momento. */
  connected: boolean;
  /** Hay al menos un teléfono conectado. */
  online: boolean;
  /** Las tabs cuyo chat está abierto en algún teléfono. */
  tabs: string[];
}

export const usePhoneState = create<PhoneState>(() => ({ connected: false, online: false, tabs: [] }));

export function initPhoneState(): () => void {
  let disposed = false;
  let heard = false;
  const unlisten = listen<PhoneState>("cc-phone-state", (e) => {
    heard = true;
    usePhoneState.setState(e.payload);
  });
  // Lo que ya estaba pasando antes de que esta ventana escuchara. Si mientras tanto llegó
  // un aviso, ese es más nuevo.
  unlisten
    .then(() => invoke<PhoneState>("remote_phone_state"))
    .then((now) => { if (!disposed && !heard) usePhoneState.setState(now); })
    .catch(console.error);
  return () => {
    disposed = true;
    unlisten.then((stop) => stop()).catch(() => {});
  };
}
