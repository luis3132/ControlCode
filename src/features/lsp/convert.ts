/**
 * Las traducciones entre el protocolo LSP y CodeMirror: lógica pura, probada en
 * `tests/convert.test.ts`.
 *
 * Lo que manda el servidor puede ir un paso atrás del texto (se le avisa de los cambios con
 * una espera), así que toda posición que llega se recorta al documento de ahora: un
 * diagnóstico de una línea que se acaba de borrar cae al final, no rompe el editor.
 */
import type { Text } from "@codemirror/state";
import type { Diagnostic } from "@codemirror/lint";

import type { LspDiagnostic, LspPosition, LspRange, LspTextEdit } from "./types";

/** De una posición de CodeMirror a una del protocolo. Las dos cuentan en UTF-16. */
export function toLsp(doc: Text, pos: number): LspPosition {
  const at = Math.max(0, Math.min(pos, doc.length));
  const line = doc.lineAt(at);
  return { line: line.number - 1, character: at - line.from };
}

/** De una posición del protocolo a una de CodeMirror, recortada al documento. */
export function fromLsp(doc: Text, p: LspPosition): number {
  if (p.line < 0) return 0;
  if (p.line >= doc.lines) return doc.length;
  const line = doc.line(p.line + 1);
  return line.from + Math.max(0, Math.min(p.character, line.length));
}

export function rangeFromLsp(doc: Text, r: LspRange): { from: number; to: number } {
  const from = fromLsp(doc, r.start);
  return { from, to: Math.max(from, fromLsp(doc, r.end)) };
}

/** `CompletionItemKind` del protocolo → los tipos que CodeMirror sabe dibujar con icono. */
const KINDS: Record<number, string> = {
  1: "text", 2: "method", 3: "function", 4: "class", 5: "property", 6: "variable", 7: "class",
  8: "interface", 9: "namespace", 10: "property", 11: "constant", 12: "constant", 13: "enum",
  14: "keyword", 15: "text", 16: "constant", 17: "text", 18: "variable", 19: "namespace",
  20: "enum", 21: "constant", 22: "class", 23: "property", 24: "keyword", 25: "type",
};

export function completionType(kind: number | null | undefined): string | undefined {
  return kind == null ? undefined : KINDS[kind];
}

/**
 * Un snippet del protocolo (`$1`, `${1:nombre}`, `${1|a,b|}`, `$0`) en la sintaxis de
 * `snippet()` de CodeMirror, que solo entiende la forma con llaves (`${1}`, `${1:nombre}`).
 *
 * Las variables (`$TM_FILENAME`) no tienen equivalente y se sacan. Una elección queda con su
 * primera opción. Lo que CodeMirror leería como campo sin serlo (`#{`) se escapa.
 */
export function lspSnippetToCm(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\" && i + 1 < text.length) {
      const next = text[i + 1];
      // En CodeMirror `{` y `}` literales se escriben con barra; `$` suelto no hace falta.
      out += next === "}" || next === "{" ? `\\${next}` : next;
      i += 2;
      continue;
    }
    if (c === "#" && text[i + 1] === "{") {
      out += "#\\{";
      i += 2;
      continue;
    }
    if (c === "{" || c === "}") {
      out += `\\${c}`;
      i++;
      continue;
    }
    if (c === "$") {
      const plain = /^\$(\d+)/.exec(text.slice(i));
      if (plain) {
        out += `\${${plain[1]}}`;
        i += plain[0].length;
        continue;
      }
      const field = /^\$\{(\d+)(?::((?:[^}\\]|\\.)*)|\|([^|]*)\|)?\}/.exec(text.slice(i));
      if (field) {
        const [whole, n, placeholder, choice] = field;
        const label = placeholder !== undefined ? lspSnippetToCm(placeholder) : choice !== undefined ? choice.split(",")[0] : "";
        out += label ? `\${${n}:${label}}` : `\${${n}}`;
        i += whole.length;
        continue;
      }
      const variable = /^\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*(?::((?:[^}\\]|\\.)*))?\})/.exec(text.slice(i));
      if (variable) {
        out += variable[1] ? lspSnippetToCm(variable[1]) : "";
        i += variable[0].length;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

const SEVERITY: Record<LspDiagnostic["severity"], Diagnostic["severity"]> = {
  error: "error", warning: "warning", info: "info", hint: "hint",
};

/** Los diagnósticos de un archivo, para `setDiagnostics`. Uno vacío (mismo inicio y fin) se
 *  estira al carácter siguiente: si no, no hay nada que subrayar ni dónde pasar el mouse. */
export function toLintDiagnostics(doc: Text, diagnostics: LspDiagnostic[]): Diagnostic[] {
  return diagnostics.map((d) => {
    let { from, to } = rangeFromLsp(doc, d.range);
    if (from === to) {
      if (to < doc.length && doc.sliceString(to, to + 1) !== "\n") to += 1;
      else if (from > 0 && doc.sliceString(from - 1, from) !== "\n") from -= 1;
    }
    const code = d.code ? `(${d.code})` : "";
    const source = [d.source, code].filter(Boolean).join(" ");
    return { from, to, severity: SEVERITY[d.severity] ?? "info", message: d.message, ...(source ? { source } : {}) };
  });
}

/** Los cambios de un formateo, en el formato de `dispatch({ changes })`. Todos se expresan
 *  contra el documento de antes, que es como los manda el servidor. */
export function editsToChanges(doc: Text, edits: LspTextEdit[]): { from: number; to: number; insert: string }[] {
  return edits
    .map((e) => ({ ...rangeFromLsp(doc, e.range), insert: e.newText }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Lo de adentro de un párrafo: `código`, **negrita**, y los enlaces quedan como su texto
 *  (en el globo no se navega). */
function inline(text: string): string {
  return escape(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

/**
 * El markdown de un hover, como HTML mínimo: bloques de código, código suelto y párrafos.
 * Todo se escapa: el texto viene de un servidor y de los comentarios del código del proyecto.
 */
export function hoverHtml(markdown: string): string {
  const parts: string[] = [];
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let paragraph: string[] = [];
  const flush = () => {
    const text = paragraph.join(" ").trim();
    if (text) parts.push(`<p>${inline(text)}</p>`);
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith(fence[1])) code.push(lines[i++]);
      parts.push(`<pre><code>${escape(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
      flush();
      parts.push("<hr>");
      continue;
    }
    if (!line.trim()) flush();
    else paragraph.push(line.trim());
  }
  flush();
  return parts.join("");
}

/** ¿`path` está adentro de `dir`? Con `/` o `\`, para Windows. */
export function isInside(path: string, dir: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const p = norm(path);
  const d = norm(dir);
  return p === d || p.startsWith(`${d}/`);
}

/** La ruta de `path` relativa a `dir`, con `/`. */
export function relativePath(path: string, dir: string): string {
  const p = path.replace(/\\/g, "/");
  const d = dir.replace(/\\/g, "/").replace(/\/+$/, "");
  return p.startsWith(`${d}/`) ? p.slice(d.length + 1) : p;
}
