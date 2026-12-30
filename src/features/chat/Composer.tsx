import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AddIcon, Button, ChevronDownIcon, CloseIcon, Dropdown, Kbd, Tooltip, type DropdownItem,
} from "neogestify-ui-components";
import { useShallow } from "zustand/react/shallow";

import { dropText } from "@/features/explorer/paths";
import type { Tab } from "@/features/tabs/types";

import { registerComposer } from "./bridge";
import { chatCaps } from "./harness";
import { agentEfforts, chatModels } from "./ipc";

import {
  mergeCommands, modelChoices, nextMode, promptHistory, modelLabel, modelShownAs, slashAction, slashMenu, slashQuery, type BuiltinCommand,
  type CommandSet, type SlashEntry,
} from "./message";
import { loadCommands, loadContextWindow, loadSeenModels } from "./prefs";
import { ContextMeter } from "./ContextMeter";
import { useDescribedCommands } from "./slashCommands";
import { applyMention, mentionQuery, rankFiles, useProjectFiles } from "./fileMention";
import { switchToTerminal } from "./switchMode";
import { sendWhenReady } from "@/features/terminal/terminalRegistry";
import { useChatStore } from "./store";
import { EFFORTS, type Effort, type ImageAttachment, type PermissionMode } from "./types";

const MODES: PermissionMode[] = ["default", "acceptEdits", "plan", "bypassPermissions"];

