export const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

/**
 * Los atajos de un texto, escritos como en macOS: «Ctrl+Enter» → «⌘↩». Las traducciones son
 * las mismas en las tres plataformas y nombran las teclas de Windows y Linux.
 *
 * Rehacer es ⇧⌘Z: el Ctrl+Y de Windows acá no lo usa nadie.
 */
export function macKeys(text: string): string {
  return text
    .replace(/\b(?:Ctrl|Strg)\+Y\b/g, "⇧⌘Z")
    .replace(/\b(?:Ctrl|Strg)\+Enter\b/g, "⌘↩")
    .replace(/\b(?:Ctrl|Strg)\+([A-Z])\b/g, "⌘$1")
    .replace(/\bShift\+Enter\b/g, "⇧↩")
    .replace(/\bShift\+(?=\p{L})/gu, "⇧ + ");
}
