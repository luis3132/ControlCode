import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { useViewTabsStore } from "@/features/tabs/viewStore";

import { handleViewMessage, type BridgeDeps } from "./bridge";
import { extUiCall, extUiHost, extViewOpened } from "./ipc";
import { deliverOpen, openKey, registerFrame, useExtensionsStore, viewReady } from "./store";
import { useExtensionTheme } from "./theme";
import type { ExtViewDef } from "./types";

/**
 * Una pantalla de una extensión: su HTML en un iframe aislado, y el puente con la app.
 *
 * El iframe no tiene `allow-same-origin`: no ve la app, ni Tauri, ni las otras vistas. Lo que
 * pide llega por `postMessage`, y se atiende solo si viene de ESTE iframe — de quién es lo sabe
 * la app por dónde lo montó, nunca por lo que diga el mensaje.
 */
export function ExtensionView({ def, cwd, workspaceKey, state, onState }: {
  def: ExtViewDef;
  /** La carpeta del proyecto en la que se abrió. */
  cwd: string;
  /** La misma, como la compara el backend (ver `ext_views`). */
  workspaceKey: string;
  state: unknown;
  onState: (state: unknown) => void;
}) {
  const { i18n } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const theme = useExtensionTheme();
  // Lo último que guardó: si la vista se recarga, vuelve con eso aunque nadie haya redibujado.
  const saved = useRef(state);
  const post = (message: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(message, "*");

  // Lo que cambia entre dibujos va por ref: el que escucha se pone una sola vez, antes de
  // que la vista cargue y mande su `hello`.
  const deps = useRef<BridgeDeps>(null!);
  const navigate = useNavigate();
  const unready = useRef<(() => void) | null>(null);
  deps.current = {
    context: { extensionId: def.extensionId, viewId: def.viewId, workspace: cwd, locale: i18n.language },
    getState: () => saved.current,
    setState: (next) => {
      saved.current = next;
      onState(next);
    },
    theme: () => theme,
    call: (method, params) => extUiCall(def.extensionId, cwd, def.viewId, method, params),
    host: (method, params) => extUiHost(def.extensionId, cwd, method, params),
    openFile: (path, line) => {
      useViewTabsStore.getState().openFile(cwd, path, line ? { line, column: 1 } : undefined);
    },
    openView: (viewId, data) => {
      const target = useExtensionsStore.getState().byCwd[cwd]?.views
        .find((v) => v.extensionId === def.extensionId && v.viewId === viewId);
      if (!target) throw new Error(`ui.openView: ${def.extensionId} no tiene la vista '${viewId}'`);
      if (target.location !== "tab") throw new Error(`ui.openView: '${viewId}' no es una vista de pestaña`);
      useViewTabsStore.getState().openExtension(cwd, def.extensionId, viewId, target.title);
      navigate("/workspace");
      deliverOpen(openKey(def.extensionId, viewId, cwd), data);
    },
    ready: () => {
      // Solo las de pestaña reciben `view.open`: son las que se abren desde otra.
      if (def.location !== "tab") return;
      unready.current?.();
      unready.current = viewReady(openKey(def.extensionId, def.viewId, cwd), (data) =>
        post({ __ccext: 1, kind: "event", event: "view.open", data }));
    },
    post,
  };

  useEffect(() => () => unready.current?.(), []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      handleViewMessage(e.data, deps.current);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Con una vista abierta su backend no se apaga por inactivo.
  useEffect(() => {
    extViewOpened(def.extensionId, cwd, def.global, true).catch(console.error);
    return () => void extViewOpened(def.extensionId, cwd, def.global, false).catch(console.error);
  }, [def.extensionId, cwd, def.global]);

  useEffect(
    () => registerFrame({
      target: { extensionId: def.extensionId, viewId: def.viewId, workspace: workspaceKey, global: def.global },
      deliver: (event, data) => post({ __ccext: 1, kind: "event", event, data }),
    }),
    [def.extensionId, def.viewId, workspaceKey, def.global],
  );

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    post({ __ccext: 1, kind: "theme", theme });
  }, [theme]);

  return (
    <iframe
      ref={frame}
      title={def.title}
      src={def.url}
      sandbox="allow-scripts allow-forms"
      className="block w-full h-full border-0 bg-transparent"
    />
  );
}
