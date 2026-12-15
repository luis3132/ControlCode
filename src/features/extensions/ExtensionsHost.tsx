import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import { registerActivity, type ActivityBadge, type ActivityContext } from "@/app/activities/registry";
import { PuzzleIcon } from "@/app/icons";
import { useTabsStore } from "@/features/tabs/store";
import { useViewTabsStore } from "@/features/tabs/viewStore";

import { badgeKey, isOptionalButton, svgDataUrl, viewActivityId, viewZone } from "./bridge";
import { ExtensionView } from "./ExtensionView";
import { startExtensionEvents, useExtensionsStore } from "./store";
import type { ExtViewDef } from "./types";

const STATE_KEY = "cc-ext-state";

function loadState(id: string): unknown {
  try {
    const raw = localStorage.getItem(`${STATE_KEY}:${id}`);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function saveState(id: string, state: unknown) {
  try {
    localStorage.setItem(`${STATE_KEY}:${id}`, JSON.stringify(state ?? null));
  } catch {
    /* no poder recordarlo no impide usarla */
  }
}

/** El panel lateral de una vista: en la carpeta del agente activo. */
function SidebarView({ def, ctx }: { def: ExtViewDef; ctx: ActivityContext }) {
  const { t } = useTranslation();
  const cwd = ctx.cwd;
  const entry = useExtensionsStore((s) => (cwd ? s.byCwd[cwd] : undefined));
  const id = viewActivityId(def.extensionId, def.viewId);
  const here = entry?.views.find((v) => v.extensionId === def.extensionId && v.viewId === def.viewId);
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center h-9 px-3 shrink-0 border-b border-gray-200 dark:border-white/7">
        <span className="truncate text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-white/45">
          {def.title}
        </span>
      </div>
      <div className="flex-1 min-h-0">
        {cwd && entry && here
          ? <ExtensionView key={`${id}:${cwd}`} def={here} cwd={cwd} workspaceKey={entry.workspace} state={loadState(id)} onState={(s) => saveState(id, s)} />
          : <p className="p-3 text-xs text-gray-500 dark:text-white/40">{t("extensions.view.noWorkspace")}</p>}
      </div>
    </div>
  );
}

const svgs = new Map<string, Promise<string | null>>();

/** El SVG del icono, una vez por dirección. `null`: no se pudo leer. */
function loadSvg(url: string): Promise<string | null> {
  let svg = svgs.get(url);
  if (!svg) {
    svg = fetch(url).then((r) => (r.ok ? r.text() : null)).then((t) => (t ? svgDataUrl(t) : null), () => null);
    svgs.set(url, svg);
  }
  return svg;
}

/** El icono de una vista. Teñido, como los de la app: el SVG hace de máscara del color del
 *  texto, así sigue al tema y al estado del botón. Sin teñir (o si no se pudo leer), tal cual. */
export function ExtIcon({ url, tint, className }: { url: string; tint: boolean; className?: string }) {
  const [mask, setMask] = useState<string | null | undefined>(tint ? undefined : null);
  useEffect(() => {
    if (!tint) return;
    let alive = true;
    void loadSvg(url).then((m) => alive && setMask(m));
    return () => {
      alive = false;
    };
  }, [url, tint]);
  if (mask === undefined) return <span className={className} />;
  if (mask === null) return <img src={url} alt="" className={`${className ?? ""} object-contain`} />;
  const image = `url("${mask}")`;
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

function iconFor(def: ExtViewDef) {
  if (!def.iconUrl) return PuzzleIcon;
  const url = def.iconUrl;
  const tint = def.tint !== false;
  return function ExtensionIcon({ className }: { className?: string }) {
    return <ExtIcon url={url} tint={tint} className={className} />;
  };
}

/** El globo de su botón, en la carpeta de ahora. */
function badgeHook(def: ExtViewDef) {
  return function useViewBadge(ctx: ActivityContext): ActivityBadge | null {
    const badge = useExtensionsStore((s) => {
      const workspace = def.global ? "" : ctx.cwd ? s.byCwd[ctx.cwd]?.workspace : undefined;
      return workspace === undefined ? undefined : s.badges[badgeKey(def.extensionId, workspace, def.viewId)];
    });
    return badge ? { count: badge.count, variant: badge.variant, label: badge.label ?? undefined } : null;
  };
}

/** La carpeta de la tab activa: donde se abre una vista al tocar su botón. */
const activeCwd = () => {
  const s = useTabsStore.getState();
  return s.tabs.find((tab) => tab.id === s.activeTabId)?.cwd ?? null;
};

/**
 * Lo que las extensiones ponen en la ventana fuera de las tabs: escucha sus eventos y le da a
 * cada vista un botón en las barras, con el icono, el nombre, la barra y el globo que ella
 * misma declara. Las laterales abren su panel; las de pestaña abren (o traen al frente) su
 * tab. La persona los mueve, saca y vuelve a poner como cualquier otro. Se van cuando la
 * extensión deja de estar activa en la carpeta de ahora, y vuelven al mismo lugar.
 */
export function ExtensionsHost() {
  const cwd = useTabsStore((s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.cwd ?? null);
  const entry = useExtensionsStore((s) => (cwd ? s.byCwd[cwd] : undefined));
  const load = useExtensionsStore((s) => s.load);
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => startExtensionEvents(), []);
  useEffect(() => {
    if (cwd) void load(cwd);
  }, [cwd, load]);

  const views = useMemo(() => entry?.views ?? [], [entry]);
  const signature = views
    .map((v) => `${v.extensionId}.${v.viewId}:${v.location}:${v.title}:${v.zone ?? ""}:${v.iconUrl ?? ""}:${v.tint !== false}:${v.global}`)
    .join("|");

  useEffect(() => {
    const removers = views.map((def) => {
      const id = viewActivityId(def.extensionId, def.viewId);
      const base = { id, title: def.title, Icon: iconFor(def), zone: viewZone(def.zone), useBadge: badgeHook(def) };
      if (def.location === "sidebar") {
        return registerActivity({ ...base, kind: "panel", Panel: (ctx: ActivityContext) => <SidebarView def={def} ctx={ctx} /> });
      }
      return registerActivity({
        ...base,
        kind: "action",
        optional: isOptionalButton(def),
        run: () => {
          const here = activeCwd();
          if (!here) return;
          useViewTabsStore.getState().openExtension(here, def.extensionId, def.viewId, def.title);
          navigateRef.current("/workspace");
        },
        useActive: () => {
          const { pathname } = useLocation();
          const open = useViewTabsStore((s) => {
            const v = s.views.find((x) => x.id === s.activeViewId);
            return v?.kind === "extension" && v.extensionId === def.extensionId && v.viewId === def.viewId;
          });
          return open && pathname.startsWith("/workspace");
        },
      });
    });
    return () => removers.forEach((remove) => remove());
    // `signature` resume `views`: volver a registrar con cada lista nueva movería los botones.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return null;
}
