import { useTranslation } from "react-i18next";
import { ArchiveIcon, Button, ChevronRightIcon, FolderIcon } from "neogestify-ui-components";

import { BranchIcon, FolderOpenIcon } from "@/app/icons";
import { agentIcon } from "@/features/agents/agentIcons";
import { shortTitle, summarize, type AgentState, type StateInfo } from "@/features/workspaces/agentState";
import { elapsed } from "@/features/workspaces/useRepoInfo";
import type { WorkspaceAgent, WorkspaceNode } from "@/features/workspaces/workspaceTree";
import { Since } from "@/shared/ui/Since";

/** El color de cada estado. Solo tienen color los que piden o cuentan algo; un agente quieto
 *  o dormido va en gris: con dieciocho en la lista, lo que resalta tiene que ser lo que pasa. */
const INK: Record<AgentState, string> = {
  waiting: "text-amber-600 dark:text-amber-400",
  working: "text-emerald-600 dark:text-emerald-400",
  done: "text-accent-600 dark:text-accent-400",
  starting: "text-gray-500 dark:text-white/45",
  idle: "text-gray-500 dark:text-white/40",
  asleep: "text-gray-400 dark:text-white/30",
};

/** Tres barritas que se mueven: algo está pasando ahí adentro. */
function WorkingBars() {
  return (
    <span aria-hidden className="cc-bars flex items-end gap-px h-2 shrink-0">
      <span /><span /><span />
    </span>
  );
}

/** La marca chica de un estado, para donde no entra la palabra. */
function StateMark({ state }: { state: AgentState }) {
  const { t } = useTranslation();
  if (state !== "waiting" && state !== "working" && state !== "done") return null;
  return (
    <span title={t(`workspaces.state.${state}`)} className={`flex items-center shrink-0 ${INK[state]}`}>
      {state === "working" ? <WorkingBars /> : <span className="w-1.5 h-1.5 rounded-full bg-current" />}
    </span>
  );
}

/**
 * Un agente dentro de su carpeta: quién es y, abajo, en qué anda dicho con palabras.
 *
 * Antes lo decía un círculo de color, y había que saber de memoria qué significaba cada uno.
 */
function AgentRow({ agent, folder, info, onClick, onContextMenu }: {
  agent: WorkspaceAgent;
  folder: string;
  info: StateInfo;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const { t } = useTranslation();
  const Icon = agentIcon(agent.agentId, agent.agentLabel);
  const { state, since } = info;
  const asleep = state === "asleep";
  return (
    <Button variant="custom"
      onClick={onClick}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(e); }}
      aria-current={agent.isActive || undefined}
      // `openedAt` va en segundos (epoch) y `elapsed` espera milisegundos.
      title={`${agent.title}\n${t("workspaces.openedFor", { time: elapsed(agent.openedAt * 1000) })}`}
      className={`cc-t flex items-center gap-2.5 w-full h-10 pl-2 pr-2 rounded-lg text-left
        ${agent.isActive
          ? "bg-accent-500/12 dark:bg-accent-400/13"
          : "hover:bg-gray-200/60 dark:hover:bg-white/5"}`}
    >
      <span className={`flex items-center justify-center shrink-0 w-6 h-6 rounded-md
        ${agent.isActive
          ? "bg-accent-500/15 text-accent-700 dark:text-accent-200"
          : "bg-gray-200/70 dark:bg-white/6 text-gray-600 dark:text-gray-300"}
        ${asleep ? "opacity-50" : ""}`}>
        <Icon className="w-3.5 h-3.5" />
      </span>
      <span className="flex flex-col flex-1 min-w-0">
        <span className={`truncate text-[11.5px] leading-[15px]
          ${agent.isActive
            ? "font-medium text-gray-900 dark:text-white"
            : asleep ? "text-gray-500 dark:text-white/45" : "text-gray-700 dark:text-gray-300"}`}>
          {shortTitle(agent.title, folder)}
        </span>
        <span className={`flex items-center gap-1.5 text-[10px] leading-[14px] tabular-nums ${INK[state]}`}>
          {state === "working" && <WorkingBars />}
          <span className="truncate">
            {t(`workspaces.state.${state}`)}
            {since !== null && <> · <Since at={since} format={(ms) => elapsed(0, ms)} /></>}
          </span>
        </span>
      </span>
    </Button>
  );
}

/** Los iconos de los agentes de una carpeta plegada: quiénes están, y no solo cuántos. */
function AgentIcons({ agents }: { agents: WorkspaceAgent[] }) {
  // Uno por tipo: dos Claude y una terminal son dos iconos y el número.
  const kinds = [...new Map(agents.map((a) => [a.agentId, a])).values()].slice(0, 3);
  return (
    <span className="flex items-center gap-1 shrink-0 text-gray-400 dark:text-white/35">
      {kinds.map((a) => {
        const Icon = agentIcon(a.agentId, a.agentLabel);
        return <Icon key={a.tabId} className="w-3 h-3" />;
      })}
      {agents.length > 1 && <span className="min-w-3 text-right text-[10px] tabular-nums">{agents.length}</span>}
    </span>
  );
}

