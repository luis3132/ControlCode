/**
 * La escala de acento de la paleta (`App.css`) con el tono de otro color.
 *
 * Se conserva la luminosidad de cada escalón y solo cambian el tono y la intensidad: así un
 * botón con texto blanco se lee igual de bien con cualquier acento, amarillo incluido.
 */

/** Luminosidad e intensidad de cada escalón, las mismas que `--color-accent-*`. */
const STEPS: [step: number, l: number, c: number][] = [
  [50, 0.97, 0.016], [100, 0.94, 0.035], [200, 0.88, 0.07], [300, 0.8, 0.11], [400, 0.72, 0.155],
  [500, 0.63, 0.19], [600, 0.57, 0.2], [700, 0.5, 0.18], [800, 0.42, 0.15], [900, 0.35, 0.11], [950, 0.26, 0.08],
];
/** La intensidad a partir de la que un acento cuenta como pleno; el grafito queda por debajo. */
const FULL_CHROMA = 0.12;

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function chromaHue(hex: string): [c: number, h: number] {
  const [r, g, b] = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [Math.hypot(a, bb), Math.atan2(bb, a)];
}

function toRgb(L: number, c: number, h: number): [number, number, number] {
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** `null` si `hex` no es un `#rrggbb`. */
export function accentScale(hex: string): Record<number, string> | null {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null;
  const [chroma, hue] = chromaHue(hex);
  const strength = Math.min(1, chroma / FULL_CHROMA);
  return Object.fromEntries(STEPS.map(([step, l, base]) => {
    // No todo tono llega a la misma intensidad en pantalla: se baja hasta que entre, en vez
    // de recortar los canales, que cambia el tono.
    let c = base * strength;
    let rgb = toRgb(l, c, hue);
    while (c > 0.001 && rgb.some((v) => v < -0.0005 || v > 1.0005)) {
      c *= 0.96;
      rgb = toRgb(l, c, hue);
    }
    const channels = rgb.map((v) => Math.round(toGamma(Math.min(1, Math.max(0, v))) * 255).toString(16).padStart(2, "0"));
    return [step, `#${channels.join("")}`];
  }));
}
