/** Los simuladores de iOS y los iPhone físicos, en macOS. Ver `src-tauri/src/ios`. */
import { invoke } from "@tauri-apps/api/core";

import type { Place } from "./place";

export interface IosDevice {
  /** El UDID del simulador, o `device:<identificador>` en un aparato físico. */
  udid: string;
  name: string;
  model: string;
  /** `iOS 27.0`. */
  os: string;
  family: "iphone" | "ipad";
  simulator: boolean;
  /** Simulador: `shutdown`, `booting`, `booted`, `shuttingDown`. Físico: `ready`, o lo que le
   *  falta: `disconnected`, `untrusted`, `developerMode`. */
  state: string;
  /** La pantalla en puntos de iOS; `0` = todavía no se sabe. */
  width: number;
  height: number;
}

export interface IosStatus {
  /** Si en este equipo se puede (macOS con Xcode); si no, la vista no se ofrece. */
  available: boolean;
  devices: IosDevice[];
  /** Qué falta para ver un aparato físico. `null` = nada. */
  mirror: "xcode" | "helper" | null;
  error: string | null;
}

/** Cómo está la conexión con un aparato físico (evento `ios-mirror-status`). */
export interface MirrorStatus {
  device: string;
  state: "connecting" | "live" | "reconnecting" | "offline" | "paused";
  /** La pantalla en píxeles. */
  display: { w: number; h: number } | null;
  error: string | null;
  /** Ya se puede tocar. */
  input: boolean;
}

/** Un gesto de un agente, en proporción de la pantalla (0..1), con su color. */
export interface Mark {
  x: number;
  y: number;
  x2: number | null;
  y2: number | null;
  color: string;
}

/** Con `devices`, también qué hay: eso levanta los servicios de CoreSimulator, así que solo lo
 *  pide la vista. */
export const iosStatus = (devices: boolean) => invoke<IosStatus>("ios_status", { devices });
export const iosMirrorStatus = (udid: string) => invoke<MirrorStatus | null>("ios_mirror_status", { udid });
export const iosBoot = (udid: string, light: boolean) => invoke<void>("ios_boot", { udid, light });
export const iosShutdown = (udid: string) => invoke<void>("ios_shutdown", { udid });
export const iosButton = (udid: string, name: string) => invoke<void>("ios_button", { udid, name });
export const iosRotate = (udid: string, direction: "left" | "right") => invoke<string>("ios_rotate", { udid, direction });
export const iosOrientation = (udid: string) => invoke<string>("ios_orientation", { udid });
/** Guarda la captura en la carpeta Imágenes; devuelve la ruta. */
export const iosScreenshot = (udid: string) => invoke<string>("ios_screenshot", { udid });
export const iosSelect = (udid: string | null) => invoke<void>("ios_select", { udid });

/** La pantalla nativa: `id` es de una sola apertura, nunca se reutiliza. */
export const iosAttach = (id: string, udid: string, place: Place) => invoke<void>("ios_attach", { id, udid, place });
export const iosPlace = (id: string, place: Place) => invoke<void>("ios_place", { id, place });
export const iosDetach = (id: string) => invoke<void>("ios_detach", { id });
export const iosMark = (id: string, mark: Mark) => invoke<void>("ios_mark", { id, mark });
/** Suelta las pantallas que hayan quedado de antes de recargar la ventana. */
export const iosReset = () => invoke<void>("ios_reset");
