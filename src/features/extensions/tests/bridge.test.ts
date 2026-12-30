import { describe, expect, it, vi } from "vitest";

import { findExisting, viewLabels, type ViewTab } from "@/features/tabs/viewTabs";

import {
  buildTheme, handleViewMessage, isBridgeMessage, resolveInside, shouldDeliver, viewActivityId, viewZone, isOptionalButton, badgeKey, svgDataUrl,
  type BridgeDeps, type FrameTarget,
} from "../bridge";
import { deliverOpen, openKey, viewReady } from "../store";
import type { UiEmit } from "../types";

const flush = () => new Promise((r) => setTimeout(r, 0));

function deps(over: Partial<BridgeDeps> = {}) {
  const posted: Record<string, unknown>[] = [];
  const d: BridgeDeps = {
    context: { extensionId: "acme.db", viewId: "explorer", workspace: "/home/ana/proyecto", locale: "es" },
    getState: () => ({ table: "users" }),
    setState: vi.fn(),
    theme: () => ({ "--cc-bg": "#000" }),
    call: vi.fn(async (method: string) => `resultado de ${method}`),
    host: vi.fn(async () => 42),
    openFile: vi.fn(),
    openView: vi.fn(),
    ready: vi.fn(),
    post: (m) => posted.push(m),
    ...over,
  };
  return { d, posted };
}

describe("isBridgeMessage", () => {
  it("solo los del puente", () => {
    expect(isBridgeMessage({ __ccext: 1, kind: "hello" })).toBe(true);
    expect(isBridgeMessage({ kind: "hello" })).toBe(false);
    expect(isBridgeMessage({ __ccext: 1 })).toBe(false);
    expect(isBridgeMessage("hola")).toBe(false);
    expect(isBridgeMessage(null)).toBe(false);
  });
});

