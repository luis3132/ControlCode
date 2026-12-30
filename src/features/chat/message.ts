/** El mensaje que sale (texto, imágenes) y los comandos de `/`. Puro, para poder probarlo. */
import type { ChatItem, Outgoing, PermissionMode } from "./types";

/** Los bloques de contenido de la API para un mensaje. */
export function buildContent(msg: Outgoing): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = msg.images.map((img) => ({
    type: "image",
    source: { type: "base64", media_type: img.mediaType, data: img.data },
  }));
  if (msg.text.trim()) blocks.push({ type: "text", text: msg.text });
  return blocks;
}

/** `/model sonnet` → `{ name: "model", args: "sonnet" }`. `null` si no es un comando. */
export function parseSlash(text: string): { name: string; args: string } | null {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? { name: m[1]!, args: (m[2] ?? "").trim() } : null;
}

/** Un comando de `/` como lo describe la CLI instalada (ver `chat_commands` en Rust). */
export interface SlashCommand {
  name: string;
  description: string;
  /** `<optional custom summarization instructions>`. Vacío = sin argumentos. */
  argumentHint: string;
  /** Otros nombres que acepta: `/reset` y `/new` son `/clear`. */
  aliases: string[];
  /** De la CLI, y no una skill o un comando del proyecto. */
  builtin: boolean;
}

/**
 * Lo que la app sabe de los comandos de esta carpeta: los que describe la CLI (su pedido
 * `initialize`) y los que avisó que solo existen en la consola (`terminal_slash_commands`
 * del `init` de cada turno). Ninguna lista vive acá: cambian con cada versión de la CLI, y
 * una propia se quedó vieja y terminó bloqueando comandos que la CLI ya corría.
 */
export interface CommandSet {
  known: SlashCommand[];
  terminal: string[];
}

/**
 * Los comandos que en el chat son un control de la app y no texto para la CLI:
 * - `clear`: empezar otra conversación (la anterior queda en Sesiones).
 * - `model`: el selector de modelo, o cambiarlo directo con `/model sonnet`.
 * - `effort`: cuánto puede pensar (`/effort high`), o el selector.
 * - `mode`: el modo de permisos.
 * - `btw`: una pregunta al margen, sobre una copia de la conversación.
 * Todos los demás los corre la CLI.
 */
export const BUILTIN_COMMANDS = ["clear", "model", "effort", "mode", "btw"] as const;
export type BuiltinCommand = (typeof BUILTIN_COMMANDS)[number];

const isBuiltin = (name: string): name is BuiltinCommand => (BUILTIN_COMMANDS as readonly string[]).includes(name);

/** Los descritos más los que solo vinieron por nombre en un `init` (los prompts de un
 *  servidor MCP, uno agregado después de pedir la lista), sin repetir. */
export function mergeCommands(described: SlashCommand[], names: string[]): SlashCommand[] {
  const seen = new Set(described.flatMap((c) => [c.name, ...c.aliases]));
  const extra = names
    .filter((name) => !seen.has(name))
    .map((name) => ({ name, description: "", argumentHint: "", aliases: [], builtin: false }));
  return [...described, ...extra];
}

/** El nombre de verdad de un alias (`reset` → `clear`); si no es alias de nada, el mismo. */
export function canonicalName(name: string, known: SlashCommand[]): string {
  return known.find((c) => c.aliases.includes(name))?.name ?? name;
}

export type SlashAction =
  | { kind: "builtin"; name: BuiltinCommand; args: string }
  /** Solo existe en la consola: se abre ahí, con el comando escrito. */
  | { kind: "console"; name: string }
  | { kind: "send" };

/**
 * Qué hacer con lo que se escribió.
 *
 * Lo que la CLI conoce se le manda. Lo que avisó que es de su consola, o un comando que no
 * conoce cuando ya se sabe lo que conoce (los paneles de la TUI: `/resume`, `/rewind`,
 * `/config`…), se abre en la consola. Sin la lista todavía, se manda: decide la CLI.
 */
