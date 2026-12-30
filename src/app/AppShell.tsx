import { useEffect, useMemo } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTabsStore } from "@/features/tabs/store";
import type { Tab } from "@/features/tabs/types";
import { initTabsPersistence } from "@/features/tabs/persistence";
import { SideHead } from "@/app/SideHead";
import "@/app/activities/core";
import { ActivityLayer, ActivityRail } from "@/app/activities/ActivityZone";
import type { ActivityContext } from "@/app/activities/registry";
import { PANEL_WIDTH, SidePanel } from "@/app/activities/SidePanel";
import { useOpenPanel } from "@/app/activities/sides";
import { CollapsedHead } from "@/app/SideHead";
import { StatusBar } from "@/app/StatusBar";
import { TabBar } from "@/features/tabs/TabBar";
import { SettingsModal } from "@/features/settings/SettingsModal";
import { AccountsModal } from "@/features/accounts/AccountsModal";
import { RouteModal } from "@/app/RouteModal";
import { EditorArea } from "@/features/tabs/EditorArea";
import { initLayoutSync } from "@/features/tabs/layout/layoutStore";
import { initViewTabsPersistence } from "@/features/tabs/viewStore";
import { initCanvasPersistence } from "@/features/canvas/store";
import { initPanelFit, useUiStore } from "@/app/uiStore";
import { buildWorkspaceTree } from "@/features/workspaces/workspaceTree";
import { useRepoInfo } from "@/features/workspaces/useRepoInfo";
import { useSnapshotsStore } from "@/features/workspaces/snapshotsStore";
import { ResizeHandles } from "@/app/ResizeHandles";
import { useWindowMode } from "@/app/useWindowMode";
import { useMacApp } from "@/app/mac/useMacApp";
import { useGlobalShortcuts } from "@/app/useGlobalShortcuts";
import { VIEW_OVERLAY_ID } from "@/shared/ui/ViewModal";
import { AppExitListener } from "@/app/AppExitListener";
import { PhoneBridge } from "@/features/remote/phone/PhoneBridge";
import { SyncRunner } from "@/features/sync/SyncRunner";
import { UpdateNotifier } from "@/features/updates/UpdateNotifier";
import { ApprovalToast } from "@/features/runs/ApprovalToast";
import { ExtensionsHost } from "@/features/extensions/ExtensionsHost";
import { BackgroundAgents } from "@/features/background/BackgroundAgents";
import { SlidesOverlay } from "@/features/slides/SlidesOverlay";
import type { ShellOutletContext } from "@/app/shellContext";
import { AskDialog } from "@/features/ask/AskDialog";
import { useAgentsStore } from "@/features/agents/store";
import { initCliBridge } from "@/features/orchestrator/cliBridge";
import { initAndroidEvents } from "@/features/android/store";
import { initIosEvents } from "@/features/ios/store";
import { useFleetEvents } from "@/features/runs/useFleetEvents";
import { useProcessEvents } from "@/features/processes/useProcessEvents";
import { initNotifications } from "@/features/notifications/watch";
import { useNotificationOpen } from "@/features/notifications/useNotificationOpen";
import { detectAgents } from "@/features/agents/ipc";
import { loadWindowState, type RestoredTabRow } from "@/features/tabs/ipc";
import { IS_MAC } from "@/shared/platform";
import { useTerminalActivityWatch } from "@/features/terminal/terminalActivity";
import { markDormant } from "@/features/terminal/hibernation";

/** Las rutas que se muestran como modal encima de las terminales en vez de reemplazarlas. */
const MODAL_ROUTES = ["/skills", "/marketplace", "/fleet", "/forge", "/processes"];

