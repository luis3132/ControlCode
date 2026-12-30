import { nextTabId } from "@/app/shortcuts";
import { slotOf } from "@/features/tabs/browserPages";
import { activateItem, currentLayout, globalActiveItem } from "@/features/tabs/layout/layoutStore";
import { agentKey, findGroup, viewKey } from "@/features/tabs/layout/layoutTree";
import { useTabsStore } from "@/features/tabs/store";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import { viewsOfWorkspace } from "@/features/tabs/viewTabs";
import { tabsOfWorkspace } from "@/features/tabs/workspaceTabs";

/**
 * Las tabs de la tira donde se está trabajando, en su orden, y cuál está activa. Con la
 * pantalla dividida son las del grupo enfocado, igual que en VS Code; sin árbol todavía, las
 * del workspace. Nunca las de otra carpeta: la barra ni las muestra.
 */
export function tabsInView(): { items: string[]; active: string | null } {
  const layout = currentLayout();
  const group = layout ? findGroup(layout, layout.focused) : undefined;
  if (group) return { items: group.items, active: group.active };
  const { tabs, activeTabId } = useTabsStore.getState();
  const cwd = tabs.find((t) => t.id === activeTabId)?.cwd ?? null;
  const views = viewsOfWorkspace(useViewTabsStore.getState().views, cwd).map((v) => viewKey(slotOf(v)));
  return {
    items: [...new Set([...tabsOfWorkspace(tabs, activeTabId).map((t) => agentKey(t.id)), ...views])],
    active: globalActiveItem(),
  };
}

/** Activa la siguiente o la anterior. `false` si no hay ninguna. */
export function cycleTab(delta: 1 | -1): boolean {
  const { items, active } = tabsInView();
  const next = nextTabId(items, active, delta);
  if (!next) return false;
  activateItem(next);
  return true;
}
