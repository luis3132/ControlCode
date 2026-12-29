import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import es from "@/i18n/locales/es.json";
import en from "@/i18n/locales/en.json";
import pt from "@/i18n/locales/pt.json";
import fr from "@/i18n/locales/fr.json";
import de from "@/i18n/locales/de.json";
import it from "@/i18n/locales/it.json";

import { IS_MAC, macKeys } from "@/shared/platform";
import { systemLanguage } from "@/shared/systemLanguage";

/** En macOS los atajos que nombran los textos van con sus símbolos (⌘↩ y no Ctrl+Enter). */
const keys = (texts: Record<string, string>): Record<string, string> =>
  IS_MAC ? Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, macKeys(v)])) : texts;

i18n.use(initReactI18next).init({
  resources: {
    es: { translation: keys(es) },
    en: { translation: keys(en) },
    pt: { translation: keys(pt) },
    fr: { translation: keys(fr) },
    de: { translation: keys(de) },
    it: { translation: keys(it) },
  },
  // Sin un idioma elegido en Configuración, en macOS manda el del sistema.
  lng: localStorage.getItem("language") ?? (IS_MAC ? systemLanguage() : "es"),
  fallbackLng: "es",
  interpolation: { escapeValue: false },
});

export default i18n;
