/** Lo que solo existe en macOS. Ver `src-tauri/src/mac`. */
import { invoke } from "@tauri-apps/api/core";

export const setMenu = (labels: Record<string, string>) => invoke<void>("mac_set_menu", { labels });
