import { Platform } from "react-native";

/** Los colores de la app: oscuros, como la terminal que muestra. */
export const colors = {
  bg: "#0d1117",
  surface: "#161b22",
  surfaceHigh: "#1f2630",
  border: "#2a313c",
  text: "#e6edf3",
  muted: "#8b949e",
  faint: "#5b636e",
  accent: "#4c8dff",
  success: "#3fb950",
  warning: "#d29922",
  danger: "#f85149",
  /** Lo que escribió la persona, y lo elegido en una lista. */
  bubble: "#1d3357",
  code: "#ffb86b",
  codeBg: "#0a0d12",
  addedBg: "#12261a",
  removedBg: "#2d1618",
};

export const radius = 12;
/** Menlo es de iOS; en Android un nombre que no existe cae en la letra común. */
export const mono = { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) } as const;
