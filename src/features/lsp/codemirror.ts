/**
 * El editor hablando con un servidor de lenguaje: subrayados, autocompletado, tipos al pasar
 * el mouse, ir a la definición (F12 o Ctrl+click) y formatear (Shift+Alt+F).
 *
 * Todo depende de `lsp_open`: si ninguna extensión de lenguaje activa atiende el archivo,
 * contesta `null` y el resto queda apagado para ese editor, sin costo. Nada de esto frena el
 * tipeo: los cambios se le pasan al servidor con una espera corta, y un servidor que no
 * contesta o falla se trata como si no hubiera.
 */
import {
  insertCompletionText, pickedCompletion, snippet, type Completion, type CompletionContext, type CompletionResult,
} from "@codemirror/autocomplete";
import { indentUnit } from "@codemirror/language";
import { lintGutter, setDiagnostics } from "@codemirror/lint";
import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, hoverTooltip, keymap, ViewPlugin, type PluginValue, type ViewUpdate } from "@codemirror/view";

import { useViewTabsStore } from "@/features/tabs/viewStore";
import { TERMINAL_FONT } from "@/features/terminal/theme";

import { completionType, editsToChanges, fromLsp, hoverHtml, lspSnippetToCm, rangeFromLsp, toLintDiagnostics, toLsp } from "./convert";
import { lspChange, lspClose, lspCompletion, lspDefinition, lspFormat, lspHover, lspOpen, lspSave } from "./ipc";
import { startLspEvents, useLspStore } from "./store";
import type { LspCompletionItem } from "./types";

/** Cuánto se espera después de la última tecla para pasarle el texto al servidor. */
const CHANGE_DELAY_MS = 250;
/** Lo que, recién escrito, pide sugerencias aunque no haya una palabra empezada. */
const TRIGGERS = [".", ":", ">", "/", "\"", "'", "<", "@"];

const quiet = (e: unknown) => console.debug("[lsp]", e);

/**
 * Los archivos abiertos, contados: el mismo archivo puede estar en dos editores (pantalla
 * dividida) y el servidor lo tiene abierto una sola vez. Se abre con el primero y se cierra
 * con el último.
 */
const opened = new Map<string, { count: number; language: Promise<string | null> }>();

function acquire(cwd: string, path: string, text: string): Promise<string | null> {
  const entry = opened.get(path);
  if (entry) {
    entry.count++;
    return entry.language;
  }
  const language = lspOpen(cwd, path, text).then((r) => r.language, (e) => (quiet(e), null));
  opened.set(path, { count: 1, language });
  return language;
}

function release(path: string): void {
  const entry = opened.get(path);
  if (!entry || --entry.count > 0) return;
  opened.delete(path);
  void entry.language.then((language) => {
    if (language) lspClose(path).catch(quiet);
  });
}

/** Después de guardar: los servidores que miran el disco (cargo check, el build de Java)
 *  recién ahí revisan el proyecto entero. */
export function lspNotifySaved(path: string, text: string): void {
  const entry = opened.get(path);
  if (entry) {
    void entry.language.then((language) => {
      if (language) lspSave(path, text).catch(quiet);
    });
  }
}

class LspView implements PluginValue {
  /** `null` hasta saberlo, y para siempre si nadie atiende este archivo. */
  language: string | null = null;
  readonly ready: Promise<string | null>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: Promise<unknown> | null = null;
  private unsubscribe: (() => void) | null = null;
  private gone = false;

  constructor(private readonly view: EditorView, cwd: string, readonly path: string, gutter: Compartment) {
    startLspEvents();
    this.ready = acquire(cwd, path, view.state.doc.toString());
    void this.ready.then((language) => {
      if (this.gone || !language) return;
      this.language = language;
      view.dispatch({ effects: gutter.reconfigure(lintGutter()) });
      this.show();
      this.unsubscribe = useLspStore.subscribe((s, prev) => {
        if (s.diagnostics[path] !== prev.diagnostics[path]) this.show();
      });
    });
  }