export function slashAction(text: string, set: CommandSet): SlashAction {
  const cmd = parseSlash(text);
  if (!cmd) return { kind: "send" };
  const name = canonicalName(cmd.name, set.known);
  if (isBuiltin(name)) return { kind: "builtin", name, args: cmd.args };
  if (set.terminal.includes(name)) return { kind: "console", name };
  if (set.known.length > 0 && !set.known.some((c) => c.name === name)) return { kind: "console", name };
  return { kind: "send" };
}

export interface SlashEntry {
  name: string;
  /** La de la CLI. Vacía en los de la app (los describe la app, traducidos) y en los que
   *  solo se conocen por nombre. */
  description: string;
  argumentHint: string;
  /** `app`: un control de la app. `cli`: lo corre la CLI. `console`: abre la consola. */
  kind: "app" | "cli" | "console";
}

/** Lo que muestra el menú de `/` para lo escrito después de la barra: los de la app
 *  primero, después los de la CLI; los que empiezan así (por nombre o alias) antes que los
 *  que solo lo contienen. */
export function slashMenu(query: string, set: CommandSet): SlashEntry[] {
  const q = query.toLowerCase();
  const describe = (name: string) => set.known.find((c) => c.name === name);
  const all: (SlashEntry & { aliases: string[] })[] = [
    ...BUILTIN_COMMANDS.map((name) => ({
      name, description: "", argumentHint: describe(name)?.argumentHint ?? "", kind: "app" as const,
      aliases: describe(name)?.aliases ?? [],
    })),
    ...set.known
      .filter((c) => !isBuiltin(c.name) && !c.name.startsWith("__"))
      .map((c) => ({
        name: c.name, description: c.description, argumentHint: c.argumentHint, aliases: c.aliases,
        kind: set.terminal.includes(c.name) ? ("console" as const) : ("cli" as const),
      })),
    ...set.terminal
      .filter((name) => !set.known.some((c) => c.name === name) && !isBuiltin(name))
      .map((name) => ({ name, description: "", argumentHint: "", aliases: [], kind: "console" as const })),
  ];
  const names = (e: { name: string; aliases: string[] }) => [e.name, ...e.aliases].map((n) => n.toLowerCase());
  const starts = all.filter((e) => names(e).some((n) => n.startsWith(q)));
  const contains = all.filter((e) => !starts.includes(e) && names(e).some((n) => n.includes(q)));
  return [...starts, ...contains].map(({ aliases: _aliases, ...entry }) => entry);
}

/** La consulta del menú de `/`: lo escrito si es una barra y una palabra sin espacios. */
export function slashQuery(draft: string): string | null {
  const m = /^\/([\w:.-]*)$/.exec(draft);
  return m ? m[1]! : null;
}

/** Una mención de archivo como la escribe Claude Code: `@ruta`, entre comillas si tiene
 *  espacios. */
export function mention(path: string, isDir = false): string {
  const p = isDir && !path.endsWith("/") ? `${path}/` : path;
  return /\s/.test(p) ? `@"${p}"` : `@${p}`;
}

export interface ModelChoice {
  /** Lo que recibe `--model`: el nombre completo, así lo que dice el menú es lo que corre. */
  id: string;
  /** "Opus 5.5". */
  label: string;
}

/** Familia y versión de un id (`claude-opus-5-5` → opus, 5, 5). Una fecha al final
 *  (`claude-haiku-4-5-20251001`) no es parte de la versión. */
export function modelVersion(id: string): { family: string; major: number; minor: number } | null {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(id);
  if (!m) return null;
  return { family: m[1]!, major: Number(m[2]), minor: m[3] ? Number(m[3]) : 0 };
}

/** El orden de las familias en el menú: de la más capaz a la más rápida. Las que no se
 *  conocen van al final, por nombre. */
const FAMILY_ORDER = ["fable", "opus", "sonnet", "haiku"];

