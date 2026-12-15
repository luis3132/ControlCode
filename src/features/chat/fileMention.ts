/**
 * Mencionar archivos con `@`, como en Claude Code: al escribir `@` (al principio o después
 * de un espacio) se abre un menú con los archivos del proyecto, y elegir uno escribe
 * `@ruta` (entre comillas si tiene espacios), que la CLI lee como "este archivo".
 *
 * Lo de arriba es puro, para poder probarlo; abajo, la lista de archivos, que da
 * `explorer_list_files` (respeta `.gitignore`).
 */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { mention } from "./message";

export interface MentionQuery {
  /** Dónde empieza el `@` en el texto. */
  start: number;
  /** Lo escrito después del `@`, hasta el cursor. */
  query: string;
}

/** El `@…` que se está escribiendo en el cursor, o `null` si no hay uno. */
export function mentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^\s@"]*)$/.exec(before);
  if (!m) return null;
  return { start: caret - m[2]!.length - 1, query: m[2]! };
}

/** Lo que queda al elegir `path`: la mención en lugar del `@…`, y un espacio para seguir. */
export function applyMention(text: string, at: MentionQuery, caret: number, path: string): { text: string; caret: number } {
  const isDir = path.endsWith("/");
  const inserted = `${mention(isDir ? path.slice(0, -1) : path, isDir)} `;
  const next = text.slice(0, at.start) + inserted + text.slice(caret).replace(/^\s+/, "");
  return { text: next, caret: at.start + inserted.length };
}

const base = (path: string) => {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
};

/** Las letras de `query` aparecen en orden dentro de `text`. */
function subsequence(query: string, text: string): boolean {
  let i = 0;
  for (const ch of text) if (ch === query[i]) i++;
  return i === query.length;
}

/**
 * Los archivos que más se parecen a lo escrito, del mejor al peor: el nombre empieza así,
 * el nombre lo contiene, la ruta lo contiene, las letras están en orden en la ruta. A
 * igual parecido, el más corto (menos carpetas de por medio). Sin nada escrito, los de la
 * raíz primero.
 */
export function rankFiles(files: string[], query: string, limit = 50): string[] {
  const q = query.toLowerCase();
  const scored: { path: string; score: number }[] = [];
  for (const path of files) {
    const lower = path.toLowerCase();
    const name = base(lower);
    let score: number;
    if (!q) score = (lower.match(/\//g)?.length ?? 0) - (lower.endsWith("/") ? 1 : 0);
    else if (name.startsWith(q)) score = 0;
    else if (name.includes(q)) score = 1;
    else if (lower.includes(q)) score = 2;
    else if (subsequence(q, lower)) score = 3;
    else continue;
    scored.push({ path, score });
  }
  scored.sort((a, b) => a.score - b.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map((s) => s.path);
}

// ── La lista de archivos ─────────────────────────────────────────

/** Cuánto sirve una lista ya pedida: lo bastante para no recorrer el proyecto en cada
 *  `@`, lo bastante poco para que aparezca un archivo recién creado. */
const FRESH_MS = 30_000;
const listed = new Map<string, { at: number; files: Promise<string[]> }>();

function projectFiles(cwd: string): Promise<string[]> {
  const cached = listed.get(cwd);
  if (cached && Date.now() - cached.at < FRESH_MS) return cached.files;
  const files = invoke<string[]>("explorer_list_files", { root: cwd });
  listed.set(cwd, { at: Date.now(), files });
  files.catch(() => listed.delete(cwd));
  return files;
}

/** Los archivos del proyecto, pedidos recién cuando hacen falta (`active`: hay un `@`). */
export function useProjectFiles(cwd: string, active: boolean): string[] {
  const [files, setFiles] = useState<string[]>([]);
  useEffect(() => {
    if (!active) return;
    let stale = false;
    projectFiles(cwd).then((list) => { if (!stale) setFiles(list); }).catch(console.error);
    return () => { stale = true; };
  }, [cwd, active]);
  return files;
}
