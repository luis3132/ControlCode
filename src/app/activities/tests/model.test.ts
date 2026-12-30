import { describe, expect, it } from "vitest";

import { arrange, EMPTY, hide, moveTo, parsePlacement, sideOf, slotAt, unplaced, type Placeable } from "../model";

const ALL: Placeable[] = [
  { id: "carpetas", zone: "left" }, { id: "sesiones", zone: "left" }, { id: "ajustes", zone: "leftEnd" },
  { id: "archivos", zone: "right" }, { id: "buscar", zone: "right" },
];

describe("arrange", () => {
  it("sin nada guardado, cada una en su barra", () => {
    expect(arrange(ALL, EMPTY)).toMatchObject({ left: ["carpetas", "sesiones"], leftEnd: ["ajustes"], right: ["archivos", "buscar"], top: [] });
  });

  it("una actividad nueva aparece sola aunque ya se haya acomodado todo", () => {
    const saved = moveTo(ALL, EMPTY, "buscar", "left", 0);
    const withExt = [...ALL, { id: "acme.db", zone: "right" as const }];
    expect(arrange(withExt, saved)).toMatchObject({ left: ["buscar", "carpetas", "sesiones"], right: ["archivos", "acme.db"] });
  });
});

describe("atajos opcionales", () => {
  const withShortcut = [...ALL, { id: "acme.docker.manager", zone: "left" as const, optional: true }];

  it("no aparecen hasta que se fijan, y fijados se quedan", () => {
    expect(arrange(withShortcut, EMPTY).left).toEqual(["carpetas", "sesiones"]);
    expect(unplaced(withShortcut, EMPTY)).toEqual(["acme.docker.manager"]);
    const pinned = moveTo(withShortcut, EMPTY, "acme.docker.manager", "top");
    expect(arrange(withShortcut, pinned).top).toEqual(["acme.docker.manager"]);
    expect(unplaced(withShortcut, pinned)).toEqual([]);
  });

  it("quitarlo lo devuelve a la lista de los que se pueden fijar", () => {
    const pinned = moveTo(withShortcut, EMPTY, "acme.docker.manager", "left");
    const removed = hide(withShortcut, pinned, "acme.docker.manager");
    expect(arrange(withShortcut, removed).left).toEqual(["carpetas", "sesiones"]);
    expect(unplaced(withShortcut, removed)).toEqual(["acme.docker.manager"]);
  });
});

describe("moveTo", () => {
  it("cambia de barra, al lugar pedido", () => {
    expect(arrange(ALL, moveTo(ALL, EMPTY, "buscar", "left", 1)).left).toEqual(["carpetas", "buscar", "sesiones"]);
    expect(arrange(ALL, moveTo(ALL, EMPTY, "sesiones", "bottom")).bottom).toEqual(["sesiones"]);
  });

  it("reordena dentro de la misma barra", () => {
    expect(arrange(ALL, moveTo(ALL, EMPTY, "archivos", "right", 1)).right).toEqual(["buscar", "archivos"]);
  });

  it("recuerda el lugar de las que ahora no están", () => {
    const withExt = [...ALL, { id: "acme.db", zone: "right" as const }];
    const saved = moveTo(withExt, EMPTY, "acme.db", "top");
    // Se desactiva la extensión, se mueve otra cosa, y se la vuelve a activar.
    const later = moveTo(ALL, saved, "buscar", "left");
    expect(arrange(ALL, later).top).toEqual([]);
    expect(arrange(withExt, later).top).toEqual(["acme.db"]);
  });
});

describe("hide", () => {
  it("la saca de todas las barras, y moverla la vuelve a mostrar", () => {
    const saved = hide(ALL, EMPTY, "sesiones");
    expect(Object.values(arrange(ALL, saved)).flat()).not.toContain("sesiones");
    const back = moveTo(ALL, saved, "sesiones", "left");
    expect(back.hidden).toEqual([]);
    expect(arrange(ALL, back).left).toContain("sesiones");
  });
});

describe("sideOf", () => {
  it("el panel se abre del lado de su botón; desde arriba o abajo, en el suyo", () => {
    expect(sideOf("leftEnd", "right")).toBe("left");
    expect(sideOf("top", "right")).toBe("right");
    expect(sideOf(null, "left")).toBe("left");
  });
});

describe("slotAt", () => {
  it("antes o después según la mitad del botón", () => {
    const items = [{ start: 0, size: 10 }, { start: 10, size: 10 }];
    expect([4, 6, 16].map((p) => slotAt(p, items))).toEqual([0, 1, 2]);
  });
});

describe("parsePlacement", () => {
  it("la basura es como no tener nada", () => {
    expect(parsePlacement("{{")).toEqual(EMPTY);
    expect(parsePlacement("null")).toEqual(EMPTY);
    expect(parsePlacement('{"zones":{"left":["a",3],"otra":["b"]},"hidden":7}')).toEqual({ zones: { left: ["a"] }, hidden: [] });
  });
});
