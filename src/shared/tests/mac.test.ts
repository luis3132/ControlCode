import { describe, expect, it } from "vitest";

import { menuLabels } from "@/app/mac/menu";
import de from "@/i18n/locales/de.json";
import en from "@/i18n/locales/en.json";
import es from "@/i18n/locales/es.json";
import fr from "@/i18n/locales/fr.json";
import it_ from "@/i18n/locales/it.json";
import pt from "@/i18n/locales/pt.json";
import { accentScale } from "@/shared/accent";
import { macKeys } from "@/shared/platform";
import { hintAccelerator } from "@/shared/ui/hintAccelerator";

const LOCALES: Record<string, Record<string, string>> = { de, en, es, fr, it: it_, pt };

describe("macKeys", () => {
  it("escribe las teclas como macOS", () => {
    expect(macKeys("Mensaje (Ctrl+Enter en {{branch}})")).toBe("Mensaje (⌘↩ en {{branch}})");
    expect(macKeys("Rückgängig (Strg+Z)")).toBe("Rückgängig (⌘Z)");
    expect(macKeys("Rehacer (Ctrl+Y)")).toBe("Rehacer (⇧⌘Z)");
    expect(macKeys("Enter envía, Shift+Enter baja de línea")).toBe("Enter envía, ⇧↩ baja de línea");
    expect(macKeys("Shift+click para varios")).toBe("⇧ + click para varios");
  });

  it("ningún texto queda con Ctrl+ ni Strg+", () => {
    for (const texts of Object.values(LOCALES)) {
      for (const text of Object.values(texts)) expect(macKeys(text)).not.toMatch(/(Ctrl|Strg)\+/);
    }
  });
});

describe("la barra de menú", () => {
  it("tiene todos sus textos en los seis idiomas", () => {
    for (const [name, texts] of Object.entries(LOCALES)) {
      const missing: string[] = [];
      menuLabels(((key: string) => {
        if (!texts[key]) missing.push(key);
        return texts[key] ?? key;
      }) as unknown as Parameters<typeof menuLabels>[0]);
      expect(missing, name).toEqual([]);
    }
  });
});

describe("accentScale", () => {
  const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

  it("conserva el tono: del rojo salen rojos", () => {
    const [r, g, b] = channels(accentScale("#ff383c")![600]!);
    expect(r).toBeGreaterThan(g + 60);
    expect(r).toBeGreaterThan(b + 60);
  });

  it("el grafito da grises", () => {
    const [r, g, b] = channels(accentScale("#8c8c8c")![500]!);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(4);
  });

  /// Los botones primarios llevan texto blanco: con el amarillo del sistema tal cual no se leía.
  it("el texto blanco se lee sobre el 600 con cualquier acento", () => {
    const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    for (const hex of ["#0088ff", "#cb30e0", "#ff2d55", "#ff383c", "#ff8d28", "#ffcc00", "#34c759", "#8c8c8c"]) {
      const [r, g, b] = channels(accentScale(hex)![600]!);
      const luminance = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      expect(1.05 / (luminance + 0.05), hex).toBeGreaterThan(4);
    }
  });

  it("lo que no es un color no toca nada", () => expect(accentScale("rojo")).toBeNull());
});

describe("hintAccelerator", () => {
  it("traduce los atajos de los menús y deja afuera lo que no lo es", () => {
    expect(hintAccelerator("⌘C")).toBe("Cmd+C");
    expect(hintAccelerator("⌥⌘C")).toBe("Alt+Cmd+C");
    expect(hintAccelerator("⌘⌫")).toBe("Cmd+Backspace");
    expect(hintAccelerator("↵")).toBe("Enter");
    expect(hintAccelerator("✓")).toBeUndefined();
    expect(hintAccelerator(undefined)).toBeUndefined();
  });
});
