import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "neogestify-ui-components";

import { GlobeIcon } from "@/app/icons";

import { previewDetectServers } from "./ipc";

/** Una pestaña en blanco: los servidores del proyecto que ya están corriendo, a un click. */
export function StartPage({ onOpen }: { onOpen: (url: string) => void }) {
  const { t } = useTranslation();
  const [servers, setServers] = useState<string[] | null>(null);
  useEffect(() => {
    previewDetectServers().then(setServers).catch(() => setServers([]));
  }, []);

  return (
    <div className="flex flex-1 items-center justify-center p-8 bg-gray-50 dark:bg-surface">
      <div className="flex flex-col items-center gap-4 max-w-sm text-center">
        <span className="flex items-center justify-center w-12 h-12 rounded-2xl
          bg-accent-500/10 text-accent-600 dark:text-accent-400">
          <GlobeIcon className="w-6 h-6" />
        </span>
        <div>
          <p className="text-[14px] font-semibold text-gray-800 dark:text-gray-100">{t("browser.start.title")}</p>
          <p className="mt-1 text-[12px] text-gray-500 dark:text-white/40">{t("browser.start.desc")}</p>
        </div>
        {servers === null ? (
          <p className="text-[11px] text-gray-400 dark:text-white/30">{t("browser.start.detecting")}</p>
        ) : servers.length > 0 ? (
          <div className="flex flex-wrap justify-center gap-1.5">
            {servers.map((url) => (
              <Button variant="custom" key={url} onClick={() => onOpen(url)}
                className="cc-t inline-block px-3 h-7 rounded-full font-mono text-[11.5px]
                  bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10
                  text-gray-700 dark:text-gray-300 hover:border-accent-500 dark:hover:border-accent-400">
                {url.replace("http://", "")}
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-gray-400 dark:text-white/30">{t("browser.start.none")}</p>
        )}
      </div>
    </div>
  );
}
