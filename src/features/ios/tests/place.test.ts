import { describe, expect, it } from "vitest";

import { intersect, type Box } from "@/shared/nativeSurface";

import { placeOf, samePlace } from "../place";

const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height });
const windowBox = box(0, 0, 1000, 800);

describe("placeOf", () => {
  it("entera a la vista, la parte visible es toda la pantalla", () => {
    const place = placeOf(box(100, 50, 300, 600), 40, [windowBox], [], true);
    expect(place).toEqual({ rect: box(100, 50, 300, 600), radius: 40, visible: box(0, 0, 300, 600), holes: [] });
  });

  it("recorta lo que se sale de la ventana o del panel", () => {
    const place = placeOf(box(900, 50, 300, 600), 0, [windowBox, box(0, 100, 1000, 700)], [], true);
    expect(place.visible).toEqual(box(0, 50, 100, 550));
  });

  it("deja el hueco de lo que está por encima, solo en lo que se ve", () => {
    const place = placeOf(box(100, 100, 300, 600), 0, [windowBox], [box(50, 80, 100, 100), box(500, 0, 50, 50)], true);
    expect(place.holes).toEqual([box(0, 0, 50, 80)]);
  });

  it("escondida no muestra nada, pero conserva el lugar", () => {
    const place = placeOf(box(100, 100, 300, 600), 0, [windowBox], [box(100, 100, 10, 10)], false);
    expect(place.visible).toBeNull();
    expect(place.holes).toEqual([]);
    expect(place.rect).toEqual(box(100, 100, 300, 600));
  });
});

it("intersect no devuelve cajas vacías", () => {
  expect(intersect(box(0, 0, 10, 10), box(10, 0, 10, 10))).toBeNull();
});

it("samePlace ignora diferencias que no se ven, y nota una tapa nueva", () => {
  const place = placeOf(box(1, 1, 10, 10), 4, [windowBox], [], true);
  expect(samePlace(null, place)).toBe(false);
  expect(samePlace(place, { ...place, rect: box(1.01, 1, 10, 10) })).toBe(true);
  expect(samePlace(place, { ...place, rect: box(2, 1, 10, 10) })).toBe(false);
  expect(samePlace(place, { ...place, holes: [box(0, 0, 2, 2)] })).toBe(false);
  expect(samePlace(place, { ...place, visible: null })).toBe(false);
});
