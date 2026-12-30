export const LANGUAGES = ["es", "en", "pt", "fr", "de", "it"] as const;

/** El primer idioma del sistema que la app habla ("en-CO" → "en"). Si no habla ninguno, inglés. */
export function pickLanguage(preferred: readonly string[]): string {
  const known: readonly string[] = LANGUAGES;
  return preferred.map((tag) => tag.toLowerCase().split("-")[0]).find((lang) => known.includes(lang)) ?? "en";
}

/** El idioma del sistema, en el orden de sus preferencias. */
export const systemLanguage = (): string => pickLanguage(navigator.languages);