/**
 * Los modelos que ofrece el selector: **el más nuevo de cada familia**, con su versión.
 *
 * Ninguna lista vive acá, porque Anthropic saca modelos y una lista en el código envejece
 * sola. Salen de:
 *
 * 1. **El catálogo de la CLI instalada** (`known`, ver `chat/models.rs`): lo que muestra
 *    su `/model`, con nombre y versión.
 * 2. **Lo que se usó de verdad** (`known` sin nombre, y `seen` de esta carpeta): un alias
 *    puede apuntar a un modelo más nuevo que el del catálogo, y ese es el que corre.
 *
 * Un nombre completo y no un alias, para que "Opus 5.5" en el menú sea Opus 5.5 al correr.
 * Cualquier otro se escribe con `/model <nombre>`.
 */
export function modelChoices(known: { id: string; name: string | null }[], seen: string[]): ModelChoice[] {
  const named = new Map(known.filter((m) => m.name).map((m) => [m.id, m.name!]));
  const best = new Map<string, { id: string; major: number; minor: number }>();
  for (const id of [...known.map((m) => m.id), ...seen]) {
    const v = modelVersion(id);
    if (!v) continue;
    const cur = best.get(v.family);
    const newer = !cur || v.major > cur.major || (v.major === cur.major && v.minor > cur.minor);
    // A igual versión, el que tiene nombre de catálogo (el id corto, sin fecha).
    const same = cur && v.major === cur.major && v.minor === cur.minor && named.has(id) && !named.has(cur.id);
    if (newer || same) best.set(v.family, { id, major: v.major, minor: v.minor });
  }
  const rank = (f: string) => (FAMILY_ORDER.includes(f) ? FAMILY_ORDER.indexOf(f) : FAMILY_ORDER.length);
  return [...best.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([, m]) => ({ id: m.id, label: named.get(m.id) ?? modelLabel(m.id) ?? m.id }));
}

/** Cómo se muestra el modelo elegido: un alias (`opus`, de antes o escrito a mano) con la
 *  versión a la que hoy apunta según la lista; un nombre completo, legible. */
export function modelShownAs(model: string, choices: ModelChoice[]): string {
  const exact = choices.find((c) => c.id === model);
  if (exact) return exact.label;
  const family = choices.find((c) => modelVersion(c.id)?.family === model.toLowerCase());
  return family?.label ?? modelLabel(model) ?? model;
}

/** `claude-haiku-5-5` → `Haiku 5.5`, para mostrar el modelo que reportó el `init`. */
export function modelLabel(model: string | null): string | null {
  if (!model) return null;
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(model);
  if (!m) return model;
  const name = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1);
  return m[3] ? `${name} ${m[2]}.${m[3]}` : `${name} ${m[2]}`;
}

/**
 * Shift+Tab, como en Claude Code: normal → aceptar ediciones → plan → normal. Saltarse los
 * permisos no entra en la vuelta (ahí se llega a propósito, desde el menú); desde ahí,
 * Shift+Tab vuelve a normal.
 */
export function nextMode(mode: PermissionMode): PermissionMode {
  const cycle: PermissionMode[] = ["default", "acceptEdits", "plan"];
  const i = cycle.indexOf(mode);
  return i < 0 ? "default" : cycle[(i + 1) % cycle.length]!;
}

/** Lo que la persona escribió en esta conversación, del más viejo al más nuevo y sin
 *  repetir uno igual al anterior: es lo que recorren ↑ y ↓, como en Claude Code. */
export function promptHistory(items: ChatItem[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    const text = item.kind === "user" ? item.text : item.kind === "command" ? `/${item.name}${item.args ? ` ${item.args}` : ""}` : null;
    if (text && text.trim() && out[out.length - 1] !== text) out.push(text);
  }
  return out;
}

/** El medidor de contexto: qué porcentaje de la ventana se usa y cómo pintarlo. `null` si
 *  todavía no hay nada que medir. Sin ventana conocida, solo los tokens. */
export function contextLevel(use: { used: number | null; window: number | null }):
  { percent: number | null; tone: "calm" | "warn" | "full" } | null {
  if (!use.used) return null;
  if (!use.window) return { percent: null, tone: "calm" };
  const percent = Math.min(100, Math.round((use.used / use.window) * 100));
  // Pasado el 70 % conviene pensar en compactar; pasado el 90 % la CLI está por hacerlo sola.
  return { percent, tone: percent >= 90 ? "full" : percent >= 70 ? "warn" : "calm" };
}
