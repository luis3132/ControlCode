/**
 * Por dónde habla la página con la app. Hay dos caminos, según cómo se la esté mostrando:
 *
 * - **Nativa** (`src-tauri/src/pages`): la página es la ventana principal de su propia vista, y
 *   la app deja antes que nada un `__controlcodeHost` con un canal directo.
 * - **Por el proxy**: la página vive en un iframe y se habla con `postMessage`.
 *
 * El selector y el runtime usan esto y no saben en cuál están, salvo por `native`: ahí no hay
 * proxy que registre la red ni que guarde las cookies por ellos.
 */
import type { AppMessage, PageMessage } from "../protocol";

/** Lo que deja `BRIDGE` (ver `pages/model.rs`). */
interface NativeBridge {
  post: (message: unknown) => boolean;
  listen: (fn: (message: AppMessage) => void) => void;
}

export interface PageHost {
  native: boolean;
  /** La app ya habló: se sabe a quién contarle lo que se capturó. */
  connected: () => boolean;
  /** `false` si no se pudo mandar. */
  post: (message: Omit<PageMessage, "source">) => boolean;
  listen: (fn: (message: AppMessage) => void) => void;
}

/** `null` si no hay app del otro lado: alguien abrió la URL del proxy en su navegador. */
export function openHost(): PageHost | null {
  const bridge = (window as { __controlcodeHost?: NativeBridge }).__controlcodeHost;
  if (bridge) {
    let connected = false;
    return {
      native: true,
      connected: () => connected,
      post: (message) => bridge.post({ source: "controlcode-preview", ...message }),
      listen: (fn) => bridge.listen((message) => {
        if (message?.source !== "controlcode") return;
        connected = true;
        fn(message);
      }),
    };
  }
  const parent = window.parent;
  if (parent === window) return null;

  let origin: string | null = null;
  return {
    native: false,
    connected: () => origin !== null,
    post: (message) => {
      const full = { source: "controlcode-preview", ...message } as PageMessage;
      // El origen de la app se aprende del primer mensaje que manda. Hasta entonces (o si el
      // motor lo serializa como "null") no hay a quién apuntar con precisión.
      try {
        parent.postMessage(full, origin && origin !== "null" ? origin : "*");
        return true;
      } catch {
        return false;
      }
    },
    listen: (fn) => window.addEventListener("message", (e: MessageEvent<AppMessage>) => {
      if (e.source !== parent || e.data?.source !== "controlcode") return;
      origin = e.origin;
      fn(e.data);
    }),
  };
}
