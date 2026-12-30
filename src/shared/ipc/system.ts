/** Lo que se le pide al escritorio en las tres plataformas. Ver `src-tauri/src/desktop`. */
import { invoke } from "@tauri-apps/api/core";

/** El color de acento del sistema, como `#rrggbb`; `null` si no hay uno o no se puede leer. */
export const systemAccentColor = () => invoke<string | null>("system_accent_color");

/** Un aviso del sistema. Tocarlo vuelve a `window` con `target` (ver `useNotificationOpen`). */
export const systemNotify = (notice: { key: string; title: string; body: string; window: string; target: string }) =>
  invoke<void>("system_notify", notice);
