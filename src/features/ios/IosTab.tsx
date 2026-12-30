import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "neogestify-ui-components";

import { CameraIcon, IphoneIcon, LockIcon, NavHomeIcon, PowerIcon, RotateIcon, VolumeIcon } from "@/app/icons";
import { fitInside, type Size } from "@/features/android/geometry";
import { agentPaint } from "@/features/browser/agentPaint";
import { ToolButton, ToolbarSeparator } from "@/features/browser/toolbarButtons";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import type { IosView } from "@/features/tabs/viewTabs";

import { cornerRadius, screenSize } from "./geometry";
import { iosBoot, iosButton, iosMirrorStatus, iosOrientation, iosRotate, iosScreenshot, iosSelect, iosShutdown, type IosDevice } from "./ipc";
import { NativeScreen } from "./NativeScreen";
import { useIosStore, type ShownTouch } from "./store";

/** Cada cuánto se vuelve a mirar qué dispositivos hay, mientras la vista se ve. */
const DEVICES_EVERY_MS = 4000;
/** El marco alrededor de la pantalla. */
const BEZEL = 10;

const isReady = (device: IosDevice) => device.state === "booted" || device.state === "ready";

/**
 * La pantalla de un simulador de iOS o de un iPhone conectado, en vivo, que se usa con el mouse
 * como dedo y con el teclado de la Mac. Es la misma que usan los agentes con las tools `ios_*`.
 *
 * La pantalla no es parte de esta página: la dibuja macOS por encima (ver `NativeScreen`). Por
 * eso quién la está usando se dice arriba, y no sobre ella.
 */
