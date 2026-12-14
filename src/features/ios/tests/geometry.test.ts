import { describe, expect, it } from "vitest";

import { cornerRadius, screenSize } from "../geometry";
import type { IosDevice, MirrorStatus } from "../ipc";

const simulator: IosDevice = {
  udid: "A", name: "iPhone 17", model: "iPhone 17", os: "iOS 27.0", family: "iphone", simulator: true, state: "booted", width: 402, height: 874,
};
const physical: IosDevice = { ...simulator, udid: "device:B", simulator: false, state: "ready", width: 0, height: 0 };
const mirror = (w: number, h: number): MirrorStatus => ({ device: "device:B", state: "live", display: { w, h }, error: null, input: true });

describe("screenSize", () => {
  it("acuesta el simulador cuando iOS está en horizontal", () => {
    expect(screenSize(simulator, "portrait", null)).toEqual({ width: 402, height: 874 });
    expect(screenSize(simulator, "landscapeLeft", null)).toEqual({ width: 874, height: 402 });
    expect(screenSize(simulator, "portraitUpsideDown", null)).toEqual({ width: 402, height: 874 });
  });

  it("pasa a puntos los píxeles de un aparato físico, que ya vienen girados", () => {
    expect(screenSize(physical, "portrait", mirror(1290, 2796))).toEqual({ width: 430, height: 932 });
    expect(screenSize(physical, "portrait", mirror(2796, 1290))).toEqual({ width: 932, height: 430 });
    expect(screenSize(physical, "portrait", mirror(828, 1792))).toEqual({ width: 414, height: 896 });
    expect(screenSize({ ...physical, family: "ipad" }, "portrait", mirror(1640, 2360))).toEqual({ width: 820, height: 1180 });
  });

  it("sin tamaño todavía, usa el de un teléfono común", () => {
    expect(screenSize(physical, "portrait", null)).toEqual({ width: 402, height: 874 });
  });
});

it("las esquinas son más redondas en un iPhone que en un iPad, y no cambian al girar", () => {
  const iphone = cornerRadius({ width: 400, height: 870 }, "iphone");
  expect(iphone).toBe(54);
  expect(cornerRadius({ width: 870, height: 400 }, "iphone")).toBe(iphone);
  expect(cornerRadius({ width: 400, height: 870 }, "ipad")).toBeLessThan(iphone);
});
