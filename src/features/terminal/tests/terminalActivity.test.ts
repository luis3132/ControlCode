import { describe, expect, it } from "vitest";

import { MIN_BYTES, nextPulse, type Pulse } from "../terminalActivity";

/** Corre una serie de totales, uno por vuelta, y devuelve el pulso final. */
const run = (totals: number[]) =>
  totals.reduce<Pulse | undefined>((prev, total, i) => nextPulse(prev, total, i * 1500), undefined)!;

describe("nextPulse", () => {
  it("la primera vuelta no dice nada: lo escrito antes no es trabajo de ahora", () => {
    expect(run([1_000_000]).since).toBeNull();
  });

  it("salida sostenida es trabajar; una respuesta suelta no", () => {
    expect(run([0, 5000]).since).toBeNull();
    expect(run([0, 5000, 10_000]).since).not.toBeNull();
  });

  it("el eco de teclas sueltas no cuenta", () => {
    const step = MIN_BYTES - 1;
    expect(run([0, step, step * 2, step * 3]).since).toBeNull();
  });

  it("una pausa corta no lo apaga, dos vueltas en silencio sí", () => {
    expect(run([0, 5000, 10_000, 10_000]).since).not.toBeNull();
    expect(run([0, 5000, 10_000, 10_000, 10_000]).since).toBeNull();
  });

  it("guarda desde cuándo mientras siga trabajando", () => {
    expect(run([0, 5000, 10_000]).since).toBe(run([0, 5000, 10_000, 15_000, 20_000]).since);
  });

  it("si el proceso se reinició, se empieza de cero", () => {
    expect(run([0, 5000, 10_000, 100])).toEqual({ total: 100, streak: 0, since: null });
  });
});
