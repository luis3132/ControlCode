import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, AddIcon, Tooltip } from "neogestify-ui-components";

import { ActivityZone, dropZone } from "@/app/activities/ActivityZone";
import type { ActivityContext } from "@/app/activities/registry";
import { WindowLights } from "@/app/WindowLights";
import { CanvasIcon, GlobeIcon, IphoneIcon, PhoneIcon, SplitRightIcon } from "@/app/icons";
import { useHasAdb } from "@/features/android/store";
import { assignPageById, ownerItems, useAgentsOf } from "@/features/browser/OwnerButton";
import { addBrowserHere, toggleCanvas } from "@/features/canvas/actions";
import { useCanvasStore } from "@/features/canvas/store";
import { useHasIos } from "@/features/ios/store";
import { NotificationBell } from "@/features/notifications/NotificationBell";
import { slotOf } from "@/features/tabs/browserPages";
import { GroupTabStrip } from "@/features/tabs/GroupTabStrip";
import { splitGroup, useWorkspaceLayout } from "@/features/tabs/layout/layoutStore";
import { agentKey, allGroups, viewKey } from "@/features/tabs/layout/layoutTree";
import { useTabsStore } from "@/features/tabs/store";
import { openNewAgentWizard, TabDialogs } from "@/features/tabs/tabActions";
import { STRIP_BG } from "@/features/tabs/tabStyle";
import type { Tab } from "@/features/tabs/types";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import { comparablePath, viewsOfWorkspace } from "@/features/tabs/viewTabs";
import { tabsOfWorkspace } from "@/features/tabs/workspaceTabs";
import { ContextMenu } from "@/shared/ui/ContextMenu";

const BAR_BUTTON = `cc-t flex items-center justify-center w-7 h-7 rounded-md shrink-0 p-0
  text-gray-400 dark:text-white/40
  hover:text-gray-700 dark:hover:text-white/80
  hover:bg-gray-200/60 dark:hover:bg-white/6`;

/**
 * Las tabs del workspace activo, dentro de la barra de título.
 *
 * Solo las de ESE workspace: el workspace es el tab de orden superior y sus agentes son
 * las tabs de adentro. Mostrar las de todas las carpetas a la vez volvía a mezclar lo que
 * el panel izquierdo separa, y con varios proyectos abiertos la barra no entraba.
 *
 * Adelante va el selector del workspace (dónde se está trabajando, y el menú de la app);
 * atrás, fijos aunque las tabs no entren, navegador, dividir y los avisos.
 *
 * Con la pantalla dividida, cada grupo lleva su propia tira arriba de su contenido (ver
 * `EditorArea`) y acá quedan solo los botones de abrir, que abren en el grupo enfocado.
 */
/** `showLights`: con el panel izquierdo plegado su encabezado queda en 48px y los tres
 *  botones de ventana no entran, así que se mudan acá, al principio de la tira. */
