import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  Alert, Button, DocumentIcon, EmptyState, FolderIcon, SaveIcon, SegmentedControl, Skeleton, Tooltip,
} from "neogestify-ui-components";

import { repoInfo } from "@/features/explorer/ipc";
import { scmFileAt } from "@/features/scm/ipc";
import { useViewTabsStore } from "@/features/tabs/viewStore";
import { relativeTo, type FileView } from "@/features/tabs/viewTabs";

import { lspNotifySaved } from "@/features/lsp/codemirror";

import { CodeEditor, type EditorHandle } from "./CodeEditor";
import { fileStat, readFile, writeFile, type FileContent } from "./ipc";
import { isMarkdownPath, rememberMarkdownPreview } from "./markdown";
import { isDiagramPath } from "@/features/diagram/store";
import { deckDirOf, isDeckFile } from "@/features/slides/deck";

// Diferida: el render de Markdown (con su parser de HTML) solo se baja la primera vez que
// alguien pide una vista previa, no en el arranque de la app.
const MarkdownPreview = lazy(() => import("./MarkdownPreview"));
// Ídem el editor de diagramas (React Flow y ELK).
const DiagramEditor = lazy(() => import("@/features/diagram/DiagramEditor").then((m) => ({ default: m.DiagramEditor })));
const SlidesView = lazy(() => import("@/features/slides/SlidesView").then((m) => ({ default: m.SlidesView })));

/** Cada cuánto se mira si otro cambió el archivo. Solo en la tab visible. */
const WATCH_MS = 2000;

type Banner = "changed" | "conflict" | "deleted" | null;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Un archivo abierto como tab.
 *
 * El disco manda: los agentes escriben ahí todo el tiempo. Mientras la tab está a la vista
 * se vigila el archivo; si cambió y no hay nada sin guardar, se recarga solo. Si hay
 * cambios sin guardar no se pisa nada — se avisa, y guardar pide confirmación explícita
 * para sobrescribir lo que escribió otro.
 *
 * `active`: se está viendo (se vigila el disco). `focused`: además es la del grupo enfocado,
 * la que recibe el teclado — con la pantalla dividida se ven varias y el foco va a una.
 */
