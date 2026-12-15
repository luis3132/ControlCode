import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertaToast, AnimateSpin, Button, CheckIcon, ChevronDownIcon, EmptyState, IconDownload, SearchIcon, TrashIcon, WarningIcon,
} from "neogestify-ui-components";

import { PuzzleIcon, RefreshIcon } from "@/app/icons";
import { AppDialog } from "@/shared/ui/AppDialog";

import { svgDataUrl } from "./bridge";
import { actionFor, filterCatalog, kindsOf, permissionKey, registryLabel, runsCode } from "./catalog";
import { extInstall, extRegistries, extUpdate } from "./ipc";
import type { Catalog, CatalogEntry, CatalogRegistry } from "./types";

/** El icono que trae el catálogo (el SVG como texto). Teñido como los de la app, o tal cual. */
export function CatalogIcon({ svg, tint, className }: { svg: string | null; tint: boolean; className?: string }) {
  if (!svg) return <PuzzleIcon className={className} />;
  const url = svgDataUrl(svg);
  if (!tint) return <img src={url} alt="" className={`${className ?? ""} object-contain`} />;
  const image = `url("${url}")`;
  return (
    <span
      className={`${className ?? ""} inline-block bg-current`}
      style={{
        maskImage: image, WebkitMaskImage: image,
        maskSize: "contain", WebkitMaskSize: "contain",
        maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat",
        maskPosition: "center", WebkitMaskPosition: "center",
      }}
    />
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="px-1.5 py-0.5 rounded-md text-[10.5px] bg-gray-200/70 dark:bg-white/8 text-gray-600 dark:text-gray-300">
      {children}
    </span>
  );
}

/** Qué suma, en chips: "Pantallas", "Tools", "Comandos", y los lenguajes por nombre. */
function WhatItAdds({ entry }: { entry: CatalogEntry }) {
  const { t } = useTranslation();
  const kinds = kindsOf(entry);
  if (kinds.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {kinds.map((kind) =>
        kind === "languages" && entry.languages.length > 0
          ? entry.languages.map((name) => <Chip key={`lang-${name}`}>{t("extensions.catalog.language", { name })}</Chip>)
          : <Chip key={kind}>{t(`extensions.catalog.kind.${kind}`)}</Chip>,
      )}
    </div>
  );
}

/** El botón de una tarjeta, según en qué estado está. */
function ActionButton({ entry, busy, onInstall, onUpdate }: {
  entry: CatalogEntry;
  busy: boolean;
  onInstall: () => void;
  onUpdate: () => void;
}) {
  const { t } = useTranslation();
  const action = actionFor(entry);
  if (busy) {
    return (
      <Button variant="outline" disabled className="shrink-0">
        <AnimateSpin className="w-3.5 h-3.5" />
        {t(action === "update" ? "extensions.catalog.updating" : "extensions.catalog.installing")}
      </Button>
    );
  }
  switch (action) {
    case "install":
      return (
        <Button onClick={onInstall} className="shrink-0">
          <IconDownload className="w-3.5 h-3.5" />
          {t("extensions.catalog.install")}
        </Button>
      );
    case "update":
      return <Button onClick={onUpdate} className="shrink-0">{t("extensions.catalog.updateTo", { version: entry.version })}</Button>;
    case "installed":
      return (
        <span className="flex items-center gap-1 shrink-0 text-[12px] font-medium text-emerald-600 dark:text-emerald-400">
          <CheckIcon className="w-3.5 h-3.5" />
          {t("extensions.catalog.installed")}
        </span>
      );
    case "dev":
      return <span className="shrink-0 text-[12px] text-gray-500 dark:text-white/40">{t("extensions.catalog.dev")}</span>;
    case "incompatible":
      return <span className="shrink-0 max-w-44 text-right text-[11.5px] text-amber-600 dark:text-amber-400">{t("extensions.catalog.incompatible")}</span>;
    case "error":
      return null;
  }
}

