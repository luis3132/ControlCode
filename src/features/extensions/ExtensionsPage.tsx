import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { open } from "@tauri-apps/plugin-dialog";
import { AddIcon, AlertaToast, AnimateSpin, Button, EmptyState, SegmentedControl, Switch, Tooltip, TrashIcon } from "neogestify-ui-components";

import { arrange } from "@/app/activities/model";
import { useActivities } from "@/app/activities/registry";
import { setPinned } from "@/app/activities/sides";
import { PinIcon, PuzzleIcon, RefreshIcon } from "@/app/icons";
import { useTabsStore } from "@/features/tabs/store";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import { AppDialog } from "@/shared/ui/AppDialog";
import { PageHeader } from "@/shared/ui/PageHeader";

import { viewActivityId } from "./bridge";
import { updatesById } from "./catalog";
import { CatalogView } from "./CatalogView";
import { ExtIcon } from "./ExtensionsHost";
import { extCatalog, extDev, extList, extLogs, extRemove, extRestart, extRun, extSetEnabled, extUpdate } from "./ipc";
import { useExtensionsStore } from "./store";
import type { Catalog, CatalogEntry, ExtInfo, ExtLogs, ExtViewDef } from "./types";

/** La carpeta del workspace en el que se está parado: la de la tab activa. */
function useCurrentWorkspace(): string | null {
  return useTabsStore((s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.cwd ?? null);
}

function folderName(path: string): string {
  return path.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || path;
}

const STATE_DOT: Record<ExtInfo["state"], string> = {
  running: "bg-emerald-500",
  failed: "bg-red-500",
  stopped: "bg-gray-400 dark:bg-white/30",
};

function SmallButton({ label, onClick, danger, children }: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <Button variant="custom"
      onClick={onClick}
      className={`cc-t flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-[11.5px] font-medium shrink-0
        border border-gray-200 dark:border-white/10
        ${danger
          ? "text-red-600 dark:text-red-400 hover:bg-red-500/10"
          : "text-gray-700 dark:text-gray-200 hover:bg-gray-200/70 dark:hover:bg-white/8"}`}
    >
      {children}
      {label}
    </Button>
  );
}

function Chips({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[10.5px] text-gray-400 dark:text-white/35 mr-0.5">{label}</span>
      {items.map((item) => (
        <span key={item} className="px-1.5 py-0.5 rounded-md font-mono text-[10.5px]
          bg-gray-200/70 dark:bg-white/8 text-gray-600 dark:text-gray-300">
          {item}
        </span>
      ))}
    </div>
  );
}

function LogsDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [logs, setLogs] = useState<ExtLogs | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    extLogs(id).then(setLogs, (e) => setError(String(e)));
  }, [id]);
  useEffect(load, [load]);
  const lines = logs?.logs.flatMap((l) => (logs.logs.length > 1 ? [`── ${l.workspace || t("extensions.logs.global")}`, ...l.lines] : l.lines)) ?? [];
  return (
    <AppDialog
      title={t("extensions.logs.title", { id })}
      icon={<PuzzleIcon className="w-4 h-4" />}
      size="xl"
      closeOnEsc
      closeOnBackdrop
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={load}>{t("extensions.logs.reload")}</Button>
          <Button onClick={onClose}>{t("extensions.close")}</Button>
        </>
      }
    >
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
      <pre className="cc-scroll max-h-[60vh] min-h-40 p-3 rounded-lg overflow-auto font-mono text-[11px] leading-relaxed
        whitespace-pre-wrap break-all bg-gray-100 dark:bg-black/30 text-gray-700 dark:text-gray-300">
        {logs && lines.length === 0 ? t("extensions.logs.empty") : lines.join("\n")}
      </pre>
    </AppDialog>
  );
}

function RemoveDialog({ ext, onConfirm, onClose }: { ext: ExtInfo; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <AppDialog
      title={t("extensions.remove.title")}
      icon={<TrashIcon className="w-4 h-4" />}
      size="sm"
      variant="danger"
      closeOnEsc
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t("btn.cancel")}</Button>
          <Button variant="danger" onClick={onConfirm}>{t("extensions.remove.confirm")}</Button>
        </>
      }
    >
      <p className="text-sm text-gray-700 dark:text-gray-300">
        {t(ext.source === "registry" ? "extensions.remove.bodyInstalled" : "extensions.remove.body", { name: ext.name ?? ext.id })}
      </p>
    </AppDialog>
  );
}

