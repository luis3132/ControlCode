import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "neogestify-ui-components";

import { PuzzleIcon } from "@/app/icons";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import type { ExtensionView as ExtensionViewTab } from "@/features/tabs/viewTabs";

import { ExtensionView } from "./ExtensionView";
import { useExtensionsStore } from "./store";

/** Una pantalla de extensión abierta como tab. Su estado se guarda en la tab. */
export function ExtensionTab({ view }: { view: ExtensionViewTab }) {
  const { t } = useTranslation();
  const entry = useExtensionsStore((s) => s.byCwd[view.cwd]);
  const load = useExtensionsStore((s) => s.load);
  useEffect(() => {
    if (!entry) void load(view.cwd);
  }, [entry, load, view.cwd]);

  const def = entry?.views.find((v) => v.extensionId === view.extensionId && v.viewId === view.viewId);
  return (
    <div className="w-full h-full bg-gray-50 dark:bg-surface">
      {entry && !def && (
        <div className="flex items-center justify-center h-full p-6">
          <EmptyState
            icon={<PuzzleIcon className="w-8 h-8" />}
            title={t("extensions.view.inactive.title")}
            description={t("extensions.view.inactive.desc", { id: view.extensionId })}
          />
        </div>
      )}
      {entry && def && (
        <ExtensionView
          def={def}
          cwd={view.cwd}
          workspaceKey={entry.workspace}
          state={view.state}
          onState={(state) => useViewTabsStore.getState().updateView(view.id, { state })}
        />
      )}
    </div>
  );
}
