import { useTranslation } from "react-i18next";
import { Button, CloseIcon, TextArea, TrashIcon } from "neogestify-ui-components";

import { PenIcon, SendIcon } from "@/app/icons";
import type { Tab } from "@/features/tabs/types";

import { AgentPicker } from "./AgentPicker";
import type { AnnotatedCapture } from "./composeMessage";
import type { PickedElement } from "./protocol";

/** Una captura anotada que espera en el mensaje. */
export interface PendingCapture extends AnnotatedCapture {
  thumb: string;
}

/** El mensaje para un agente: lo que se marcó y se anotó en la página, y una nota. */
export function Composer({
  picks, captures, note, agents, agentId, sent, compact,
  onNote, onAgent, onRemovePick, onRemoveCapture, onSend, onGoToAgent, onClose,
}: {
  picks: PickedElement[];
  captures: PendingCapture[];
  note: string;
  agents: Tab[];
  agentId: string | null;
  sent: { tabId: string; title: string } | null;
  compact: boolean;
  onNote: (note: string) => void;
  onAgent: (id: string) => void;
  onRemovePick: (index: number) => void;
  onRemoveCapture: (id: string) => void;
  onSend: () => void;
  onGoToAgent: (tabId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const attachments = picks.length + captures.length;
  const capturesLabel = captures.length > 0 ? t("browser.captures", { count: captures.length }) : null;
  const title = [picks.length > 0 || !capturesLabel ? t("browser.picks", { count: picks.length }) : null, capturesLabel]
    .filter(Boolean)
    .join(" · ");

  return (
    // Angosta, el mensaje va abajo: al costado le quitaría a la página casi todo el ancho.
    <aside className={compact
      ? "flex flex-col shrink-0 max-h-[55%] min-h-0 border-t border-gray-200 dark:border-white/7"
      : "flex flex-col w-80 shrink-0 min-h-0 border-l border-gray-200 dark:border-white/7"}>
      <div className="flex items-center gap-2 h-9 shrink-0 pl-3.5 pr-2 border-b border-gray-200 dark:border-white/7">
        <span className="flex-1 min-w-0 truncate text-[11.5px] font-semibold text-gray-700 dark:text-gray-300">
          {title}
        </span>
        <Button variant="icon" onClick={() => onClose()} aria-label={t("btn.close")}
          className="cc-t flex items-center justify-center w-6 h-6 p-0 rounded-md
            text-gray-400 dark:text-white/35 hover:text-gray-700 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-white/10">
          <CloseIcon className="w-3.5 h-3.5" />
        </Button>
      </div>

      <div className={`flex-1 min-h-0 cc-scroll p-2.5 gap-1.5 ${compact && attachments > 0 ? "flex flex-row flex-wrap content-start" : "flex flex-col"}`}>
        {attachments === 0 ? (
          <p className="px-1 py-4 text-center text-[11.5px] leading-relaxed text-gray-400 dark:text-white/30">
            {t("browser.picks.empty")}
          </p>
        ) : (
          <>
            {captures.map((c) => (
              <div key={c.id}
                className={`group relative flex flex-col shrink-0 rounded-lg overflow-hidden bg-white dark:bg-white/4
                  border border-gray-200 dark:border-white/8 ${compact ? "w-44" : ""}`}>
                <img src={c.thumb} alt="" className="block w-full max-h-36 object-contain bg-gray-100 dark:bg-black/30" />
                <div className="flex items-center gap-1.5 min-w-0 px-2 py-1.5">
                  <PenIcon className="w-3 h-3 shrink-0 text-accent-600 dark:text-accent-400" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-gray-500 dark:text-white/45" title={c.path}>
                    {c.url}
                  </span>
                  <Button variant="icon" onClick={() => onRemoveCapture(c.id)}
                    aria-label={t("btn.delete")}
                    className="cc-t flex items-center justify-center w-5 h-5 p-0 shrink-0 rounded
                      text-gray-400 hover:text-red-500 hover:bg-gray-100 dark:hover:bg-white/10">
                    <TrashIcon className="w-3 h-3" />
                  </Button>
                </div>
              </div>
            ))}
            {picks.map((p, i) => (
              <div key={`${p.url}:${p.selector}`}
                className={`group flex flex-col gap-0.5 px-2.5 py-2 rounded-lg bg-white dark:bg-white/4
                  border border-gray-200 dark:border-white/8 ${compact ? "w-44 shrink-0" : ""}`}>
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="shrink-0 text-[10px] tabular-nums text-gray-400">{i + 1}</span>
                  <span className="min-w-0 truncate font-mono text-[11.5px] font-semibold text-gray-800 dark:text-gray-100">
                    {`<${p.tag}>`}{p.component && <span className="text-accent-600 dark:text-accent-400"> {p.component.name}</span>}
                  </span>
                  <div className="flex-1" />
                  <Button variant="icon" onClick={() => onRemovePick(i)}
                    aria-label={t("btn.delete")}
                    className="cc-t hidden group-hover:flex items-center justify-center w-5 h-5 p-0 rounded
                      text-gray-400 hover:text-red-500 hover:bg-gray-100 dark:hover:bg-white/10">
                    <TrashIcon className="w-3 h-3" />
                  </Button>
                </div>
                {p.text && <span className="truncate text-[11px] text-gray-500 dark:text-white/45">«{p.text}»</span>}
                <span className="truncate font-mono text-[10px] text-gray-400 dark:text-white/30" title={p.selector}>
                  {p.selector}
                </span>
              </div>
            ))}
          </>
        )}
      </div>

      <div className="flex flex-col gap-2 shrink-0 p-2.5 border-t border-gray-200 dark:border-white/7">
        {sent && (
          <div className="flex items-center gap-2 text-[11px] text-emerald-700 dark:text-emerald-400">
            <span className="flex-1 min-w-0 truncate">{t("browser.sent", { agent: sent.title })}</span>
            <Button variant="custom" onClick={() => onGoToAgent(sent.tabId)} className="inline-block shrink-0 underline underline-offset-2">
              {t("browser.goToAgent")}
            </Button>
          </div>
        )}
        <TextArea
          size="sm"
          resize="none"
          value={note}
          onChange={(e) => onNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSend(); }
          }}
          rows={compact ? 2 : 3}
          placeholder={t("browser.note")}
          className="w-full resize-none px-2.5 py-1.5 rounded-lg outline-none text-[12px] leading-relaxed
            bg-white dark:bg-white/4 border border-gray-200 dark:border-white/10
            focus:border-accent-500 dark:focus:border-accent-400
            text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-white/25"
        />
        <div className={compact ? "flex items-center gap-2" : "flex flex-col gap-2"}>
          {agents.length === 0 ? (
            <p className="flex-1 text-[11px] text-gray-400 dark:text-white/30">{t("browser.noAgents")}</p>
          ) : (
            <div className={compact ? "flex-1 min-w-0" : undefined}>
              <AgentPicker agents={agents} value={agentId} onChange={onAgent} compact={compact} />
            </div>
          )}
          <Button size="sm" variant="primary" fullWidth={!compact}
            disabled={!agentId || (attachments === 0 && !note.trim())}
            onClick={onSend}>
            <SendIcon className="w-3.5 h-3.5" />
            {t("browser.send")}
          </Button>
        </div>
      </div>
    </aside>
  );
}
