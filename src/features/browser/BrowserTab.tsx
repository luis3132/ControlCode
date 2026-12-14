import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { Alert, ArrowLeftIcon, ArrowRightIcon, Button, CloseIcon } from "neogestify-ui-components";

import { BugIcon, DevicesIcon, DotsIcon, ExternalIcon, PenIcon, PickIcon, RefreshIcon, SendIcon } from "@/app/icons";
import { pagesOf, slotOf } from "@/features/tabs/browserPages";
import { activateItem, globalActiveItem } from "@/features/tabs/layout/layoutStore";
import { viewKey } from "@/features/tabs/layout/layoutTree";
import { useTabsStore } from "@/features/tabs/store";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import { addressToUrl, normalizeUrl, type BrowserView } from "@/features/tabs/viewTabs";
import { pasteIntoTab } from "@/features/terminal/terminalRegistry";

import pickerScript from "./picker.ts?script";
import runtimeScript from "./page/runtime.ts?script";
import { registerBrowserHost } from "./agentBridge";
import { agentIsActing } from "./agentFocusGuard";
import { newMarkId, rememberMarks } from "./markStore";
import { highlightAgent } from "./agentHighlight";
import { AnnotationBar, AnnotationCanvas, renderAnnotated, useAnnotationSession } from "./annotate/Annotator";
import { canvasToPng, freezePage, thumbnail, type FrozenPage } from "./annotate/capture";
import { BrowserStrip, openPageBeside } from "./BrowserStrip";
import { Composer, type PendingCapture } from "./Composer";
import { composePickMessage, toTargetUrl, type AnnotatedCapture } from "./composeMessage";
import { composePointer } from "./markedView";
import { browserToolPrefix, hasBrowserMcp } from "./tabMcp";
import { DebugPanel, MIN_PANEL, type DebugTab } from "./debug/DebugPanel";
import { addResponse, appendBatch, changeRoute, clearNetwork, currentCounts, EMPTY_LOG, startDocument } from "./debugLog";
import { useDebugStore } from "./debugStore";
import { DeviceBar } from "./DeviceBar";
import { FindBar } from "./FindBar";
import { previewResolve, previewSaveCapture, previewSetRecording, type PreviewTarget } from "./ipc";
import {
  capturePage, focusPage, nativePages, navigatePage, onPageEvent, pageDevtools, pageHistory, postToPage, stopPage,
  type PageEvent, type PageShortcut,
} from "./native/ipc";
import { countNativeMock, forgetPage, recordNetwork, scriptFor } from "./native/pageScript";
import { NativePage } from "./native/NativePage";
import { OwnerButton, useAgentsOf } from "./OwnerButton";
import { PageChannel } from "./pageChannel";
import { nextZoom, pageShortcutOf } from "./pageShortcuts";
import { setPageLoading, usePageLoading } from "./pageStatus";
import { isPageMessage, type AppMessage, type PageMessage, type PickedElement, type SimpleAppMessage } from "./protocol";
import { ResponsiveStage } from "./ResponsiveStage";
import { nativeSite, proxySite } from "./site";
import { StartPage } from "./StartPage";
import { ActionButton, ToolbarSeparator, ToolButton } from "./toolbarButtons";
import { presetById, type Viewport } from "./viewport";

/** Lo que se inyecta en cada página: el selector y el runtime (control del agente y
 *  captura de debug). Dos scripts sueltos en un solo archivo, así es un único pedido. */
const INJECTED = `${pickerScript}\n;${runtimeScript}`;

const PANEL_HEIGHT_KEY = "cc-browser-debug-height";

/**
 * Por debajo de este ancho la barra no entra en una fila: la dirección se queda con todo el
 * ancho y las acciones pasan a una fila que se despliega. Pasa enseguida con la pantalla
 * dividida — un navegador al lado de una terminal ya no tiene 700 px.
 */
const COMPACT_BELOW = 760;

function savedPanelHeight(): number {
  try {
    const n = Number(localStorage.getItem(PANEL_HEIGHT_KEY));
    return Number.isFinite(n) && n >= MIN_PANEL ? n : 280;
  } catch {
    return 280;
  }
}

/** La captura como le sirve al agente: id, ruta y página, sin lo que es de la interfaz. */
const bare = (c: PendingCapture): AnnotatedCapture => ({ id: c.id, path: c.path, url: c.url });

/** Algo que la página pide o avisa, en una franja arriba de ella. */
type Notice =
  | { kind: "external"; url: string }
  | { kind: "download"; path: string; ok: boolean }
  | { kind: "crashed" };

