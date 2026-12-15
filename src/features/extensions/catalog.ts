/** Lo que se puede decidir del catálogo sin dibujar nada: qué mostrar, en qué orden, y cómo
 *  contarle a la persona qué hace una extensión antes de instalarla. */
import type { CatalogEntry, CatalogKind } from "./types";

/** Qué se puede hacer con una entrada del catálogo. */
export type CatalogAction = "install" | "update" | "installed" | "dev" | "incompatible" | "error";

export function actionFor(entry: CatalogEntry): CatalogAction {
  if (entry.error) return "error";
  if (entry.dev) return "dev";
  if (entry.installed && entry.update && entry.compatible) return "update";
  if (entry.installed) return "installed";
  if (!entry.compatible) return "incompatible";
  return "install";
}

const norm = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Las que coinciden con lo buscado (en el nombre, el id, la descripción o sus lenguajes; sin
 * importar mayúsculas ni tildes), ordenadas: primero las que tienen una actualización, después
 * las que no están instaladas, al final las instaladas; dentro de cada grupo, por nombre.
 */
export function filterCatalog(entries: CatalogEntry[], query: string): CatalogEntry[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  const matches = (e: CatalogEntry) => {
    const text = norm([e.name, e.id, e.description ?? "", ...e.languages].join(" "));
    return words.every((w) => text.includes(w));
  };
  const rank = (e: CatalogEntry) => {
    const action = actionFor(e);
    return action === "update" ? 0 : action === "install" ? 1 : action === "incompatible" || action === "error" ? 2 : 3;
  };
  return entries.filter(matches).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** La clave de i18n de un permiso, en palabras de la persona. Uno que no conocemos se
 *  muestra tal cual (`null`). */
export function permissionKey(permission: string): string | null {
  switch (permission) {
    case "fs:workspace:read":
      return "extensions.catalog.perm.read";
    case "fs:workspace:write":
      return "extensions.catalog.perm.write";
    case "secrets":
      return "extensions.catalog.perm.secrets";
    default:
      return null;
  }
}

/** ¿Hay que avisar que corre un programa en esta computadora? */
export function runsCode(entry: CatalogEntry): boolean {
  return entry.backend || entry.kinds.includes("languages") || entry.languages.length > 0;
}

/** El orden en que se cuentan las cosas que suma. */
export const KIND_ORDER: CatalogKind[] = ["views", "tools", "commands", "languages"];

export function kindsOf(entry: CatalogEntry): CatalogKind[] {
  return KIND_ORDER.filter((k) => entry.kinds.includes(k) || (k === "languages" && entry.languages.length > 0));
}

/** El repositorio, corto: `owner/repo` de un link de GitHub, o la última carpeta de una ruta. */
export function registryLabel(location: string): string {
  const github = location.match(/github\.com[/:]([^/]+\/[^/#?]+?)(?:\.git)?(?:[/#?]|$)/);
  if (github) return github[1];
  if (/^[\w.-]+\/[\w.-]+(@[\w./-]+)?$/.test(location)) return location;
  return location.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || location;
}

/** Las actualizaciones disponibles, por id, para la lista de instaladas. */
export function updatesById(entries: CatalogEntry[]): Map<string, CatalogEntry> {
  return new Map(entries.filter((e) => actionFor(e) === "update").map((e) => [e.id, e]));
}
