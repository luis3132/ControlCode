import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Tooltip } from "neogestify-ui-components";

import { useTabsStore } from "@/features/tabs/store";
import { SHELL_AGENT_ID, type Tab } from "@/features/tabs/types";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import { comparablePath, type BrowserView } from "@/features/tabs/viewTabs";
import { ContextMenu, type ContextMenuItem } from "@/shared/ui/ContextMenu";

import { preferBrowser } from "./agentBridge";
import { agentPaint } from "./agentPaint";

/** Los agentes a los que se les puede dar una pestaña de esta carpeta. */
export function useAgentsOf(cwd: string): Tab[] {
  const tabs = useTabsStore((s) => s.tabs);
  return useMemo(
    () => tabs.filter((tab) => tab.agentId !== SHELL_AGENT_ID && comparablePath(tab.cwd) === comparablePath(cwd)),
    [tabs, cwd]
  );
}

/** Le da la pestaña a un agente (desde ahora, la que usa con sus herramientas) o la suelta. */
export function assignPage(view: BrowserView, agent: Tab | null): void {
  useViewTabsStore.getState().updateView(view.id, {
    owner: agent ? { kind: "tab", id: agent.id, label: agent.title } : undefined,
  });
  if (agent) preferBrowser(agent.id, view.cwd, view.id);
}

/** Le da a un agente la pestaña de adelante del navegador que se acaba de abrir en `id`. */
export function assignPageById(id: string, agent: Tab | null): void {
  const view = useViewTabsStore.getState().views.find((v): v is BrowserView => v.id === id && v.kind === "browser");
  if (view && agent) assignPage(view, agent);
}

const Dot = ({ id }: { id: string }) => <span className={`block w-2.5 h-2.5 m-[3px] rounded-full ${agentPaint(id).strip}`} />;
const FreeDot = () => <span className="block w-2.5 h-2.5 m-[3px] rounded-full border-[1.5px] border-dashed border-gray-400 dark:border-white/40" />;

/** Un renglón por agente, más "de nadie": para elegir de quién es una pestaña. */
export function ownerItems(
  agents: Tab[],
  current: string | null | undefined,
  label: { free: string; agent: (name: string) => string },
  onPick: (agent: Tab | null) => void
): ContextMenuItem[] {
  if (agents.length === 0 && !current) return [];
  // Con tres «Claude Code» iguales, el número de tab es lo que los distingue, además del color.
  const repeated = new Set(agents.map((a) => a.title).filter((t, i, all) => all.indexOf(t) !== i));
  return [
    { key: "free", label: label.free, icon: <FreeDot />, hint: current === null ? "✓" : undefined, onSelect: () => onPick(null) },
    ...agents.map((agent, i) => ({
      key: agent.id,
      label: label.agent(repeated.has(agent.title) ? `${agent.title} (${i + 1})` : agent.title),
      icon: <Dot id={agent.id} />,
      color: agentPaint(agent.id).hex,
      hint: current === agent.id ? "✓" : undefined,
      separator: i === 0,
      onSelect: () => onPick(agent),
    })),
  ];
}

/**
 * De quién es esta pestaña, a la vista y cambiable en un click.
 *
 * Una pestaña asignada es la que ese agente usa con sus herramientas: navega ahí, lee ahí. Una
 * suelta es de la persona, y ningún agente la toca.
 */
export function OwnerButton({ view }: { view: BrowserView }) {
  const { t } = useTranslation();
  const agents = useAgentsOf(view.cwd);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const owner = view.owner;
  const paint = owner ? agentPaint(owner.id) : null;
  // Una tarea de la flota no es una tab: se muestra, pero el nombre que vale es el suyo.
  const name = owner ? agents.find((a) => a.id === owner.id)?.title ?? owner.label : t("browser.owner.free");

  return (
    <>
      <Tooltip content={owner ? t("browser.owner.hint", { agent: name }) : t("browser.owner.freeHint")} placement="bottom">
        <Button variant="custom" aria-haspopup="menu" aria-expanded={menu !== null}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setMenu({ x: box.left, y: box.bottom + 4 });
          }}
          className={`cc-t flex items-center gap-1.5 h-7 max-w-40 px-2 rounded-lg shrink-0 text-[11.5px] font-medium
            ${paint ? `${paint.tint} ${paint.ink}` : "text-gray-500 dark:text-white/50"}
            hover:bg-gray-200 dark:hover:bg-white/10`}>
          {owner ? <span className={`w-2 h-2 shrink-0 rounded-full ${paint!.strip}`} /> : <FreeDot />}
          <span className="min-w-0 truncate">{name}</span>
        </Button>
      </Tooltip>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}
          items={ownerItems(agents, owner?.id ?? null, { free: t("browser.owner.release"), agent: (a) => a }, (agent) => assignPage(view, agent))} />
      )}
    </>
  );
}