function CatalogCard({ entry, official, busy, onInstall, onUpdate }: {
  entry: CatalogEntry;
  official: boolean;
  busy: boolean;
  onInstall: () => void;
  onUpdate: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2.5 p-4 rounded-xl border border-gray-200 dark:border-white/8 bg-white dark:bg-white/3">
      <div className="flex items-start gap-3">
        <span className="flex items-center justify-center w-9 h-9 rounded-lg shrink-0 bg-accent-500/10 text-accent-600 dark:text-accent-400">
          <CatalogIcon svg={entry.icon} tint={entry.tint} className="w-5 h-5" />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="truncate text-sm font-semibold text-gray-900 dark:text-white">{entry.name}</span>
            <span className="shrink-0 text-[11px] text-gray-400 dark:text-white/35">v{entry.version}</span>
            {entry.installed && entry.update && (
              <span className="shrink-0 text-[11px] text-gray-400 dark:text-white/35">
                {t("extensions.catalog.youHave", { version: entry.installed })}
              </span>
            )}
          </div>
          <div className="truncate font-mono text-[10.5px] text-gray-400 dark:text-white/35">
            {entry.id}
            {!official && <> · {t("extensions.catalog.from", { registry: registryLabel(entry.registry) })}</>}
          </div>
          {entry.description && <p className="mt-1 text-[12.5px] text-gray-600 dark:text-gray-300 line-clamp-3">{entry.description}</p>}
        </div>
        <ActionButton entry={entry} busy={busy} onInstall={onInstall} onUpdate={onUpdate} />
      </div>
      <WhatItAdds entry={entry} />
      {entry.error && (
        <p className="px-3 py-2 rounded-lg text-[12px] text-red-700 dark:text-red-300 bg-red-500/10 break-words">{entry.error}</p>
      )}
    </div>
  );
}

/** Antes de instalar: qué suma, qué permisos pide y, si corre un programa, que lo hace con
 *  los permisos de la persona. */
