import { useEffect } from "react";
import { create } from "zustand";

import { usePhoneState } from "@/features/remote/phone/state";
import { useTabsStore } from "@/features/tabs/store";

import { ptyOutputTotals } from "./ipc";

/**
 * Qué terminales están trabajando, leído desde afuera.
 *
 * Una TUI no dice en qué anda, pero se nota: mientras piensa o ejecuta algo redibuja su
 * indicador varias veces por segundo, y esperando una respuesta no escribe nada. Así que se
 * mira cuánto escribió cada PTY (un contador que Rust ya lleva, sin copiar la salida) y se
 * llama "trabajando" a escribir de forma sostenida.
 */

/** Cada cuánto se mira. */
const EVERY_MS = 1500;
/** Menos que esto en una vuelta no es trabajar: es el eco de una tecla o un reloj que avanza. */
export const MIN_BYTES = 400;
/** Vueltas seguidas con salida para darlo por trabajando, y sin ella para darlo por quieto.
 *  Con una sola, cada respuesta corta prendería y apagaría el estado. */
export const STREAK = 2;

export interface Pulse {
  total: number;
  /** Positivo: vueltas seguidas con salida. Negativo: vueltas seguidas sin ella. */
  streak: number;
  /** Desde cuándo trabaja (epoch ms), o `null` si está quieta. */
  since: number | null;
}

/** El pulso después de una vuelta. `prev` ausente = primera vez que se la mira. */
export function nextPulse(prev: Pulse | undefined, total: number, now: number): Pulse {
  // Un total menor es otro proceso en el mismo lugar (se reinició): se empieza de cero.
  if (!prev || total < prev.total) return { total, streak: 0, since: null };
  const wrote = total - prev.total >= MIN_BYTES;
  const streak = wrote ? Math.max(prev.streak, 0) + 1 : Math.min(prev.streak, 0) - 1;
  const since = prev.since === null
    ? (streak >= STREAK ? now - STREAK * EVERY_MS : null)
    : (streak <= -STREAK ? null : prev.since);
  return { total, streak, since };
}

/** Por tab, desde cuándo trabaja. Las quietas no están. */
export const useTerminalActivity = create<{ workingSince: Record<string, number> }>(() => ({ workingSince: {} }));

/** Mira las terminales mientras quien lo usa está montado y la ventana se ve. */
export function useTerminalActivityWatch() {
  useEffect(() => {
    const pulses = new Map<string, Pulse>();
    let busy = false;
    const look = async () => {
      // Con la ventana oculta no hay a quién mostrárselo, salvo que se mire desde el teléfono.
      if (busy || (document.hidden && !usePhoneState.getState().online)) return;
      const tabs = useTabsStore.getState().tabs.filter((tab) => tab.ptyId != null && tab.mode !== "html");
      busy = true;
      const totals = tabs.length > 0 ? await ptyOutputTotals(tabs.map((tab) => tab.ptyId!)).catch(() => null) : {};
      busy = false;
      if (!totals) return;

      const now = Date.now();
      const workingSince: Record<string, number> = {};
      const alive = new Set<string>();
      for (const tab of tabs) {
        const total = totals[String(tab.ptyId)];
        if (total === undefined) continue;
        alive.add(tab.id);
        const pulse = nextPulse(pulses.get(tab.id), total, now);
        pulses.set(tab.id, pulse);
        if (pulse.since !== null) workingSince[tab.id] = pulse.since;
      }
      for (const id of pulses.keys()) if (!alive.has(id)) pulses.delete(id);

      const prev = useTerminalActivity.getState().workingSince;
      const ids = Object.keys(workingSince);
      if (ids.length !== Object.keys(prev).length || ids.some((id) => prev[id] !== workingSince[id])) {
        useTerminalActivity.setState({ workingSince });
      }
    };
    void look();
    const timer = window.setInterval(() => void look(), EVERY_MS);
    return () => window.clearInterval(timer);
  }, []);
}
