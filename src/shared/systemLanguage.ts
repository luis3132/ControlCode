export const LANGUAGES = ["es", "en", "pt", "fr", "de", "it"] as const;

/** El primer idioma del sistema que la app habla ("en-CO" → "en"). Si no habla ninguno, inglés. */
export function pickLanguage(preferred: readonly string[]): string {
  const known: readonly string[] = LANGUAGES;
  return preferred.map((tag) => tag.toLowerCase().split("-")[0]).find((lang) => known.includes(lang)) ?? "en";
}

/** El idioma de la Mac, en el orden de Ajustes del Sistema. */
export const systemLanguage = (): string => pickLanguage(navigator.languages);
