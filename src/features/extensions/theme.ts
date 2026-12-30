import { useEffect, useState } from "react";

import { TERMINAL_FONT } from "@/features/terminal/theme";

import { buildTheme, type Theme } from "./bridge";

function current(): Theme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  return buildTheme(root.classList.contains("dark"), (name) => style.getPropertyValue(name), {
    sans: style.fontFamily || "system-ui, sans-serif",
    mono: TERMINAL_FONT,
  });
}

/** Las variables `--cc-*` del tema de ahora. Cambia cuando la app pasa de claro a oscuro. */
export function useExtensionTheme(): Theme {
  const [theme, setTheme] = useState(current);
  useEffect(() => {
    // Mirando la clase `dark` del documento y no el contexto de React: es lo que de verdad
    // cambia los colores, y se entera aunque el cambio venga de otra ventana.
    const observer = new MutationObserver(() => setTheme(current()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}