  private show() {
    const list = useLspStore.getState().diagnostics[this.path] ?? [];
    this.view.dispatch(setDiagnostics(this.view.state, toLintDiagnostics(this.view.state.doc, list)));
  }

  update(update: ViewUpdate) {
    if (!update.docChanged) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), CHANGE_DELAY_MS);
  }

  /** Le pasa ya lo que estaba esperando: antes de pedir sugerencias o el tipo de algo, el
   *  servidor tiene que tener el texto de ahora. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      const text = this.view.state.doc.toString();
      this.pending = this.ready.then((language) => (language ? lspChange(this.path, text).catch(quiet) : null));
    }
    await this.pending;
  }

  destroy() {
    this.gone = true;
    if (this.timer) {
      // Lo último que se escribió le llega igual: otro editor del mismo archivo puede seguir.
      void this.flush();
    }
    this.unsubscribe?.();
    release(this.path);
  }
}

function completionItem(item: LspCompletionItem, rank: number, total: number): Completion {
  const text = item.edit?.newText ?? item.insertText ?? item.label;
  return {
    label: item.label,
    type: completionType(item.kind),
    detail: item.detail ?? undefined,
    // El orden del servidor (`sortText`) pesa, pero menos que lo bien que coincide lo tipeado.
    boost: -Math.round((rank * 40) / Math.max(1, total)),
    info: item.documentation
      ? () => {
          const dom = document.createElement("div");
          dom.className = "cm-lsp-doc";
          dom.innerHTML = hoverHtml(item.documentation!);
          return dom;
        }
      : undefined,
    apply: (view, completion, from, to) => {
      let start = from;
      let end = to;
      if (item.edit) {
        // El rango vale para el texto de cuando se pidió; lo tipeado después se reemplaza también.
        start = fromLsp(view.state.doc, item.edit.range.start);
        end = Math.max(to, fromLsp(view.state.doc, item.edit.range.end));
      }
      if (item.isSnippet) {
        snippet(lspSnippetToCm(text))(view, completion, start, end);
        return;
      }
      view.dispatch({
        ...insertCompletionText(view.state, text, start, end),
        userEvent: "input.complete",
        annotations: pickedCompletion.of(completion),
      });
    },
  };
}

/** El soporte de lenguaje para el editor de `path`, en el workspace `cwd`. */
export function lspSupport({ cwd, path }: { cwd: string; path: string }): Extension {
  const gutter = new Compartment();
  const plugin = ViewPlugin.define((view) => new LspView(view, cwd, path, gutter));

  /** El plugin, si este archivo tiene servidor. */
  const active = async (view: EditorView | undefined): Promise<LspView | null> => {
    const p = view?.plugin(plugin);
    if (!p || !(await p.ready)) return null;
    await p.flush();
    return p;
  };

  const complete = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const word = ctx.matchBefore(/[\w$]+$/);
    const before = ctx.state.sliceDoc(ctx.pos - 1, ctx.pos);
    const trigger = !word && TRIGGERS.includes(before) ? before : undefined;
    if (!ctx.explicit && !word && !trigger) return null;
    if (!(await active(ctx.view))) return null;
    const { line, character } = toLsp(ctx.state.doc, ctx.pos);
    const list = await lspCompletion(path, line, character, trigger).catch((e) => (quiet(e), null));
    if (!list || ctx.aborted || list.items.length === 0) return null;
    const sorted = [...list.items].sort((a, b) => (a.sortText ?? a.label).localeCompare(b.sortText ?? b.label));
    return {
      from: word ? word.from : ctx.pos,
      options: sorted.map((item, i) => completionItem(item, i, sorted.length)),
      // Con una lista incompleta, cada letra nueva vuelve a preguntar.
      validFor: list.incomplete ? undefined : /^[\w$]*$/,
    };
  };

  const goToDefinition = async (view: EditorView, pos: number) => {
    if (!(await active(view))) return;
    const { line, character } = toLsp(view.state.doc, pos);
    const locations = await lspDefinition(path, line, character).catch((e) => (quiet(e), []));
    const target = locations[0];
    if (!target) return;
    if (target.path === path) {
      const at = fromLsp(view.state.doc, target.range.start);
      view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
      view.focus();
    } else {
      // `reveal` cuenta la línea desde 1 y la columna desde 0, como el buscador.
      useViewTabsStore.getState().openFile(cwd, target.path, { line: target.range.start.line + 1, column: target.range.start.character });
    }
  };

  const format = async (view: EditorView) => {
    if (!(await active(view))) return;
    const before = view.state.doc;
    const insertSpaces = !view.state.facet(indentUnit).includes("\t");
    const edits = await lspFormat(path, view.state.tabSize, insertSpaces).catch((e) => (quiet(e), []));
    // Si se siguió escribiendo mientras tanto, los cambios ya no calzan: mejor no aplicarlos.
    if (edits.length === 0 || view.state.doc !== before) return;
    view.dispatch({ changes: editsToChanges(before, edits), userEvent: "format" });
  };

  const isOn = (view: EditorView) => view.plugin(plugin)?.language != null;

  return [
    plugin,
    gutter.of([]),
    EditorState.languageData.of(() => [{ autocomplete: complete }]),
    hoverTooltip(async (view, pos) => {
      if (!(await active(view))) return null;
      const { line, character } = toLsp(view.state.doc, pos);
      const hover = await lspHover(path, line, character).catch((e) => (quiet(e), null));
      if (!hover?.contents.trim()) return null;
      const { from, to } = hover.range ? rangeFromLsp(view.state.doc, hover.range) : { from: pos, to: pos };
      return {
        pos: from,
        end: to,
        above: true,
        create: () => {
          const dom = document.createElement("div");
          dom.className = "cm-lsp-hover";
          dom.innerHTML = hoverHtml(hover.contents);
          return { dom };
        },
      };
    }, { hoverTime: 350 }),
    Prec.high(keymap.of([
      { key: "F12", run: (view) => isOn(view) && (void goToDefinition(view, view.state.selection.main.head), true) },
      { key: "Shift-Alt-f", run: (view) => isOn(view) && (void format(view), true) },
    ])),
    EditorView.domEventHandlers({
      // Ctrl+click (Cmd en macOS) va a la definición. Sin servidor, sigue siendo lo de
      // CodeMirror: sumar un cursor.
      mousedown: (event, view) => {
        if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || !isOn(view)) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos == null) return false;
        event.preventDefault();
        void goToDefinition(view, pos);
        return true;
      },
    }),
    lspTheme,
  ];
}

const lspTheme = EditorView.baseTheme({
  ".cm-lsp-hover, .cm-lsp-doc": {
    maxWidth: "560px",
    maxHeight: "320px",
    overflow: "auto",
    padding: "6px 10px",
    fontSize: "12px",
    lineHeight: "1.5",
  },
  ".cm-lsp-hover p, .cm-lsp-doc p": { margin: "4px 0" },
  ".cm-lsp-hover pre, .cm-lsp-doc pre": {
    margin: "2px 0 6px",
    fontFamily: TERMINAL_FONT,
    fontSize: "12px",
    whiteSpace: "pre-wrap",
  },
  ".cm-lsp-hover code, .cm-lsp-doc code": { fontFamily: TERMINAL_FONT },
  ".cm-lsp-hover p code, .cm-lsp-doc p code": {
    padding: "0 3px",
    borderRadius: "3px",
    backgroundColor: "rgba(127,127,127,0.16)",
  },
  ".cm-lsp-hover hr, .cm-lsp-doc hr": { border: "none", borderTop: "1px solid rgba(127,127,127,0.25)", margin: "6px 0" },
});