export function FileTab({ view, active, focused = active }: { view: FileView; active: boolean; focused?: boolean }) {
  const { t } = useTranslation();
  const updateView = useViewTabsStore((s) => s.updateView);
  const [content, setContent] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<Banner>(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState<string | null>(null);
  const editor = useRef<EditorHandle | null>(null);
  const mtime = useRef<number | null>(null);
  const dirty = useRef(false);
  /** Un cambio en disco que el usuario ya decidió ignorar: no se vuelve a avisar. */
  const ignoredMtime = useRef<number | null>(null);
  /** La versión del índice de git, para las marcas de cambios al margen. */
  const [baseline, setBaseline] = useState<string | null>(null);
  /** Dónde está el archivo dentro de su repo. `null` = fuera de git; sin resolver todavía
   *  mientras es `undefined`. */
  const inRepo = useRef<{ root: string; rel: string } | null | undefined>(undefined);

  const markdown = isMarkdownPath(view.path);
  const preview = markdown && !!view.preview && content?.kind === "text";
  // Un `.diagram.json` se abre como diagrama salvo que se pida el JSON (`preview: false`).
  // Ídem el deck.json de una presentación: se ve la presentación.
  const deckFile = isDeckFile(view.path);
  const diagramFile = isDiagramPath(view.path) || deckFile;
  const diagramMode = diagramFile && view.preview !== false && content?.kind === "text";
  const previewRef = useRef(preview);
  previewRef.current = preview;
  /** El texto que muestra la vista previa: el del editor, con lo que no se guardó. */
  const [previewSource, setPreviewSource] = useState<string | null>(null);

  const setDirty = useCallback((next: boolean) => {
    if (dirty.current === next) return;
    dirty.current = next;
    // Editarla la deja fija (VS Code): sus cambios no pueden irse con el próximo archivo.
    updateView(view.id, next ? { dirty: true, transient: false } : { dirty: false });
  }, [updateView, view.id]);

  const load = useCallback(async (intoEditor: boolean) => {
    const next = await readFile(view.path);
    if (next.kind === "text") {
      mtime.current = next.mtime;
      if (intoEditor && editor.current) editor.current.setDoc(next.content);
      else setContent(next);
      // Un agente reescribió el documento mientras se lee: la vista previa lo acompaña.
      if (previewRef.current) setPreviewSource(next.content);
    } else {
      setContent(next);
    }
    setDirty(false);
    setBanner(null);
    setError(null);
  }, [view.path, setDirty]);

  // Mover o renombrar el archivo desde el árbol cambia la ruta, no el contenido: con
  // cambios sin guardar, releerlo los tiraría. Se sigue editando y se guarda en la nueva.
  const loadedPath = useRef<string | null>(null);
  useEffect(() => {
    inRepo.current = undefined;
    const moved = loadedPath.current !== null && loadedPath.current !== view.path;
    loadedPath.current = view.path;
    if (moved && dirty.current) return;
    load(false).catch((e) => setError(String(e)));
  }, [load, view.path]);

  /** Relee la versión del índice. Cambia sin que el archivo cambie: preparar o descartar
   *  desde el panel, un commit de un agente. Por eso se relee junto con el vigilante. */
  const loadBaseline = useCallback(async () => {
    if (inRepo.current === undefined) {
      const dir = view.path.replace(/[\\/][^\\/]*$/, "");
      const info = await repoInfo(dir).catch(() => null);
      inRepo.current = info?.root ? { root: info.root, rel: relativeTo(view.path, info.root) } : null;
    }
    const where = inRepo.current;
    // Un archivo sin seguimiento no está en el índice: `null`, y no se marca nada (VS Code
    // tampoco pinta entero de verde un archivo nuevo).
    const next = where ? await scmFileAt(where.root, where.rel, "INDEX").catch(() => null) : null;
    setBaseline((prev) => (prev === next ? prev : next));
  }, [view.path]);

  useEffect(() => {
    if (active && content?.kind === "text") loadBaseline();
  }, [active, content?.kind, loadBaseline]);

  const save = useCallback(async (overwrite = false) => {
    if (!editor.current || saving) return;
    setSaving(true);
    try {
      const text = editor.current.getDoc();
      const outcome = await writeFile(view.path, text, overwrite ? null : mtime.current);
      if (outcome.kind === "conflict") {
        setBanner("conflict");
      } else {
        lspNotifySaved(view.path, text);
        mtime.current = outcome.mtime;
        ignoredMtime.current = null;
        setDirty(false);
        setBanner(null);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }, [saving, view.path, setDirty]);

  useEffect(() => {
    if (!active || content?.kind !== "text") return;
    const id = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      loadBaseline();
      const stat = await fileStat(view.path).catch(() => undefined);
      if (stat === undefined) return;
      if (stat === null) {
        setBanner("deleted");
        return;
      }
      if (mtime.current === null || stat.mtime === mtime.current || stat.mtime === ignoredMtime.current) return;
      if (dirty.current) setBanner((b) => (b === "conflict" ? b : "changed"));
      else load(true).catch((e) => setError(String(e)));
    }, WATCH_MS);
    return () => clearInterval(id);
  }, [active, content?.kind, view.path, load, loadBaseline]);

  // Volver a la tab es para escribir en ella. En vista previa no: el editor está debajo, y
  // lo que se tipeara iría a un documento que no se ve.
  useEffect(() => {
    if (!focused || preview || diagramMode) return;
    const frame = requestAnimationFrame(() => editor.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focused, preview, diagramMode]);

  // Al pasar a la vista previa se toma lo que hay en el editor en ese momento.
  useEffect(() => {
    if (!preview) return;
    setPreviewSource(editor.current?.getDoc() ?? (content?.kind === "text" ? content.content : ""));
    // `content` queda afuera: solo importa al entrar; los cambios de disco llegan por `load`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview]);

  // Un salto a una línea (desde el buscador) es para ver el código.
  useEffect(() => {
    if (view.reveal && view.preview) updateView(view.id, { preview: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.reveal?.nonce]);

  const setMode = async (mode: string) => {
    const next = mode === "preview";
    if (diagramFile) {
      // El JSON editado a mano se guarda antes de dibujarlo; y al volver al código se relee,
      // que el diagrama lo pudo haber cambiado.
      if (next && dirty.current) await save();
      else if (!next && !dirty.current) await load(true).catch((e) => setError(String(e)));
      updateView(view.id, { preview: next });
      if (!next) requestAnimationFrame(() => editor.current?.focus());
      return;
    }
    rememberMarkdownPreview(next);
    updateView(view.id, { preview: next });
    if (!next) requestAnimationFrame(() => editor.current?.focus());
  };

  const rel = relativeTo(view.path, view.cwd);

  return (
    <div className="flex flex-col h-full min-h-0 bg-gray-50 dark:bg-surface">
      <div className="flex items-center gap-2 h-8 shrink-0 pl-4 pr-2 border-b border-gray-200 dark:border-white/7">
        <span className="flex-1 min-w-0 truncate font-mono text-[11px] text-gray-500 dark:text-white/40" title={view.path}>
          {rel}
        </span>
        {(markdown || diagramFile) && content?.kind === "text" && (
          <SegmentedControl
            size="sm"
            aria-label={t("editor.view.label")}
            value={preview || diagramMode ? "preview" : "code"}
            onChange={(mode) => void setMode(mode)}
            options={[
              { value: "code", label: t("editor.view.code") },
              { value: "preview", label: t(deckFile ? "editor.view.slides" : diagramFile ? "editor.view.diagram" : "editor.view.preview") },
            ]}
          />
        )}
        {markdown && content?.kind === "text" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={exporting}
            title={t("doc.exportPdf")}
            onClick={async () => {
              // Lo que se exporta es lo del disco: con cambios sin guardar, se guardan antes.
              setExporting(true);
              try {
                if (dirty.current) await save();
                const { exportDocPdf } = await import("@/features/docs/export");
                const out = await exportDocPdf(view.path, view.cwd);
                setExported(out.split(/[\\/]/).pop() ?? out);
                setTimeout(() => setExported(null), 5000);
              } catch (e) {
                setError(String(e));
              } finally {
                setExporting(false);
              }
            }}
          >
            {exporting ? t("doc.exporting") : exported ? t("doc.exported", { file: exported }) : "PDF"}
          </Button>
        )}
        {view.dirty && (
          <Button size="sm" variant="primary" onClick={() => save()} disabled={saving}>
            <SaveIcon className="w-3.5 h-3.5" />
            {t("editor.save")}
          </Button>
        )}
        <Tooltip content={t("explorer.reveal")} placement="bottom">
          <Button
            variant="icon"
            onClick={() => revealItemInDir(view.path).catch(console.error)}
            aria-label={t("explorer.reveal")}
            className="cc-t flex items-center justify-center w-6 h-6 p-0 rounded-md
              text-gray-400 dark:text-white/35 hover:text-gray-700 dark:hover:text-white
              hover:bg-gray-200 dark:hover:bg-white/10"
          >
            <FolderIcon className="w-3.5 h-3.5" />
          </Button>
        </Tooltip>
      </div>

      {banner && (
        <div className="flex items-center gap-2 shrink-0 px-4 py-1.5 text-[11.5px]
          bg-amber-50 text-amber-800 border-b border-amber-200
          dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/20">
          <span className="flex-1 min-w-0">{t(`editor.banner.${banner}`)}</span>
          {banner !== "deleted" && (
            <Button size="sm" variant="outline" onClick={() => load(true).catch((e) => setError(String(e)))}>
              {t("editor.reload")}
            </Button>
          )}
          {banner === "conflict" && (
            <Button size="sm" variant="danger" onClick={() => save(true)}>{t("editor.overwrite")}</Button>
          )}
          {banner === "changed" && (
            <Button size="sm" variant="ghost" onClick={async () => {
              const stat = await fileStat(view.path).catch(() => null);
              ignoredMtime.current = stat?.mtime ?? null;
              setBanner(null);
            }}>
              {t("editor.keepMine")}
            </Button>
          )}
        </div>
      )}

      {error && <div className="shrink-0 px-4 pt-3"><Alert variant="danger">{error}</Alert></div>}

      <div className="relative flex-1 min-h-0">
        {content === null ? (
          !error && (
            <div className="flex flex-col gap-2 p-5">
              {[40, 65, 55, 70, 30].map((w, i) => <Skeleton key={i} variant="text" height={12} width={`${w}%`} />)}
            </div>
          )
        ) : content.kind === "text" ? (
          <CodeEditor
            path={view.path}
            cwd={view.cwd}
            doc={content.content}
            onDirty={() => setDirty(true)}
            onSave={() => save()}
            reveal={view.reveal}
            handleRef={editor}
            baseline={baseline}
            changeLabels={{
              before: t("editor.changes.before"),
              revert: t("editor.changes.revert"),
              close: t("editor.changes.close"),
              added: t("editor.changes.added"),
            }}
          />
        ) : content.kind === "image" ? (
          <div className="flex items-center justify-center h-full p-6 overflow-auto
            bg-[length:20px_20px] bg-[repeating-conic-gradient(rgba(127,127,127,0.12)_0_25%,transparent_0_50%)]">
            <img src={content.dataUrl} alt={view.title} className="max-w-full max-h-full object-contain shadow-lg" />
          </div>
        ) : (
          <EmptyState
            className="m-auto pt-16"
            icon={<DocumentIcon className="w-8 h-8" />}
            title={t(content.kind === "binary" ? "editor.binary" : "editor.tooLarge")}
            description={formatBytes(content.size)}
            action={
              <Button size="sm" variant="outline" onClick={() => openPath(view.path).catch(console.error)}>
                {t("editor.openExternal")}
              </Button>
            }
          />
        )}
        {/* Encima del editor, que sigue montado debajo: al volver a Código están el deshacer,
            el cursor y el scroll como se dejaron. */}
        {preview && (
          <div className="absolute inset-0">
            <Suspense fallback={<PreviewSkeleton />}>
              <MarkdownPreview source={previewSource ?? content.content} path={view.path} cwd={view.cwd} />
            </Suspense>
          </div>
        )}
        {diagramMode && (
          <div className="absolute inset-0">
            <Suspense fallback={<PreviewSkeleton />}>
              {deckFile ? <SlidesView dir={deckDirOf(view.path)!} thumbnails /> : <DiagramEditor path={view.path} />}
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}

function PreviewSkeleton() {
  return (
    <div className="flex flex-col gap-2 h-full p-8 bg-white dark:bg-surface">
      {[35, 80, 70, 75, 45].map((w, i) => <Skeleton key={i} variant="text" height={12} width={`${w}%`} />)}
    </div>
  );
}