export function TabBar({ showLights = false, activityCtx }: { showLights?: boolean; activityCtx: ActivityContext }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const views = useViewTabsStore((s) => s.views);
  const activeViewId = useViewTabsStore((s) => s.activeViewId);
  const openBrowser = useViewTabsStore((s) => s.openBrowser);
  const openAndroid = useViewTabsStore((s) => s.openAndroid);
  // Sin adb no hay dispositivo que mostrar: el botón ni aparece.
  const hasAdb = useHasAdb();
  const openIos = useViewTabsStore((s) => s.openIos);
  // Lo mismo si no es una Mac con Xcode.
  const hasIos = useHasIos();
  const layout = useWorkspaceLayout();

  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const canvasOn = useCanvasStore((s) => (activeTab ? !!s.canvasMode[comparablePath(activeTab.cwd)] : false));
  const groups = layout ? allGroups(layout.root) : [];
  const only = groups.length === 1 ? groups[0]! : null;
  const divided = groups.length > 1;

  // Sin árbol todavía (las tabs cargando) se muestran como siempre: agentes y después vistas.
  const fallbackViews = viewsOfWorkspace(views, activeTab?.cwd ?? null);
  const items = only?.items ?? [
    ...tabsOfWorkspace(tabs, activeTabId).map((tab) => agentKey(tab.id)),
    ...fallbackViews.map((v) => viewKey(slotOf(v))),
  ];
  const shownView = fallbackViews.find((v) => v.id === activeViewId);
  const fallbackActive = shownView
    ? viewKey(slotOf(shownView))
    : activeTab ? agentKey(activeTab.id) : null;

  const agents = useAgentsOf(activeTab?.cwd ?? "");
  const [browserMenu, setBrowserMenu] = useState<{ x: number; y: number } | null>(null);
  const newBrowser = (agent: Tab | null) => {
    if (!activeTab) return;
    // En el canvas, a la página que se está mirando.
    const opened = canvasOn ? addBrowserHere(activeTab.cwd) : Promise.resolve(openBrowser(activeTab.cwd));
    opened.then((id) => assignPageById(id, agent)).catch(console.error);
    navigate("/workspace");
  };

  return (
    <>
      {/* Por encima del contenido (que tiene capas propias): si no, el menú de los avisos,
          que baja sobre él, quedaba tapado. Por debajo del encabezado del lateral, que es el
          vecino de al lado. */}
      <div
        data-tauri-drag-region
        {...dropZone("top")}
        className={`flex items-stretch flex-1 min-w-0 h-9 ${STRIP_BG}`}
        style={{ position: "relative", zIndex: 25 }}
      >
        {showLights && (
          <div className="flex items-center shrink-0 pl-3.5 pr-2.5" data-tauri-drag-region>
            <WindowLights />
          </div>
        )}

        {/* El selector de workspace vive en el encabezado del lateral (o en el riel, plegado). */}
        {!showLights && <div className="w-1.5 shrink-0" />}

        <div
          data-tauri-drag-region
          data-tab-strip={only?.id}
          className="cc-scroll-x flex items-stretch flex-1 min-w-0"
        >
          {!divided && (
            <GroupTabStrip
              items={items}
              active={only ? only.active : fallbackActive}
              groupFocused
              draggable={only !== null}
            />
          )}

          <Tooltip content={t("tabs.new")} placement="bottom">
            <Button variant="icon"
              // Sin workspace abierto no hay carpeta donde abrir un agente: eso es empezar uno
              // nuevo, y eso vive en Home.
              onClick={() => (activeTab ? openNewAgentWizard() : navigate("/"))}
              aria-label={t("tabs.new")}
              data-tauri-drag-region="false"
              className={`${BAR_BUTTON} self-center ml-1`}
            >
              <AddIcon className="w-4 h-4" />
            </Button>
          </Tooltip>

          {/* El resto de la franja es para arrastrar la ventana. */}
          <div className="flex-1 h-full" data-tauri-drag-region />
        </div>

        <div className="flex items-center gap-0.5 shrink-0 pl-1 pr-2" data-tauri-drag-region>
          <ActivityZone zone="top" ctx={activityCtx} />
          {activeTab && (
            <Tooltip content={t(canvasOn ? "canvas.toggle.off" : "canvas.toggle.on")} placement="bottom">
              <Button variant="icon"
                onClick={() => {
                  toggleCanvas(activeTab.cwd);
                  navigate("/workspace");
                }}
                aria-label={t(canvasOn ? "canvas.toggle.off" : "canvas.toggle.on")}
                aria-pressed={canvasOn}
                data-tauri-drag-region="false"
                className={`${BAR_BUTTON} ${canvasOn ? "!text-accent-600 dark:!text-accent-300 !bg-accent-500/12" : ""}`}
              >
                <CanvasIcon className="w-[15px] h-[15px]" />
              </Button>
            </Tooltip>
          )}
          {activeTab && (
            <Tooltip content={t("tabs.newBrowser")} placement="bottom">
              <Button variant="icon"
                // Un navegador es del workspace: se abre al lado de sus agentes, para probar lo
                // que están construyendo.
                // Con agentes en la carpeta se elige de quién es: así se sabe cuál la va a usar.
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  if (agents.length > 0) setBrowserMenu({ x: box.left, y: box.bottom + 4 });
                  else newBrowser(null);
                }}
                aria-haspopup={agents.length > 0 ? "menu" : undefined}
                aria-label={t("tabs.newBrowser")}
                data-tauri-drag-region="false"
                className={BAR_BUTTON}
              >
                <GlobeIcon className="w-[15px] h-[15px]" />
              </Button>
            </Tooltip>
          )}
          {activeTab && hasAdb && (
            <Tooltip content={t("tabs.newDevice")} placement="bottom">
              <Button variant="icon"
                // El dispositivo es uno por workspace: abrirlo de nuevo lo trae al frente.
                onClick={() => {
                  openAndroid(activeTab.cwd);
                  navigate("/workspace");
                }}
                aria-label={t("tabs.newDevice")}
                data-tauri-drag-region="false"
                className={BAR_BUTTON}
              >
                <PhoneIcon className="w-[15px] h-[15px]" />
              </Button>
            </Tooltip>
          )}
          {activeTab && hasIos && (
            <Tooltip content={t("tabs.newIos")} placement="bottom">
              <Button variant="icon"
                onClick={() => {
                  openIos(activeTab.cwd);
                  navigate("/workspace");
                }}
                aria-label={t("tabs.newIos")}
                data-tauri-drag-region="false"
                className={BAR_BUTTON}
              >
                <IphoneIcon className="w-[15px] h-[15px]" />
              </Button>
            </Tooltip>
          )}
          {only && !canvasOn && (
            <Tooltip content={t("tabs.split.button")} placement="bottom">
              <Button variant="icon"
                onClick={(e) => {
                  splitGroup(only.id, e.altKey ? "down" : "right", only.active);
                  navigate("/workspace");
                }}
                aria-label={t("tabs.split.button")}
                data-tauri-drag-region="false"
                className={BAR_BUTTON}
              >
                <SplitRightIcon className="w-[15px] h-[15px]" />
              </Button>
            </Tooltip>
          )}
          <NotificationBell className={BAR_BUTTON} />
        </div>
      </div>

      {browserMenu && (
        <ContextMenu x={browserMenu.x} y={browserMenu.y} onClose={() => setBrowserMenu(null)}
          items={ownerItems(agents, undefined, { free: t("browser.new.free"), agent: (a) => t("browser.new.for", { agent: a }) }, newBrowser)} />
      )}
      <TabDialogs />
    </>
  );
}
