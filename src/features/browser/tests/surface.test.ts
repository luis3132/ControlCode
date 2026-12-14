import { describe, expect, it } from "vitest";

import { intersect } from "@/shared/nativeSurface";

import { isCovered, placeOf } from "../native/surface";

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const screen = box(0, 0, 1000, 800);

describe("dónde va una página nativa", () => {
  it("se ve entera cuando nada la recorta ni la tapa", () => {
    expect(placeOf(box(100, 50, 400, 300), 400, 1, [screen], [], true)).toEqual({
      rect: box(100, 50, 400, 300), zoom: 1, visible: box(0, 0, 400, 300), holes: [], interactive: true,
    });
  });

  it("lo que la recorta y lo que tiene encima van relativos a ella", () => {
    const place = placeOf(box(800, 50, 400, 300), 400, 1, [screen], [box(900, 0, 50, 100), box(0, 0, 10, 10)], true);
    expect(place.visible).toEqual(box(0, 0, 200, 300));
    expect(place.holes).toEqual([box(100, 0, 50, 50)]);
  });

  /// Un teléfono de 400 px mostrado a la mitad tiene que seguir creyendo que mide 400.
  it("achicada en pantalla, la página mide lo mismo por dentro", () => {
    expect(placeOf(box(0, 0, 200, 400), 400, 1.5, [screen], [], true).zoom).toBe(0.75);
  });

  it("oculta o fuera de la ventana no muestra nada", () => {
    expect(placeOf(box(0, 0, 10, 10), 10, 1, [screen], [], false).visible).toBeNull();
    expect(placeOf(box(2000, 0, 10, 10), 10, 1, [screen], [box(0, 0, 9999, 9999)], true)).toMatchObject({ visible: null, holes: [] });
    expect(intersect(box(0, 0, 10, 10), box(10, 0, 10, 10))).toBeNull();
  });

  it("distingue un diálogo de un menú", () => {
    const at = (cover: ReturnType<typeof box>) => placeOf(box(0, 0, 400, 300), 400, 1, [screen], [cover], true);
    expect(isCovered(at(screen))).toBe(true);
    expect(isCovered(at(box(100, 0, 200, 250)))).toBe(false);
  });
});
