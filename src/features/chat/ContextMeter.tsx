import { useTranslation } from "react-i18next";
import { Button, Tooltip } from "neogestify-ui-components";

import { contextLevel } from "./message";
import type { ContextUse } from "./types";

const TONE = {
  calm: "text-gray-400 dark:text-white/35",
  warn: "text-amber-600 dark:text-amber-300",
  full: "text-red-600 dark:text-red-400",
} as const;

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/**
 * Cuánto de la ventana de contexto lleva la conversación, como la TUI: un anillo y el
 * porcentaje, que se pone ámbar al 70 % y rojo al 90 %. Un click corre `/context`, que
 * cuenta en qué se va.
 */
export function ContextMeter({ use, onOpen }: { use: ContextUse; onOpen: () => void }) {
  const { t } = useTranslation();
  const level = contextLevel(use);
  if (!level || !use.used) return null;
  const hint = use.window
    ? t("chat.context.hint", { used: formatTokens(use.used), window: formatTokens(use.window), percent: level.percent })
    : t("chat.context.hintNoWindow", { used: formatTokens(use.used) });
  const r = 6;
  const around = 2 * Math.PI * r;
  return (
    <Tooltip content={hint}>
      <Button variant="custom" onClick={onOpen} aria-label={hint}
        className={`cc-t flex items-center gap-1 px-1.5 h-7 rounded-md text-[10.5px] tabular-nums
          hover:bg-gray-100 dark:hover:bg-white/[0.06] ${TONE[level.tone]}`}>
        {level.percent !== null && (
          <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 -rotate-90">
            <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
            <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeWidth="2"
              strokeDasharray={`${(around * level.percent) / 100} ${around}`} strokeLinecap="round" />
          </svg>
        )}
        {level.percent !== null ? `${level.percent}%` : formatTokens(use.used)}
      </Button>
    </Tooltip>
  );
}
