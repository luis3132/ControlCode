import { useTranslation } from "react-i18next";
import { Button, DocumentIcon } from "neogestify-ui-components";

import { BranchIcon, GlobeIcon, IphoneIcon, PhoneIcon, PuzzleIcon } from "@/app/icons";
import type { AgentPaint } from "@/features/browser/agentPaint";
import { activeMark, TAB_ACTIVE, TAB_IDLE, TAB_SHELL } from "@/features/tabs/tabStyle";

import type { ViewTab } from "./viewTabs";

const ICON = { file: DocumentIcon, diff: BranchIcon, browser: GlobeIcon, android: PhoneIcon, ios: IphoneIcon, extension: PuzzleIcon } as const;

/**
 * Una tab de archivo, diff o navegador en la barra de arriba.
 *
 * Mismo alto, forma y línea de activa que la de un agente —conviven en la misma tira—,
 * pero sin punto de estado: no hay proceso del que informar; el icono dice qué es.
 *
 * La cursiva es la de VS Code: una tab provisoria, que reemplaza el próximo archivo que se
 * abra con un click. Doble click la deja fija.
 */
export function ViewTabItem({
  view, tabKey, className = "", hint, paint = null, paintHint, isActive, groupFocused = true,
  onActivate, onPin, onClose, onPointerDown, onContextMenu,
}: {
  view: ViewTab;
  /** El color del agente que maneja esta vista. Ausente = la abrió el usuario. */
  paint?: AgentPaint | null;
  /** Qué dice el tooltip cuando está pintada: quién la maneja. */
  paintHint?: string;
  /** La clave de la tab en los grupos: el arrastre la busca por ahí. */
  tabKey: string;
  className?: string;
  hint: string | null;
  isActive: boolean;
  /** `false` en un grupo sin el foco: la línea de la activa va en gris. */
  groupFocused?: boolean;
  onActivate: () => void;
  /** Doble click: la deja fija si era provisoria. */
  onPin?: () => void;
  onClose: () => void;
  onPointerDown?: (e: React.PointerEvent<HTMLElement>) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const { t } = useTranslation();
  const Icon = ICON[view.kind];
  const dirty = view.kind === "file" && view.dirty;
  const title = view.title || (view.kind === "browser" ? t("browser.newTab") : view.kind === "android" ? t("android.tab") : view.kind === "ios" ? t("ios.tab") : "");

  return (
    <div
      data-tab-key={tabKey}
      onPointerDown={onPointerDown}
      onContextMenu={onContextMenu && ((e) => { e.preventDefault(); onContextMenu(e); })}
      onClick={onActivate}
      onDoubleClick={onPin}
      // Click del medio cierra, como en cualquier navegador o editor.
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(); } }}
      title={paintHint ?? (view.kind === "browser" ? view.url || title : view.kind === "android" || view.kind === "ios" || view.kind === "extension" ? title : view.kind === "file" ? view.path : `${view.root}/${view.path}`)}
      className={`${TAB_SHELL} max-w-52 min-w-24 ${className}
        ${paint && !isActive ? paint.tint : ""}
        ${isActive ? TAB_ACTIVE : TAB_IDLE}`}
    >
      {/* La barrita del agente: en el borde de adentro, donde no compite con la línea de
          "tab activa" de abajo. Es lo único que hay que mirar para saber de quién es. */}
      {paint && <span className={`absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r ${paint.strip}`} />}
      {isActive && <span className={activeMark(groupFocused)} />}

      {view.kind === "browser" && view.icon
        ? <img src={view.icon} alt="" className="w-3.5 h-3.5 shrink-0 object-contain" />
        : <Icon className={`w-3.5 h-3.5 shrink-0 opacity-70 ${paint ? paint.ink : view.kind === "diff" ? "text-amber-500" : ""}`} />}
      <span className={`flex-1 min-w-0 truncate text-xs ${view.transient ? "italic" : ""}`}>
        {title}
        {hint && <span className="not-italic text-[10px] text-gray-400 dark:text-white/30"> · {hint}</span>}
      </span>

      {/* Sin guardar: el punto ocupa el lugar de la cruz hasta que se pasa el mouse, igual que
          en los editores. Cerrar igual pide confirmación. */}
      {dirty && (
        <span className="absolute right-3 w-2 h-2 rounded-full bg-gray-500 dark:bg-white/60 group-hover:opacity-0" />
      )}
      <Button variant="icon"
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        onMouseDown={(e) => e.stopPropagation()}
        title={t("btn.close")}
        className={`shrink-0 flex items-center justify-center w-4 h-4 rounded
          text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-white
          hover:bg-gray-200 dark:hover:bg-white/15 transition-opacity duration-100
          ${isActive ? "opacity-100" : "opacity-0 group-hover:opacity-100"} ${dirty ? "opacity-0 group-hover:opacity-100" : ""} p-0`}
      >
        <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
          <line x1="1" y1="1" x2="7" y2="7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="7" y1="1" x2="1" y2="7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </Button>
    </div>
  );
}
