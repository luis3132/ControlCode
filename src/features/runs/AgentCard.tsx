import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Tooltip } from "neogestify-ui-components";

import { agentIcon } from "@/features/agents/agentIcons";

import { isLive } from "./fleetOrder";
import { PermissionCard } from "./PermissionCard";
import { useRunsStore } from "./store";
import type { PendingApproval, Task, TaskStatus } from "./types";

/** Segundos transcurridos, refrescados solo mientras la tarea sigue viva. */
function useElapsed(task: Task): number {
  const live = isLive(task.status);
  const [now, setNow] = useState(() => Date.now() / 1000);

  useEffect(() => {
    if (!live) return;
    // Un intervalo por tarjeta viva. Con la flota entera terminada no queda ninguno
    // corriendo, que es lo que evita que la consola abierta en segundo plano despierte el
    // proceso una vez por segundo para siempre.
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, [live]);

  const from = task.startedAt ?? task.createdAt;
  const to = live ? now : (task.endedAt ?? from);
  return Math.max(0, Math.floor(to - from));
}

function formatElapsed(secs: number): string {
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  if (m < 60) return `${m}m ${String(secs % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** Miles con `k`, como lo escribe la propia TUI. */
function formatTokens(n: number): string {
  return n >= 1000 ? `~${Math.round(n / 1000)}k` : `${n}`;
}

const BADGE: Record<TaskStatus, string> = {
  pending: "text-sky-700 dark:text-sky-300 bg-sky-500/12",
  skipped: "text-gray-500 dark:text-white/35 bg-gray-200/70 dark:bg-white/8",
  ready: "text-gray-500 dark:text-white/40 bg-gray-200/70 dark:bg-white/8",
  running: "text-emerald-700 dark:text-emerald-400 bg-emerald-500/12",
  done: "text-gray-500 dark:text-white/40 bg-gray-200/70 dark:bg-white/8",
  failed: "text-red-600 dark:text-red-400 bg-red-500/12",
  cancelled: "text-gray-500 dark:text-white/35 bg-gray-200/70 dark:bg-white/8",
  handed_off: "text-accent-700 dark:text-accent-300 bg-accent-500/12",
};

/**
 * Una tarjeta de la flota: qué agente es, qué está haciendo y qué costó.
 *
 * Muestra actividad, no transcripción. Un agente headless emite eventos estructurados, así
 * que "qué archivo tocó" viene como dato: las líneas son ya la forma corta (`Bash(cargo
 * test)`), no un recorte de su salida. Quien quiera el detalle abre la tarea como pane.
 */
const NO_ACTIVITY: string[] = [];

export function AgentCard({ task, waiting = [], approval, focused, onCancel, onOpenPane, onShowResult, onDecide, onDiscardWorktree, onReroute, onCloseHandedOff }: {
  task: Task;
  /** Las dependencias que todavía no terminaron, por su key. */
  waiting?: string[];
  /** El permiso que esta tarea está esperando, si hay uno. */
  approval?: PendingApproval;
  /** Si es la tarjeta que responde a `y`/`n`. */
  focused: boolean;
  onCancel: () => void;
  onOpenPane: () => void;
  onShowResult: () => void;
  onDiscardWorktree: () => void;
  onReroute: () => void;
  /** Cerrar una tarea que el usuario tomó: lista (`true`) o descartada. */
  onCloseHandedOff: (done: boolean) => void;
  onDecide: (allow: boolean, remember: boolean) => void;
}) {
  // Cada tarjeta lee SU actividad: si la página leyera el mapa entero, cada línea de
  // cualquier agente redibujaba la consola completa.
  const activity = useRunsStore((s) => s.activity[task.id] ?? NO_ACTIVITY);
  const { t } = useTranslation();
  const Icon = agentIcon(task.agentId);
  const elapsed = useElapsed(task);
  const live = isLive(task.status);
  const tokens = (task.tokensIn ?? 0) + (task.tokensOut ?? 0);

  return (
    <div className={`flex flex-col rounded-xl overflow-hidden
      bg-gray-50 dark:bg-white/4
      border ${approval
        ? "border-amber-400/70 dark:border-amber-500/40"
        : task.status === "failed"
          ? "border-red-300/60 dark:border-red-500/25"
          : "border-gray-200 dark:border-white/10"}`}>

      {/* ── quién y en qué estado ── */}
      <div className="flex items-start gap-2.5 px-3 pt-2.5">
        <Icon className="w-[15px] h-[15px] mt-px shrink-0 text-gray-500 dark:text-white/50" />
        <div className="flex flex-col gap-0.5 min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5 min-w-0">
            {task.role === "lead" && (
              <span className="shrink-0 px-1 rounded text-[9px] font-bold uppercase tracking-wider
                text-violet-700 dark:text-violet-300 bg-violet-500/15">
                {t("fleet.card.lead")}
              </span>
            )}
            {task.planKey && (
              <span className="shrink-0 font-mono text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                {task.planKey}
              </span>
            )}
            <span className="shrink-0 font-mono text-[10px] text-gray-400 dark:text-white/30">
              {task.agentId}
              {task.model && <RoutedModel task={task} />}
            </span>
            <span className="truncate text-[12.5px] font-semibold text-gray-900 dark:text-white">
              {task.title}
            </span>
          </span>
          <span className="truncate font-mono text-[10px] text-gray-400 dark:text-white/30">
            {task.branch ? (
              <span title={task.cwd}>
                <span className="text-violet-500 dark:text-violet-400">
                  {task.worktreeRemoved ? t("fleet.card.branchOnly") : t("fleet.card.worktree")}
                </span>{" "}
                {task.branch}
              </span>
            ) : (
              task.cwd
            )}
          </span>
        </div>
        {/* Estar esperando una decisión gana sobre el estado: para quien mira, esta
            tarjeta no está trabajando, está parada por su culpa. */}
        <span className={`shrink-0 px-1.5 py-px rounded-full text-[9.5px] font-bold
          uppercase tracking-wider ${approval
            ? "text-amber-800 dark:text-amber-300 bg-amber-500/20"
            : BADGE[task.status]}`}>
          {approval ? t("fleet.status.needsYou") : t(`fleet.status.${task.status}`)}
        </span>
      </div>

      {/* ── qué está haciendo ── */}
      <div className="flex flex-col gap-0.5 px-3 py-2.5 min-h-[4.5rem]">
        {activity.length === 0 && !task.error && (
          <span className="text-[11px] italic text-gray-400 dark:text-white/25">
            {task.status === "pending"
              ? (waiting.length > 0 ? t("fleet.card.waitingOn", { deps: waiting.join(", ") }) : t("fleet.card.queued"))
              : live ? t("fleet.card.starting") : t("fleet.card.noActivity")}
          </span>
        )}
        {task.lastError && task.status !== "failed" && (
          <span className="truncate text-[10.5px] text-amber-700 dark:text-amber-400/90" title={task.lastError}>
            {t("fleet.card.retrying", { error: task.lastError })}
          </span>
        )}
        {activity.map((line, i) => (
          <span
            key={`${i}-${line}`}
            className="truncate font-mono text-[10.5px] leading-relaxed
              text-gray-600 dark:text-white/55"
          >
            {line}
          </span>
        ))}
        {task.error && (
          <span className="line-clamp-2 font-mono text-[10.5px] leading-relaxed
            text-red-600 dark:text-red-400">
            {task.error}
          </span>
        )}
      </div>

      {approval && (
        <PermissionCard approval={approval} focused={focused} onDecide={onDecide} />
      )}

      {/* ── qué costó y qué se puede hacer ── */}
      <div className="flex items-center gap-2.5 px-3 h-8 shrink-0
        border-t border-gray-200 dark:border-white/8
        bg-gray-100/50 dark:bg-black/15">
        <span className="flex items-center gap-1.5 shrink-0">
          {/* En cola no es trabajando: el reloj corre (lleva esperando eso), pero sin el verde
              de un proceso vivo. */}
          <span className={`w-1.5 h-1.5 rounded-full ${task.status === "pending"
            ? "bg-sky-400"
            : live
              ? "bg-emerald-500"
              : task.status === "failed" ? "bg-red-500" : "bg-gray-300 dark:bg-white/20"}`} />
          <span className="tabular-nums text-[10px] text-gray-500 dark:text-white/40">
            {formatElapsed(elapsed)}
          </span>
        </span>

        {tokens > 0 && (
          <span className="shrink-0 tabular-nums text-[10px] text-gray-400 dark:text-white/35">
            {formatTokens(tokens)}
          </span>
        )}
        {task.costUsd != null && (
          <span className="shrink-0 tabular-nums text-[10px] text-gray-400 dark:text-white/35">
            ${task.costUsd.toFixed(3)}
          </span>
        )}

        <div className="flex-1" />

        {live ? (
          <Button variant="custom" onClick={onCancel} className={ACTION}>{t("fleet.card.stop")}</Button>
        ) : (
          task.result && (
            <Button variant="custom" onClick={onShowResult} className={ACTION}>{t("fleet.card.result")}</Button>
          )
        )}
        {/* Pasarla a otro agente: la para, la devuelve a la cola con otro modelo y le cuenta
            al que entra lo que hizo el anterior. Conserva la rama, así que es seguir, no
            volver a empezar. No se ofrece con la tarea cerrada: ahí lo que hay es un
            resultado para revisar, y "pasársela a otro" sería relanzarla a escondidas. */}
        {live && (
          <Tooltip content={t("fleet.card.rerouteHint")} placement="top">
            <Button variant="custom" onClick={onReroute} className={ACTION}>{t("fleet.card.reroute")}</Button>
          </Tooltip>
        )}
        {/* En manos del usuario, lo que depende de ella la espera: estos dos la cierran.
            Sin ellos, tomar el control de una tarea dejaba el run esperando para siempre. */}
        {task.status === "handed_off" && (
          <>
            <Tooltip content={t("fleet.card.markDoneHint")} placement="top">
              <Button variant="custom" onClick={() => onCloseHandedOff(true)} className={ACTION}>
                {t("fleet.card.markDone")}
              </Button>
            </Tooltip>
            <Tooltip content={t("fleet.card.dropHandedOffHint")} placement="top">
              <Button variant="custom" onClick={() => onCloseHandedOff(false)} className={ACTION}>
                {t("fleet.card.dropHandedOff")}
              </Button>
            </Tooltip>
          </>
        )}
        {/* Solo con la tarea terminada, nunca sola: al terminar, el resultado ESTÁ en el
            worktree, y descartarlo ahí sería borrar lo que el usuario todavía no revisó. */}
        {!live && task.worktreePath && !task.worktreeRemoved && (
          <Tooltip content={t("fleet.card.discardHint")} placement="top">
            <Button variant="custom" onClick={onDiscardWorktree} className={ACTION}>
              {t("fleet.card.discard")}
            </Button>
          </Tooltip>
        )}
        {/* Abrir en una terminal es lo que una CLI no puede ofrecer: la app le impuso el id
            de sesión al lanzar, así que retoma ESA conversación en vez de empezar otra. Con
            la tarea viva es "tomar el control": la para, y el texto lo dice, porque parar un
            agente no puede ser el efecto secundario de un botón que dice "abrir". */}
        <Tooltip
          content={live ? t("fleet.card.takeOverHint") : t("fleet.card.openPaneHint")}
          placement="top"
        >
          <Button variant="custom" onClick={onOpenPane} disabled={!task.sessionId || task.worktreeRemoved} className={ACTION}>
            {live ? t("fleet.card.takeOver") : t("fleet.card.openPane")}
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

/**
 * El modelo con el que corre. Si hubo que descartar algo para asignarlo, va en ámbar y el
 * motivo en el tooltip: una tarea "difícil" corriendo en Sonnet se ve como un error si no
 * se sabe que Opus no tenía cuenta con cupo.
 */
function RoutedModel({ task }: { task: Task }) {
  const { t } = useTranslation();
  const label = ` · ${task.model}`;
  if (task.routedBy !== "fallback" || !task.routeNote) return <>{label}</>;
  return (
    <Tooltip
      content={
        <span className="flex flex-col gap-0.5 max-w-72">
          <span className="font-semibold">{t("fleet.card.fallback")}</span>
          {task.routeNote.split("\n").map((line) => <span key={line}>{line}</span>)}
        </span>
      }
      placement="top"
    >
      <span className="text-amber-600 dark:text-amber-400/90 cursor-help">{label}</span>
    </Tooltip>
  );
}

const ACTION = `cc-t inline-block shrink-0 px-1.5 h-5 rounded text-[10px]
  text-gray-500 dark:text-white/45
  hover:text-gray-900 dark:hover:text-white
  hover:bg-gray-200 dark:hover:bg-white/10
  disabled:opacity-35 disabled:hover:bg-transparent`;
