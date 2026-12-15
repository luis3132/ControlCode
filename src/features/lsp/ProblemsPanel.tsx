import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AnimateSpin, Button, ChevronDownIcon, ChevronRightIcon, DocumentIcon, ErrorIcon, InfoIcon, WarningIcon,
} from "neogestify-ui-components";

import type { ActivityContext } from "@/app/activities/registry";
import { useViewTabsStore } from "@/features/tabs/viewStore";

import { isInside, relativePath } from "./convert";
import { useLspStore } from "./store";
import type { LspDiagnostic, LspServerInfo } from "./types";

const ORDER: Record<LspDiagnostic["severity"], number> = { error: 0, warning: 1, info: 2, hint: 3 };

function SeverityIcon({ severity }: { severity: LspDiagnostic["severity"] }) {
  if (severity === "error") return <ErrorIcon className="w-3.5 h-3.5 shrink-0 text-red-500 dark:text-red-400" />;
  if (severity === "warning") return <WarningIcon className="w-3.5 h-3.5 shrink-0 text-amber-500 dark:text-amber-400" />;
  return <InfoIcon className="w-3.5 h-3.5 shrink-0 text-sky-500 dark:text-sky-400" />;
}

const folderName = (path: string) => path.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || path;

/** Un servidor: el nombre del lenguaje, de qué carpeta, y en qué anda. Uno que falló dice
 *  por qué: es lo primero que hay que ver cuando "no subraya nada". */
