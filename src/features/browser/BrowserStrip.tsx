import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { AddIcon, Button, ChevronDownIcon, CloseIcon, Tooltip } from "neogestify-ui-components";

import { GlobeIcon } from "@/app/icons";
import { pagesOf, slotOf } from "@/features/tabs/browserPages";
import type { Tab } from "@/features/tabs/types";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import type { BrowserView } from "@/features/tabs/viewTabs";
import { ContextMenu, type ContextMenuItem } from "@/shared/ui/ContextMenu";
import { swallowNextClick } from "@/shared/ui/swallowClick";

import { agentPaint } from "./agentPaint";
import { assignPage, assignPageById, ownerItems, useAgentsOf } from "./OwnerButton";
import { usePageLoading } from "./pageStatus";

/** Abre otra pestaña en el navegador de `view`, suelta o de un agente. */
export function openPageBeside(view: BrowserView, agent: Tab | null = null): void {
  const { openBrowser } = useViewTabsStore.getState();
  // Al final y no al lado: la pidió la persona, no la abrió esta página.
  const last = pagesOf(useViewTabsStore.getState().views, slotOf(view)).pop() ?? view;
  const id = openBrowser(view.cwd, "", { beside: last.id });
  useViewTabsStore.getState().activateView(id);
  assignPageById(id, agent);
}

/**
 * Las pestañas de un navegador, adentro de su tab.
 *
 * Como las de cualquiera —click del medio cierra, se arrastran para ordenarlas—, con una cosa
 * más: cada una puede ser de un agente, y entonces va con su color. Se elige al crearla (la
 * flecha al lado del "+") o después (click derecho, o el botón de la barra).
 */
export function BrowserStrip({ view }: { view: BrowserView }) {
  const { t } = useTranslation();
  const slot = slotOf(view);
  const pages = useViewTabsStore(useShallow((s) => pagesOf(s.views, slot)));
  const agents = useAgentsOf(view.cwd);
  const [menu, setMenu] = useState<{ x: number; y: number; page: BrowserView | null } | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const { activateView, closeView, movePage, detachPage } = useMemo(() => useViewTabsStore.getState(), []);

  const items = (): ContextMenuItem[] => {
    const page = menu?.page;
    if (!page) {
      return ownerItems(agents, undefined, { free: t("browser.tabs.newFree"), agent: (a) => t("browser.tabs.newFor", { agent: a }) },
        (agent) => openPageBeside(view, agent));
    }
    return [
      ...ownerItems(agents, page.owner?.id ?? null, { free: t("browser.owner.release"), agent: (a) => t("browser.owner.give", { agent: a }) },
        (agent) => assignPage(page, agent)),
      ...(pages.length > 1 ? [
        { key: "detach", label: t("browser.tabs.detach"), separator: true, onSelect: () => detachPage(page.id) },
        { key: "others", label: t("browser.tabs.closeOthers"), onSelect: () => pages.forEach((p) => { if (p.id !== page.id) closeView(p.id); }) },
      ] : []),
      { key: "close", label: t("btn.close"), danger: true, separator: pages.length === 1, onSelect: () => closeView(page.id) },
    ];
  };

  /** Arrastrar una pestaña la va cambiando de lugar con la que tenga debajo. */
  const startDrag = (e: React.PointerEvent, page: BrowserView) => {
    if (e.button !== 0 || pages.length < 2) return;
    const from = e.clientX;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - from) < 5) return;
      moved = true;
      const tabs = [...(strip.current?.querySelectorAll<HTMLElement>("[data-page]") ?? [])];
      const over = tabs.findIndex((el) => {
        const box = el.getBoundingClientRect();
        return ev.clientX >= box.left && ev.clientX < box.right;
      });
      const at = tabs.findIndex((el) => el.dataset.page === page.id);
      if (over < 0 || over === at) return;
      // Con pestañas de distinto ancho, al cambiar la de al lado el puntero podría quedar sobre
      // ella otra vez y volver: se cambia recién al pasar su mitad.
      const box = tabs[over]!.getBoundingClientRect();
      const half = box.left + box.width / 2;
      if (over > at ? ev.clientX > half : ev.clientX < half) movePage(page.id, over);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (moved) swallowNextClick();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  return (
    <div className="flex items-end h-9 shrink-0 pl-2 pr-1 gap-0.5 bg-gray-200/70 dark:bg-black/30">
      <div ref={strip} role="tablist" className="cc-scroll-x flex items-end min-w-0 gap-0.5">
        {pages.map((page) => (
          <PageTab key={page.id} page={page} active={page.id === view.id}
            onPointerDown={(e) => startDrag(e, page)}
            onActivate={() => activateView(page.id)}
            onClose={() => closeView(page.id)}
            onMenu={(e) => setMenu({ x: e.clientX, y: e.clientY, page })} />
        ))}
      </div>
      <div className="flex items-center h-8 shrink-0">
        <Tooltip content={t("browser.tabs.new")} placement="bottom">
          <Button variant="icon" aria-label={t("browser.tabs.new")} onClick={() => openPageBeside(view)} className={STRIP_BUTTON}>
            <AddIcon className="w-3.5 h-3.5" />
          </Button>
        </Tooltip>
        {agents.length > 0 && (
          <Tooltip content={t("browser.tabs.newForAgent")} placement="bottom">
            <Button variant="icon" aria-label={t("browser.tabs.newForAgent")} aria-haspopup="menu"
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setMenu({ x: box.left, y: box.bottom + 4, page: null });
              }}
              className={`${STRIP_BUTTON} !w-5`}>
              <ChevronDownIcon className="w-3 h-3" />
            </Button>
          </Tooltip>
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={items()} />}
    </div>
  );
}