/** ¿Las dos direcciones son del mismo sitio? */
function sameSite(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

/**
 * Una página del navegador, con su barra.
 *
 * Donde se puede, la página es **nativa** (ver `src-tauri/src/pages`): una vista del motor del
 * sistema, con su origen, sus cookies y su historia, como en cualquier navegador. Donde todavía
 * no, va en un `<iframe>` a través de un proxy local (ver `src-tauri/src/preview`). Las dos hablan
 * el mismo protocolo, así que de acá para afuera —el panel de debug, los agentes— da lo mismo.
 *
 * Con el selector se marcan partes de la página —un botón, una tarjeta— y se le mandan a un
 * agente con una nota: lo que llega es lo que el agente necesita para encontrarlo en el código
 * (componente, selector, HTML). Y cuando lo que hay que mostrar es cómo se VE, se anota encima:
 * la página se congela en una foto, se dibuja sobre ella, y va en el mismo mensaje.
 */
/** `active`: tiene el foco (recibe el teclado). `shown`: se ve, con foco o sin él (con la
 *  pantalla dividida se ven varias). Lo que pausa el trabajo de fondo es no verse. */
export function BrowserTab({ view, active, shown = active }: { view: BrowserView; active: boolean; shown?: boolean }) {
  const { t } = useTranslation();
  const updateView = useViewTabsStore((s) => s.updateView);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const activateTab = useTabsStore((s) => s.activateTab);
  // Solo agentes: a una terminal `bash` no se le manda lo que marcaste — no lo lee nadie,
  // se pegaría como texto en un prompt de shell.
  const agents = useAgentsOf(view.cwd);
  const native = nativePages();
  const loading = usePageLoading(view.id);

  const [address, setAddress] = useState(view.url);
  const [target, setTarget] = useState<PreviewTarget | null>(null);
  /** Con qué dirección se abrió la página nativa. Después navega sola. */
  const [firstUrl, setFirstUrl] = useState<string | null>(null);
  const hasPage = native ? firstUrl !== null : target !== null;
  const [trail, setTrail] = useState({ back: !native, forward: !native });
  const [progress, setProgress] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** Sube cada vez que se pide buscar; `null`, la barra de buscar está cerrada. */
  const [finding, setFinding] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [picks, setPicks] = useState<PickedElement[]>([]);
  const [captures, setCaptures] = useState<PendingCapture[]>([]);
  const [composerOpen, setComposerOpen] = useState(false);
  const [note, setNote] = useState("");
  const [agentId, setAgentId] = useState<string | null>(view.owner?.id ?? activeTabId);
  const [sent, setSent] = useState<{ tabId: string; title: string } | null>(null);
  const [viewport, setViewportState] = useState<Viewport | null>(view.viewport ?? null);
  const [touch, setTouchState] = useState(view.touch ?? false);
  const [debugOpen, setDebugOpen] = useState(false);
  /** Lo lee un agente o un mensaje de la página, por fuera del render. */
  const debugOpenRef = useRef(false);
  debugOpenRef.current = debugOpen;
  const pickingRef = useRef(picking);
  pickingRef.current = picking;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const [debugTab, setDebugTab] = useState<DebugTab>("console");
  const [debugHeight, setDebugHeight] = useState(savedPanelHeight);
  const [docId, setDocId] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [frozen, setFrozen] = useState<(FrozenPage & { url: string }) | null>(null);
  const [freezing, setFreezing] = useState(false);
  const [savingCapture, setSavingCapture] = useState(false);
  const annotation = useAnnotationSession();
  const errors = useDebugStore((s) => currentCounts(s.logs[view.id] ?? EMPTY_LOG).errors);
  const root = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const iframe = useRef<HTMLIFrameElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  /** Dónde está parada la página, en la URL del proxy: es lo que se recarga. */
  const pageUrl = useRef<string | null>(null);
  /** Lo que el agente lee sin esperar a un render: la última versión de cada cosa. */
  const targetRef = useRef<PreviewTarget | null>(null);
  const shownUrl = useRef(view.url);
  const viewportRef = useRef(viewport);
  const touchRef = useRef(touch);
  /** Cada documento que cargó con el runtime, y si ya llegó a DOMContentLoaded. */
  const doc = useRef<{ id: string | null; count: number; ready: boolean }>({ id: null, count: 0, ready: false });
  const loadWaiters = useRef(new Set<() => void>());
  /** Ver `onNativeEvent`: el fin de una carga que no trajo documento. */
  const loadEnd = useRef(0);
  /** Lo señalado, para que un agente lo lea sin esperar a un render. */
  const marksRef = useRef<{ picks: PickedElement[]; captures: PendingCapture[]; note: string }>({ picks: [], captures: [], note: "" });

  /** Quién espera a que la persona marque algo, cuando lo pidió un agente. */
  const pickWaiter = useRef<((element: PickedElement | null) => void) | null>(null);
  /** Un agente está esperando que señales algo: lo dice la barra. */
  const [agentAsking, setAgentAsking] = useState(false);

  const openRef = useRef(false);
  openRef.current = firstUrl !== null;
  /** Cómo hablarle a la página que hay ahora. */
  const sender = useCallback((): ((message: AppMessage) => void) | null => {
    if (native) return openRef.current ? (message) => { postToPage(view.id, message).catch(() => undefined); } : null;
    const origin = targetRef.current?.proxyOrigin;
    const page = iframe.current?.contentWindow;
    return origin && page ? (message) => page.postMessage(message, origin) : null;
  }, [native, view.id]);
  const channel = useMemo(() => new PageChannel(sender), [sender]);

  const proxyOrigin = target?.proxyOrigin ?? null;
  const site = useMemo(() => {
    if (native) return nativeSite(view.id, () => shownUrl.current, INJECTED, channel);
    return proxyOrigin ? proxySite(proxyOrigin, channel) : null;
  }, [native, view.id, channel, proxyOrigin]);
  const siteRef = useRef(site);
  siteRef.current = site;

  useEffect(() => () => {
    clearTimeout(loadEnd.current);
    channel.dispose();
    setPageLoading(view.id, false);
    forgetPage(view.id);
    useDebugStore.getState().drop(view.id);
  }, [channel, view.id]);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      // Oculta (otra tab encima) mide 0: ahí no hay nada que decidir.
      if (el.clientWidth > 0) setCompact(el.clientWidth < COMPACT_BELOW);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const tellPage = useCallback((type: SimpleAppMessage["type"]) => sender()?.({ source: "controlcode", type }), [sender]);

  // La red se anota solo con el panel de debug abierto, en el proxy y en la página: guardar
  // cabeceras y cuerpos de cada módulo que sirve un servidor de desarrollo es memoria y
  // trabajo que no tiene sentido si nadie lo mira. Al cerrarlo se suelta lo anotado, como
  // en las DevTools de un navegador.
  // Atado al origen del proxy y no al objeto `target`, que cambia con cada navegación desde
  // la barra: si no, cada una apagaría y volvería a prender el registro, y lo soltaría.
  useEffect(() => {
    if (!hasPage) return;
    if (proxyOrigin) previewSetRecording(proxyOrigin, view.id, debugOpen).catch(() => undefined);
    if (native) recordNetwork(view.id, INJECTED, debugOpen).catch(() => undefined);
    tellPage(debugOpen ? "net:on" : "net:off");
    if (!debugOpen) useDebugStore.getState().apply(view.id, clearNetwork);
    // Al cambiar de sitio o cerrar la tab, este deja de mirar el anterior.
    return () => {
      if (debugOpen && proxyOrigin) previewSetRecording(proxyOrigin, view.id, false).catch(() => undefined);
    };
  }, [debugOpen, hasPage, native, proxyOrigin, tellPage, view.id]);

  const setViewport = useCallback((next: Viewport | null) => {
    viewportRef.current = next;
    setViewportState(next);
    updateView(view.id, { viewport: next });
    if (native) tellPage(next ? "screen:on" : "screen:off");
  }, [native, tellPage, updateView, view.id]);

  const setTouch = useCallback(async (next: boolean) => {
    touchRef.current = next;
    setTouchState(next);
    updateView(view.id, { touch: next });
    return channel.run({ op: "touch", on: next }, 8000);
  }, [channel, updateView, view.id]);

  /** Dónde está la página, según ella. Si se está escribiendo otra dirección, no se la pisa. */
  const arrivedAt = useCallback((url: string) => {
    shownUrl.current = url;
    if (document.activeElement !== addressRef.current) setAddress(url);
  }, []);

  /** `null` si cargó; el motivo si no. */
  const go = useCallback(async (input: string): Promise<string | null> => {
    const url = normalizeUrl(input);
    if (!url || !URL.canParse(url)) {
      setError(t("browser.invalidUrl"));
      return t("browser.invalidUrl");
    }
    try {
      if (native) {
        // La primera la abre `NativePage`, con el hueco ya en su lugar.
        if (openRef.current) await navigatePage(view.id, url);
        else setFirstUrl(url);
      } else {
        setPageLoading(view.id, true);
        const resolved = await previewResolve(url, INJECTED);
        // La misma dirección otra vez es "recargá": el `src` no cambia y el iframe no se
        // enteraría.
        if (iframe.current && iframe.current.src === resolved.proxiedUrl) iframe.current.src = resolved.proxiedUrl;
        targetRef.current = resolved;
        setTarget(resolved);
        pageUrl.current = resolved.proxiedUrl;
      }
      shownUrl.current = url;
      setAddress(url);
      setError(null);
      setPicking(false);
      updateView(view.id, { url, title: new URL(url).host });
      return null;
    } catch (e) {
      setPageLoading(view.id, false);
      setError(String(e));
      return String(e);
    }
  }, [native, t, updateView, view.id]);

  const move = useCallback((action: "back" | "forward" | "reload" | "stop") => {
    if (native) {
      const done = action === "stop" ? stopPage(view.id) : pageHistory(view.id, action === "back" ? -1 : action === "forward" ? 1 : 0);
      done.catch((e) => setError(String(e)));
    } else if (action !== "reload" && action !== "stop") {
      tellPage(action === "back" ? "history:back" : "history:forward");
    } else if (action === "reload" && iframe.current && pageUrl.current) {
      iframe.current.src = pageUrl.current;
    }
  }, [native, tellPage, view.id]);

  // Lo que maneja un agente. Todo por refs: el pedido llega por fuera de React, y tiene
  // que ver la página como está AHORA, no como estaba en el último render.
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => registerBrowserHost({
    viewId: view.id,
    cwd: view.cwd,
    channel,
    navigate: async (url) => {
      const failure = await goRef.current(url);
      if (failure) throw new Error(failure);
    },
    history: move,
    setViewport,
    viewport: () => viewportRef.current,
    setTouch,
    touch: () => touchRef.current,
    proxyOrigin: () => targetRef.current?.proxyOrigin ?? null,
    targetOrigin: () => targetRef.current?.targetOrigin ?? null,
    site: () => siteRef.current,
    currentUrl: () => shownUrl.current,
    loadCount: () => doc.current.count,
    waitForLoad: (after, timeoutMs) => new Promise((resolve) => {
      const check = () => doc.current.count > after && doc.current.ready;
      if (check()) {
        resolve(true);
        return;
      }
      const wake = () => {
        if (!check()) return;
        finish(true);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        loadWaiters.current.delete(wake);
        resolve(ok);
      };
      loadWaiters.current.add(wake);
    }),
    marks: () => {
      const { picks, captures, note } = marksRef.current;
      const hay = picks.length > 0 || captures.length > 0 || note.trim() !== "";
      return hay ? { picks, captures: captures.map(bare), note } : null;
    },
    debugOpen: () => debugOpenRef.current,
    openNetworkDebug: () => {
      setDebugTab("network");
      setDebugOpen(true);
    },
    screenshot: async (tag) => {
      // La de una página nativa es de ella sola: sale aunque la tab no esté a la vista.
      if (native) return previewSaveCapture(new Uint8Array(await capturePage(view.id)), tag);
      const page = iframe.current;
      const frame = column.current;
      if (!page || !frame) throw new Error("La página todavía no está cargada.");
      // La foto es del webview: si la tab no está a la vista, saldría lo que esté encima.
      // Se la trae al frente solo para disparar, y después se deja todo como estaba: la
      // tab que se miraba y el foco (alguien puede estar tipeando en una terminal).
      const back = globalActiveItem();
      const focused = document.activeElement;
      useViewTabsStore.getState().activateView(view.id);
      try {
        const frozen = await freezePage(page, frame);
        return previewSaveCapture(await canvasToPng(frozen.canvas), tag);
      } finally {
        if (back && back !== viewKey(slotOf(view))) activateItem(back);
        if (focused instanceof HTMLElement && focused.isConnected && focused !== document.activeElement) {
          focused.focus({ preventScroll: true });
        }
      }
    },
    requestPick: (timeoutMs) => new Promise((resolve) => {
      // Un solo pedido a la vez: el anterior se da por cancelado en vez de quedar colgado.
      pickWaiter.current?.(null);
      const finish = (element: PickedElement | null) => {
        clearTimeout(timer);
        if (pickWaiter.current !== finish) return;
        pickWaiter.current = null;
        setAgentAsking(false);
        setPicking(false);
        tellPage("pick:off");
        resolve(element);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      pickWaiter.current = finish;
      // Al frente: se le está pidiendo algo a la persona, y en una tab que no está a la
      // vista el pedido se vencería sin que nadie lo hubiera visto nunca.
      useViewTabsStore.getState().activateView(view.id);
      setAgentAsking(true);
      setPicking(true);
      tellPage("pick:on");
    }),
    // Las que cambian se leen por refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [channel, move, native, setTouch, setViewport, tellPage, view.cwd, view.id]);

  // El espejo de lo señalado. En un efecto y no en el render: es para leerlo desde afuera
  // de React, cuando llega el pedido de un agente.
  useEffect(() => {
    marksRef.current = { picks, captures, note };
  }, [picks, captures, note]);

  useEffect(() => {
    if (view.url) void go(view.url);
    // Solo al abrir la tab: después navega el usuario.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const wakeLoadWaiters = () => {
    for (const wake of [...loadWaiters.current]) wake();
  };
  const display = (url: string) => (target ? toTargetUrl(url, target.proxyOrigin, target.targetOrigin) : url);

  /** Lo que cuenta la página, venga por donde venga. */
  const onPageMessage = (msg: PageMessage) => {
    const { apply } = useDebugStore.getState();
    if (msg.type === "nav") {
      const url = display(msg.payload.url);
      pageUrl.current = msg.payload.url;
      arrivedAt(url);
      let host = url;
      try { host = new URL(url).host; } catch { /* se queda con la URL entera */ }
      updateView(view.id, { url, title: msg.payload.title || host });
      // Otra pantalla de una SPA: el panel empieza de nuevo, igual que si hubiera cargado.
      apply(view.id, (log) => changeRoute(log, url, msg.payload.at ?? Date.now()));
      if (!native) setPageLoading(view.id, false);
      doc.current.ready = true;
      wakeLoadWaiters();
    } else if (msg.type === "page:ready") {
      const url = display(msg.payload.url);
      channel.documentChanged(url);
      doc.current = { id: msg.payload.doc, count: doc.current.count + 1, ready: false };
      setDocId(msg.payload.doc);
      apply(view.id, (log) => startDocument(log, msg.payload.doc, url, msg.payload.at ?? Date.now()));
      // Con esto la página aprende a quién mandarle lo que capturó durante la carga.
      tellPage("connect");
      // Cada documento arranca sin anotar la red y con el selector apagado.
      if (debugOpenRef.current) tellPage("net:on");
      if (native && viewportRef.current) tellPage("screen:on");
      if (pickingRef.current) tellPage("pick:on");
      if (!shownRef.current) tellPage("view:hidden");
      // Y el táctil se vuelve a poner: las hojas de estilo de la página nueva están sin
      // tocar, así que sin esto la emulación se apagaría sola al navegar.
      if (touchRef.current) channel.run({ op: "touch", on: true }, 8000).catch(() => undefined);
    } else if (msg.type === "nav:open") {
      // Un enlace a otro sitio: se abre acá mismo, con el proxy de ese sitio.
      if (typeof msg.payload?.url === "string" && /^https?:\/\//i.test(msg.payload.url)) void go(msg.payload.url);
    } else if (msg.type === "page:reply") {
      channel.reply(msg.payload);
    } else if (msg.type === "mock:hit") {
      countNativeMock(view.id, INJECTED, msg.payload.id);
    } else if (msg.type === "debug:batch") {
      const batch = { ...msg.payload, url: display(msg.payload.url) };
      apply(view.id, (log) => appendBatch(log, batch));
    } else if (msg.type === "pick:selected") {
      const el = msg.payload.element;
      if (pickWaiter.current) {
        pickWaiter.current(el);
        return;
      }
      setPicks((prev) => [...prev.filter((p) => !(p.selector === el.selector && p.url === el.url)), el]);
      setPicking(msg.payload.keepPicking);
      setComposerOpen(true);
      setSent(null);
    } else if (msg.type === "pick:cancel") {
      pickWaiter.current?.(null);
      setPicking(false);
    }
  };

  const setZoom = (zoom: number) => updateView(view.id, { zoom: zoom === 1 ? undefined : zoom });
  const zoom = view.zoom ?? 1;

  /** `fromPage`: el teclado lo tenía la página, y hay que sacárselo o pasarlo a la que sigue. */
  const onShortcut = (shortcut: PageShortcut, fromPage: boolean) => {
    const toApp = async () => { if (native && fromPage) await focusPage(view.id, false).catch(() => undefined); };
    switch (shortcut) {
      case "newTab": void toApp().then(() => openPageBeside(view)); break;
      case "closeTab": useViewTabsStore.getState().closeView(view.id); break;
      case "nextTab":
      case "previousTab": {
        const step = shortcut === "nextTab" ? 1 : -1;
        const pages = pagesOf(useViewTabsStore.getState().views, slotOf(view));
        if (pages.length > 1) {
          const at = pages.findIndex((p) => p.id === view.id);
          const next = pages[(at + step + pages.length) % pages.length]!;
          useViewTabsStore.getState().activateView(next.id);
          if (native && fromPage && next.url) focusPage(next.id, true).catch(() => undefined);
        } else {
          // Con una sola pestaña, la que sigue es la de Control Code.
          void toApp().then(() => window.dispatchEvent(new KeyboardEvent("keydown", {
            key: "Tab", code: "Tab", ctrlKey: true, shiftKey: step < 0, bubbles: true, cancelable: true,
          })));
        }
        break;
      }
      case "address":
        void toApp().then(() => {
          addressRef.current?.focus();
          addressRef.current?.select();
        });
        break;
      case "find":
        if (native && hasPage) void toApp().then(() => setFinding((n) => (n ?? 0) + 1));
        break;
      case "devtools":
        if (native && hasPage) pageDevtools(view.id).catch((e) => setError(String(e)));
        else setDebugOpen((v) => !v);
        break;
      case "zoomIn": if (native) setZoom(nextZoom(zoom, 1)); break;
      case "zoomOut": if (native) setZoom(nextZoom(zoom, -1)); break;
      case "zoomReset": if (native) setZoom(1); break;
      default: if (hasPage) move(shortcut);
    }
  };

  /** Cuántos documentos se habían anunciado al empezar a cargar. */
  const countAtStart = useRef(0);
  const onNativeEvent = (event: PageEvent) => {
    switch (event.kind) {
      case "message":
        if (isPageMessage(event.message)) onPageMessage(event.message);
        break;
      case "url":
        arrivedAt(event.url);
        // El ícono es del sitio: si el nuevo no tiene, no se queda el del anterior.
        updateView(view.id, sameSite(event.url, view.url) ? { url: event.url } : { url: event.url, icon: undefined });
        break;
      case "title":
        if (event.title) updateView(view.id, { title: event.title });
        break;
      case "icon": updateView(view.id, { icon: `data:image/png;base64,${event.png}` }); break;
      case "load":
        setPageLoading(view.id, event.loading);
        clearTimeout(loadEnd.current);
        if (event.loading) {
          countAtStart.current = doc.current.count;
          setProgress(0);
          setNotice((n) => (n?.kind === "crashed" ? null : n));
        } else if (doc.current.count > countAtStart.current) {
          doc.current.ready = true;
          wakeLoadWaiters();
        } else {
          // Terminó sin documento nuevo (una descarga, un 204): quien espera tiene que enterarse.
          // Con un respiro, porque un sitio que no contesta termina así y enseguida carga la
          // página de error, que es la que cuenta.
          loadEnd.current = window.setTimeout(() => {
            doc.current.count += 1;
            doc.current.ready = true;
            wakeLoadWaiters();
          }, 200);
        }
        break;
      case "progress": setProgress(event.value); break;
      case "history": setTrail({ back: event.back, forward: event.forward }); break;
      case "newTab":
        useViewTabsStore.getState().openBrowser(view.cwd, event.url || "about:blank", {
          beside: view.id, id: event.adopt ?? undefined, activate: !event.background, owner: view.owner,
        });
        break;
      case "response": useDebugStore.getState().apply(view.id, (log) => addResponse(log, { ...event, at: Date.now() })); break;
      case "external": setNotice({ kind: "external", url: event.url }); break;
      case "download": setNotice({ kind: "download", path: event.path, ok: event.ok }); break;
      case "shortcut": onShortcut(event.shortcut, true); break;
      case "focus":
        // Un click en la página no le llega a la app. Para la app es como uno en su hueco: elige
        // el grupo y cierra el menú que hubiera abierto. Si fue un agente, no es nadie.
        if (agentIsActing()) break;
        for (const type of ["pointerdown", "mousedown"]) {
          column.current?.querySelector("[data-native-page]")?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
        }
        break;
      case "closed": useViewTabsStore.getState().closeView(view.id); break;
      case "crashed":
        setPageLoading(view.id, false);
        setNotice({ kind: "crashed" });
        break;
    }
  };

  // El que escucha es siempre el del último render, sin volver a suscribirse en cada uno.
  const handlers = useRef({ onPageMessage, onNativeEvent });
  useLayoutEffect(() => { handlers.current = { onPageMessage, onNativeEvent }; });
  useEffect(() => {
    if (native) return onPageEvent(view.id, (event) => handlers.current.onNativeEvent(event));
    const onMessage = (e: MessageEvent) => {
      // Solo lo que manda ESTE iframe: con dos navegadores abiertos, cada uno escucha lo suyo.
      if (iframe.current && e.source === iframe.current.contentWindow && isPageMessage(e.data)) handlers.current.onPageMessage(e.data);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [native, view.id]);

  // En blanco, lo primero es escribir a dónde ir. Recién cuando está a la vista: oculta, el
  // campo no puede tomar el foco.
  const blank = !hasPage && !view.url;
  useEffect(() => { if (blank && active) addressRef.current?.focus(); }, [blank, active]);

  // La página necesita saber si alguien la está mirando: con la tab en segundo plano, el
  // puntero del agente no se anima (nadie lo vería) y cada acción sale más rápido.
  // Es "se ve" y no "tiene el foco": en la pantalla dividida, la de al lado se ve aunque
  // el teclado esté en otra. Oculta, además, la página deja de sondear su storage.
  useEffect(() => {
    if (hasPage) tellPage(shown ? "view:shown" : "view:hidden");
  }, [shown, hasPage, tellPage]);

  // Esc también cancela con el foco afuera de la página (en la barra, por ejemplo).
  useEffect(() => {
    if (!picking || !active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      pickWaiter.current?.(null);
      setPicking(false);
      tellPage("pick:off");
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [picking, active, tellPage]);

  // Con el panel abierto, la tab del agente elegido se prende de su color: es cómo se sabe
  // a cuál de tres «Claude Code» le va a llegar esto.
  useEffect(() => {
    if (!composerOpen || !agentId) return;
    highlightAgent(agentId);
    return () => highlightAgent(null);
  }, [composerOpen, agentId]);

  // El dueño de la pestaña es a quien se le quiere hablar de ella.
  const ownerId = view.owner?.id;
  useEffect(() => { if (ownerId) setAgentId(ownerId); }, [ownerId]);

  // Si el agente elegido se cerró, se propone el que esté activo.
  useEffect(() => {
    if (!agents.some((a) => a.id === agentId)) setAgentId(agents[0]?.id ?? null);
  }, [agents, agentId]);

  const togglePicking = () => {
    const next = !picking;
    setPicking(next);
    tellPage(next ? "pick:on" : "pick:off");
  };

  /** Las acciones estaban desplegadas al empezar a anotar: se vuelven a desplegar al terminar. */
  const reopenActions = useRef(false);

  const startAnnotating = async () => {
    const page = native ? column.current?.querySelector<HTMLElement>("[data-native-page]") : iframe.current;
    if (freezing || frozen || !page || !column.current) return;
    if (picking) {
      setPicking(false);
      tellPage("pick:off");
    }
    // La barra de anotación es de una fila. Si la foto se sacara con las acciones abiertas
    // (dos filas), al congelar la página subiría esa diferencia y abajo asomaría la viva.
    // `freezePage` espera a que se dibuje esto antes de medir.
    reopenActions.current = compact && actionsOpen;
    if (reopenActions.current) setActionsOpen(false);
    setFreezing(true);
    setError(null);
    try {
      const photo = await freezePage(page, column.current, native ? view.id : undefined);
      annotation.reset();
      setFrozen({ ...photo, url: shownUrl.current });
    } catch (e) {
      setError(t("browser.annotate.failed", { error: String(e) }));
      stopAnnotating();
    } finally {
      setFreezing(false);
    }
  };

  const stopAnnotating = useCallback(() => {
    setFrozen(null);
    if (reopenActions.current) setActionsOpen(true);
    reopenActions.current = false;
  }, []);

  const cancelAnnotating = stopAnnotating;

  const historyRef = useRef(annotation.history);
  historyRef.current = annotation.history;
  const finishAnnotating = async () => {
    if (!frozen || savingCapture) return;
    setSavingCapture(true);
    try {
      const annotated = renderAnnotated(frozen.canvas, historyRef.current.present);
      // El id va en el nombre del archivo: en la carpeta conviven las capturas del usuario
      // con las que sacan los agentes, y la ruta sola alcanza para saber cuál es cuál.
      const id = newMarkId("s");
      const path = await previewSaveCapture(await canvasToPng(annotated), `usuario-${id}`);
      setCaptures((prev) => [...prev, { id, path, url: frozen.url, thumb: thumbnail(annotated) }]);
      stopAnnotating();
      setComposerOpen(true);
      setSent(null);
    } catch (e) {
      setError(t("browser.annotate.saveFailed", { error: String(e) }));
    } finally {
      setSavingCapture(false);
    }
  };

  const attachments = picks.length + captures.length;

  const send = () => {
    const agent = agents.find((a) => a.id === agentId);
    if (!agent || !hasPage || (attachments === 0 && !note.trim())) return;
    // Único: va en el aviso que recibe el agente y es con lo que lo busca después.
    const batchId = newMarkId("m");
    // Un agente con el MCP de Control Code no necesita el volcado: se le dice qué hay y lo
    // lee con `browser_marked`, que se lo describe como está AHORA —si algo cambió o quedó
    // tapado desde que se marcó, se entera— y le da un ref para tocarlo. Al que no lo
    // tiene se le manda todo servido, que es lo único que le puede llegar.
    const text = hasBrowserMcp(agent.agentId)
      ? composePointer(
        { picks: picks.length, captures: captures.length },
        display(picks[0]?.url ?? pageUrl.current ?? ""),
        note,
        captures.map((c) => c.path),
        batchId,
        browserToolPrefix(agent.agentId)
      )
      : composePickMessage(picks, note, display, captures.map(bare));
    if (!pasteIntoTab(agent.id, text, true)) {
      setError(t("browser.agentNotReady"));
      return;
    }
    setSent({ tabId: agent.id, title: agent.title });
    rememberMarks({
      id: batchId, agentId: agent.id, viewId: view.id, at: Date.now(),
      picks, captures: captures.map(bare), note,
    });
    setPicks([]);
    setCaptures([]);
    setNote("");
  };

  // `pointer-events-none` en la franja y el aviso por encima: si no, el aviso ocupa todo el
  // ancho y se come los clicks de la parte de arriba de la página, que queda muerta hasta
  // que se navegue. Y se puede cerrar, que es lo que uno intenta hacer primero.
  const shownError = error && (
    <div className="absolute inset-x-0 top-0 z-40 p-3 pointer-events-none">
      <Alert variant="danger" className="pointer-events-auto" onClose={() => setError(null)} closeLabel={t("btn.close")}>
        {error}
      </Alert>
    </div>
  );

  const navButtons = (
    <>
      <ToolButton label={t("browser.back")} disabled={!hasPage || !trail.back} onClick={() => move("back")}>
        <ArrowLeftIcon className="w-4 h-4 stroke-2" />
      </ToolButton>
      <ToolButton label={t("browser.forward")} disabled={!hasPage || !trail.forward} onClick={() => move("forward")}>
        <ArrowRightIcon className="w-4 h-4 stroke-2" />
      </ToolButton>
      {native && loading ? (
        <ToolButton label={t("browser.stop")} onClick={() => move("stop")}><CloseIcon className="w-4 h-4" /></ToolButton>
      ) : (
        <ToolButton label={t("browser.reload")} disabled={!hasPage} onClick={() => move("reload")}>
          <RefreshIcon className="w-4 h-4 stroke-2" />
        </ToolButton>
      )}
    </>
  );

  const addressBar = (
    <form className="relative flex-1 min-w-0 mx-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        // Un navegador de verdad busca lo que no es una dirección; por el proxy no tiene sentido.
        const url = native ? addressToUrl(address) : address;
        if (!url) return;
        addressRef.current?.blur();
        void go(url).then((failure) => { if (native && !failure) focusPage(view.id, true).catch(() => undefined); });
      }}>
      <input
        ref={addressRef}
        value={address}
        onChange={(e) => setAddress(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => { if (shownUrl.current) setAddress(shownUrl.current); }}
        placeholder={t(native ? "browser.addressOrSearch" : "browser.address")}
        spellCheck={false}
        className={`w-full h-8 pl-3.5 rounded-full outline-none font-mono text-[12px] ${zoom === 1 ? "pr-3.5" : "pr-14"}
          bg-white dark:bg-white/6 border border-gray-300 dark:border-white/12
          focus:border-accent-500 dark:focus:border-accent-400
          text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-white/35`}
      />
      {native && zoom !== 1 && (
        <Button variant="custom" onClick={() => setZoom(1)} title={t("browser.zoom.reset")}
          className="absolute right-1.5 top-1.5 h-5 px-1.5 rounded-full text-[10.5px] font-semibold tabular-nums
            bg-gray-200 dark:bg-white/12 text-gray-700 dark:text-white/75 hover:bg-gray-300 dark:hover:bg-white/20">
          {Math.round(zoom * 100)}%
        </Button>
      )}
    </form>
  );

  const pageActions = (
    <>
      <ActionButton
        hint={picking ? t("browser.pick.stop") : t("browser.pick.start")}
        disabled={!hasPage}
        active={picking}
        onClick={togglePicking}
      >
        <PickIcon className="w-4 h-4 stroke-2" />
        {t("browser.pick.label")}
      </ActionButton>
      {/* Sin el tooltip de la app: se dibujaría encima de la página y saldría en la foto. */}
      <ActionButton plain hint={t("browser.annotate.start")} disabled={!hasPage || freezing} active={freezing} onClick={startAnnotating}>
        <PenIcon className="w-4 h-4" />
        {freezing ? t("browser.annotate.capturing") : t("browser.annotate.label")}
      </ActionButton>
      <ActionButton
        hint={t("browser.composer")}
        active={composerOpen}
        onClick={() => setComposerOpen((v) => !v)}
      >
        <SendIcon className="w-4 h-4 stroke-2" />
        {t("browser.composer.label")}
        {attachments > 0 && (
          <span className={`min-w-4.5 h-4.5 px-1 rounded-full text-[10px] font-bold leading-[18px] text-center tabular-nums
            ${composerOpen ? "bg-white text-accent-600" : "bg-accent-600 text-white"}`}>
            {attachments}
          </span>
        )}
      </ActionButton>
    </>
  );

  const tabTools = (
    <>
      <ToolButton label={viewport ? t("browser.viewport.exit") : t("browser.viewport.enter")} active={!!viewport}
        onClick={() => {
          const next = viewport ? null : (presetById("phone") ?? null);
          setViewport(next);
          // Un teléfono es táctil. Entrar en modo teléfono con hover sería probar algo que
          // no existe; se apaga con el botón de al lado cuando se quiere comparar.
          setTouch(next !== null).catch(console.error);
        }}>
        <DevicesIcon className="w-4 h-4" />
      </ToolButton>
      <ToolButton label={t("browser.debug.toggle")} active={debugOpen} onClick={() => setDebugOpen((v) => !v)}>
        <BugIcon className="w-4 h-4" />
        {errors > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-600 text-white
            text-[9.5px] font-bold leading-4 text-center tabular-nums">
            {errors > 99 ? "99+" : errors}
          </span>
        )}
      </ToolButton>
      <ToolButton label={t("browser.openExternal")} disabled={!hasPage}
        onClick={() => openUrl(shownUrl.current).catch(console.error)}>
        <ExternalIcon className="w-4 h-4 stroke-2" />
      </ToolButton>
    </>
  );

  // Con las acciones plegadas, lo que pide atención (algo esperando en el mensaje, errores
  // en la consola) se avisa en el botón que las despliega.
  const pendingAttention = !actionsOpen && (attachments > 0 || errors > 0);

  const toolbar = frozen ? (
    <AnnotationBar
      session={annotation}
      compact={compact}
      busy={savingCapture}
      onCancel={cancelAnnotating}
      onDone={finishAnnotating}
    />
  ) : (
    <>
      <div className="flex items-center gap-1 h-11 shrink-0 px-2 border-b border-gray-200 dark:border-white/7">
        {navButtons}
        {/* Siempre en el mismo lugar del árbol: al pasar de un ancho al otro no se puede perder
            lo que se está escribiendo. */}
        {addressBar}
        {compact ? (
          <ToolButton label={actionsOpen ? t("browser.actions.less") : t("browser.actions.more")} active={actionsOpen}
            onClick={() => setActionsOpen((v) => !v)}>
            <DotsIcon className="w-4 h-4" />
            {pendingAttention && (
              <span className={`absolute top-1 right-1 w-2 h-2 rounded-full ${errors > 0 ? "bg-red-600" : "bg-accent-600"}`} />
            )}
          </ToolButton>
        ) : (
          <>
            <OwnerButton view={view} />
            {pageActions}
            <ToolbarSeparator />
            {tabTools}
          </>
        )}
      </div>
      {compact && actionsOpen && (
        <div className="flex flex-wrap items-center gap-1 shrink-0 px-2 py-1.5 border-b border-gray-200 dark:border-white/7">
          <OwnerButton view={view} />
          {pageActions}
          <ToolbarSeparator />
          {tabTools}
        </div>
      )}
    </>
  );

  const noticeBar = notice && (
    <div role="status" className="flex items-center gap-2 h-9 shrink-0 px-3 text-[12px] border-b
      bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/20 text-amber-900 dark:text-amber-100">
      <span className="flex-1 min-w-0 truncate">
        {notice.kind === "external" ? t("browser.external", { url: notice.url })
          : notice.kind === "crashed" ? t("browser.crashed")
            : t(notice.ok ? "browser.download.done" : "browser.download.failed", { name: notice.path.split("/").pop() })}
      </span>
      {(notice.kind !== "download" || notice.ok) && (
        <Button variant="custom" className="shrink-0 h-6 px-2 rounded-md font-semibold hover:bg-amber-500/15"
          onClick={() => {
            if (notice.kind === "external") openUrl(notice.url).catch((e) => setError(String(e)));
            else if (notice.kind === "crashed") move("reload");
            else revealItemInDir(notice.path).catch((e) => setError(String(e)));
            setNotice(null);
          }}>
          {t(notice.kind === "external" ? "browser.external.open" : notice.kind === "crashed" ? "browser.reload" : "browser.download.reveal")}
        </Button>
      )}
      <Button variant="icon" aria-label={t("btn.close")} onClick={() => setNotice(null)}
        className="flex items-center justify-center w-6 h-6 p-0 shrink-0 rounded-md hover:bg-amber-500/15">
        <CloseIcon className="w-3.5 h-3.5" />
      </Button>
    </div>
  );

  return (
    <div ref={root} data-browser-chrome className="flex flex-col h-full min-h-0 bg-gray-50 dark:bg-surface"
      onKeyDown={(e) => {
        const shortcut = pageShortcutOf(e.nativeEvent);
        if (!shortcut || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        onShortcut(shortcut, false);
      }}>
      <BrowserStrip view={view} />
      <div className="relative shrink-0">
        {toolbar}
        {native && loading && (
          <span className="absolute left-0 bottom-0 h-0.5 bg-accent-500 transition-[width] duration-200"
            style={{ width: `${Math.max(8, progress * 100)}%` }} />
        )}
      </div>
      {finding !== null && <FindBar viewId={view.id} nonce={finding} onClose={() => setFinding(null)} />}
      {noticeBar}

      {viewport && (
        // Congelada, la página no cambia de tamaño: la barra queda a la vista pero quieta.
        <div inert={frozen ? true : undefined} className={`shrink-0 ${frozen ? "opacity-50" : ""}`}>
          <DeviceBar
            viewport={viewport}
            touch={touch}
            onChange={setViewport}
            onTouch={(on) => { setTouch(on).catch(console.error); }}
            onClose={() => { setViewport(null); setTouch(false).catch(console.error); }}
          />
        </div>
      )}

      {picking && (
        <div className={`shrink-0 px-3 py-1 text-[11px] text-center text-white
          ${agentAsking ? "bg-violet-600 dark:bg-violet-700" : "bg-accent-500 dark:bg-accent-600"}`}>
          {agentAsking ? t("browser.pick.agentAsking") : t("browser.pick.hint")}
        </div>
      )}

      <div className={`flex flex-1 min-h-0 ${compact ? "flex-col" : ""}`}>
        <div ref={column} data-browser-column className="relative flex flex-col flex-1 min-w-0 min-h-0">
          {shownError}
          {hasPage ? (
            <ResponsiveStage viewport={viewport} onResize={setViewport}>
            {native ? (
              <NativePage viewId={view.id} url={firstUrl!} zoom={zoom} shown={shown}
                script={scriptFor(view.id, INJECTED)} onError={setError} />
            ) : target && <iframe
              ref={iframe}
              src={target.proxiedUrl}
              title={view.title || view.url}
              onLoad={() => {
                setPageLoading(view.id, false);
                tellPage("hello");
              }}
              // Sin `allow-top-navigation`: una página que intente redirigir la ventana
              // entera (los clásicos anti-iframe) no puede sacar a la app de sí misma.
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock"
              allow="clipboard-read; clipboard-write; fullscreen"
              className="block w-full h-full border-0"
            />}
            </ResponsiveStage>
          ) : (
            <StartPage onOpen={(url) => void go(url)} />
          )}
          {/* Oculta, el depurador se desmonta: sus pestañas de red y rendimiento sondean cada
              uno o dos segundos. La red vive en el proxy y se relee al volver. */}
          {debugOpen && hasPage && shown && (
            <DebugPanel
              viewId={view.id}
              channel={channel}
              site={site}
              proxyOrigin={proxyOrigin}
              targetOrigin={target?.targetOrigin ?? null}
              onInspect={native ? () => onShortcut("devtools", false) : undefined}
              docId={docId}
              tab={debugTab}
              onTab={setDebugTab}
              height={debugHeight}
              onHeight={(h) => {
                setDebugHeight(h);
                try { localStorage.setItem(PANEL_HEIGHT_KEY, String(h)); } catch { /* recordarlo es cortesía */ }
              }}
              onClose={() => setDebugOpen(false)}
            />
          )}
          {frozen && (
            <AnnotationCanvas frozen={frozen} session={annotation} active={active} onCancel={cancelAnnotating} />
          )}
        </div>

        {composerOpen && (
          <Composer
            picks={picks} captures={captures} note={note} agents={agents} agentId={agentId} sent={sent} compact={compact}
            onNote={setNote} onAgent={setAgentId}
            onRemovePick={(index) => setPicks((prev) => prev.filter((_, j) => j !== index))}
            onRemoveCapture={(id) => setCaptures((prev) => prev.filter((c) => c.id !== id))}
            onSend={send} onGoToAgent={activateTab} onClose={() => setComposerOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