describe("handleViewMessage", () => {
  it("al hello le contesta con el contexto, el estado guardado y el tema", () => {
    const { d, posted } = deps();
    handleViewMessage({ __ccext: 1, kind: "hello" }, d);
    expect(posted).toEqual([{
      __ccext: 1, kind: "init", context: d.context, state: { table: "users" }, theme: { "--cc-bg": "#000" },
    }]);
  });

  it("sin estado guardado manda null, no undefined", () => {
    const { d, posted } = deps({ getState: () => undefined });
    handleViewMessage({ __ccext: 1, kind: "hello" }, d);
    expect(posted[0].state).toBeNull();
  });

  it("guarda el estado que manda la vista", () => {
    const { d } = deps();
    handleViewMessage({ __ccext: 1, kind: "state", state: { a: 1 } }, d);
    expect(d.setState).toHaveBeenCalledWith({ a: 1 });
  });

  it("call va al backend y contesta con el mismo id", async () => {
    const { d, posted } = deps();
    handleViewMessage({ __ccext: 1, kind: "call", id: 7, method: "list_tables", params: { c: "dev" } }, d);
    await flush();
    expect(d.call).toHaveBeenCalledWith("list_tables", { c: "dev" });
    expect(posted).toEqual([{ __ccext: 1, kind: "reply", id: 7, result: "resultado de list_tables" }]);
  });

  it("un error del backend vuelve como error de esa llamada", async () => {
    const { d, posted } = deps({ call: async () => { throw new Error("se cayó"); } });
    handleViewMessage({ __ccext: 1, kind: "call", id: 3, method: "x" }, d);
    await flush();
    expect(posted).toEqual([{ __ccext: 1, kind: "reply", id: 3, error: "se cayó" }]);
  });

  it("un error que no es Error también llega como texto (los de invoke son strings)", async () => {
    const { d, posted } = deps({ host: () => Promise.reject("no está activa") });
    handleViewMessage({ __ccext: 1, kind: "host", id: 1, method: "storage.get", params: { key: "k" } }, d);
    await flush();
    expect(posted[0]).toMatchObject({ id: 1, error: "no está activa" });
  });

  it("host va a la API del host, salvo editor.open, que lo abre la app", async () => {
    const { d, posted } = deps();
    handleViewMessage({ __ccext: 1, kind: "host", id: 1, method: "storage.get", params: { key: "k" } }, d);
    handleViewMessage({ __ccext: 1, kind: "host", id: 2, method: "editor.open", params: { path: "src/db.sql", line: 12 } }, d);
    await flush();
    expect(d.host).toHaveBeenCalledTimes(1);
    expect(d.host).toHaveBeenCalledWith("storage.get", { key: "k" });
    expect(d.openFile).toHaveBeenCalledWith("/home/ana/proyecto/src/db.sql", 12);
    expect(posted).toContainEqual({ __ccext: 1, kind: "reply", id: 2, result: null });
  });

  it("ui.openView abre otra vista y le pasa los datos; sin vista, un error", async () => {
    const { d, posted } = deps();
    handleViewMessage({ __ccext: 1, kind: "host", id: 3, method: "ui.openView", params: { view: "query", data: { table: "users" } } }, d);
    handleViewMessage({ __ccext: 1, kind: "host", id: 4, method: "ui.openView", params: {} }, d);
    await flush();
    expect(d.openView).toHaveBeenCalledWith("query", { table: "users" });
    expect(d.host).not.toHaveBeenCalled();
    expect(posted).toContainEqual({ __ccext: 1, kind: "reply", id: 3, result: null });
    expect(posted).toContainEqual(expect.objectContaining({ id: 4, error: expect.stringContaining("falta la vista") }));
  });

  it("una vista que todavía no cargó recibe lo que le mandaron apenas está lista", () => {
    const key = openKey("acme.db", "query", "/p");
    deliverOpen(key, 1);
    deliverOpen(key, 2);
    const got: unknown[] = [];
    const off = viewReady(key, (data) => got.push(data));
    deliverOpen(key, 3);
    expect(got).toEqual([1, 2, 3]);
    off();
    deliverOpen(key, 4);
    expect(got).toEqual([1, 2, 3]);
  });

  it("editor.open no abre nada fuera del proyecto", async () => {
    const { d, posted } = deps();
    handleViewMessage({ __ccext: 1, kind: "host", id: 9, method: "editor.open", params: { path: "../../.ssh/id_rsa" } }, d);
    await flush();
    expect(d.openFile).not.toHaveBeenCalled();
    expect(posted[0]).toMatchObject({ id: 9, error: expect.stringContaining("adentro del proyecto") });
  });

  it("ignora lo que no es del puente o no conoce", () => {
    const { d, posted } = deps();
    handleViewMessage({ kind: "hello" }, d);
    handleViewMessage({ __ccext: 1, kind: "rarísimo" }, d);
    expect(posted).toEqual([]);
  });
});

describe("resolveInside", () => {
  it("relativas y absolutas adentro del proyecto", () => {
    expect(resolveInside("/p", "a/b.ts")).toBe("/p/a/b.ts");
    expect(resolveInside("/p/", "./a/../b.ts")).toBe("/p/b.ts");
    expect(resolveInside("/p", "/p/x.ts")).toBe("/p/x.ts");
  });

  it("nada que se salga", () => {
    expect(resolveInside("/p", "../q/x")).toBeNull();
    expect(resolveInside("/p", "/etc/passwd")).toBeNull();
    expect(resolveInside("/p", "/pq/x")).toBeNull();
  });

  it("en Windows, sin importar mayúsculas ni separadores", () => {
    expect(resolveInside("C:\\Proyecto", "src/a.ts")).toBe("C:\\Proyecto\\src\\a.ts");
    expect(resolveInside("C:\\Proyecto", "c:/proyecto/b.ts")).toBe("c:\\proyecto\\b.ts");
    expect(resolveInside("C:\\Proyecto", "D:\\otro")).toBeNull();
  });
});