export function IosTab({ view, shown }: { view: IosView; shown: boolean }) {
  const { t } = useTranslation();
  const status = useIosStore((s) => s.status);
  const refresh = useIosStore((s) => s.refresh);
  const allTouches = useIosStore((s) => s.touches);

  const devices = status?.devices ?? [];
  const device = devices.find((d) => d.udid === view.udid) ?? (view.udid ? undefined : devices.find(isReady));
  const udid = device?.udid ?? null;
  const ready = device !== undefined && isReady(device);

  const [notice, setNotice] = useState<string | null>(null);
  const [light, setLight] = useState(false);
  /** El simulador que se está prendiendo: prender tarda de segundos a un minuto. */
  const [booting, setBooting] = useState<string | null>(null);
  const touches = useMemo(() => allTouches.filter((x) => x.touch.udid === udid), [allTouches, udid]);

  // Mientras se ve, mirar seguido qué hay: conectar el iPhone tiene que alcanzar.
  useEffect(() => {
    if (!shown) return;
    refresh();
    const timer = setInterval(() => refresh(), DEVICES_EVERY_MS);
    return () => clearInterval(timer);
  }, [shown, refresh]);

  // El nombre de la tab es el del dispositivo, y los agentes usan el que se ve acá.
  useEffect(() => {
    if (!device) return;
    if (view.title !== device.name) useViewTabsStore.getState().updateView(view.id, { title: device.name });
    if (shown) iosSelect(device.udid).catch(() => {});
  }, [device?.udid, device?.name, shown, view.id, view.title]);

  // Lo que ya pasó antes de abrir la vista; lo que siga llega por eventos.
  useEffect(() => {
    if (!udid || !ready) return;
    const store = useIosStore.getState();
    if (device?.simulator) iosOrientation(udid).then((o) => store.setOrientation(udid, o)).catch(() => {});
    else iosMirrorStatus(udid).then((m) => m && store.setMirror(m)).catch(() => {});
  }, [udid, ready, device?.simulator]);

  if (!status) return <Shell>{null}</Shell>;
  if (!status.available) {
    return <Shell><Empty title={t("ios.noXcode.title")} body={t("ios.noXcode.body")} /></Shell>;
  }

  /** Hace algo con el dispositivo y, si falla, dice por qué. */
  const run = (work: Promise<unknown>) => work.catch((e) => setNotice(String(e)));
  const press = (name: string) => udid && run(iosButton(udid, name));

  const boot = (target: IosDevice) => {
    setNotice(null);
    setBooting(target.udid);
    run(iosBoot(target.udid, light).then(() => refresh())).finally(() => setBooting(null));
  };

  const physical = devices.filter((d) => !d.simulator);
  const on = devices.filter((d) => d.simulator && d.state !== "shutdown");
  const off = devices.filter((d) => d.simulator && d.state === "shutdown");
  const group = (label: string, list: IosDevice[]) => list.length > 0 && (
    <optgroup label={label}>
      {list.map((d) => <option key={d.udid} value={d.udid}>{`${d.name} · ${d.os}`}</option>)}
    </optgroup>
  );

  const toolbar = (
    <div className="flex items-center gap-1 h-11 shrink-0 px-2 border-b border-gray-200 dark:border-white/7">
      <select
        value={udid ?? ""}
        onChange={(e) => {
          setNotice(null);
          useViewTabsStore.getState().updateView(view.id, { udid: e.target.value || null });
        }}
        aria-label={t("ios.device")}
        className="h-8 max-w-64 min-w-0 px-2 rounded-lg text-[12px] bg-transparent border border-gray-300 dark:border-white/15
          text-gray-800 dark:text-gray-100 outline-none"
      >
        {!device && <option value="">{t("ios.choose")}</option>}
        {group(t("ios.physical"), physical)}
        {group(t("ios.on"), on)}
        {group(t("ios.off"), off)}
      </select>
      <ToolbarSeparator />
      <ToolButton label={t("ios.home")} disabled={!ready} onClick={() => press("home")}>
        <NavHomeIcon className="w-4 h-4 stroke-2" />
      </ToolButton>
      <ToolButton label={t("ios.lock")} disabled={!ready} onClick={() => press("lock")}>
        <LockIcon className="w-4 h-4 stroke-2" />
      </ToolButton>
      {/* Un simulador no tiene botones de volumen, y un iPhone de verdad se gira con la mano. */}
      {device && !device.simulator && (
        <>
          <ToolButton label={t("ios.volumeDown")} disabled={!ready} onClick={() => press("volume_down")}>
            <VolumeIcon className="w-4 h-4 stroke-2" />
          </ToolButton>
          <ToolButton label={t("ios.volumeUp")} disabled={!ready} onClick={() => press("volume_up")}>
            <VolumeIcon up className="w-4 h-4 stroke-2" />
          </ToolButton>
        </>
      )}
      {device?.simulator && (
        <ToolButton label={t("ios.rotate")} disabled={!ready} onClick={() => udid && run(iosRotate(udid, "right"))}>
          <RotateIcon className="w-4 h-4 stroke-2" />
        </ToolButton>
      )}
      <ToolButton
        label={t("ios.screenshot")}
        disabled={!ready}
        onClick={() => udid && run(iosScreenshot(udid).then((path) => setNotice(t("ios.saved", { path }))))}
      >
        <CameraIcon className="w-4 h-4 stroke-2" />
      </ToolButton>
      <div className="flex-1" />
      {device?.simulator && ready && (
        <ToolButton label={t("ios.shutdown")} onClick={() => udid && run(iosShutdown(udid).then(() => refresh()))}>
          <PowerIcon className="w-4 h-4 stroke-2" />
        </ToolButton>
      )}
    </div>
  );

  let body: React.ReactNode;
  if (!device) {
    body = status.error
      ? <Empty title={t("ios.listFailed")} body={status.error} />
      : <Empty title={t("ios.empty.title")} body={t(devices.length > 0 ? "ios.empty.choose" : "ios.empty.none")} />;
  } else if (booting === device.udid || device.state === "booting") {
    body = <Empty title={t("ios.booting", { device: device.name })} body={t("ios.bootingBody")} />;
  } else if (device.simulator && !ready) {
    body = (
      <Empty title={t("ios.isOff", { device: device.name })} body={t("ios.isOffBody")}>
        <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-white/55">
          <input type="checkbox" checked={light} onChange={(e) => setLight(e.target.checked)} />
          <span title={t("ios.lightHint")}>{t("ios.light")}</span>
        </label>
        <Button
          variant="custom"
          disabled={booting !== null || device.state !== "shutdown"}
          onClick={() => boot(device)}
          className="cc-t h-8 px-4 rounded-lg border border-gray-300 dark:border-white/15 text-[12px] font-semibold
            text-gray-800 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-white/10 disabled:opacity-50"
        >
          {t("ios.boot")}
        </Button>
      </Empty>
    );
  } else if (!ready) {
    body = <Empty title={t(`ios.needs.${device.state}`, { device: device.name })} />;
  } else if (!device.simulator && status.mirror) {
    body = <Empty title={t("ios.noMirror.title")} body={t(`ios.noMirror.${status.mirror}`)} />;
  } else {
    body = <Stage key={device.udid} device={device} shown={shown} touches={touches} />;
  }

  return (
    <Shell>
      {toolbar}
      {notice && (
        <div className="shrink-0 flex items-center gap-2 px-3 py-1.5 text-[12px] bg-amber-500/12 text-amber-800 dark:text-amber-200">
          <span className="flex-1 min-w-0 break-words">{notice}</span>
          <button className="cc-t text-[11px] font-semibold hover:underline" onClick={() => setNotice(null)}>{t("btn.close")}</button>
        </div>
      )}
      {body}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col h-full min-h-0 bg-gray-50 dark:bg-surface">{children}</div>;
}

function Empty({ title, body, children }: { title: string; body?: string | null; children?: React.ReactNode }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-4 px-6 text-center">
      <IphoneIcon className="w-8 h-8 text-gray-400 dark:text-white/25" />
      <div className="flex flex-col gap-1 max-w-sm">
        <p className="text-sm font-semibold text-gray-800 dark:text-gray-100">{title}</p>
        {body && <p className="text-xs leading-relaxed text-gray-500 dark:text-white/45">{body}</p>}
      </div>
      {children}
    </div>
  );
}

