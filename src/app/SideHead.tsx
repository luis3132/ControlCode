import { useTranslation } from "react-i18next";
import { AddIcon, Button, Tooltip } from "neogestify-ui-components";

import { useHasPanels, useOpenPanel } from "@/app/activities/sides";
import { useUiStore } from "@/app/uiStore";
import { PanelIcon } from "@/app/icons";
import { WindowLights } from "@/app/WindowLights";
import { WorkspaceChip } from "@/app/WorkspaceChip";
import { openAddFolderWizard } from "@/features/tabs/tabActions";

const HEAD_BUTTON = `cc-t flex items-center justify-center w-6.5 h-6.5 rounded-lg shrink-0
  text-gray-400 dark:text-white/35
  hover:text-gray-700 dark:hover:text-white
  hover:bg-gray-200 dark:hover:bg-white/10 p-0`;

/**
 * El encabezado del lateral izquierdo: controles de ventana y plegar.
 *
 * Mide exactamente lo mismo que el riel más el panel de abajo, así la división vertical es
 * una sola línea de arriba a abajo.
 *
 * Lleva el selector de workspace (`WorkspaceChip`): dice dónde se está trabajando, arriba de
 * las carpetas de ese workspace.
 */
export function SideHead({ width }: { width: number }) {
  const { t } = useTranslation();
  const collapsed = useOpenPanel("left") === null;
  const hasPanels = useHasPanels("left");
  const toggle = useUiStore((s) => s.toggleSide);

  return (
    // El z-index no es paranoia: la tira de tabs es el vecino de al lado y se le montaba
    // encima a los botones de ventana. Con esto el encabezado siempre pinta arriba, y el
    // `overflow-hidden` evita que lo suyo se derrame sobre ella.
    <div
      data-tauri-drag-region
      style={{ width, position: "relative", zIndex: 30 }}
      className={`cc-side flex items-center h-9 shrink-0 overflow-hidden
        bg-gray-100 dark:bg-surface-deep
        border-r border-gray-200 dark:border-white/7
        select-none transition-[width] duration-150
        ${collapsed
          // Plegado solo queda el botón (los de ventana se mudan a la barra de tabs),
          // centrado en los 48px de la columna. Sin borde: encima del riel, que es del
          // mismo color, se leen como una sola pieza.
          ? "justify-center gap-0 px-0"
          : "gap-1 pl-3.5 pr-1.5 border-b border-gray-200 dark:border-white/7"}`}
    >
      {!collapsed && <WindowLights />}
      {/* El workspace de esta ventana, arriba de sus carpetas. Plegado, se muda al riel. */}
      {!collapsed && (
        <div className="flex-1 min-w-0 flex items-center pl-1" data-tauri-drag-region>
          <WorkspaceChip />
        </div>
      )}

      {/* Sin paneles de este lado (se llevaron todos a otra barra) no hay qué desplegar. */}
      {hasPanels && <Tooltip content={collapsed ? t("panel.expand") : t("panel.collapse")} placement={collapsed ? "right" : "bottom"}>
        <Button variant="icon"
          onClick={() => toggle("left")}
          aria-label={collapsed ? t("panel.expand") : t("panel.collapse")}
          data-tauri-drag-region="false"
          className={HEAD_BUTTON}
        >
          <PanelIcon className="w-3.5 h-3.5" />
        </Button>
      </Tooltip>}
    </div>
  );
}

/**
 * Con el panel izquierdo plegado, el selector de workspace y el "+" de Carpetas quedan
 * escondidos con él: bajan al principio del riel.
 */
export function CollapsedHead() {
  const { t } = useTranslation();
  return (
    <>
      <WorkspaceChip compact />
      <Tooltip content={t("folders.add")} placement="right" delay={400}>
        <Button variant="icon" onClick={openAddFolderWizard} aria-label={t("folders.add")}
          className="cc-t flex items-center justify-center w-9 h-9 rounded-[9px] shrink-0 p-0
            text-gray-400 dark:text-white/40 hover:text-gray-700 dark:hover:text-white
            hover:bg-gray-200/60 dark:hover:bg-white/6">
          <AddIcon className="w-[18px] h-[18px]" />
        </Button>
      </Tooltip>
      <span className="w-5 h-px my-1 shrink-0 bg-gray-300 dark:bg-white/10" />
    </>
  );
}