/** ¿El botón de esta actividad está en alguna barra? */
function usePinned(id: string): boolean {
  const activities = useActivities((s) => s.activities);
  const placement = useActivities((s) => s.placement);
  return useMemo(() => Object.values(arrange(activities, placement)).some((ids) => ids.includes(id)), [activities, placement, id]);
}

/** Una vista: con su icono, como se ve su botón; abrirla (si es de pestaña) y fijar o
 *  quitar su botón de las barras. */
function ViewChip({ view, onOpen }: { view: ExtViewDef; onOpen: () => void }) {
  const { t } = useTranslation();
  const id = viewActivityId(view.extensionId, view.viewId);
  const pinned = usePinned(id);
  const icon = view.iconUrl
    ? <ExtIcon url={view.iconUrl} tint={view.tint !== false} className="w-3.5 h-3.5" />
    : <PuzzleIcon className="w-3.5 h-3.5" />;
  return (
    <span className="flex items-center rounded-lg border border-gray-200 dark:border-white/10 overflow-hidden">
      {view.location === "tab"
        ? (
          <Button variant="custom" onClick={onOpen}
            className="cc-t flex items-center gap-1.5 px-2.5 h-7 text-[11.5px] font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-200/70 dark:hover:bg-white/8"
          >
            {icon}{view.title}
          </Button>
        )
        : <span className="flex items-center gap-1.5 px-2.5 h-7 text-[11.5px] font-medium text-gray-700 dark:text-gray-200">{icon}{view.title}</span>}
      <Tooltip content={t(pinned ? "extensions.unpin" : "extensions.pin")} placement="top">
        <Button variant="custom"
          onClick={() => setPinned(id, !pinned)}
          aria-label={t(pinned ? "extensions.unpin" : "extensions.pin")}
          aria-pressed={pinned}
          className={`cc-t flex items-center justify-center w-7 h-7 border-l border-gray-200 dark:border-white/10
            ${pinned
              ? "text-accent-600 dark:text-accent-400 bg-accent-500/10"
              : "text-gray-400 dark:text-white/35 hover:text-gray-700 dark:hover:text-white hover:bg-gray-200/70 dark:hover:bg-white/8"}`}
        >
          <PinIcon className="w-3.5 h-3.5" />
        </Button>
      </Tooltip>
    </span>
  );
}