function toFrontendTab(row: RestoredTabRow): Tab {
  return {
    id: row.id,
    title: row.title ?? `${row.agentLabel} — ${row.cwd}`,
    titleIsCustom: row.titleIsCustom,
    cwd: row.cwd,
    agentId: row.agentId,
    agentLabel: row.agentLabel,
    command: row.command,
    ptyId: null,
    sessionId: row.sessionId ?? undefined,
    scrollback: row.scrollback ?? undefined,
    historyId: row.historyId ?? undefined,
    accountId: row.accountId ?? undefined,
    prelaunch: row.prelaunch ?? undefined,
    openedAt: row.openedAt,
    mode: row.mode === "html" ? "html" : undefined,
  };
}

export function AppShell() {
  const tabs = useTabsStore((s) => s.tabs);
  const setDetectedAgents = useTabsStore((s) => s.setDetectedAgents);
  const activateTab = useTabsStore((s) => s.activateTab);
  const hydrateFromBackend = useTabsStore((s) => s.hydrateFromBackend);
  const setHydrated = useTabsStore((s) => s.setHydrated);
  const setWorkspaceId = useTabsStore((s) => s.setWorkspaceId);
  const location = useLocation();
  const navigate = useNavigate();
  const isWorkspace = location.pathname === "/workspace";
  // Skills y Marketplace se pintan ENCIMA en vez de reemplazar el centro: la regla del
  // entorno es que nada tape el trabajo. Las rutas no cambian — adentro se sigue
  // navegando igual (el detalle de una skill, los repos del marketplace).
  const asModal = MODAL_ROUTES.some((p) => location.pathname.startsWith(p));
  const { maximized, fullscreen } = useWindowMode();
  useMacApp();
  useNotificationOpen();
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const leftCollapsed = useOpenPanel("left") === null;
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const accountsOpen = useUiStore((s) => s.accountsOpen);
  const setAccountsOpen = useUiStore((s) => s.setAccountsOpen);

  // El árbol del panel izquierdo se DERIVA de las tabs abiertas más lo que git diga de
  // cada `cwd`. No hay tabla nueva: un workspace es una carpeta con agentes adentro.
  const snapshots = useSnapshotsStore((s) => s.snapshots);
  const loadSnapshots = useSnapshotsStore((s) => s.load);
  useEffect(() => { loadSnapshots().catch(console.error); }, [loadSnapshots]);

  // Las carpetas de los cerrados también se resuelven contra git: si no, un workspace
  // cerrado no muestra su rama ni cae en el grupo de su repo.
  const repos = useRepoInfo(useMemo(
    () => [...tabs.map((tab) => tab.cwd), ...snapshots.map((s) => s.cwd)],
    [tabs, snapshots]
  ));
  const groups = useMemo(
    () => buildWorkspaceTree(tabs, repos, activeTabId, snapshots),
    [tabs, repos, activeTabId, snapshots]
  );
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const activeRepo = activeTab ? repos.get(activeTab.cwd) ?? null : null;

  // El encabezado del lateral mide exactamente lo mismo que el riel más el panel, para
  // que la división vertical sea una sola línea de arriba a abajo.
  const RAIL_W = 48;
  const sideWidth = RAIL_W + (leftCollapsed ? 0 : PANEL_WIDTH.left);
  const activityCtx = useMemo<ActivityContext>(
    () => ({ groups, cwd: activeTab?.cwd ?? null, repo: activeRepo }),
    [groups, activeTab?.cwd, activeRepo]
  );

  useGlobalShortcuts();
  // La flota se escucha desde acá y no desde su pantalla: un agente que pide permiso con
  // la consola cerrada tiene que verse igual (ver `useFleetEvents`).
  useFleetEvents();
  // Los subprocesos, igual: la insignia del riel los cuenta con la sección cerrada.
  useProcessEvents();
  // Qué terminales están trabajando, para las tabs y para la lista de Carpetas.
  useTerminalActivityWatch();

  useEffect(() => {
    detectAgents().then(setDetectedAgents);
    // Las TUIs custom viven en SQLite (el backend también las consulta), así que hay que
    // traerlas explícitamente en cada ventana en vez de que se rehidraten solas.
    useAgentsStore.getState().loadCustomAgents().catch(console.error);
  }, []);

  // Puente de la CLI `ccode`: esta ventana queda disponible para atender los comandos
  // que solo el frontend puede resolver (crear/cerrar tabs).
  useEffect(() => initCliBridge(), []);
  useEffect(() => initAndroidEvents(), []);
  useEffect(() => initIosEvents(), []);
  // Los avisos de la campana y el punto de "terminó" de las tabs: escuchan los stores de
  // siempre y comparan cada cambio con el anterior.
  useEffect(() => initNotifications(), []);
  // Con la ventana angosta queda desplegado un solo panel lateral (ver `app/panels`).
  useEffect(() => initPanelFit(), []);

  // Maximizada o a pantalla completa, la ventana va borde a borde — con la ventana
  // transparent:true, esquinas redondeadas ahí se verían como triángulos recortados (sin
  // nada detrás), así que se quitan mientras dure. En macOS la ventana es del sistema: él
  // redondea las esquinas y la redimensiona desde los bordes.
  const edgeToEdge = IS_MAC || maximized || fullscreen;

  // Restaura el estado de tabs de esta ventana (mismas tabs/cwd/agente/orden con que se cerró).
  useEffect(() => {
    initTabsPersistence();
    const myLabel = getCurrentWindow().label;
    initViewTabsPersistence(myLabel);
    initCanvasPersistence(myLabel);
    // Después de las vistas: el árbol guardado se contrasta contra las tabs que existen.
    initLayoutSync(myLabel);
    loadWindowState(myLabel)
      .then((restored) => {
        if (restored) {
          // Ya existe una fila para esta ventana en la DB (con o sin tabs — ej. la
          // ventana en blanco que el backend crea cuando un workspace se queda sin
          // ninguna ventana viva) — su workspace_id es la fuente de verdad, se adopta
          // siempre, no solo cuando trae tabs.
          setWorkspaceId(restored.window.workspaceId);
          if (restored.tabs.length > 0) {
            // Se lanzan recién cuando se muestran: ver `useDormant`.
            markDormant(restored.tabs.map((row) => row.id));
            hydrateFromBackend(restored.tabs.map(toFrontendTab));
            navigate("/workspace");
          }
        }
      })
      // `hydrated` habilita el autosave, y el autosave BORRA las tabs que no vengan en su
      // payload. Marcarlo en un `finally` lo ponía en true aunque la carga hubiera fallado:
      // la ventana quedaba "lista" con cero tabs y el siguiente guardado archivaba y borraba
      // las que sí tenía en la base (y con ellas, por cascada, sus skills). Era intermitente
      // porque dependía de que fallara justo esa llamada.
      //
      // Ahora solo se marca cuando de verdad se cargó. Si falla, esta ventana no autosalva:
      // perder los cambios de posición es reversible, borrarle las tabs al usuario no.
      .then(() => setHydrated(true))
      .catch((e) => {
        console.error("No se pudo cargar el estado de esta ventana; el autosave queda desactivado", e);
      });
  }, []);

  // "Reabrir" desde Sesiones: si esa conversación ya está abierta en ESTA ventana, la
  // enfoca (activa la tab) en vez de dejar que se abra una duplicada en otra parte.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<string>("cc-focus-tab", (event) => {
      try {
        const data = JSON.parse(event.payload);
        const myLabel = getCurrentWindow().label;
        if (data.targetLabel !== myLabel) return;
        activateTab(data.tabId);
        navigate("/workspace");
      } catch { /* ignore */ }
    }).then((fn) => { unlisten = fn; });
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    if (tabs.length === 0 && isWorkspace) {
      navigate("/");
    }
  }, [tabs.length, isWorkspace, navigate]);

  return (
    <div className={`cc-shell cc-clip flex flex-col h-screen min-w-0
      bg-gray-50 dark:bg-surface
      text-gray-900 dark:text-white
      ${edgeToEdge ? "" : "rounded-xl"}`}>

      {!IS_MAC && !fullscreen && <ResizeHandles />}
      <AppExitListener />
      <SyncRunner />
      <PhoneBridge />
      {/* Los eventos de las extensiones y sus vistas laterales. */}
      <ExtensionsHost />
      {/* Los avisos de la esquina, apilados: un permiso pendiente arriba de la versión
          nueva, sin taparse entre ellos. */}
      <div data-over-page-children className="fixed bottom-4 right-4 z-40 flex flex-col items-end gap-2 pointer-events-none
        [&>*]:pointer-events-auto">
        <ApprovalToast />
        <UpdateNotifier />
        <BackgroundAgents />
      </div>
      {/* Presentar a pantalla completa, y la exportación de una presentación a PDF. */}
      <SlidesOverlay />
      {/* Encima de todo y fuera de las rutas: lo pregunta un agente que está esperando, y
          no puede depender de en qué pantalla esté parado el usuario. */}
      <AskDialog />

      {/* Fila 0: encabezado del lateral (controles de ventana + nombre) y, a partir de
          donde ese lateral termina, las tabs de agente. Nada más — lo que antes vivía a
          la derecha de la barra de título se mudó al riel y a la barra de abajo. */}
      <div className="cc-clip flex shrink-0 min-w-0">
        <SideHead width={sideWidth} />
        <TabBar showLights={leftCollapsed} activityCtx={activityCtx} />
      </div>

      <div className="cc-clip flex flex-1 min-h-0 min-w-0">
        {/* A cada lado, un riel con botones y el panel del que esté elegido. Qué hay en cada
            uno lo decide la persona (ver `activities`): de fábrica, los agentes a la
            izquierda y los archivos a la derecha. */}
        <ActivityRail side="left" ctx={activityCtx}>{leftCollapsed && <CollapsedHead />}</ActivityRail>
        <SidePanel side="left" ctx={activityCtx} />

        <div className="cc-content cc-clip relative flex-1 min-w-0">
          {/* Las terminales y las demás tabs, siempre montadas para preservar los PTYs, en
              los grupos de la pantalla dividida. */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              // También visible detrás de un modal de ruta: es el punto de que sea modal.
              visibility: isWorkspace || asModal ? "visible" : "hidden",
              zIndex: 0,
            }}
          >
            <EditorArea />
          </div>

          {/* `overflow-hidden` y no `cc-scroll`: cada página arma su propio alto y
              scrollea por dentro (encabezado fijo arriba, atajos fijos abajo, la lista en
              el medio). Un scroll acá afuera además reservaría su carril a la derecha de
              TODAS las páginas, incluidas las que no lo necesitan. */}
          {!isWorkspace && !asModal && (
            <div className="absolute inset-0 z-10 overflow-hidden">
              <Outlet context={{ groups } satisfies ShellOutletContext} />
            </div>
          )}

          {asModal && (
            <RouteModal onClose={() => navigate(tabs.length > 0 ? "/workspace" : "/")}>
              <Outlet context={{ groups } satisfies ShellOutletContext} />
            </RouteModal>
          )}

          {/* Donde se montan los modales de las vistas (ver `ViewModal`). Va acá dentro y
              no en el body para que queden ENCERRADOS en el área de contenido: un modal
              de una página no tiene por qué tapar las tabs ni los paneles, que son la
              forma de salir de donde estás.

              El `transform` no es decorativo: hace que el `position: fixed` del modal se
              resuelva contra este contenedor en vez de contra la ventana. */}
          <div
            id={VIEW_OVERLAY_ID}
            className="absolute inset-0 z-20 pointer-events-none"
            style={{ transform: "translateZ(0)" }}
          />
        </div>

        <SidePanel side="right" ctx={activityCtx} />
        <ActivityRail side="right" ctx={activityCtx} />
      </div>

      <StatusBar repo={activeRepo} activityCtx={activityCtx} />
      <ActivityLayer />

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
      {accountsOpen && <AccountsModal onClose={() => setAccountsOpen(false)} />}
    </div>
  );
}
