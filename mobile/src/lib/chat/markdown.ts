/**
 * El Markdown que escriben los agentes, en bloques para dibujar con componentes nativos.
 *
 * Es el subconjunto que usan de verdad (párrafos, títulos, código, listas, citas, tablas,
 * negrita, cursiva, enlaces). Tolera texto a medio escribir: un bloque de código sin
 * cerrar es código hasta el final, que es lo que se ve mientras el agente escribe.
 */

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  href?: string;
}

export type Block =
  | { kind: "paragraph"; spans: Span[] }
  | { kind: "heading"; level: number; spans: Span[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "item"; depth: number; marker: string; spans: Span[] }
  | { kind: "quote"; spans: Span[] }
  | { kind: "table"; rows: Span[][][] }
  | { kind: "rule" };

// Dentro de una palabra, `_` no es cursiva: `mi_variable_larga` es un nombre.
const INLINE =
  /(`+)([\s\S]+?)\1|\*\*(?=\S)([\s\S]+?)\*\*|(?<!\w)__(?=\S)([\s\S]+?)__(?!\w)|~~(?=\S)([\s\S]+?)~~|\*(?=[^\s*])([^*]+?)\*|(?<!\w)_(?=[^\s_])([^_]+?)_(?!\w)|\[([^\]]+)\]\(([^()\s]*(?:\([^()\s]*\))?[^()\s]*)\)|(https?:\/\/[^\s<>)\]]*[^\s<>)\].,;:!?])/;

export function inline(text: string, base: Omit<Span, "text"> = {}): Span[] {
  const out: Span[] = [];
  let rest = text;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) break;
    if (m.index > 0) out.push({ ...base, text: rest.slice(0, m.index) });
    if (m[2] !== undefined) out.push({ ...base, text: m[2], code: true });
    else if (m[3] ?? m[4]) out.push(...inline((m[3] ?? m[4])!, { ...base, bold: true }));
    else if (m[5]) out.push(...inline(m[5], { ...base, strike: true }));
    else if (m[6] ?? m[7]) out.push(...inline((m[6] ?? m[7])!, { ...base, italic: true }));
    else if (m[8]) out.push({ ...base, text: m[8].replace(/^`|`$/g, ""), href: m[9] });
    else if (m[10]) out.push({ ...base, text: m[10], href: m[10] });
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest) out.push({ ...base, text: rest });
  return out;
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const cells = (line: string) =>
  line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, "|")));

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let open: string[] = [];
  let quote: string[] = [];

  const flush = () => {
    if (open.length > 0) blocks.push({ kind: "paragraph", spans: inline(open.join("\n")) });
    if (quote.length > 0) blocks.push({ kind: "quote", spans: inline(quote.join("\n")) });
    open = [];
    quote = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const mark = fence[1]!;
      const body: string[] = [];
      while (++i < lines.length && !(lines[i]!.trim().startsWith(mark) && lines[i]!.trim().replaceAll(mark[0]!, "") === "")) body.push(lines[i]!);
      blocks.push({ kind: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]!.length, spans: inline(heading[2]!) });
      continue;
    }
    if (RULE.test(line)) {
      flush();
      blocks.push({ kind: "rule" });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && lines[i + 1]!.includes("-") && lines[i + 1]!.includes("|") && TABLE_RULE.test(lines[i + 1]!)) {
      flush();
      const rows = [cells(line)];
      i++;
      while (i + 1 < lines.length && lines[i + 1]!.includes("|") && lines[i + 1]!.trim()) rows.push(cells(lines[++i]!));
      blocks.push({ kind: "table", rows });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      flush();
      const task = /^\[([ xX])\]\s+(.*)$/.exec(item[3]!);
      const marker = task ? (task[1] === " " ? "☐" : "☑") : /\d/.test(item[2]!) ? item[2]! : "•";
      let text = task ? task[2]! : item[3]!;
      // Las líneas que siguen con sangría son del mismo punto.
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!) && !ITEM.test(lines[i + 1]!) && !FENCE.test(lines[i + 1]!)) {
        text += `\n${lines[++i]!.trim()}`;
      }
      const depth = Math.min(Math.floor(item[1]!.replace(/\t/g, "  ").length / 2), 4);
      blocks.push({ kind: "item", depth, marker, spans: inline(text) });
      continue;
    }
    if (/^\s*>/.test(line)) {
      if (open.length > 0) flush();
      quote.push(line.replace(/^\s*>\s?/, ""));
      continue;
    }
    if (quote.length > 0) flush();
    open.push(line.trim());
  }
  flush();
  return blocks;
}
