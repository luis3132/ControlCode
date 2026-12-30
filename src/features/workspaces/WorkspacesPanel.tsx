import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Button, AddIcon, BoxIcon, CloseIcon, TrashIcon, Tooltip,
} from "neogestify-ui-components";

import { resumeWorkspace } from "@/features/tabs/layout/layoutStore";
import { useTabsStore } from "@/features/tabs/store";
import { openAddFolderWizard } from "@/features/tabs/tabActions";
import { useAgentStates } from "@/features/workspaces/useAgentStates";
import { WorkspaceItem } from "@/features/workspaces/WorkspaceItem";
import { flattenWorkspaces } from "@/features/workspaces/workspaceTree";
import type { RepoGroup, WorkspaceAgent, WorkspaceNode } from "@/features/workspaces/workspaceTree";
import { ContextMenu } from "@/shared/ui/ContextMenu";
import { SkillPalette, type SkillScopeTarget } from "@/features/skills/SkillPalette";
import { useSnapshotsStore } from "@/features/workspaces/snapshotsStore";
import { useSkillsStore } from "@/features/skills/store";
import { attachSkillsToTab } from "@/features/skills/attachSkills";
import { registerPendingSkillSetup } from "@/features/skills/pendingSkillSetup";
import { flushPendingSave } from "@/features/tabs/persistence";

/**
 * Carpetas: repos → workspaces → agentes.
 *
 * Un workspace es una carpeta de trabajo con agentes adentro (el checkout principal,
 * marcado PRIMARY, o un worktree). Reemplaza al modelo de "un workspace = varias
 * ventanas": acá se cambia de workspace en el lugar, sin abrir nada.
 */
