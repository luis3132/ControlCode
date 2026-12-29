import { useMemo } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Badge, Button, CloseIcon, IconReset, Tooltip } from "neogestify-ui-components";

import { beginActivityDrag, useActivityDrag } from "@/app/activities/drag";
import { arrange, unplaced, type Zone } from "@/app/activities/model";
import { useActivities, zoneOf, type Activity, type ActivityContext } from "@/app/activities/registry";
import { hideActivity, moveActivity, togglePanel, useOpenPanel } from "@/app/activities/sides";
import { shortcutForPath } from "@/app/shortcuts";
import { ContextMenu, type ContextMenuItem } from "@/shared/ui/ContextMenu";

/** El globo del botón va hacia adentro de la ventana, que es donde hay lugar. */
const TIP = { left: "right", leftEnd: "right", right: "left", rightEnd: "left", top: "bottom", bottom: "top" } as const;

/** Tamaño del botón y del icono según la barra: la de abajo mide 26 px. */
const SIZE: Record<Zone, { button: string; icon: string }> = {
  left: { button: "w-9 h-9 rounded-[9px]", icon: "w-[18px] h-[18px]" },
  leftEnd: { button: "w-9 h-9 rounded-[9px]", icon: "w-[18px] h-[18px]" },
  right: { button: "w-9 h-9 rounded-[9px]", icon: "w-[18px] h-[18px]" },
  rightEnd: { button: "w-9 h-9 rounded-[9px]", icon: "w-[18px] h-[18px]" },
  top: { button: "w-7 h-7 rounded-md", icon: "w-[15px] h-[15px]" },
  bottom: { button: "w-6 h-5 rounded", icon: "w-3.5 h-3.5" },
};

const isRail = (zone: Zone) => zone !== "top" && zone !== "bottom";

/** Marca un elemento como el lugar donde soltar un botón para esa barra. */
export const dropZone = (zone: Zone) => ({ "data-activity-zone": zone, "data-axis": isRail(zone) ? "y" : "x" });

/** El menú de click derecho de las barras, uno para todas. `id` `null` = en un hueco. */
const useMenu = create<{ menu: { id: string | null; x: number; y: number } | null }>(() => ({ menu: null }));

const noBadge = () => null;
const notActive = () => false;

function ActivityButton({ activity, zone, ctx }: { activity: Activity; zone: Zone; ctx: ActivityContext }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Cada botón es de UNA actividad toda su vida (va con `key`): sus hooks no cambian.
  const badge = (activity.useBadge ?? noBadge)(ctx);
  const actionActive = (activity.kind === "action" && activity.useActive ? activity.useActive : notActive)();
  const left = useOpenPanel("left");
  const right = useOpenPanel("right");
  const dragging = useActivityDrag((s) => s.drag?.id === activity.id);

  const active = activity.kind === "panel"
    ? left?.id === activity.id || right?.id === activity.id
    // `startsWith` y no `===`: si no, /marketplace/registries no ilumina Marketplace.
    : activity.kind === "page" ? pathname.startsWith(activity.path) : actionActive;
  const onClick = () => {
    if (activity.kind === "panel") togglePanel(activity);
    else if (activity.kind === "page") navigate(activity.path);
    else activity.run();
  };

  const label = (badge && badge.count > 0 && badge.label) || t(activity.title);
  const path = activity.kind === "panel" ? null : activity.path;
  const shortcut = path ? shortcutForPath(path) : null;
  const { button, icon } = SIZE[zone];

  return (
    <div
      data-activity-id={activity.id}
      data-tauri-drag-region="false"
      onPointerDown={(e) => beginActivityDrag(e, activity.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        useMenu.setState({ menu: { id: activity.id, x: e.clientX, y: e.clientY } });
      }}
      className={`relative shrink-0 touch-none ${dragging ? "opacity-30" : ""}`}
    >
      {/* El tooltip es donde alguien se entera del atajo. */}
      <Tooltip content={shortcut ? `${label} · ${shortcut}` : label} placement={TIP[zone]} delay={400}>
        <Button variant="icon"
          onClick={onClick}
          aria-label={label}
          aria-pressed={active}
          className={`cc-t relative flex items-center justify-center p-0 ${button}
            ${active
              ? "text-gray-900 dark:text-white bg-gray-200/70 dark:bg-white/7"
              : "text-gray-400 dark:text-white/40 hover:text-gray-700 dark:hover:text-white hover:bg-gray-200/60 dark:hover:bg-white/6"}`}
        >
          <activity.Icon className={icon} />
          {badge && badge.count > 0 && (
            <Badge variant={badge.variant ?? "accent"} size="sm" pill
              className={`absolute -top-0.5 -right-0.5 pointer-events-none
                ${isRail(zone) ? "" : "scale-75 origin-top-right"}
                ${badge.urgent ? "animate-pulse" : ""}`}
            >
              {badge.count > 99 ? "99+" : badge.count}
            </Badge>
          )}
        </Button>
      </Tooltip>
      {/* El acento va contra el borde exterior de la ventana, como en cualquier riel. */}
      {active && isRail(zone) && (
        <span className={`absolute top-2 w-0.5 h-5 rounded-sm
          bg-linear-to-b from-accent-500 to-violet-500 dark:from-accent-400 dark:to-violet-400
          ${zone === "left" || zone === "leftEnd" ? "-left-1.5" : "-right-1.5"}`} />
      )}
    </div>
  );
}

/**
 * Los botones de una barra. Mientras se arrastra uno se marca como destino y muestra dónde
 * caería; vacía, solo existe durante el arrastre.
 */