/**
 * Una carpeta en el panel: su renglón y, desplegada, la rama y sus agentes.
 *
 * El click en el nombre lleva a la carpeta; el de la flecha (aparece sobre el icono) solo la
 * despliega, para mirar qué hacen los agentes de otra sin dejar lo que se está haciendo.
 */
export function WorkspaceItem({ ws, current, expanded, states, onActivate, onToggle, onOpenAgent, onWorkspaceMenu, onAgentMenu }: {
  ws: WorkspaceNode;
  /** Es la carpeta del agente activo. */
  current: boolean;
  expanded: boolean;
  states: Map<string, StateInfo>;
  onActivate: () => void;
  onToggle: () => void;
  onOpenAgent: (id: string) => void;
  onWorkspaceMenu: (e: React.MouseEvent, ws: WorkspaceNode) => void;
  onAgentMenu: (e: React.MouseEvent, agent: WorkspaceAgent) => void;
}) {
  const { t } = useTranslation();
  const stateOf = (id: string): StateInfo => states.get(id) ?? { state: "starting", since: null };
  const summary = summarize(ws.agents.map((a) => stateOf(a.tabId).state));
  const Folder = expanded ? FolderOpenIcon : FolderIcon;

  return (
    <section
      onContextMenu={(e) => { e.preventDefault(); onWorkspaceMenu(e, ws); }}
      className={`px-2 ${expanded ? "pb-2" : ""}`}
    >
      <div className="cc-t group/folder flex items-center h-[30px] rounded-lg
        hover:bg-gray-200/60 dark:hover:bg-white/5">
        {ws.closed ? (
          <span className="flex items-center justify-center w-7 h-full shrink-0 text-gray-400 dark:text-white/25">
            <ArchiveIcon className="w-3.5 h-3.5" />
          </span>
        ) : (
          <Button variant="custom"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-label={t(expanded ? "workspaces.collapse" : "workspaces.expand", { name: ws.title })}
            className={`relative flex items-center justify-center w-7 h-full shrink-0
              ${current ? "text-accent-600 dark:text-accent-400" : "text-gray-400 dark:text-white/35"}`}
          >
            <Folder className="cc-t w-3.5 h-3.5 group-hover/folder:opacity-0" />
            <ChevronRightIcon className={`cc-t absolute w-3 h-3 opacity-0 group-hover/folder:opacity-100 ${expanded ? "rotate-90" : ""}`} />
          </Button>
        )}
        <Button variant="custom"
          onClick={onActivate}
          title={ws.closed ? `${ws.cwd} — ${t("workspaces.saved", { n: ws.savedAgents })}` : ws.cwd}
          className="flex items-center gap-2 flex-1 min-w-0 h-full pr-2 text-left"
        >
          <span className={`flex-1 min-w-0 truncate text-[12px]
            ${ws.closed
              ? "text-gray-400 dark:text-white/35"
              : current
                ? "font-semibold text-gray-900 dark:text-white"
                : "text-gray-700 dark:text-gray-300"}`}>
            {ws.title}
          </span>
          {/* Que sea un worktree es IDENTIDAD, no estado: con dos carpetas del mismo repo en
              la lista, es lo único que dice cuál es cuál sin desplegarlas. */}
          {ws.isWorktree && !expanded && (
            <span className="shrink-0 px-1 rounded text-[9.5px] leading-4
              bg-gray-200/70 dark:bg-white/6 text-gray-500 dark:text-white/40">
              worktree
            </span>
          )}
          {!expanded && summary && <StateMark state={summary} />}
          {ws.closed
            ? <span className="shrink-0 text-[10px] tabular-nums text-gray-400 dark:text-white/30">{ws.savedAgents}</span>
            : !expanded && <AgentIcons agents={ws.agents} />}
        </Button>
      </div>

      {expanded && (
        <>
          {/* La rama solo acá: es estado, cambia sin avisar, y en el renglón plegado competía
              con el nombre de la carpeta, que es como el usuario llama al workspace. */}
          <div className="flex items-center gap-1.5 pl-7 pr-2 pb-1.5 text-[10.5px] text-gray-500 dark:text-white/45">
            {ws.branch ? (
              <>
                <BranchIcon className="w-3 h-3 shrink-0" />
                <span className="truncate font-mono">{ws.branch}</span>
                {ws.isWorktree && <span className="shrink-0 text-gray-400 dark:text-white/30">worktree</span>}
              </>
            ) : t("workspaces.noRepo")}
            {ws.changedCount > 0 && (
              <span className="shrink-0 ml-auto tabular-nums text-amber-600 dark:text-amber-400">
                {t("workspaces.changed", { n: ws.changedCount })}
              </span>
            )}
          </div>
          <div className="flex flex-col gap-0.5 ml-[13px] pl-2 border-l border-gray-200 dark:border-white/8">
            {ws.agents.map((a) => (
              <AgentRow
                key={a.tabId}
                agent={a}
                folder={ws.title}
                info={stateOf(a.tabId)}
                onClick={() => onOpenAgent(a.tabId)}
                onContextMenu={(e) => onAgentMenu(e, a)}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