describe("shouldDeliver", () => {
  const frame: FrameTarget = { extensionId: "acme.db", viewId: "explorer", workspace: "/p", global: false };
  const emit = (over: Partial<UiEmit>): UiEmit => ({ extensionId: "acme.db", workspace: "/p", view: null, event: "e", data: null, ...over });

  it("a las vistas de su extensión, en su workspace", () => {
    expect(shouldDeliver(frame, emit({}))).toBe(true);
    expect(shouldDeliver(frame, emit({ extensionId: "acme.otra" }))).toBe(false);
    expect(shouldDeliver(frame, emit({ workspace: "/otro" }))).toBe(false);
  });

  it("si nombra una vista, solo a esa", () => {
    expect(shouldDeliver(frame, emit({ view: "explorer" }))).toBe(true);
    expect(shouldDeliver(frame, emit({ view: "status" }))).toBe(false);
  });

  it("una global recibe lo de su proceso único, de cualquier ventana", () => {
    const global = { ...frame, global: true };
    expect(shouldDeliver(global, emit({ workspace: "" }))).toBe(true);
    expect(shouldDeliver(global, emit({ workspace: "/p" }))).toBe(false);
  });
});

describe("buildTheme", () => {
  const fonts = { sans: "Inter", mono: "JetBrains Mono" };
  it("toma los colores de la app y dice si es claro u oscuro", () => {
    const vars: Record<string, string> = { "--color-surface": " #1c1c1e", "--color-accent-400": "#60a5fa" };
    const theme = buildTheme(true, (n) => vars[n] ?? "", fonts);
    expect(theme["--cc-scheme"]).toBe("dark");
    expect(theme["--cc-bg"]).toBe("#1c1c1e");
    expect(theme["--cc-accent"]).toBe("#60a5fa");
    expect(theme["--cc-font-mono"]).toBe("JetBrains Mono");
  });

  it("si falta una variable, un valor razonable", () => {
    const theme = buildTheme(false, () => "", fonts);
    expect(theme["--cc-scheme"]).toBe("light");
    for (const key of ["--cc-bg", "--cc-bg-soft", "--cc-fg", "--cc-fg-muted", "--cc-accent", "--cc-accent-fg", "--cc-border"]) {
      expect(theme[key]).toMatch(/^(#|rgba)/);
    }
  });
});

describe("vistas laterales", () => {
  it("el id y la barra de fábrica", () => {
    expect(viewActivityId("acme.db", "explorer")).toBe("acme.db.explorer");
    expect(viewZone("right")).toBe("right");
    expect(viewZone(undefined)).toBe("left");
    expect(viewZone("cualquiera")).toBe("left");
    // Una de pestaña con `zone` llega con su botón; sin `zone`, se fija a mano.
    expect(isOptionalButton({ location: "tab", zone: "left" })).toBe(false);
    expect(isOptionalButton({ location: "tab", zone: null })).toBe(true);
    expect(isOptionalButton({ location: "sidebar" })).toBe(false);
    expect(badgeKey("acme.docker", "", "manager")).toBe("acme.docker||manager");
    expect(svgDataUrl('<svg a="#"/>')).toBe("data:image/svg+xml;charset=utf-8,%3Csvg%20a%3D%22%23%22%2F%3E");
  });
});

describe("tabs de extensión", () => {
  const tab: ViewTab = { kind: "extension", id: "t1", cwd: "/p", title: "Base de datos", extensionId: "acme.db", viewId: "explorer" };

  it("abrir la misma pantalla en el mismo proyecto enfoca la que ya está", () => {
    expect(findExisting([tab], { kind: "extension", cwd: "/p", extensionId: "acme.db", viewId: "explorer" })).toBe(tab);
    expect(findExisting([tab], { kind: "extension", cwd: "/p", extensionId: "acme.db", viewId: "otra" })).toBeUndefined();
    expect(findExisting([tab], { kind: "extension", cwd: "/q", extensionId: "acme.db", viewId: "explorer" })).toBeUndefined();
  });

  it("su etiqueta es su título, sin pista de carpeta", () => {
    expect(viewLabels([tab, { ...tab, id: "t2", cwd: "/q" }]).get("t1")).toEqual({ title: "Base de datos", hint: null });
  });
});
