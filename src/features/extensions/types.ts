/** Lo que devuelve el backend de extensiones (ver `src-tauri/src/extensions`). */

export type ExtState = "running" | "failed" | "stopped";

/** Una extensión registrada, como la lista `ext.list`. */
export interface ExtInfo {
  id: string;
  path: string;
  /** Activa en el workspace por el que se preguntó. */
  enabled: boolean;
  state: ExtState;
  name?: string;
  version?: string;
  description?: string;
  /** El nombre de su servidor MCP, si aporta uno. */
  server?: string | null;
  tools?: string[];
  commands?: { id: string; title: string }[];
  /** Su `extension.json` no se pudo leer: está registrada pero no aporta nada. */
  error?: string;
}

export interface ExtList {
  workspace: string;
  extensions: ExtInfo[];
}

export type ViewLocation = "tab" | "sidebar";
export type SidebarZone = "left" | "right" | "top" | "bottom";

/** Una pantalla de una extensión activa. */
export interface ExtViewDef {
  extensionId: string;
  extensionName: string;
  viewId: string;
  title: string;
  location: ViewLocation;
  zone?: SidebarZone | null;
  /** `ccext://localhost/<id>/ui/…` (en Windows, `http://ccext.localhost/…`). */
  url: string;
  iconUrl?: string | null;
  /** El icono toma el color de la barra (`false`: con sus colores, para un logo). */
  tint?: boolean;
  /** El globo que tiene ahora su botón. */
  badge?: ExtBadge | null;
  /** Su backend es uno solo para todos los workspaces. */
  global: boolean;
}

/** El globo del botón de una vista (`ui.badge`). */
export interface ExtBadge {
  count: number;
  variant: "accent" | "warning";
  label?: string | null;
}

/** `ext-badge`: cambió el globo de una vista. `badge` `null`: ya no tiene. */
export interface ExtBadgeEvent {
  extensionId: string;
  /** Vacío si es de un backend global. */
  workspace: string;
  view: string;
  badge: ExtBadge | null;
}

export interface ExtViews {
  /** El workspace en forma comparable, como lo manda el backend en sus eventos. */
  workspace: string;
  views: ExtViewDef[];
}

export interface ExtLogs {
  id: string;
  state: ExtState;
  logs: { workspace: string; lines: string[] }[];
}

/** `ext-ui-emit`: algo que el backend de una extensión les manda a sus vistas. */
export interface UiEmit {
  extensionId: string;
  /** La clave del workspace del proceso que lo mandó; vacía si es global. */
  workspace: string;
  /** Solo a esa vista; `null` a todas. */
  view: string | null;
  event: string;
  data: unknown;
}

export interface ExtNotify {
  extensionId: string;
  message: string;
  level: "info" | "success" | "warning" | "error";
}
