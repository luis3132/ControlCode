import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Kbd } from "neogestify-ui-components";

import { useRunsStore } from "@/features/runs/store";
import type { PendingApproval } from "@/features/runs/types";

import type { PermissionMode } from "./types";

/** El store del chat se carga al decidir y no al importar: arrastra `i18n`, que lee
 *  `localStorage` al cargarse, y `ToolCard` (que dibuja esta tarjeta) se prueba en Node. */
const chatStore = () => import("./store").then((m) => m.useChatStore.getState());

/**
 * Lo que reemplaza al diálogo del plan de Claude Code (`ExitPlanMode`): el plan ya se ve
 * arriba, en la herramienta, y acá se decide con las mismas tres salidas que la TUI.
 *
 * Aprobar también cambia el modo de la tab. Cada turno lanza la CLI con el modo guardado:
 * si quedara en `plan`, el próximo mensaje volvería a planear en vez de hacer lo aprobado.
 * Seguir planeando rechaza la herramienta y manda lo que hay que cambiar como el próximo
 * mensaje (en cola si el turno todavía no terminó).
 */
export function PlanCard({ approval, focused }: { approval: PendingApproval; focused: boolean }) {
  const { t } = useTranslation();
  const decideApproval = useRunsStore((s) => s.decideApproval);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const tabId = approval.tabId;

  const approve = (mode: PermissionMode) => {
    if (busy) return;
    setBusy(true);
    const setMode = tabId ? chatStore().then((store) => store.setMode(tabId, mode)) : Promise.resolve();
    setMode.then(() => decideApproval(approval.id, true, false)).catch(() => setBusy(false));
  };

  const keepPlanning = () => {
    if (busy) return;
    setBusy(true);
    const text = feedback.trim();
    decideApproval(approval.id, false, false)
      .then(async () => { if (tabId && text) (await chatStore()).send(tabId, { text, images: [] }); })
      .catch(() => setBusy(false));
  };

  useEffect(() => {
    if (!focused || busy) return;
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      if (e.key === "1") { e.preventDefault(); approve("acceptEdits"); }
      if (e.key === "2") { e.preventDefault(); approve("default"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused, busy, approval.id]);

  return (
    <div className="flex flex-col gap-2 mx-3 mb-2.5 p-2.5 rounded-lg
      bg-accent-50/70 dark:bg-accent-500/10 border border-accent-300/60 dark:border-accent-500/25">
      <span className="text-[12px] font-medium text-gray-800 dark:text-gray-100">{t("chat.plan.ask")}</span>
      <div className="flex flex-col gap-1">
        <Button variant="custom" disabled={busy} onClick={() => approve("acceptEdits")} className={OPTION}>
          <Kbd>1</Kbd> {t("chat.plan.approveAuto")}
        </Button>
        <Button variant="custom" disabled={busy} onClick={() => approve("default")} className={OPTION}>
          <Kbd>2</Kbd> {t("chat.plan.approveManual")}
        </Button>
      </div>
      <div className="flex items-center gap-1.5">
        <input
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); keepPlanning(); } }}
          disabled={busy}
          placeholder={t("chat.plan.feedback")}
          className="flex-1 min-w-0 h-7 px-2 rounded-md text-[12px] outline-none
            bg-white dark:bg-black/25 border border-gray-200 dark:border-white/10
            focus:border-accent-400 text-gray-800 dark:text-gray-100"
        />
        <Button variant="custom" disabled={busy} onClick={keepPlanning} className={`${OPTION} shrink-0 w-auto`}>
          {t("chat.plan.keep")}
        </Button>
      </div>
    </div>
  );
}

const OPTION = `cc-t flex items-center gap-2 w-full px-2 h-7 rounded-md text-left text-[12px]
  text-gray-700 dark:text-white/75 hover:bg-white dark:hover:bg-white/10 disabled:opacity-40`;
