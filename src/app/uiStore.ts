import { create } from "zustand";

import type { Side } from "@/app/activities/model";
import { closePanel, fitPanels, openPanel, type PanelState } from "@/app/panels";

export interface SideState {
  collapsed: boolean;
  /** El id de la actividad cuyo panel se ve. `null` = la primera que haya de ese lado. */
  panel: string | null;
}

interface UiState {
  /** Los dos paneles laterales. Cuál se abre de qué lado lo dice dónde está su botón (ver
   *  `activities/sides`). Plegado, queda solo el riel. */
  sides: Record<Side, SideState>;
  /** El último panel desplegado y el que plegó la app por falta de lugar (ver `panels`). */
  lastOpened: Side;
  autoCollapsed: Side | null;
  /** Columna de repositorios del marketplace plegada, para que las skills se lleven
   *  todo el ancho: gestionar repos es algo que se hace de vez en cuando. */
  marketplaceReposCollapsed: boolean;
  settingsOpen: boolean;
  /** La sección con la que abre Configuración; `null` = la primera. */
  settingsSection: string | null;
  /** Las cuentas son su propia pantalla, no una sección de Configuración. */
  accountsOpen: boolean;

  toggleSide: (side: Side) => void;
  closeSide: (side: Side) => void;
  /** Muestra ESE panel, desplegando su lado si hacía falta. */
  showPanel: (side: Side, panel: string) => void;
  toggleMarketplaceRepos: () => void;
  setSettingsOpen: (open: boolean) => void;
  openSettingsAt: (section: string) => void;
  setAccountsOpen: (open: boolean) => void;
}

const KEY = "cc-ui-panels";

type Saved = Pick<UiState, "sides" | "marketplaceReposCollapsed">;

/** Cómo se guardaba cuando cada lado tenía sus secciones fijas. */
interface OldSaved {
  workspacesCollapsed?: boolean;
  explorerCollapsed?: boolean;
  explorerView?: string;
}

/** Se recuerda entre arranques: que un panel que plegaste vuelva abierto cada vez es de
 *  las cosas que más molestan de una app de trabajo. */
function load(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Saved> & OldSaved;
    const side = (s: Side, collapsed?: boolean, panel: string | null = null): SideState => ({
      collapsed: Boolean(saved.sides?.[s]?.collapsed ?? collapsed),
      panel: saved.sides?.[s]?.panel ?? panel,
    });
    return {
      sides: {
        left: side("left", saved.workspacesCollapsed),
        right: side("right", saved.explorerCollapsed, saved.explorerView ? `core.${saved.explorerView}` : null),
      },
      marketplaceReposCollapsed: Boolean(saved.marketplaceReposCollapsed),
    };
  } catch {
    /* localStorage puede fallar o traer basura; los valores por defecto sirven igual */
    return { sides: { left: { collapsed: false, panel: null }, right: { collapsed: false, panel: null } }, marketplaceReposCollapsed: false };
  }
}

/** Lo que plegó la app por falta de lugar se guarda como abierto: es lo que la persona
 *  eligió, y en el próximo arranque se vuelve a ajustar al ancho que haya. */
function persist(state: UiState) {
  const side = (s: Side): SideState => ({
    collapsed: state.sides[s].collapsed && state.autoCollapsed !== s,
    panel: state.sides[s].panel,
  });
  try {
    localStorage.setItem(KEY, JSON.stringify({
      sides: { left: side("left"), right: side("right") },
      marketplaceReposCollapsed: state.marketplaceReposCollapsed,
    } satisfies Saved));
  } catch {
    /* no poder recordarlo no es motivo para no plegarlo */
  }
}

const fitState = (s: UiState): PanelState => ({
  leftCollapsed: s.sides.left.collapsed,
  rightCollapsed: s.sides.right.collapsed,
  lastOpened: s.lastOpened,
  autoCollapsed: s.autoCollapsed,
});

/** Lo que decidió `panels`, en la forma del store. */
function applyFit(s: UiState, { leftCollapsed, rightCollapsed, ...rest }: Partial<PanelState>): Partial<UiState> {
  return {
    ...rest,
    sides: {
      left: { ...s.sides.left, collapsed: leftCollapsed ?? s.sides.left.collapsed },
      right: { ...s.sides.right, collapsed: rightCollapsed ?? s.sides.right.collapsed },
    },
  };
}

const width = () => window.innerWidth;

export const useUiStore = create<UiState>((set, get) => ({
  ...load(),
  lastOpened: "left",
  autoCollapsed: null,
  settingsOpen: false,
  settingsSection: null,
  accountsOpen: false,

  toggleSide: (side) => {
    const s = get();
    set(applyFit(s, s.sides[side].collapsed ? openPanel(fitState(s), side, width()) : closePanel(fitState(s), side)));
    persist(get());
  },
  closeSide: (side) => {
    const s = get();
    if (s.sides[side].collapsed) return;
    set(applyFit(s, closePanel(fitState(s), side)));
    persist(get());
  },
  showPanel: (side, panel) => {
    const s = get();
    const sides = { ...s.sides, [side]: { ...s.sides[side], panel } };
    set(applyFit({ ...s, sides }, s.sides[side].collapsed ? openPanel(fitState(s), side, width()) : {}));
    persist(get());
  },
  toggleMarketplaceRepos: () => {
    set({ marketplaceReposCollapsed: !get().marketplaceReposCollapsed });
    persist(get());
  },
  setSettingsOpen: (settingsOpen) => set({ settingsOpen, settingsSection: null }),
  openSettingsAt: (settingsSection) => set({ settingsOpen: true, settingsSection }),
  setAccountsOpen: (accountsOpen) => set({ accountsOpen }),
}));

/**
 * Ajusta los paneles al ancho de la ventana ahora y cada vez que cambia. Devuelve cómo
 * soltarlo. Arrancar con la ventana chica y los dos guardados como abiertos también cuenta.
 */
export function initPanelFit(): () => void {
  const fit = () => {
    const s = useUiStore.getState();
    const patch = fitPanels(fitState(s), window.innerWidth);
    if (Object.keys(patch).length > 0) useUiStore.setState(applyFit(s, patch));
  };
  fit();
  window.addEventListener("resize", fit);
  return () => window.removeEventListener("resize", fit);
}
