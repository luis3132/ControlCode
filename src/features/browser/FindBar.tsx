import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeftIcon, ArrowRightIcon, CloseIcon } from "neogestify-ui-components";

import { findInPage } from "./native/ipc";
import { ToolButton } from "./toolbarButtons";

/** Ctrl+F: buscar en la página. `nonce` cambia al volver a pedirlo con la barra ya abierta. */
export function FindBar({ viewId, nonce, onClose }: { viewId: string; nonce: number; onClose: () => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { input.current?.select(); }, [nonce]);
  useEffect(() => () => { findInPage(viewId, "").catch(() => undefined); }, [viewId]);

  const find = (value: string, forward = true) => { findInPage(viewId, value, forward).catch(() => undefined); };

  return (
    <div className="flex items-center gap-1 h-10 shrink-0 px-2 border-b border-gray-200 dark:border-white/7">
      <input ref={input} autoFocus value={text} placeholder={t("browser.find")} spellCheck={false}
        onChange={(e) => { setText(e.target.value); find(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") find(text, !e.shiftKey);
          else if (e.key === "Escape") { e.stopPropagation(); onClose(); }
        }}
        className="w-64 h-7 px-2.5 rounded-lg outline-none text-[12px] bg-white dark:bg-white/6
          border border-gray-300 dark:border-white/12 focus:border-accent-500 dark:focus:border-accent-400
          text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-white/35" />
      <ToolButton label={t("browser.find.previous")} disabled={!text} onClick={() => find(text, false)}>
        <ArrowLeftIcon className="w-3.5 h-3.5 stroke-2" />
      </ToolButton>
      <ToolButton label={t("browser.find.next")} disabled={!text} onClick={() => find(text)}>
        <ArrowRightIcon className="w-3.5 h-3.5 stroke-2" />
      </ToolButton>
      <div className="flex-1" />
      <ToolButton label={t("btn.close")} onClick={onClose}><CloseIcon className="w-3.5 h-3.5" /></ToolButton>
    </div>
  );
}