const STRIP_BUTTON = `cc-t flex items-center justify-center w-7 h-7 p-0 rounded-lg
  text-gray-500 dark:text-white/50 hover:text-gray-900 dark:hover:text-white hover:bg-gray-300/70 dark:hover:bg-white/10`;

function PageTab({ page, active, onPointerDown, onActivate, onClose, onMenu }: {
  page: BrowserView;
  active: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
  onActivate: () => void;
  onClose: () => void;
  onMenu: (e: React.MouseEvent) => void;
}) {
  const { t } = useTranslation();
  const loading = usePageLoading(page.id);
  const paint = page.owner ? agentPaint(page.owner.id) : null;
  const title = page.title || t("browser.tabs.blank");
  return (
    <div role="tab" aria-selected={active} data-page={page.id} tabIndex={-1}
      title={page.owner ? `${page.url || title}\n${t("browser.ownedBy", { agent: page.owner.label })}` : page.url || title}
      onPointerDown={onPointerDown}
      onClick={onActivate}
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(); } }}
      onContextMenu={(e) => { e.preventDefault(); onMenu(e); }}
      className={`group relative flex items-center gap-2 h-8 w-52 min-w-16 shrink pl-3 pr-1.5 rounded-t-lg select-none text-[12px]
        ${active
          ? "bg-gray-50 dark:bg-surface text-gray-900 dark:text-white"
          : `${paint?.tint ?? ""} text-gray-600 dark:text-white/55 hover:bg-gray-300/60 dark:hover:bg-white/6`}`}>
      {paint && <span className={`absolute top-0 inset-x-2 h-[2.5px] rounded-b-full ${paint.strip}`} />}
      {loading
        ? <span className="w-3.5 h-3.5 shrink-0 rounded-full border-2 border-accent-500 border-r-transparent animate-spin" />
        : page.icon
          ? <img src={page.icon} alt="" className="w-3.5 h-3.5 shrink-0 object-contain" />
          : <GlobeIcon className={`w-3.5 h-3.5 shrink-0 ${paint?.ink ?? "opacity-60"}`} />}
      <span className="flex-1 min-w-0 truncate">{title}</span>
      <Button variant="icon" aria-label={t("btn.close")}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        className={`flex items-center justify-center w-5 h-5 p-0 shrink-0 rounded-md
          text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-300/80 dark:hover:bg-white/15
          ${active ? "" : "opacity-0 group-hover:opacity-100"}`}>
        <CloseIcon className="w-3 h-3" />
      </Button>
    </div>
  );
}
