import type React from "react";
import { create } from "zustand";

import { slotAt, type Zone } from "@/app/activities/model";
import { moveActivity } from "@/app/activities/sides";
import { swallowNextClick } from "@/shared/ui/swallowClick";

/**
 * Arrastrar un botón de una barra a otra.
 *
 * Con el puntero y no con el drag & drop de HTML, por lo mismo que las tabs (ver
 * `tabs/layout/tabDrag`): en Windows Tauri se queda con ese arrastre, y sobre un navegador
 * embebido los eventos le llegarían a la página.
 */

interface ActivityDrag {
  drag: { id: string; x: number; y: number; over: { zone: Zone; index: number } | null } | null;
}

export const useActivityDrag = create<ActivityDrag>(() => ({ drag: null }));

const THRESHOLD = 6;

function hitTest(x: number, y: number, id: string): { zone: Zone; index: number } | null {
  const bar = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-activity-zone]");
  if (!bar) return null;
  const vertical = bar.dataset.axis === "y";
  const items = [...bar.querySelectorAll<HTMLElement>("[data-activity-id]")]
    .filter((el) => el.dataset.activityId !== id)
    .map((el) => el.getBoundingClientRect())
    .map((r) => (vertical ? { start: r.top, size: r.height } : { start: r.left, size: r.width }));
  return { zone: bar.dataset.activityZone as Zone, index: slotAt(vertical ? y : x, items) };
}

/** Para el `onPointerDown` de un botón. Si el puntero no se mueve, es un click común. */
export function beginActivityDrag(e: React.PointerEvent<HTMLElement>, id: string): void {
  if (e.button !== 0) return;
  const el = e.currentTarget;
  const { pointerId, clientX, clientY } = e;
  let started = false;

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (!started) {
      if (Math.hypot(ev.clientX - clientX, ev.clientY - clientY) < THRESHOLD) return;
      started = true;
      try {
        el.setPointerCapture(pointerId);
      } catch {
        /* el puntero ya se soltó: el próximo pointerup termina igual */
      }
    }
    useActivityDrag.setState({ drag: { id, x: ev.clientX, y: ev.clientY, over: hitTest(ev.clientX, ev.clientY, id) } });
  };
  const finish = (drop: PointerEvent | null) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, { capture: true });
    if (!started) return;
    // El destino se mira ANTES de terminar: al soltar, las barras vacías desaparecen.
    const target = drop ? hitTest(drop.clientX, drop.clientY, id) : null;
    useActivityDrag.setState({ drag: null });
    swallowNextClick();
    if (target) moveActivity(id, target.zone, target.index);
  };
  const onUp = (ev: PointerEvent) => ev.pointerId === pointerId && finish(ev);
  const onCancel = (ev: PointerEvent) => ev.pointerId === pointerId && finish(null);
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || !started) return;
    ev.preventDefault();
    ev.stopPropagation();
    finish(null);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, { capture: true });
}
