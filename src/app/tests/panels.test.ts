import { describe, expect, it } from "vitest";

import { BOTH_PANELS_MIN_WIDTH, closePanel, fitPanels, openPanel, type PanelState } from "../panels";

const NARROW = BOTH_PANELS_MIN_WIDTH - 1;
const WIDE = BOTH_PANELS_MIN_WIDTH;

const state = (patch: Partial<PanelState> = {}): PanelState => ({
  leftCollapsed: false,
  rightCollapsed: false,
  lastOpened: "left",
  autoCollapsed: null,
  ...patch,
});

const apply = (s: PanelState, patch: Partial<PanelState>): PanelState => ({ ...s, ...patch });

describe("openPanel", () => {
  it("en una ventana angosta, abrir uno pliega el otro", () => {
    const s = apply(state({ rightCollapsed: true }), openPanel(state({ rightCollapsed: true }), "right", NARROW));
    expect(s).toMatchObject({ rightCollapsed: false, leftCollapsed: true, autoCollapsed: "left", lastOpened: "right" });
  });

  it("con lugar, los dos quedan abiertos", () => {
    const s = apply(state({ rightCollapsed: true }), openPanel(state({ rightCollapsed: true }), "right", WIDE));
    expect(s).toMatchObject({ rightCollapsed: false, leftCollapsed: false, autoCollapsed: null });
  });
});

describe("fitPanels", () => {
  it("al achicar la ventana se pliega el que se abrió antes", () => {
    expect(fitPanels(state({ lastOpened: "left" }), NARROW)).toEqual({ rightCollapsed: true, autoCollapsed: "right" });
    expect(fitPanels(state({ lastOpened: "right" }), NARROW)).toEqual({ leftCollapsed: true, autoCollapsed: "left" });
  });

  it("con uno solo abierto no hay nada que plegar", () => {
    expect(fitPanels(state({ rightCollapsed: true }), NARROW)).toEqual({});
  });

  it("al agrandarla vuelve el que plegó la app", () => {
    const narrow = apply(state(), fitPanels(state(), NARROW));
    expect(fitPanels(narrow, WIDE)).toEqual({ rightCollapsed: false, autoCollapsed: null });
  });

  it("lo que plegó la persona no vuelve solo", () => {
    const narrow = apply(state(), fitPanels(state(), NARROW));
    // La persona pliega a mano el que la app había plegado: deja de ser automático.
    const closed = apply(narrow, closePanel(narrow, "right"));
    expect(closed.autoCollapsed).toBeNull();
    expect(fitPanels(closed, WIDE)).toEqual({});
  });
});
