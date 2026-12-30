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
  /** `registry`: instalada desde un repositorio; `dev`: agregada desde una carpeta. */
  source?: "registry" | "dev";
  /** El repositorio del que vino, si `source` es `registry`. */
  registry?: string | null;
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

// ── El catálogo: lo que ofrecen los repositorios de extensiones ──

export type CatalogKind = "tools" | "views" | "commands" | "languages";

/** Una extensión que ofrece un repositorio (`ext.catalog`). */
export interface CatalogEntry {
  id: string;
  name: string;
  version: string;
  description: string | null;
  /** La ubicación del repositorio que la ofrece. */
  registry: string;
  /** El SVG de su icono, como texto. */
  icon: string | null;
  tint: boolean;
  kinds: CatalogKind[];
  /** Los nombres de los lenguajes que suma. */
  languages: string[];
  permissions: string[];
  /** Corre un programa propio. */
  backend: boolean;
  /** La versión instalada, o `null`. */
  installed: string | null;
  /** Instalada desde una carpeta (`ccode ext dev`): no se actualiza ni se pisa. */
  dev: boolean;
  update: boolean;
  /** La app tiene la API que pide. */
  compatible: boolean;
  error: string | null;
}

export interface CatalogRegistry {
  location: string;
  name: string | null;
  /** El oficial: viene con la app y no se puede quitar. */
  builtin: boolean;
  error: string | null;
}

export interface Catalog {
  registries: CatalogRegistry[];
  extensions: CatalogEntry[];
}

export interface InstallResult {
  id: string;
  version: string;
  path: string;
  updated: boolean;
}