/** Una imagen del portapapeles (o soltada), lista para la API. */
function readImage(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({ name: file.name || "imagen", mediaType: file.type, data: url.slice(url.indexOf(",") + 1) });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * Lo que reemplaza a la entrada de la TUI: un input que crece, el menú de `/` y, abajo, los
 * comandos que en la TUI se escriben y acá son componentes (modelo, modo de permisos,
 * compactar, conversación nueva).
 *
 * Enter manda y Shift+Enter baja de línea. Mientras el agente trabaja, lo que se manda
 * queda en cola y sale cuando termina; Detener corta el turno.
 */
export function Composer({ tab, isActive }: { tab: Tab; isActive: boolean }) {
  const { t } = useTranslation();
  const tabId = tab.id;
  // Solo lo que el input usa, comparado campo por campo: suscripto al estado entero, se
  // redibujaba (menús incluidos) con cada pedacito de texto que escribía el agente.
  const fallback = useRef(useChatStore.getState().get(tabId)).current;
  const c = useChatStore(useShallow((s) => {
    const cur = s.chats[tabId] ?? fallback;
    return {
      info: cur.chat.info, draft: cur.draft, effort: cur.effort, images: cur.images, mode: cur.mode,
      model: cur.model, queue: cur.queue, running: cur.running, starting: cur.starting,
      context: cur.chat.context,
    };
  }));
  const store = useChatStore.getState();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [menuIndex, setMenuIndex] = useState(0);
  /** Dónde está el cursor: el menú de `@` sale de lo escrito justo antes. */
  const [caret, setCaret] = useState(0);
  /** El `@` (por dónde empieza) cuyo menú se cerró con Escape: no se vuelve a abrir solo. */
  const [mentionClosed, setMentionClosed] = useState<number | null>(null);
  /** Recorriendo con ↑/↓ lo que ya se mandó: en cuál está, y lo que había escrito antes de
   *  empezar (vuelve al pasar el último). `null` = escribiendo. */
  const [histPos, setHistPos] = useState<number | null>(null);
  const beforeHistory = useRef("");
  const [modelOpen, setModelOpen] = useState(false);
  const [modeOpen, setModeOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [effortOpen, setEffortOpen] = useState(false);
  // Los niveles los dice la TUI instalada (`--help`), no una lista de acá: cambian con su
  // versión, y con el modelo la CLI ajusta sola el que no corresponda.
  const [efforts, setEfforts] = useState<Effort[]>([]);
  const busy = c.running || c.starting;

  useEffect(() => (ref.current ? registerComposer(tabId, ref.current) : undefined), [tabId]);
  // Crece con lo escrito hasta el tope del CSS. Se vuelve a medir también al activarse la
  // tab: estando oculta, `scrollHeight` es 0 y la medida no sirve.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = el.scrollHeight > 0 ? `${el.scrollHeight}px` : "";
  }, [c.draft, isActive]);
  useEffect(() => {
    if (isActive) ref.current?.focus();
  }, [isActive]);
  // El latido al cambiar de esfuerzo: se enciende con el cambio y se apaga solo. Ver
  // `cc-effort-pulse` en `App.css`.
  const [pulse, setPulse] = useState(false);
  const firstEffort = useRef(true);
  useEffect(() => {
    if (firstEffort.current) {
      // Al abrir la tab no late: eso no es un cambio, es lo que ya estaba elegido.
      firstEffort.current = false;
      return;
    }
    if (!c.effort) return;
    setPulse(true);
    // Tres latidos: el tope sale del ritmo del nivel, así el lento no se corta a la mitad.
    const beat = Number.parseInt(EFFORT_TONE[c.effort].beat, 10) || 620;
    const id = window.setTimeout(() => setPulse(false), beat * 3 + 150);
    return () => window.clearTimeout(id);
  }, [c.effort]);

  useEffect(() => {
    let stale = false;
    agentEfforts(tab.agentId)
      .then((levels) => {
        if (!stale) setEfforts(levels.filter((l): l is Effort => (EFFORTS as string[]).includes(l)));
      })
      .catch(console.error);
    return () => { stale = true; };
  }, [tab.agentId]);

  // Los comandos los dice la CLI: descritos (su pedido `initialize`) y por nombre en el
  // `init` de cada turno, que es además quien avisa cuáles son solo de su consola. Antes
  // del primer turno, los que se vieron en esta carpeta.
  const caps = chatCaps(tab.agentId);
  const described = useDescribedCommands(tab, caps.commands);
  const commands = useMemo<CommandSet>(() => {
    // Las demás CLIs no dicen sus comandos: el menú tiene los de la app, y lo demás que
    // empiece con `/` se le manda tal cual.
    if (!caps.commands) return { known: mergeCommands([], []), terminal: [] };
    const seen = c.info ? { slash: c.info.slashCommands, terminal: c.info.terminalCommands } : loadCommands(tab.cwd);
    return { known: mergeCommands(described, seen.slash), terminal: seen.terminal };
  }, [c.info, tab.cwd, described, caps.commands]);

  const query = slashQuery(c.draft);
  const menu = useMemo(() => (query === null ? [] : slashMenu(query, commands)), [query, commands]);

  // `@`: los archivos del proyecto, como en Claude Code.
  const at = query === null ? mentionQuery(c.draft, Math.min(caret, c.draft.length)) : null;
  const mentionOpen = at !== null && at.start !== mentionClosed;
  const files = useProjectFiles(tab.cwd, mentionOpen);
  const fileMenu = useMemo(
    () => (mentionOpen && at ? rankFiles(files, at.query, 30) : []),
    // `at` cambia de objeto en cada render: cuentan su consulta y dónde empieza.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [files, mentionOpen, at?.query, at?.start]
  );
  const options = menu.length > 0 ? menu.length : fileMenu.length;
  useEffect(() => setMenuIndex(0), [query, at?.query]);

  const pickFile = (path: string) => {
    if (!at) return;
    const next = applyMention(c.draft, at, Math.min(caret, c.draft.length), path);
    store.setDraft(tabId, next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const runBuiltin = (name: BuiltinCommand, args: string) => {
    if (name === "btw" && !args) {
      // Sin pregunta no hay nada al margen que preguntar: se deja escrito para seguir.
      store.setDraft(tabId, "/btw ");
      ref.current?.focus();
      return;
    }
    store.setDraft(tabId, "");
    if (name === "clear") void store.newConversation(tabId);
    else if (name === "btw") store.askSide(tabId, args);
    else if (name === "model") {
      // Cualquier nombre vale: `--model` acepta los alias y los nombres completos, así que
      // un modelo que la app no conoce igual se puede usar.
      if (args) store.setModel(tabId, args === "default" ? null : args);
      else setModelOpen(true);
    } else if (name === "effort") {
      if (args) {
        const level = args.toLowerCase();
        if (level === "default") store.setEffort(tabId, null);
        else if ((efforts as string[]).includes(level)) store.setEffort(tabId, level as Effort);
        else store.notice(tabId, "info", t("chat.effort.unknown", { level: args, levels: efforts.join(", ") }));
      } else setEffortOpen(true);
    } else if (name === "mode") setModeOpen(true);
  };

  const submit = () => {
    const text = c.draft;
    if (!text.trim() && c.images.length === 0) return;
    const action = slashAction(text, commands);
    if (action.kind === "builtin") return runBuiltin(action.name, action.args);
    if (action.kind === "console") return openInConsole(text.trim());
    store.send(tabId, { text, images: c.images });
    store.setDraft(tabId, "");
    for (let i = c.images.length - 1; i >= 0; i--) store.removeImage(tabId, i);
  };

  /**
   * Un comando que solo existe en la consola (`/resume`, `/rewind`, `/config`…): se pasa la
   * tab a la consola, con la misma sesión, y se escribe ahí apenas la TUI arranca. Así
   * ninguno queda fuera de alcance aunque el chat no tenga cómo mostrarlo.
   */
  const openInConsole = (line: string) => {
    store.setDraft(tabId, "");
    void switchToTerminal(tab).then(() => sendWhenReady(tabId, line)).catch(console.error);
  };

  const pick = (entry: SlashEntry) => {
    if (entry.kind === "app") return runBuiltin(entry.name as BuiltinCommand, "");
    // Sin argumentos no hay nada más que escribir: se corre ya, como en la TUI.
    if (!entry.argumentHint) {
      if (entry.kind === "console") return openInConsole(`/${entry.name}`);
      store.setDraft(tabId, "");
      store.send(tabId, { text: `/${entry.name}`, images: [] });
      return;
    }
    // Con argumentos se deja escrito para completarlos.
    store.setDraft(tabId, `/${entry.name} `);
    ref.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (options > 0) {
      if (e.key === "ArrowDown") { e.preventDefault(); setMenuIndex((i) => (i + 1) % options); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setMenuIndex((i) => (i - 1 + options) % options); return; }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        if (menu.length > 0) pick(menu[Math.min(menuIndex, menu.length - 1)]!);
        else pickFile(fileMenu[Math.min(menuIndex, fileMenu.length - 1)]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (menu.length > 0) store.setDraft(tabId, "");
        else if (at) setMentionClosed(at.start);
        return;
      }
    }
    // Shift+Tab: el modo de permisos, como en Claude Code.
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      store.setMode(tabId, nextMode(c.mode));
      return;
    }
    // ↑ en la primera línea y ↓ en la última recorren lo ya mandado, como en la TUI; en
    // el medio de un texto de varias líneas mueven el cursor como siempre.
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const el = e.currentTarget;
      const up = e.key === "ArrowUp";
      const edge = up ? !el.value.slice(0, el.selectionStart).includes("\n") : !el.value.slice(el.selectionEnd).includes("\n");
      const history = promptHistory(useChatStore.getState().get(tabId).chat.items);
      if (edge && history.length > 0 && (up || histPos !== null)) {
        e.preventDefault();
        if (histPos === null) beforeHistory.current = c.draft;
        const pos = up ? Math.max(0, (histPos ?? history.length) - 1) : histPos! + 1;
        if (pos >= history.length) {
          setHistPos(null);
          store.setDraft(tabId, beforeHistory.current);
        } else {
          setHistPos(pos);
          store.setDraft(tabId, history[pos]!);
        }
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      setHistPos(null);
      submit();
    }
    if (e.key === "Escape" && busy) {
      e.preventDefault();
      void store.stop(tabId);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) return;
    e.preventDefault();
    Promise.all(files.map(readImage)).then((imgs) => store.addImages(tabId, imgs)).catch(console.error);
  };

  const attach = async () => {
    const picked = await openDialog({ multiple: true, defaultPath: tab.cwd }).catch(() => null);
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (paths.length === 0) return;
    const text = dropText(paths.map((path) => ({ path, isDir: false })), tab.cwd, false);
    if (!text) return;
    store.setDraft(tabId, c.draft && !/\s$/.test(c.draft) ? `${c.draft} ${text}` : `${c.draft}${text}`);
    ref.current?.focus();
  };

  // La lista sale del catálogo de la CLI instalada y de lo que se vio correr: un modelo
  // nuevo aparece solo, con su versión, sin tocar código. Ver `modelChoices`.
  const [known, setKnown] = useState<{ id: string; name: string | null }[]>([]);
  useEffect(() => {
    let stale = false;
    chatModels(tab.accountId ?? null, tab.agentId)
      .then((list) => { if (!stale) setKnown(list); })
      .catch(console.error);
    return () => { stale = true; };
  }, [tab.accountId, tab.agentId]);
  const models = useMemo(
    () => modelChoices(known, loadSeenModels(tab.cwd)),
    // `c.info`: al llegar el `init` puede haber aparecido un modelo nuevo en la lista.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [known, tab.cwd, c.info]
  );
  const modelItems: DropdownItem[] = [
    { id: "", label: twoLines(t("chat.model.default"), t("chat.model.defaultHint")), onSelect: () => store.setModel(tabId, null) },
    ...models.map((m) => ({
      id: m.id,
      label: m.label,
      onSelect: () => store.setModel(tabId, m.id),
    })),
    {
      id: "__other",
      label: twoLines(t("chat.model.other"), t("chat.model.otherHint")),
      separatorBefore: true,
      onSelect: () => {
        store.setDraft(tabId, "/model ");
        ref.current?.focus();
      },
    },
  ];
  const effortItems: DropdownItem[] = [
    { id: "", label: t("chat.effort.default"), onSelect: () => store.setEffort(tabId, null) },
    ...efforts.map((level) => ({
      id: level,
      label: twoLines(t(`chat.effort.${level}`), t(`chat.effort.${level}Desc`)),
      onSelect: () => store.setEffort(tabId, level),
    })),
  ];
  const modeItems: DropdownItem[] = MODES.map((mode) => ({
    id: mode,
    label: (
      <span className="flex flex-col whitespace-normal">
        <span>{t(`chat.mode.${mode}`)}</span>
        <span className="text-[10.5px] opacity-60">{t(`chat.mode.${mode}Desc`)}</span>
      </span>
    ),
    danger: mode === "bypassPermissions",
    separatorBefore: mode === "bypassPermissions",
    onSelect: () => store.setMode(tabId, mode),
  }));
  const modelShown = c.model
    ? modelShownAs(c.model, models)
    : modelLabel(c.info?.model ?? null) ?? t("chat.model.label");

  // Nombre corto arriba y para qué sirve abajo, como el menú de modos: "Resumir la
  // conversación para liberar contexto" como etiqueta es una frase, no una opción.
  const moreItems: DropdownItem[] = [
    { id: "btw", label: twoLines(t("chat.btw"), t("chat.cmd.btw")), onSelect: () => runBuiltin("btw", "") },
    { id: "compact", label: twoLines(t("chat.compact"), t("chat.cmd.compact")), onSelect: () => store.send(tabId, { text: "/compact", images: [] }) },
    { id: "clear", label: twoLines(t("chat.newConversation"), t("chat.cmd.clear")), onSelect: () => runBuiltin("clear", "") },
  ];

  // Los controles de abajo del input son del MISMO rango que el input: no son botones de
  // acción, son el estado con el que se va a mandar (modelo, modo) y lo que se puede
  // agregar. Por eso van planos, sin borde ni fondo propio, y solo se dibujan al pasarles
  // por encima. Lo único con peso visual es mandar, que es la acción.
  const chip = `cc-t h-7 px-2 rounded-lg text-[11.5px] font-medium flex items-center gap-1.5
    text-gray-600 dark:text-white/55
    hover:bg-gray-100 dark:hover:bg-white/[0.07] hover:text-gray-900 dark:hover:text-white`;
  const iconBtn = `cc-t w-7 h-7 rounded-lg flex items-center justify-center shrink-0
    text-gray-500 dark:text-white/50
    hover:bg-gray-100 dark:hover:bg-white/[0.07] hover:text-gray-900 dark:hover:text-white`;
  const canSend = c.draft.trim().length > 0 || c.images.length > 0;
  const tone = c.effort ? EFFORT_TONE[c.effort] : null;

  return (
    <div className="shrink-0 bg-white dark:bg-surface">
      <div className="relative w-full px-5 lg:px-8 pt-1 pb-3 flex flex-col gap-1.5">
        {menu.length > 0 && (
          <div role="listbox" className="absolute left-5 lg:left-8 right-5 lg:right-8 max-w-2xl bottom-full mb-1 z-20 max-h-80 overflow-y-auto
            rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-surface-raised shadow-xl py-1">
            {menu.map((entry, i) => (
              <Button key={entry.name} variant="custom" role="option" aria-selected={i === menuIndex}
                ref={i === menuIndex ? (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                onMouseEnter={() => setMenuIndex(i)}
                onClick={() => pick(entry)}
                title={entry.description || undefined}
                className={`w-full flex items-center gap-2 px-3 h-8 text-left text-[12px]
                  ${i === menuIndex ? "bg-accent-50 dark:bg-accent-500/15" : ""}`}>
                <span className="shrink-0 font-mono text-gray-800 dark:text-gray-100">/{entry.name}</span>
                {entry.argumentHint && (
                  <span className="shrink-0 max-w-[40%] truncate font-mono text-[11px] text-gray-400 dark:text-white/30">
                    {entry.argumentHint}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-[11px] text-gray-500 dark:text-white/45">
                  {entry.kind === "app" ? t(`chat.cmd.${entry.name}`) : entry.description || t("chat.cmd.agent")}
                </span>
                {entry.kind === "console" && (
                  <span className="shrink-0 px-1.5 rounded text-[10px] bg-gray-100 text-gray-500 dark:bg-white/10 dark:text-white/50">
                    {t("chat.cmd.console")}
                  </span>
                )}
              </Button>
            ))}
          </div>
        )}

        {menu.length === 0 && fileMenu.length > 0 && (
          <div role="listbox" className="absolute left-5 lg:left-8 right-5 lg:right-8 max-w-2xl bottom-full mb-1 z-20 max-h-80 overflow-y-auto
            rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-surface-raised shadow-xl py-1">
            {fileMenu.map((path, i) => {
              const dir = path.endsWith("/");
              const trimmed = dir ? path.slice(0, -1) : path;
              const cut = trimmed.lastIndexOf("/");
              return (
                <Button key={path} variant="custom" role="option" aria-selected={i === menuIndex}
                  ref={i === menuIndex ? (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                  onMouseEnter={() => setMenuIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pickFile(path)}
                  className={`w-full flex items-center gap-2 px-3 h-7 text-left text-[12px]
                    ${i === menuIndex ? "bg-accent-50 dark:bg-accent-500/15" : ""}`}>
                  <span className="shrink-0 w-3 text-center text-gray-400 dark:text-white/35">{dir ? "▸" : "·"}</span>
                  <span className="shrink-0 font-mono text-gray-800 dark:text-gray-100">{trimmed.slice(cut + 1)}{dir ? "/" : ""}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-gray-400 dark:text-white/35">
                    {cut >= 0 ? trimmed.slice(0, cut + 1) : ""}
                  </span>
                </Button>
              );
            })}
          </div>
        )}

        {c.queue.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {c.queue.map((q, i) => (
              <span key={i} className="flex items-center gap-1 max-w-full pl-2 pr-1 h-6 rounded-md text-[11px]
                bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                <span className="shrink-0 opacity-70">{t("chat.queued")}</span>
                <span className="truncate">{q.text || t("chat.imageOnly")}</span>
                <Button variant="icon" onClick={() => store.dropQueued(tabId, i)} aria-label={t("btn.delete")}
                  className="w-4 h-4 p-0 flex items-center justify-center">
                  <CloseIcon className="w-3 h-3" />
                </Button>
              </span>
            ))}
          </div>
        )}

        {c.images.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {c.images.map((img, i) => (
              <div key={i} className="relative">
                <img src={`data:${img.mediaType};base64,${img.data}`} alt={img.name}
                  className="h-14 w-14 object-cover rounded-md border border-gray-200 dark:border-white/10" />
                <Button variant="icon" onClick={() => store.removeImage(tabId, i)} aria-label={t("btn.delete")}
                  className="absolute -top-1.5 -right-1.5 w-4 h-4 p-0 rounded-full flex items-center justify-center
                    bg-gray-800 text-white">
                  <CloseIcon className="w-2.5 h-2.5" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <div
          style={tone ? ({ "--cc-effort-glow": tone.glow, "--cc-effort-beat": tone.beat } as React.CSSProperties) : undefined}
          className={`flex flex-col rounded-2xl border transition-colors
            bg-white dark:bg-white/[0.03]
            ${tone ? tone.border : "border-gray-200 dark:border-white/10"}
            ${tone ? "" : "focus-within:border-accent-400 dark:focus-within:border-accent-500/60"}
            ${pulse ? "cc-effort-pulse" : ""}
            shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none`}>
          {/* Un `textarea` pelado y no el de la librería: sus variantes traen borde propio
              (la "minimal" es un subrayado) y acá el borde ya lo pone la tarjeta, así que
              adentro quedaba una línea de más. El autoajuste se hace acá al lado por el
              mismo motivo por el que hay un alto mínimo: si se mide mientras el panel está
              oculto, `scrollHeight` da 0 y el input se cerraba a una raya. */}
          <textarea
            ref={ref}
            value={c.draft}
            onChange={(e) => {
              store.setDraft(tabId, e.target.value);
              setCaret(e.target.selectionStart);
              setHistPos(null);
              if (mentionClosed !== null && !e.target.value.startsWith("@", mentionClosed)) setMentionClosed(null);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={busy ? t("chat.placeholderBusy") : t("chat.placeholder")}
            rows={1}
            className="w-full min-h-[2.5rem] max-h-60 resize-none overflow-y-auto bg-transparent
              px-3.5 pt-3 pb-1 text-[13.5px] leading-[1.6] outline-none
              text-gray-900 dark:text-gray-100
              placeholder:text-gray-400 dark:placeholder:text-white/30"
          />

          {/* Envuelve: el panel de una tab puede ser angosto aunque la ventana no lo sea,
              y una fila que no envuelve se le sale por la derecha. */}
          <div className="flex flex-wrap items-center gap-0.5 px-2 pb-2">
            <Tooltip content={t("chat.attach")}>
              <Button variant="custom" onClick={() => void attach()} aria-label={t("chat.attach")} className={iconBtn}>
                <AddIcon className="w-4 h-4" />
              </Button>
            </Tooltip>
            <Dropdown open={modelOpen} onOpenChange={setModelOpen} items={modelItems} placement="top-start"
              aria-label={t("chat.model.label")}
              trigger={
                <Button variant="custom" className={`${chip} max-w-44`}>
                  <span className="truncate">{modelShown}</span>
                  <ChevronDownIcon className="w-3 h-3 opacity-50" />
                </Button>
              } />
            {efforts.length > 0 && (
            <Dropdown open={effortOpen} onOpenChange={setEffortOpen} items={effortItems} placement="top-start" minWidth={260}
              aria-label={t("chat.effort.label")}
              trigger={
                <Button variant="custom" className={chip}>
                  {/* Con el de fábrica alcanza con nombrar el control: "Esfuerzo de
                      fábrica" ocupa el doble y dice lo mismo que no haber elegido. */}
                  <span className={tone ? tone.text : undefined}>
                    {c.effort ? t(`chat.effort.${c.effort}`) : t("chat.effort.label")}
                  </span>
                  <ChevronDownIcon className="w-3 h-3 opacity-50" />
                </Button>
              } />
            )}
            {caps.modes && <Dropdown open={modeOpen} onOpenChange={setModeOpen} items={modeItems} placement="top-start" minWidth={320}
              aria-label={t("chat.mode.label")}
              trigger={
                <Button variant="custom" className={`${chip} max-w-44 ${MODE_TONE[c.mode]}`}>
                  <span className="truncate">{t(`chat.mode.${c.mode}`)}</span>
                  <ChevronDownIcon className="w-3 h-3 opacity-50" />
                </Button>
              } />}
            {/* Compactar y empezar de nuevo son de una vez cada muchas: ocupando lugar fijo
                le ganaban el espacio al modelo y al modo, que son los que se miran siempre. */}
            <Dropdown open={moreOpen} onOpenChange={setMoreOpen} items={moreItems} placement="top-start"
              aria-label={t("chat.more")}
              trigger={
                <Button variant="custom" aria-label={t("chat.more")} className={iconBtn}>
                  <MoreDots />
                </Button>
              } />

            <span className="flex-1" />

            <ContextMeter
              use={{ used: c.context?.used ?? null, window: c.context?.window ?? loadContextWindow(c.info?.model ?? c.model) }}
              onOpen={() => store.send(tabId, { text: "/context", images: [] })}
            />

            <span className="hidden sm:flex items-center gap-1 mr-1 text-[10.5px] text-gray-400 dark:text-white/30">
              <Kbd>/</Kbd> {t("chat.hintCommands")}
            </span>

            {busy ? (
              <Tooltip content={t("chat.stop")}>
                <Button variant="custom" onClick={() => void store.stop(tabId)} aria-label={t("chat.stop")}
                  className="cc-t w-8 h-8 rounded-full flex items-center justify-center shrink-0
                    bg-gray-900 text-white hover:bg-gray-700
                    dark:bg-white dark:text-gray-900 dark:hover:bg-gray-200">
                  <span className="w-2.5 h-2.5 rounded-[2px] bg-current" />
                </Button>
              </Tooltip>
            ) : (
              <Button variant="custom" onClick={submit} disabled={!canSend} aria-label={t("chat.send")}
                className="cc-t w-8 h-8 rounded-full flex items-center justify-center shrink-0
                  bg-accent-600 text-white hover:bg-accent-700
                  disabled:bg-gray-100 disabled:text-gray-400 disabled:hover:bg-gray-100
                  dark:disabled:bg-white/[0.08] dark:disabled:text-white/25 dark:disabled:hover:bg-white/[0.08]">
                <SendArrow />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** La flecha de mandar. */
function SendArrow() {
  return (
    <svg viewBox="0 0 16 16" className="w-4 h-4" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 13V3.5" />
      <path d="M3.75 7.75 8 3.5l4.25 4.25" />
    </svg>
  );
}

/** Los tres puntos de "más acciones". */
function MoreDots() {
  return (
    <svg viewBox="0 0 16 16" className="w-4 h-4" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.3" />
      <circle cx="8" cy="8" r="1.3" />
      <circle cx="12.5" cy="8" r="1.3" />
    </svg>
  );
}

/** Una opción de menú con su nombre y, debajo, qué hace. */
function twoLines(name: string, hint: string) {
  return (
    <span className="flex flex-col whitespace-normal">
      <span>{name}</span>
      <span className="text-[10.5px] opacity-60">{hint}</span>
    </span>
  );
}

/**
 * El color de cada esfuerzo: de lo frío y barato a lo caliente y caro.
 *
 * No es decoración: un esfuerzo alto cuesta tokens y tiempo, y la barra de escribir es el
 * único lugar donde se va a notar antes de mandar. La escala va subiendo de temperatura
 * justamente para que "max" no se vea igual que "bajo" de reojo.
 */
const EFFORT_TONE: Record<Effort, { border: string; text: string; glow: string; beat: string }> = {
  low: {
    beat: "1100ms",
    border: "border-slate-300 dark:border-slate-400/35",
    text: "text-slate-600 dark:text-slate-300",
    glow: "rgba(148, 163, 184, 0.35)",
  },
  medium: {
    beat: "850ms",
    border: "border-sky-400/80 dark:border-sky-400/40",
    text: "text-sky-700 dark:text-sky-300",
    glow: "rgba(56, 189, 248, 0.35)",
  },
  high: {
    beat: "650ms",
    border: "border-amber-400/80 dark:border-amber-400/45",
    text: "text-amber-700 dark:text-amber-300",
    glow: "rgba(251, 191, 36, 0.38)",
  },
  xhigh: {
    beat: "480ms",
    border: "border-violet-400/80 dark:border-violet-400/50",
    text: "text-violet-700 dark:text-violet-300",
    glow: "rgba(167, 139, 250, 0.45)",
  },
  max: {
    beat: "340ms",
    border: "border-fuchsia-500/80 dark:border-fuchsia-400/55",
    text: "text-fuchsia-700 dark:text-fuchsia-300",
    glow: "rgba(232, 121, 249, 0.5)",
  },
};

/**
 * El color de cada modo de permisos, con el mismo código que usa la TUI: plan en azul,
 * aceptar ediciones en dorado, sin permisos en rojo.
 *
 * El modo cambia lo que el agente puede hacer SIN preguntar, así que es lo que más
 * conviene reconocer de reojo antes de mandar; "Preguntar" queda neutro porque es el que
 * no necesita aviso.
 */
const MODE_TONE: Record<PermissionMode, string> = {
  default: "",
  plan: "text-sky-600 dark:text-sky-400",
  acceptEdits: "text-amber-600 dark:text-amber-400",
  bypassPermissions: "text-red-600 dark:text-red-400",
};