export function WorkspacesPanel({ groups }: { groups: RepoGroup[] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const activateTab = useTabsStore((s) => s.activateTab);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const [menu, setMenu] = useState<
    { x: number; y: number; ws: WorkspaceNode | null; target: SkillScopeTarget } | null
  >(null);
  const [skillTarget, setSkillTarget] = useState<SkillScopeTarget | null>(null);
  const workspaceId = useTabsStore((s) => s.workspaceId);
  const closeTab = useTabsStore((s) => s.closeTab);
  const tabs = useTabsStore((s) => s.tabs);
  const addTab = useTabsStore((s) => s.addTab);
  const skills = useSkillsStore((s) => s.skills);
  const saveSnapshot = useSnapshotsStore((s) => s.save);
  const takeSnapshot = useSnapshotsStore((s) => s.take);
  const forgetSnapshot = useSnapshotsStore((s) => s.forget);

  // El panel dibuja una lista plana: el repo sigue agrupando el orden, pero ya no se
  // muestra como sección. Ver `flattenWorkspaces`.
  const workspaces = useMemo(() => flattenWorkspaces(groups), [groups]);

  const states = useAgentStates();
  const count = (state: string) => [...states.values()].filter((s) => s.state === state).length;
  const waiting = count("waiting");
  const working = count("working");

  // Las que se desplegaron o plegaron a mano. El resto sigue la regla: abierta la carpeta en
  // la que se está trabajando, plegadas las demás.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  const openAgent = (tabId: string) => {
    activateTab(tabId);
    navigate("/workspace");
  };

  // Elegir la carpeta vuelve a lo último que se miró en ella (un agente, un archivo, un
  // navegador), no a su primer agente: cambiar de carpeta y volver deja todo como estaba.
  const openWorkspace = (cwd: string, firstTabId: string) => {
    resumeWorkspace(cwd, firstTabId);
    navigate("/workspace");
  };

  // Click derecho sobre el WORKSPACE: sus skills valen para todos los agentes que se
  // abran en esa carpeta. Sobre un AGENTE: solo para ese.
  const onWorkspaceMenu = (e: React.MouseEvent, ws: WorkspaceNode) =>
    setMenu({
      x: e.clientX,
      y: e.clientY,
      ws,
      target: { scope: "workspace", workspaceId, cwd: ws.cwd, agentId: null, label: ws.title },
    });

  const onAgentMenu = (e: React.MouseEvent, agent: WorkspaceAgent) =>
    setMenu({
      x: e.clientX,
      y: e.clientY,
      ws: null,
      target: {
        scope: "tab",
        workspaceId,
        tabId: agent.tabId,
        agentId: agent.agentId,
        label: agent.title,
      },
    });

  /**
   * Cerrar un workspace entero: se guarda lo que tenía y recién después se cierran sus
   * tabs. En ese orden, porque cerrar una tab se lleva puesto lo que hay que recordar —
   * su sesión y, por cascada en la base, las skills que tenía adjuntas.
   */
  const closeWorkspace = async (ws: WorkspaceNode) => {
    const mine = tabs.filter((tab) => tab.cwd === ws.cwd);
    if (mine.length === 0) return;

    await saveSnapshot(ws.cwd, workspaceId, mine.map((tab) => ({
      title: tab.title,
      titleIsCustom: tab.titleIsCustom ?? null,
      agentId: tab.agentId,
      agentLabel: tab.agentLabel,
      command: tab.command,
      sessionId: tab.sessionId ?? null,
      accountId: tab.accountId ?? null,
      prelaunch: tab.prelaunch ?? [],
      skillIds: skills
        .filter((s) => s.usedBy.some((u) => u.scope === "tab" && u.tabId === tab.id))
        .map((s) => s.id),
    })));

    for (const tab of mine) closeTab(tab.id);
  };

  /** Reabrirlo: se recrean sus agentes con su conversación y sus skills. */
  const reopenWorkspace = async (ws: WorkspaceNode) => {
    const snapshot = await takeSnapshot(ws.cwd);
    if (!snapshot) return;

    let first: string | null = null;
    for (const saved of snapshot.tabs) {
      const tabId = addTab({
        cwd: snapshot.cwd,
        agent: {
          id: saved.agentId,
          label: saved.agentLabel,
          command: saved.command,
          available: true,
        },
        title: saved.title,
        titleIsCustom: saved.titleIsCustom ?? undefined,
        sessionId: saved.sessionId ?? undefined,
        accountId: saved.accountId ?? undefined,
        prelaunch: saved.prelaunch,
      });
      first ??= tabId;

      if (saved.skillIds.length > 0) {
        // Los symlinks tienen que existir ANTES de que arranque el agente: varias TUIs
        // solo leen su carpeta de skills al boot. `flushPendingSave` va adentro de
        // `attachSkillsToTab`, que es lo que hace que la fila de la tab exista en SQLite.
        registerPendingSkillSetup(tabId, attachSkillsToTab(tabId, workspaceId, saved.skillIds));
      }
    }

    if (first) {
      await flushPendingSave();
      activateTab(first);
      navigate("/workspace");
    }
  };

  return (
    <>
      <div className="flex items-center gap-2 h-9 shrink-0 pl-3.5 pr-1.5
        border-b border-gray-200 dark:border-white/7">
        <span className="text-[12px] font-semibold
          text-gray-800 dark:text-gray-200">
          {t("rail.workspaces")}
        </span>
        <div className="flex-1" />
        {/* Una sola cosa, y la más urgente: alguien te espera, alguien trabaja, o cuántos hay. */}
        {states.size > 0 && (
          <span className={`text-[10.5px] tabular-nums ${waiting > 0
            ? "text-amber-600 dark:text-amber-400"
            : working > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-gray-400 dark:text-white/35"}`}>
            {waiting > 0
              ? t("workspaces.summary.waiting", { count: waiting })
              : working > 0
                ? t("workspaces.summary.working", { count: working })
                : t("workspaces.summary.agents", { count: states.size })}
          </span>
        )}
        {/* Sumar una carpeta a este workspace: el asistente la elige y pide el agente. */}
        <Tooltip content={t("folders.add")} placement="bottom">
          <Button variant="icon"
            onClick={openAddFolderWizard}
            aria-label={t("folders.add")}
            className="cc-t flex items-center justify-center w-5.5 h-5.5 rounded-md shrink-0
              text-gray-400 dark:text-white/35
              hover:text-gray-700 dark:hover:text-white
              hover:bg-gray-200 dark:hover:bg-white/10 p-0"
          >
            <AddIcon className="w-3.5 h-3.5" />
          </Button>
        </Tooltip>
      </div>

      <div className="flex flex-col gap-px flex-1 min-h-0 cc-scroll py-1.5">
        {workspaces.length === 0 ? (
          <p className="px-3 py-6 text-center text-[11.5px] leading-relaxed
            text-gray-400 dark:text-white/30">
            {t("workspaces.empty")}
          </p>
        ) : (
          workspaces.map((ws) => {
            const current = ws.agents.some((a) => a.tabId === activeTabId);
            const expanded = !ws.closed && (toggled[ws.key] ?? current);
            return (
              <WorkspaceItem
                key={ws.key}
                ws={ws}
                current={current}
                expanded={expanded}
                states={states}
                onToggle={() => setToggled((prev) => ({ ...prev, [ws.key]: !expanded }))}
                onActivate={() => {
                  // Ir a una carpeta la muestra: se olvida si se la había plegado a mano.
                  setToggled(({ [ws.key]: _, ...rest }) => rest);
                  if (ws.closed) reopenWorkspace(ws).catch(console.error);
                  else openWorkspace(ws.cwd, ws.agents[0].tabId);
                }}
                onOpenAgent={openAgent}
                onWorkspaceMenu={onWorkspaceMenu}
                onAgentMenu={onAgentMenu}
              />
            );
          })
        )}
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              key: "skills",
              label: t(menu.target.scope === "tab" ? "skills.scope.tabAction" : "skills.scope.workspaceAction"),
              icon: <BoxIcon className="w-4 h-4" />,
              onSelect: () => setSkillTarget(menu.target),
            },
            ...(menu.target.scope === "tab" && menu.target.tabId
              ? [{
                  key: "close",
                  label: t("tabs.close"),
                  icon: <CloseIcon className="w-4 h-4" />,
                  danger: true,
                  onSelect: () => closeTab(menu.target.tabId!),
                }]
              : []),
            // Sobre un workspace CERRADO no hay nada que cerrar: lo que se puede es
            // olvidarlo, que es lo único destructivo de verdad acá.
            ...(menu.ws && !menu.ws.closed
              ? [{
                  key: "close-ws",
                  label: t("workspaces.close"),
                  icon: <CloseIcon className="w-4 h-4" />,
                  danger: true,
                  onSelect: () => { closeWorkspace(menu.ws!).catch(console.error); },
                }]
              : []),
            ...(menu.ws?.closed
              ? [{
                  key: "forget-ws",
                  label: t("workspaces.forget"),
                  icon: <TrashIcon className="w-4 h-4" />,
                  danger: true,
                  onSelect: () => { forgetSnapshot(menu.ws!.cwd).catch(console.error); },
                }]
              : []),
          ]}
        />
      )}

      {skillTarget && (
        <SkillPalette target={skillTarget} onClose={() => setSkillTarget(null)} />
      )}
    </>
  );
}