/** El teléfono, con la pantalla nativa adentro, y quién lo está usando. */
function Stage({ device, shown, touches }: { device: IosDevice; shown: boolean; touches: ShownTouch[] }) {
  const { t } = useTranslation();
  const orientation = useIosStore((s) => s.orientations[device.udid] ?? "portrait");
  const mirror = useIosStore((s) => s.mirrors[device.udid] ?? null);
  const stage = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      setBox({ width: width - 2 * BEZEL, height: height - 2 * BEZEL });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const size = fitInside(box, screenSize(device, orientation, mirror));
  const radius = cornerRadius(size, device.family);
  const acting = touches.filter((x) => x.ownerId).pop();
  const color = acting?.ownerId ? agentPaint(acting.ownerId).hex : undefined;
  const label = acting?.touch.label;

  // Lo que se lee donde va la pantalla hasta que aparece, o si el iPhone se desconecta.
  const waiting = error ?? mirror?.error ?? t(mirror ? `ios.mirror.${mirror.state}` : "ios.connecting");

  // Con un corte, la última imagen queda puesta y tapa ese texto: se dice también arriba.
  const trouble = mirror && (mirror.state === "reconnecting" || mirror.state === "offline") ? waiting : null;

  return (
    <div className="flex-1 min-h-0 flex flex-col items-center gap-2 p-3">
      {/* Siempre ocupa su lugar: si apareciera y se fuera, el teléfono saltaría con cada toque. */}
      <div className="h-6 shrink-0 max-w-full flex items-center">
        {acting && (
          <span
            className="max-w-full truncate px-2.5 py-1 rounded-full text-[11px] font-semibold text-white shadow"
            style={{ background: color }}
          >
            {t("ios.agentActing", { agent: acting.ownerLabel || t("ios.anAgent") })}
            {label && ` · ${acting.touch.kind === "text" ? `“${label}”` : label}`}
          </span>
        )}
        {!acting && trouble && <span className="truncate text-[11px] text-amber-700 dark:text-amber-200">{trouble}</span>}
      </div>
      <div ref={stage} className="flex-1 min-h-0 w-full flex items-center justify-center overflow-hidden">
        {size.width > 0 && (
          <div
            className="relative bg-neutral-900 ring-1 ring-black/20 dark:ring-white/15"
            style={{
              width: size.width + 2 * BEZEL,
              height: size.height + 2 * BEZEL,
              borderRadius: radius + BEZEL,
              boxShadow: color ? `0 0 0 3px ${color}` : undefined,
            }}
          >
            <div className="absolute overflow-hidden" style={{ inset: BEZEL, borderRadius: radius }}>
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
                <p className="text-xs leading-relaxed text-white/60">{waiting}</p>
                {error && (
                  <button
                    className="cc-t text-[12px] font-semibold text-white hover:underline"
                    onClick={() => { setError(null); setAttempt((n) => n + 1); }}
                  >
                    {t("ios.retry")}
                  </button>
                )}
              </div>
              {!error && (
                <NativeScreen key={attempt} udid={device.udid} radius={radius} shown={shown} touches={touches} onError={setError} />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
