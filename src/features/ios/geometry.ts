/** La forma de la pantalla de un dispositivo Apple. Puro: se prueba sin una Mac. */
import type { Size } from "@/features/android/geometry";

import type { IosDevice, MirrorStatus } from "./ipc";

/** Un iPhone y un iPad comunes, para el marco de un aparato que todavía no dijo su tamaño. */
const DEFAULT: Record<IosDevice["family"], Size> = {
  iphone: { width: 402, height: 874 },
  ipad: { width: 820, height: 1180 },
};

/**
 * La pantalla en puntos de iOS, como se ve.
 *
 * El simulador dice su tamaño en vertical, y se acuesta con `orientation` (`landscapeLeft`…).
 * Un aparato físico lo dice en píxeles y ya girado: a puntos se pasa con @3x en los iPhone
 * grandes y @2x en los chicos y los iPad (la misma cuenta de `device::model::display_points`).
 */
export function screenSize(device: IosDevice, orientation: string, mirror: MirrorStatus | null): Size {
  if (!device.simulator && mirror?.display) {
    const { w, h } = mirror.display;
    const scale = device.family === "ipad" || Math.min(w, h) <= 828 ? 2 : 3;
    return { width: Math.round(w / scale), height: Math.round(h / scale) };
  }
  const size = device.width > 0 && device.height > 0 ? { width: device.width, height: device.height } : DEFAULT[device.family];
  return device.simulator && orientation.startsWith("landscape") ? { width: size.height, height: size.width } : size;
}

/** El radio de las esquinas para una pantalla dibujada de `shown`: bien redondas en un iPhone,
 *  casi rectas en un iPad. */
export function cornerRadius(shown: Size, family: IosDevice["family"]): number {
  return Math.round(Math.min(shown.width, shown.height) * (family === "ipad" ? 0.045 : 0.135));
}