function ExtensionCard({ ext, cwd, views, update, onChanged }: {
  ext: ExtInfo;
  cwd: string;
  views: ExtViewDef[];
  /** La versión nueva que ofrece su repositorio, si hay. */
  update?: CatalogEntry;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [logsOpen, setLogsOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [updating, setUpdating] = useState(false);

  const runUpdate = () => {
    setUpdating(true);
    extUpdate(ext.id).then(
      (r) => {
        setUpdating(false);
        const done = r.updated.find((u) => u.id === ext.id);
        void AlertaToast(ext.name ?? ext.id, t("extensions.catalog.updatedDone", { version: done?.to ?? update?.version }), "success", 6000);
        onChanged();
      },
      (e) => {
        setUpdating(false);
        void AlertaToast(ext.name ?? ext.id, String(e), "error", 10000);
      },
    );
  };

  const act = (work: Promise<unknown>, done?: string) =>
    work.then(
      () => {
        if (done) void AlertaToast(ext.name ?? ext.id, done, "success", 3000);
        onChanged();
      },
      (e) => void AlertaToast(ext.name ?? ext.id, String(e), "error", 8000),
    );

  const runCommand = (command: string) =>
    extRun(`${ext.id}.${command}`, cwd).then(
      () => void AlertaToast(ext.name ?? ext.id, t("extensions.command.done"), "success", 3000),
      (e) => void AlertaToast(ext.name ?? ext.id, String(e), "error", 8000),
    );

  const openView = (view: ExtViewDef) => {
    useViewTabsStore.getState().openExtension(cwd, view.extensionId, view.viewId, view.title);
    navigate("/workspace");
  };

  const ownViews = views.filter((v) => v.extensionId === ext.id);

  return (
    <div className="flex flex-col gap-3 p-4 rounded-xl border border-gray-200 dark:border-white/8 bg-white dark:bg-white/3">
      <div className="flex items-start gap-3">
        <span className="flex items-center justify-center w-9 h-9 rounded-lg shrink-0
          bg-accent-500/10 text-accent-600 dark:text-accent-400">
          <PuzzleIcon className="w-5 h-5" />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="truncate text-sm font-semibold text-gray-900 dark:text-white">{ext.name ?? ext.id}</span>
            {ext.version && <span className="shrink-0 text-[11px] text-gray-400 dark:text-white/35">v{ext.version}</span>}
            {ext.source === "dev" && (
              <Tooltip content={t("extensions.devHint")} placement="top">
                <span className="shrink-0 px-1.5 rounded-md text-[10px] font-medium bg-gray-200/70 dark:bg-white/8 text-gray-500 dark:text-white/45">
                  {t("extensions.catalog.dev")}
                </span>
              </Tooltip>
            )}
            <Tooltip content={t(`extensions.state.${ext.state}`)} placement="top">
              <span className={`w-2 h-2 rounded-full shrink-0 ${STATE_DOT[ext.state]}`} />
            </Tooltip>
          </div>
          <div className="truncate font-mono text-[10.5px] text-gray-400 dark:text-white/35" title={ext.path}>{ext.id}</div>
          {ext.description && <p className="mt-1 text-[12.5px] text-gray-600 dark:text-gray-300">{ext.description}</p>}
        </div>
        {update && (
          <Button onClick={runUpdate} disabled={updating} className="shrink-0">
            {updating && <AnimateSpin className="w-3.5 h-3.5" />}
            {t(updating ? "extensions.catalog.updating" : "extensions.catalog.updateTo", { version: update.version })}
          </Button>
        )}
        <Switch
          checked={ext.enabled}
          onChange={(on: boolean) => void act(extSetEnabled(ext.id, cwd, on))}
          label={t("extensions.enabledHere")}
          labelPosition="left"
        />
      </div>

      {ext.error && (
        <p className="px-3 py-2 rounded-lg text-[12px] text-red-700 dark:text-red-300 bg-red-500/10 break-words">{ext.error}</p>
      )}

      {ext.server && <Chips label={t("extensions.server")} items={[ext.server]} />}
      <Chips label={t("extensions.tools")} items={ext.tools ?? []} />

      {(ext.commands?.length ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10.5px] text-gray-400 dark:text-white/35 mr-0.5">{t("extensions.commands")}</span>
          {ext.commands!.map((c) => (
            <SmallButton key={c.id} label={c.title} onClick={() => void runCommand(c.id)} />
          ))}
        </div>
      )}

      {ownViews.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10.5px] text-gray-400 dark:text-white/35 mr-0.5">{t("extensions.views")}</span>
          {ownViews.map((v) => <ViewChip key={v.viewId} view={v} onOpen={() => openView(v)} />)}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-gray-100 dark:border-white/5">
        <SmallButton label={t("extensions.enableAll")} onClick={() => void act(extSetEnabled(ext.id, cwd, true, true), t("extensions.enabledAllDone"))} />
        <SmallButton label={t("extensions.disableAll")} onClick={() => void act(extSetEnabled(ext.id, cwd, false, true), t("extensions.disabledAllDone"))} />
        <span className="flex-1" />
        <SmallButton label={t("extensions.restart")} onClick={() => void act(extRestart(ext.id), t("extensions.restarted"))}>
          <RefreshIcon className="w-3.5 h-3.5" />
        </SmallButton>
        <SmallButton label={t("extensions.logs.open")} onClick={() => setLogsOpen(true)} />
        <SmallButton label={t("extensions.remove.button")} danger onClick={() => setRemoving(true)}>
          <TrashIcon className="w-3.5 h-3.5" />
        </SmallButton>
      </div>

      {logsOpen && <LogsDialog id={ext.id} onClose={() => setLogsOpen(false)} />}
      {removing && (
        <RemoveDialog
          ext={ext}
          onClose={() => setRemoving(false)}
          onConfirm={() => {
            setRemoving(false);
            void act(extRemove(ext.id));
          }}
        />
      )}
    </div>
  );
}

/**
 * Las extensiones: cuáles hay, cuáles están activas en este proyecto, y qué aporta cada una
 * (su servidor MCP con sus tools, sus comandos y sus pantallas). Es lo mismo que `ccode ext`.
 */
export function ExtensionsPage() {
  const { t } = useTranslation();
  const cwd = useCurrentWorkspace();
  const version = useExtensionsStore((s) => s.version);
  const views = useExtensionsStore((s) => (cwd ? s.byCwd[cwd]?.views : undefined)) ?? [];
  const loadViews = useExtensionsStore((s) => s.load);
  const [list, setList] = useState<ExtInfo[] | null>(null);
  const [error, setError] = useState("");
  const [section, setSection] = useState<"installed" | "explore">("installed");
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");

  // El catálogo se pide una vez al abrir la página (para ofrecer actualizaciones en
  // "Instaladas"), y de nuevo cuando algo cambia o se pide refrescar.
  const loadCatalog = useCallback((refresh = false) => {
    if (!cwd) return;
    setCatalogLoading(true);
    extCatalog(cwd, refresh).then(
      (c) => {
        setCatalog(c);
        setCatalogError("");
        setCatalogLoading(false);
      },
      (e) => {
        setCatalogError(String(e));
        setCatalogLoading(false);
      },
    );
  }, [cwd]);
  useEffect(() => loadCatalog(), [loadCatalog, version]);
  const updates = useMemo(() => updatesById(catalog?.extensions ?? []), [catalog]);

  const reload = useCallback(() => {
    if (!cwd) return;
    extList(cwd).then(
      (r) => {
        setList(r.extensions);
        setError("");
      },
      (e) => setError(String(e)),
    );
    void loadViews(cwd);
  }, [cwd, loadViews]);

  useEffect(reload, [reload, version]);

  const addFromFolder = async () => {
    if (!cwd) return;
    const path = await open({ directory: true, multiple: false, title: t("extensions.add.dialog") });
    if (typeof path !== "string") return;
    extDev(cwd, path).then(
      () => {
        void AlertaToast(t("extensions.title"), t("extensions.add.done"), "success", 5000);
        reload();
      },
      (e) => void AlertaToast(t("extensions.add.failed"), String(e), "error", 10000),
    );
  };

  return (
    <main className="cc-scroll h-full px-6 py-10 bg-gray-50 dark:bg-gray-950">
      <div className="max-w-3xl mx-auto">
        <PageHeader
          icon={<PuzzleIcon className="w-5 h-5" />}
          title={t("extensions.title")}
          subtitle={cwd ? t("extensions.subtitle", { folder: folderName(cwd) }) : undefined}
          action={cwd ? (
            <Button onClick={() => void addFromFolder()}>
              <AddIcon className="w-4 h-4" />
              {t("extensions.add.button")}
            </Button>
          ) : undefined}
        />

        {!cwd && (
          <EmptyState
            icon={<PuzzleIcon className="w-8 h-8" />}
            title={t("extensions.noWorkspace.title")}
            description={t("extensions.noWorkspace.desc")}
          />
        )}

        {cwd && (
          <div className="mb-5">
            <SegmentedControl
              size="sm"
              aria-label={t("extensions.title")}
              value={section}
              onChange={(v) => setSection(v as "installed" | "explore")}
              options={[
                { value: "installed", label: updates.size > 0 ? t("extensions.section.installedUpdates", { count: updates.size }) : t("extensions.section.installed") },
                { value: "explore", label: t("extensions.section.explore") },
              ]}
            />
          </div>
        )}

        {cwd && section === "explore" && (
          <CatalogView
            catalog={catalog}
            loading={catalogLoading}
            error={catalogError}
            onRefresh={() => loadCatalog(true)}
            onChanged={() => {
              reload();
              loadCatalog();
            }}
          />
        )}

        {cwd && section === "installed" && error && <p className="mb-4 text-sm text-red-600 dark:text-red-400">{error}</p>}

        {cwd && section === "installed" && list && list.length === 0 && (
          <EmptyState
            icon={<PuzzleIcon className="w-8 h-8" />}
            title={t("extensions.empty.title")}
            description={t("extensions.empty.desc")}
          />
        )}

        {cwd && section === "installed" && list && list.length > 0 && (
          <div className="flex flex-col gap-3">
            {list.map((ext) => (
              <ExtensionCard
                key={ext.id}
                ext={ext}
                cwd={cwd}
                views={views}
                update={ext.source === "dev" ? undefined : updates.get(ext.id)}
                onChanged={() => {
                  reload();
                  loadCatalog();
                }}
              />
            ))}
            <p className="mt-2 text-[11.5px] text-gray-500 dark:text-white/40">{t("extensions.newTabsNote")}</p>
          </div>
        )}
      </div>
    </main>
  );
}
