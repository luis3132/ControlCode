import { BoxIcon, ClockIcon, CloudIcon, DocumentIcon, FolderIcon, GearIcon, NetworkIcon, SearchIcon, UserIcon } from "neogestify-ui-components";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { registerActivity, type Activity, type ActivityContext } from "@/app/activities/registry";
import { BranchIcon, ProblemsIcon, ProcessIcon, PullRequestIcon, PuzzleIcon } from "@/app/icons";
import { useUiStore } from "@/app/uiStore";
import { FilesView } from "@/features/explorer/FilesView";
import { ProblemsPanel } from "@/features/lsp/ProblemsPanel";
import { countIn, useLspStore } from "@/features/lsp/store";
import { useRunningHere } from "@/features/processes/ProcessIndicator";
import { useRunsStore } from "@/features/runs/store";
import { ScmPanel } from "@/features/scm/ScmPanel";
import { SearchPanel } from "@/features/search/SearchPanel";
import { useTabsStore } from "@/features/tabs/store";
import { WorkspacesPanel } from "@/features/workspaces/WorkspacesPanel";
import { baseName } from "@/features/workspaces/workspaceTree";

/**
 * Las actividades de la app. El orden es el de fábrica, y la barra de cada una también.
 *
 * A la izquierda, lo de los AGENTES: un IDE abre con el árbol de archivos porque lo primero es
 * el código; acá lo primero es qué está corriendo. Los archivos van del otro lado, al alcance
 * pero en segundo plano. Es solo el punto de partida: cada quien los mueve a donde quiera.
 */

function usePendingApprovals() {
  const { t } = useTranslation();
  // Permisos que un agente de la flota está esperando: se ven desde cualquier pantalla. Los
  // de las tabs en modo HTML no: el globo lleva a la flota, y esos se contestan en su chat.
  const count = useRunsStore((s) => s.approvals.filter((a) => a.taskId !== null).length);
  return { count, variant: "warning" as const, urgent: true, label: t("rail.fleetWaiting", { count }) };
}

function useRunningProcesses() {
  const { t } = useTranslation();
  const count = useRunningHere();
  return { count, label: t("rail.processesRunning", { count }) };
}

/** Los errores de los servidores de lenguaje en la carpeta del agente activo. El botón está
 *  siempre, así que es también quien se pone al día al cambiar de carpeta. */
function useProblems({ cwd }: ActivityContext) {
  const { t } = useTranslation();
  const load = useLspStore((s) => s.load);
  useEffect(() => {
    if (cwd) void load(cwd);
  }, [cwd, load]);
  const errors = useLspStore((s) => countIn(s.diagnostics, cwd, "error"));
  const warnings = useLspStore((s) => countIn(s.diagnostics, cwd, "warning"));
  return { count: errors, label: t("problems.summary", { errors, warnings }) };
}

function Files({ cwd, repo }: ActivityContext) {
  return <FilesView cwd={cwd} repo={repo} title={repo?.branch ?? (cwd ? baseName(cwd) : "")} />;
}

const CORE: Activity[] = [
  {
    id: "core.workspaces", zone: "left", title: "rail.workspaces", Icon: FolderIcon, kind: "panel", Panel: WorkspacesPanel,
    useBadge: () => ({ count: useTabsStore((s) => s.tabs.length) }),
  },
  { id: "core.sessions", zone: "left", title: "sidebar.sessions", Icon: ClockIcon, kind: "page", path: "/sessions" },
  { id: "core.fleet", zone: "left", title: "sidebar.fleet", Icon: NetworkIcon, kind: "page", path: "/fleet", useBadge: usePendingApprovals },
  { id: "core.processes", zone: "left", title: "sidebar.processes", Icon: ProcessIcon, kind: "page", path: "/processes", useBadge: useRunningProcesses },
  { id: "core.forge", zone: "left", title: "sidebar.forge", Icon: PullRequestIcon, kind: "page", path: "/forge" },
  { id: "core.skills", zone: "left", title: "sidebar.skills", Icon: BoxIcon, kind: "page", path: "/skills" },
  { id: "core.marketplace", zone: "left", title: "sidebar.marketplace", Icon: CloudIcon, kind: "page", path: "/marketplace" },
  { id: "core.extensions", zone: "left", title: "sidebar.extensions", Icon: PuzzleIcon, kind: "page", path: "/extensions" },
  // Cuentas es su propia pantalla, no un atajo a una sección de Configuración: es lo que va a
  // ir creciendo a medida que se sumen servicios que pidan iniciar sesión.
  {
    id: "core.accounts", zone: "leftEnd", title: "settings.accounts", Icon: UserIcon, kind: "action",
    run: () => useUiStore.getState().setAccountsOpen(true), useActive: () => useUiStore((s) => s.accountsOpen),
  },
  {
    id: "core.settings", zone: "leftEnd", title: "sidebar.settings", Icon: GearIcon, kind: "action", path: "/settings",
    run: () => useUiStore.getState().setSettingsOpen(true), useActive: () => useUiStore((s) => s.settingsOpen),
  },
  // Lo que se abre desde estos (un archivo, un diff) va como tab, al lado de los agentes.
  { id: "core.files", zone: "right", title: "explorer.tab.files", Icon: DocumentIcon, kind: "panel", Panel: Files },
  { id: "core.search", zone: "right", title: "explorer.tab.search", Icon: SearchIcon, kind: "panel", Panel: SearchPanel },
  {
    id: "core.scm", zone: "right", title: "explorer.tab.changes", Icon: BranchIcon, kind: "panel", Panel: ScmPanel,
    useBadge: ({ repo }) => ({ count: repo?.changedCount ?? 0, variant: "warning" }),
  },
  { id: "core.problems", zone: "right", title: "problems.title", Icon: ProblemsIcon, kind: "panel", Panel: ProblemsPanel, useBadge: useProblems },
];

for (const activity of CORE) registerActivity(activity);
