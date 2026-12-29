/** Lo que solo existe en macOS. Ver `src-tauri/src/mac`. */
import { invoke } from "@tauri-apps/api/core";

export const setMenu = (labels: Record<string, string>) => invoke<void>("mac_set_menu", { labels });
export const accentColor = () => invoke<string | null>("mac_accent_color");
export const systemNotify = (notice: { key: string; title: string; body: string; window: string; target: string }) =>
  invoke<void>("mac_notify", notice);
