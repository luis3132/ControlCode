import type { Side } from "@/app/activities/model";
import type { ActivityContext } from "@/app/activities/registry";
import { useOpenPanel } from "@/app/activities/sides";

export const PANEL_WIDTH: Record<Side, number> = { left: 272, right: 288 };

/**
 * El panel abierto de un lado. Los paneles no saben de qué lado están ni cuánto miden: ocupan
 * lo que les den, y por eso cualquiera puede ir a cualquiera de los dos.
 */
export function SidePanel({ side, ctx }: { side: Side; ctx: ActivityContext }) {
  const activity = useOpenPanel(side);
  if (!activity) return null;
  return (
    <aside
      key={activity.id}
      style={{ width: PANEL_WIDTH[side] }}
      className={`${side === "left" ? "cc-side" : ""} cc-fade flex flex-col shrink-0 min-h-0
        bg-gray-50 dark:bg-surface-sunken border-gray-200 dark:border-white/7
        ${side === "left" ? "border-r" : "border-l"}`}
    >
      <activity.Panel {...ctx} />
    </aside>
  );
}
