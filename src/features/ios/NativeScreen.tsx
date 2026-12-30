import { useEffect, useRef, useState } from "react";

import { agentPaint } from "@/features/browser/agentPaint";
import { boxOf, clippingAncestors, coversOf, type Box } from "@/shared/nativeSurface";

import { iosAttach, iosDetach, iosMark, iosPlace } from "./ipc";
import { placeOf, sameBox, samePlace, type Place } from "./place";
import type { ShownTouch } from "./store";

/** Cada cuánto se busca qué hay por encima (el lugar se mide en cada cuadro). */
const COVER_MS = 120;

/**
 * El lugar de la pantalla del dispositivo.
 *
 * La pantalla la dibuja macOS por encima del webview, y el mouse y el teclado le llegan
 * directo. Este elemento solo reserva el espacio y avisa dónde está cada vez que algo cambia:
 * quieto, no manda nada.
 */
export function NativeScreen({ udid, radius, shown, touches, onError }: {
  udid: string;
  radius: number;
  /** La vista está a la vista: si no, no hace falta ni medir. */
  shown: boolean;
  /** Los gestos de los agentes sobre este dispositivo. */
  touches: ShownTouch[];
  onError: (message: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef({ radius, onError });
  latest.current = { radius, onError };
  /** La pantalla abierta. Cambia en cada apertura. */
  const [screenId, setScreenId] = useState<string | null>(null);

  useEffect(() => {
    const id = crypto.randomUUID();
    let closed = false;
    // Se abre escondida: recién conectada, el bucle de abajo le dice dónde va.
    const nowhere: Place = { rect: { x: 0, y: 0, width: 0, height: 0 }, radius: 0, visible: null, holes: [] };
    iosAttach(id, udid, nowhere)
      .then(() => !closed && setScreenId(id))
      .catch((e) => !closed && latest.current.onError(String(e)));
    return () => {
      closed = true;
      setScreenId(null);
      iosDetach(id).catch(() => {});
    };
  }, [udid]);

  useEffect(() => {
    const el = box.current;
    if (!el || !screenId) return;
    let sent: Place | null = null;
    let clips = clippingAncestors(el);
    let covers: Box[] = [];
    let coveredRect: Box | null = null;
    let coveredAt = 0;
    let dirty = true;
    let frame = 0;

    const update = () => {
      const rect = boxOf(el);
      const visible = shown && document.visibilityState !== "hidden" && rect.width > 1 && rect.height > 1
        && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      const now = performance.now();
      if (visible && (dirty || !sameBox(rect, coveredRect)) && now - coveredAt > COVER_MS) {
        if (dirty) clips = clippingAncestors(el);
        covers = coversOf(el, rect, true);
        coveredRect = rect;
        coveredAt = now;
        dirty = false;
      }
      const windowBox = { x: 0, y: 0, width: innerWidth, height: innerHeight };
      const place = placeOf(rect, latest.current.radius, [windowBox, ...clips.map(boxOf)], covers, visible);
      if (samePlace(sent, place)) return;
      sent = place;
      iosPlace(screenId, place).catch(() => {});
    };
    update();
    if (!shown) return;

    const tick = () => {
      update();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const markDirty = () => { dirty = true; };
    const observer = new MutationObserver(markDirty);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden", "data-state"] });
    window.addEventListener("resize", markDirty);
    // Con la ventana minimizada no hay cuadros de animación, y hay que avisar igual: un iPhone
    // que nadie mira no tiene que seguir transmitiendo.
    document.addEventListener("visibilitychange", update);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", markDirty);
      document.removeEventListener("visibilitychange", update);
    };
  }, [screenId, shown]);

  // Lo que dibuje la página queda debajo de la pantalla: las marcas de los agentes también las
  // dibuja macOS.
  const marked = useRef(0);
  useEffect(() => {
    if (!screenId) return;
    for (const { id, touch, ownerId } of touches) {
      if (id <= marked.current) continue;
      marked.current = id;
      const { x, y, x2, y2 } = touch;
      if (!ownerId || x === null || y === null) continue;
      iosMark(screenId, { x, y, x2, y2, color: agentPaint(ownerId).hex }).catch(() => {});
    }
  }, [touches, screenId]);

  return <div ref={box} className="absolute inset-0" />;
}