function ServerRow({ server }: { server: LspServerInfo }) {
  const { t } = useTranslation();
  const busy = server.state === "starting" || server.state === "indexing";
  const failed = server.state === "failed";
  return (
    <div className="flex items-start gap-2 px-3 py-1" title={server.root}>
      <span className="flex items-center justify-center w-3.5 h-4 shrink-0">
        {busy
          ? <AnimateSpin className="w-3 h-3 text-accent-500 dark:text-accent-400" />
          : <span className={`w-1.5 h-1.5 rounded-full ${failed ? "bg-red-500" : server.state === "ready" ? "bg-emerald-500" : "bg-gray-400 dark:bg-white/30"}`} />}
      </span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="truncate text-[11.5px] font-medium text-gray-700 dark:text-gray-300">{server.name}</span>
          <span className="truncate text-[10.5px] text-gray-400 dark:text-white/30">{folderName(server.root)}</span>
          <span className={`ml-auto shrink-0 text-[10px] ${failed ? "text-red-500 dark:text-red-400" : "text-gray-400 dark:text-white/35"}`}>
            {t(`problems.state.${server.state}`)}
          </span>
        </div>
        {server.message && (
          <p className={`text-[10.5px] break-words ${failed ? "text-red-600 dark:text-red-300" : "truncate text-gray-400 dark:text-white/35"}`}>
            {server.message}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Los problemas del workspace: lo que dicen los servidores de lenguaje, archivo por archivo.
 *
 * Es la misma lista que le da la tool `lsp_diagnostics` a los agentes. Un click abre el
 * archivo en esa línea. Algunos servidores (TypeScript) solo revisan los archivos abiertos;
 * otros (Rust, Java) el proyecto entero al guardar.
 */
export function ProblemsPanel({ cwd }: ActivityContext) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openFile = useViewTabsStore((s) => s.openFile);
  const load = useLspStore((s) => s.load);
  const all = useLspStore((s) => s.diagnostics);
  const allServers = useLspStore((s) => s.servers);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (cwd) void load(cwd);
  }, [cwd, load]);

  const servers = useMemo(
    () => (cwd ? Object.values(allServers).filter((s) => isInside(s.root, cwd)).sort((a, b) => a.name.localeCompare(b.name)) : []),
    [allServers, cwd],
  );
  const files = useMemo(() => {
    if (!cwd) return [];
    return Object.entries(all)
      .filter(([path, list]) => list.length > 0 && isInside(path, cwd))
      .map(([path, list]) => ({
        path,
        rel: relativePath(path, cwd),
        list: [...list].sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.range.start.line - b.range.start.line),
      }))
      // Primero los archivos con errores, después por ruta.
      .sort((a, b) => ORDER[a.list[0].severity] - ORDER[b.list[0].severity] || a.rel.localeCompare(b.rel));
  }, [all, cwd]);
  const errors = files.reduce((n, f) => n + f.list.filter((d) => d.severity === "error").length, 0);
  const warnings = files.reduce((n, f) => n + f.list.filter((d) => d.severity === "warning").length, 0);

  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const empty = (text: string, action?: React.ReactNode) => (
    <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
      <p className="text-[11.5px] text-gray-400 dark:text-white/30">{text}</p>
      {action}
    </div>
  );

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 h-9 px-3 shrink-0 border-b border-gray-200 dark:border-white/7">
        <span className="flex-1 truncate text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-white/45">
          {t("problems.title")}
        </span>
        {(errors > 0 || warnings > 0) && (
          <span className="shrink-0 text-[10.5px] tabular-nums text-gray-400 dark:text-white/35">
            {t("problems.summary", { errors, warnings })}
          </span>
        )}
      </div>

      <div className="flex-1 min-h-0 cc-scroll py-1">
        {!cwd ? empty(t("explorer.noTab")) : (
          <>
            {servers.length > 0 && (
              <div className="pb-1 mb-1 border-b border-gray-100 dark:border-white/5">
                {servers.map((s) => <ServerRow key={`${s.extensionId}|${s.language}|${s.root}`} server={s} />)}
              </div>
            )}
            {servers.length === 0 && files.length === 0
              ? empty(
                  t("problems.noServers"),
                  <Button variant="custom" onClick={() => navigate("/extensions")}
                    className="cc-t px-2.5 h-7 rounded-lg text-[11.5px] font-medium border border-gray-200 dark:border-white/10
                      text-gray-700 dark:text-gray-200 hover:bg-gray-200/70 dark:hover:bg-white/8"
                  >
                    {t("problems.openExtensions")}
                  </Button>,
                )
              : files.length === 0
                ? empty(t("problems.none"))
                : files.map((file) => {
                    const open = !collapsed.has(file.path);
                    const slash = file.rel.lastIndexOf("/");
                    const name = file.rel.slice(slash + 1);
                    const dir = slash > 0 ? file.rel.slice(0, slash) : "";
                    return (
                      <div key={file.path}>
                        <Button variant="custom"
                          onClick={() => toggle(file.path)}
                          className="flex items-center gap-1.5 w-full h-[22px] pl-1.5 pr-2 text-left hover:bg-gray-200/50 dark:hover:bg-white/4"
                        >
                          <span className="w-3 shrink-0 text-gray-400 dark:text-white/30">
                            {open ? <ChevronDownIcon className="w-2.5 h-2.5" /> : <ChevronRightIcon className="w-2.5 h-2.5" />}
                          </span>
                          <DocumentIcon className="w-3.5 h-3.5 shrink-0 text-gray-400 dark:text-white/30" />
                          <span className="shrink-0 max-w-[60%] truncate text-[11.5px] font-semibold text-gray-700 dark:text-gray-300">{name}</span>
                          <span className="flex-1 min-w-0 truncate text-[10.5px] text-gray-400 dark:text-white/30" dir="rtl">{dir}</span>
                          <span className="shrink-0 px-1.5 rounded-full text-[9.5px] tabular-nums bg-gray-200 text-gray-600 dark:bg-white/8 dark:text-gray-400">
                            {file.list.length}
                          </span>
                        </Button>
                        {open && file.list.map((d, i) => (
                          <Button variant="custom"
                            key={`${d.range.start.line}:${d.range.start.character}:${i}`}
                            // `reveal` cuenta la línea desde 1 y la columna desde 0.
                            onClick={() => openFile(cwd, file.path, { line: d.range.start.line + 1, column: d.range.start.character })}
                            title={d.message}
                            className="flex items-start gap-1.5 w-full min-h-[22px] py-0.5 pl-6 pr-2 text-left hover:bg-accent-500/8 dark:hover:bg-accent-400/8"
                          >
                            <span className="mt-px"><SeverityIcon severity={d.severity} /></span>
                            <span className="flex-1 min-w-0 text-[11.5px] leading-snug text-gray-700 dark:text-gray-300 line-clamp-3 break-words">
                              {d.message}
                              {d.source && <span className="ml-1.5 text-[10.5px] text-gray-400 dark:text-white/30">{d.source}{d.code ? `(${d.code})` : ""}</span>}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] tabular-nums text-gray-400 dark:text-white/30">
                              {d.range.start.line + 1}:{d.range.start.character + 1}
                            </span>
                          </Button>
                        ))}
                      </div>
                    );
                  })}
          </>
        )}
      </div>
    </div>
  );
}