function InstallDialog({ entry, official, onClose, onInstalled }: {
  entry: CatalogEntry;
  official: boolean;
  onClose: () => void;
  onInstalled: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const install = () => {
    setBusy(true);
    setError("");
    extInstall(entry.id, entry.registry).then(
      (r) => {
        void AlertaToast(entry.name, t("extensions.catalog.installedDone", { version: r.version }), "success", 6000);
        onInstalled();
        onClose();
      },
      (e) => {
        setBusy(false);
        setError(String(e));
      },
    );
  };

  const kinds = kindsOf(entry);
  return (
    <AppDialog
      title={t("extensions.catalog.confirm.title", { name: entry.name })}
      icon={<CatalogIcon svg={entry.icon} tint={entry.tint} className="w-4 h-4" />}
      size="md"
      closeOnEsc={!busy}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>{t("btn.cancel")}</Button>
          <Button onClick={install} disabled={busy}>
            {busy ? <AnimateSpin className="w-3.5 h-3.5" /> : <IconDownload className="w-3.5 h-3.5" />}
            {t(busy ? "extensions.catalog.installing" : "extensions.catalog.install")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-sm text-gray-700 dark:text-gray-300">
        <div>
          <div className="text-[12px] text-gray-500 dark:text-white/40">
            {entry.id} · v{entry.version}
            {!official && <> · {t("extensions.catalog.from", { registry: registryLabel(entry.registry) })}</>}
          </div>
          {entry.description && <p className="mt-1">{entry.description}</p>}
        </div>

        {kinds.length > 0 && (
          <section>
            <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-white/40">
              {t("extensions.catalog.confirm.adds")}
            </h4>
            <ul className="flex flex-col gap-1 text-[13px]">
              {kinds.map((kind) => (
                <li key={kind}>
                  • {kind === "languages" && entry.languages.length > 0
                    ? t("extensions.catalog.confirm.languages", { names: entry.languages.join(", ") })
                    : t(`extensions.catalog.confirm.kind.${kind}`)}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-white/40">
            {t("extensions.catalog.confirm.permissions")}
          </h4>
          {entry.permissions.length === 0
            ? <p className="text-[13px]">{t("extensions.catalog.confirm.noPermissions")}</p>
            : (
              <ul className="flex flex-col gap-1 text-[13px]">
                {entry.permissions.map((p) => {
                  const key = permissionKey(p);
                  return <li key={p}>• {key ? t(key) : <code className="font-mono text-[12px]">{p}</code>}</li>;
                })}
              </ul>
            )}
        </section>

        {runsCode(entry) && (
          <div className="flex gap-2.5 px-3 py-2.5 rounded-lg bg-amber-500/10 text-amber-800 dark:text-amber-200 text-[12.5px]">
            <WarningIcon className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="flex flex-col gap-1">
              <p>{t("extensions.catalog.confirm.runsCode")}</p>
              {kinds.includes("languages") && <p>{t("extensions.catalog.confirm.downloads")}</p>}
            </div>
          </div>
        )}

        <p className="text-[12px] text-gray-500 dark:text-white/40">{t("extensions.catalog.confirm.everywhere")}</p>

        {error && <p className="px-3 py-2 rounded-lg text-[12px] text-red-700 dark:text-red-300 bg-red-500/10 break-words">{error}</p>}
      </div>
    </AppDialog>
  );
}

/** Los repositorios de donde salen: el oficial y los que agregó la persona. */
function RegistriesSection({ registries, onChanged }: { registries: CatalogRegistry[]; onChanged: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [location, setLocation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const failed = registries.filter((r) => r.error).length;

  const change = (work: Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError("");
    work.then(
      () => {
        setBusy(false);
        after?.();
        onChanged();
      },
      (e) => {
        setBusy(false);
        setError(String(e));
      },
    );
  };

  return (
    <section className="mt-6 rounded-xl border border-gray-200 dark:border-white/8">
      <Button variant="custom"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="cc-t flex items-center gap-2 w-full px-4 h-10 text-left text-[12.5px] font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-white/4 rounded-xl"
      >
        <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${open ? "" : "-rotate-90"}`} />
        {t("extensions.catalog.registries.title")}
        <span className="text-gray-400 dark:text-white/35">{registries.length}</span>
        {failed > 0 && <WarningIcon className="w-3.5 h-3.5 text-amber-500" />}
      </Button>
      {open && (
        <div className="flex flex-col gap-3 px-4 pb-4">
          <ul className="flex flex-col gap-1.5">
            {registries.map((r) => (
              <li key={r.location} className="flex items-start gap-2 text-[12.5px]">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="truncate font-mono text-gray-800 dark:text-gray-200" title={r.location}>{registryLabel(r.location)}</span>
                    {r.name && <span className="truncate text-gray-500 dark:text-white/40">{r.name}</span>}
                    {r.builtin && <Chip>{t("extensions.catalog.registries.official")}</Chip>}
                  </div>
                  {r.error && <p className="text-[11.5px] text-red-600 dark:text-red-400 break-words">{r.error}</p>}
                </div>
                {!r.builtin && (
                  <Button variant="custom"
                    aria-label={t("extensions.catalog.registries.remove")}
                    disabled={busy}
                    onClick={() => change(extRegistries({ remove: r.location }))}
                    className="cc-t flex items-center justify-center w-7 h-7 rounded-lg shrink-0 text-gray-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10"
                  >
                    <TrashIcon className="w-3.5 h-3.5" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (location.trim()) change(extRegistries({ add: location.trim() }), () => setLocation(""));
            }}
          >
            <input
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              disabled={busy}
              placeholder={t("extensions.catalog.registries.placeholder")}
              className="flex-1 min-w-0 h-8 px-2.5 rounded-lg text-[12.5px] font-mono outline-none
                bg-white dark:bg-white/4 border border-gray-200 dark:border-white/10 focus:border-accent-500
                text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-white/25"
            />
            <Button type="submit" variant="outline" disabled={busy || !location.trim()}>
              {busy && <AnimateSpin className="w-3.5 h-3.5" />}
              {t("extensions.catalog.registries.add")}
            </Button>
          </form>
          <p className="text-[11.5px] text-gray-500 dark:text-white/40">{t("extensions.catalog.registries.hint")}</p>
          {error && <p className="text-[12px] text-red-600 dark:text-red-400 break-words">{error}</p>}
        </div>
      )}
    </section>
  );
}

/** "Explorar": lo que ofrecen los repositorios, para instalar o actualizar. */
export function CatalogView({ catalog, loading, error, onRefresh, onChanged }: {
  catalog: Catalog | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  /** Algo se instaló, actualizó o cambió un repositorio: volver a pedir todo. */
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState<CatalogEntry | null>(null);
  const [updating, setUpdating] = useState<string | null>(null);
  const shown = useMemo(() => filterCatalog(catalog?.extensions ?? [], query), [catalog, query]);
  const official = new Set(catalog?.registries.filter((r) => r.builtin).map((r) => r.location) ?? []);

  const update = (entry: CatalogEntry) => {
    setUpdating(entry.id);
    extUpdate(entry.id).then(
      (r) => {
        setUpdating(null);
        const done = r.updated.find((u) => u.id === entry.id);
        void AlertaToast(entry.name, t("extensions.catalog.updatedDone", { version: done?.to ?? entry.version }), "success", 6000);
        onChanged();
      },
      (e) => {
        setUpdating(null);
        void AlertaToast(entry.name, String(e), "error", 10000);
      },
    );
  };

  return (
    <div>
      <div className="flex items-center gap-2 mb-4">
        <label className="flex items-center gap-2 flex-1 h-9 px-3 rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-white/4 focus-within:border-accent-500">
          <SearchIcon className="w-4 h-4 shrink-0 text-gray-400 dark:text-white/35" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("extensions.catalog.search")}
            className="flex-1 min-w-0 bg-transparent outline-none text-[13px] text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-white/25"
          />
        </label>
        <Button variant="outline" onClick={onRefresh} disabled={loading} aria-label={t("extensions.catalog.refresh")}>
          {loading ? <AnimateSpin className="w-3.5 h-3.5" /> : <RefreshIcon className="w-3.5 h-3.5" />}
          {t("extensions.catalog.refresh")}
        </Button>
      </div>

      {error && <p className="mb-4 text-sm text-red-600 dark:text-red-400 break-words">{error}</p>}

      {!catalog && loading && (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-gray-500 dark:text-white/40">
          <AnimateSpin className="w-4 h-4" />
          {t("extensions.catalog.loading")}
        </div>
      )}

      {catalog && shown.length === 0 && (
        <EmptyState
          icon={<PuzzleIcon className="w-8 h-8" />}
          title={t(query ? "extensions.catalog.noMatch.title" : "extensions.catalog.empty.title")}
          description={t(query ? "extensions.catalog.noMatch.desc" : "extensions.catalog.empty.desc")}
        />
      )}

      {shown.length > 0 && (
        <div className="flex flex-col gap-3">
          {shown.map((entry) => (
            <CatalogCard
              key={`${entry.registry}|${entry.id}`}
              entry={entry}
              official={official.has(entry.registry)}
              busy={updating === entry.id}
              onInstall={() => setConfirming(entry)}
              onUpdate={() => update(entry)}
            />
          ))}
        </div>
      )}

      {catalog && <RegistriesSection registries={catalog.registries} onChanged={onChanged} />}

      {confirming && (
        <InstallDialog
          entry={confirming}
          official={official.has(confirming.registry)}
          onClose={() => setConfirming(null)}
          onInstalled={onChanged}
        />
      )}
    </div>
  );
}