export function ActivityZone({ zone, ctx, className = "" }: { zone: Zone; ctx: ActivityContext; className?: string }) {
  const activities = useActivities((s) => s.activities);
  const placement = useActivities((s) => s.placement);
  const drag = useActivityDrag((s) => s.drag);
  const items = useMemo(() => {
    const byId = new Map(activities.map((a) => [a.id, a]));
    return arrange(activities, placement)[zone].map((id) => byId.get(id)!);
  }, [activities, placement, zone]);

  const vertical = isRail(zone);
  if (items.length === 0 && !drag && !vertical) return null;

  // La posición se cuenta sin el que se arrastra, igual que en `moveTo`.
  const rest = items.filter((a) => a.id !== drag?.id);
  const mark = drag?.over?.zone === zone ? drag.over.index : null;
  const markBefore = mark === null ? null : rest[mark]?.id ?? "end";
  const line = (
    <span className={`shrink-0 rounded-full bg-accent-500 dark:bg-accent-400 ${vertical ? "w-7 h-0.5 -my-px" : "w-0.5 h-4 -mx-px"}`} />
  );

  return (
    <div
      // Las de arriba y abajo se marcan en la barra entera (`dropZone`): vacías, la franja
      // donde acertar sería de unos pocos píxeles.
      {...(vertical ? dropZone(zone) : {})}
      className={`flex items-center gap-0.5 rounded-lg ${vertical ? "flex-col w-full min-h-9" : "shrink-0 min-w-10 h-full"}
        ${items.length === 0 && !drag ? "invisible" : ""}
        ${items.length > 0 && !vertical && !drag ? "min-w-0" : ""}
        ${drag ? (mark !== null ? "bg-accent-500/15" : "bg-accent-500/7") : ""} ${className}`}
    >
      {items.map((a) => (
        <div key={a.id} className="contents">
          {markBefore === a.id && line}
          <ActivityButton activity={a} zone={zone} ctx={ctx} />
        </div>
      ))}
      {markBefore === "end" && line}
    </div>
  );
}

/** El riel de un lado. El derecho desaparece si no le queda ningún botón. */
export function ActivityRail({ side, ctx, children }: {
  side: "left" | "right";
  ctx: ActivityContext;
  /** Lo que va fijo arriba de todo. */
  children?: React.ReactNode;
}) {
  const activities = useActivities((s) => s.activities);
  const placement = useActivities((s) => s.placement);
  const dragging = useActivityDrag((s) => s.drag !== null);
  const zones = useMemo(() => arrange(activities, placement), [activities, placement]);
  if (side === "right" && !dragging && zones.right.length + zones.rightEnd.length === 0) return null;
  return (
    <nav
      onContextMenu={(e) => {
        e.preventDefault();
        useMenu.setState({ menu: { id: null, x: e.clientX, y: e.clientY } });
      }}
      className={`${side === "left" ? "cc-side" : ""} flex flex-col items-center gap-0.5 w-12 shrink-0 min-h-0 px-1.5 py-1.5
        bg-gray-100 dark:bg-surface-deep border-gray-200 dark:border-white/7
        ${side === "left" ? "border-r" : "border-l"}`}
    >
      {children}
      <ActivityZone zone={side} ctx={ctx} className="flex-1" />
      <ActivityZone zone={side === "left" ? "leftEnd" : "rightEnd"} ctx={ctx} className="justify-end" />
    </nav>
  );
}

const PLACES: { zone: Zone; label: string }[] = [
  { zone: "left", label: "activities.move.left" },
  { zone: "right", label: "activities.move.right" },
  { zone: "top", label: "activities.move.top" },
  { zone: "bottom", label: "activities.move.bottom" },
];

/** El menú de los botones y el que se está arrastrando. Se monta una vez. */
export function ActivityLayer() {
  const { t } = useTranslation();
  const menu = useMenu((s) => s.menu);
  const activities = useActivities((s) => s.activities);
  const placement = useActivities((s) => s.placement);
  const reset = useActivities((s) => s.reset);
  const drag = useActivityDrag((s) => s.drag);

  const items = (): ContextMenuItem[] => {
    const id = menu?.id ?? null;
    const at = id ? zoneOf(id)?.replace("End", "") : null;
    const out = new Set(unplaced(activities, placement));
    const back = activities.filter((a) => out.has(a.id));
    return [
      ...(id
        ? [
            ...PLACES.filter((p) => p.zone !== at).map((p) => ({
              key: p.zone, label: t(p.label), onSelect: () => moveActivity(id, p.zone),
            })),
            { key: "hide", label: t("activities.hide"), icon: <CloseIcon className="w-4 h-4" />, separator: true, onSelect: () => hideActivity(id) },
          ]
        : []),
      ...back.map((a, i) => ({
        key: `show:${a.id}`,
        label: t("activities.show", { name: t(a.title) }),
        icon: <a.Icon className="w-4 h-4" />,
        separator: i === 0 && id !== null,
        onSelect: () => moveActivity(a.id, a.zone),
      })),
      { key: "reset", label: t("activities.reset"), icon: <IconReset className="w-4 h-4" />, separator: id !== null || back.length > 0, onSelect: reset },
    ];
  };

  const dragged = drag && activities.find((a) => a.id === drag.id);
  return (
    <>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items()} onClose={() => useMenu.setState({ menu: null })} />}
      {drag && dragged && createPortal(
        <div
          style={{ position: "fixed", left: drag.x - 18, top: drag.y - 18, zIndex: 10000, pointerEvents: "none" }}
          className="flex items-center justify-center w-9 h-9 rounded-[9px] shadow-lg
            bg-white dark:bg-surface-raised border border-gray-200 dark:border-white/15 text-gray-800 dark:text-white"
        >
          <dragged.Icon className="w-[18px] h-[18px]" />
        </div>,
        document.body
      )}
    </>
  );
}
