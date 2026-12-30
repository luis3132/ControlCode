import { useEffect, useRef, useState } from "react";

import { boxOf, clippingAncestors, coversOf, type Box } from "@/shared/nativeSurface";

import { capturePage, closePage, openPage, pagesClickThrough, placePage } from "./ipc";
import { hiddenPlace, isCovered, placeOf, samePlace, type Place } from "./surface";

/** Cada cuánto se busca qué hay por encima. El lugar se mide en cada cuadro; esto es más caro. */
const COVER_MS = 120;
/** Cada cuánto se renueva la foto de una página que se mira pero no se toca (ver `pagesClickThrough`). */
const STILL_MS = 1500;

/**
 * El hueco de una página nativa: no dibuja nada, le dice a la página dónde ponerse.
 *
 * `url` vale solo al abrir. Después navega quien llame a `navigatePage`, y dónde está parada lo
 * cuenta ella: si volviera por acá, cada navegación se pediría dos veces.
 */
export function NativePage({ viewId, url, zoom, shown, script, onError }: {
  viewId: string;
  url: string;
  zoom: number;
  shown: boolean;
  /** Lo que se inyecta en cada documento. */
  script: string;
  onError: (message: string) => void;
}) {
  const hole = useRef<HTMLDivElement>(null);
  const latest = useRef({ zoom, onError });
  latest.current = { zoom, onError };
  const [opened, setOpened] = useState(false);
  /** La página en una foto, para que un diálogo de la app se abra sobre ella y no sobre un
   *  rectángulo vacío: la de verdad quedaría por encima del diálogo. */
  const [still, setStill] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    openPage(viewId, url, script)
      .then(() => { if (!gone) setOpened(true); })
      .catch((e) => latest.current.onError(String(e)));
    return () => {
      gone = true;
      setOpened(false);
      closePage(viewId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewId]);

  useEffect(() => {
    const el = hole.current;
    if (!el || !opened) return;
    let sent: Place | null = null;
    let clips: HTMLElement[] = [];
    let covers: Box[] = [];
    let lookedAt = -Infinity;
    let lookedFrom = "";
    /** Cambió algo de la interfaz desde la última vez que se miró. Quieta, no se mira nada. */
    let dirty = true;
    let covered = false;
    let photo: string | null = null;
    let shotAt = -Infinity;
    /** La foto ya se ve: recién ahí la página se puede esconder sin que parpadee. */
    let posed = false;
    let frame = 0;

    const shoot = () => {
      shotAt = performance.now();
      return capturePage(viewId).then((png) => {
        if (!covered) return;
        if (photo) URL.revokeObjectURL(photo);
        photo = URL.createObjectURL(new Blob([png], { type: "image/png" }));
        setStill(photo);
        requestAnimationFrame(() => requestAnimationFrame(() => { posed = covered; }));
      }).catch(() => undefined);
    };

    const look = (interactive: boolean) => {
      lookedAt = performance.now();
      dirty = false;
      clips = clippingAncestors(el);
      covers = coversOf(el, boxOf(el), interactive);
    };
    const place = () => {
      let rect = boxOf(el);
      // Sin maquetar todavía (nació en segundo plano, la abrió un agente): el lugar de su tab, así
      // la página no se acomoda a un ancho de cero.
      if (rect.width <= 1) rect = boxOf(el.closest("[data-view-key]") ?? el);
      if (rect.width <= 1) return;
      const visible = shown && rect.width > 1 && rect.height > 1 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      const interactive = getComputedStyle(el).pointerEvents !== "none";
      const from = `${rect.x},${rect.y},${rect.width},${rect.height},${interactive}`;
      if (visible && (dirty || from !== lookedFrom) && performance.now() - lookedAt > COVER_MS) {
        look(interactive);
        lookedFrom = from;
      }
      const bounds = { x: 0, y: 0, width: innerWidth, height: innerHeight };
      const live = placeOf(rect, el.offsetWidth || rect.width, latest.current.zoom, [bounds, ...clips.map(boxOf)], covers, visible, interactive);
      // Donde el click es para la app y la página se lo quedaría, va una foto en su lugar.
      const frozen = live.visible !== null && !interactive && !pagesClickThrough();
      const next = frozen && posed ? hiddenPlace(el.offsetWidth || rect.width, el.offsetHeight || rect.height, latest.current.zoom) : live;
      if (frozen && covered && performance.now() - shotAt > STILL_MS) void shoot();
      if (samePlace(sent, next)) return;
      sent = next;
      placePage(viewId, next).catch(() => undefined);
      if ((frozen || isCovered(next)) === covered) return;
      covered = !covered;
      posed = false;
      if (covered) void shoot();
      // Recién cuando la página volvió a dibujarse encima: si no, parpadea.
      else setTimeout(() => { if (!covered) setStill(null); }, 100);
    };

    place();
    if (!shown) return;
    const tick = () => {
      place();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // Los menús y los diálogos salen por un portal a `<body>`: al aparecer uno se mira ya, sin
    // esperar el próximo turno, para que no se abra por detrás de la página.
    const portals = new MutationObserver(() => {
      dirty = true;
      lookedAt = -Infinity;
    });
    portals.observe(document.body, { childList: true });
    const rest = new MutationObserver(() => { dirty = true; });
    rest.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden"] });
    // Lo que termina de aparecer o de irse con una animación no cambia ningún atributo.
    const settled = () => { dirty = true; };
    for (const type of ["transitionend", "animationend", "scroll"]) document.addEventListener(type, settled, true);
    return () => {
      cancelAnimationFrame(frame);
      portals.disconnect();
      rest.disconnect();
      for (const type of ["transitionend", "animationend", "scroll"]) document.removeEventListener(type, settled, true);
      if (photo) URL.revokeObjectURL(photo);
      setStill(null);
    };
  }, [opened, shown, viewId]);

  return (
    <div ref={hole} data-native-page className="absolute inset-0 bg-white bg-no-repeat"
      style={still ? { backgroundImage: `url(${still})`, backgroundSize: "100% 100%" } : undefined} />
  );
}
