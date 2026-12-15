import { describe, expect, it } from "vitest";

import {
  buildContent, contextLevel, mention, mergeCommands, nextMode, promptHistory, modelChoices, modelLabel, modelShownAs, parseSlash, slashAction, slashMenu, slashQuery,
  type CommandSet, type SlashCommand,
} from "../message";
import type { ChatItem } from "../types";

describe("buildContent", () => {
  it("las imágenes van primero y el texto vacío no se manda", () => {
    const img = { name: "a.png", mediaType: "image/png", data: "AAAA" };
    expect(buildContent({ text: "mirá", images: [img] })).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "text", text: "mirá" },
    ]);
    expect(buildContent({ text: "  ", images: [img] })).toHaveLength(1);
  });
});

describe("comandos de /", () => {
  it("separa el nombre de los argumentos", () => {
    expect(parseSlash("/model sonnet")).toEqual({ name: "model", args: "sonnet" });
    expect(parseSlash("/anthropic-skills:pdf convertí esto\ny esto")).toEqual({
      name: "anthropic-skills:pdf", args: "convertí esto\ny esto",
    });
    expect(parseSlash("hola /model")).toBeNull();
  });

  /// Como los describe la CLI: con alias, argumentos y skills mezcladas.
  const cmd = (name: string, extra: Partial<SlashCommand> = {}): SlashCommand => ({
    name, description: `hace ${name}`, argumentHint: "", aliases: [], builtin: true, ...extra,
  });
  const set: CommandSet = {
    known: [
      cmd("compact", { argumentHint: "<instrucciones>" }),
      cmd("clear", { aliases: ["reset", "new"] }),
      cmd("model"),
      cmd("context"),
      cmd("code-review", { aliases: ["review"] }),
      cmd("doctor"),
      cmd("__remote-workflow"),
      cmd("graphify", { builtin: false }),
    ],
    terminal: ["doctor", "reload-plugins"],
  };

  it("decide qué es de la app, qué abre la consola y qué corre la CLI", () => {
    expect(slashAction("/clear", set)).toEqual({ kind: "builtin", name: "clear", args: "" });
    // Un alias de la CLI es el mismo comando.
    expect(slashAction("/reset", set)).toEqual({ kind: "builtin", name: "clear", args: "" });
    expect(slashAction("/model opus", set)).toEqual({ kind: "builtin", name: "model", args: "opus" });
    // Los que la lista vieja bloqueaba y la CLI corre.
    expect(slashAction("/context", set)).toEqual({ kind: "send" });
    expect(slashAction("/compact solo lo de hoy", set)).toEqual({ kind: "send" });
    expect(slashAction("/graphify .", set)).toEqual({ kind: "send" });
    // La CLI avisó que es de su consola.
    expect(slashAction("/doctor", set)).toEqual({ kind: "console", name: "doctor" });
    expect(slashAction("/reload-plugins", set)).toEqual({ kind: "console", name: "reload-plugins" });
    // Ni lo describe ni lo avisa: un panel de la TUI.
    expect(slashAction("/resume", set)).toEqual({ kind: "console", name: "resume" });
    expect(slashAction("hola", set)).toEqual({ kind: "send" });
  });

  /// Sin la lista todavía no se sabe qué es de la consola: decide la CLI.
  it("sin la lista, lo desconocido se manda", () => {
    expect(slashAction("/resume", { known: [], terminal: [] })).toEqual({ kind: "send" });
    expect(slashAction("/doctor", { known: [], terminal: ["doctor"] })).toEqual({ kind: "console", name: "doctor" });
  });

  it("el menú pone los de la app primero, con lo que dice la CLI, y sin los internos", () => {
    const menu = slashMenu("", set);
    expect(menu.map((e) => e.name)).toEqual([
      "clear", "model", "effort", "mode", "btw", "compact", "context", "code-review", "doctor", "graphify", "reload-plugins",
    ]);
    expect(menu.find((e) => e.name === "compact")).toEqual({
      name: "compact", description: "hace compact", argumentHint: "<instrucciones>", kind: "cli",
    });
    expect(menu.find((e) => e.name === "doctor")?.kind).toBe("console");
    expect(menu.find((e) => e.name === "reload-plugins")?.kind).toBe("console");
    expect(menu[0]?.kind).toBe("app");
  });

  it("el menú filtra por nombre y por alias", () => {
    expect(slashMenu("rev", set).map((e) => e.name)).toEqual(["code-review"]);
    expect(slashMenu("new", set).map((e) => e.name)).toEqual(["clear"]);
    expect(slashMenu("con", set).map((e) => e.name)).toEqual(["context"]);
  });

  it("los que solo vinieron por nombre se agregan sin repetir", () => {
    const merged = mergeCommands(set.known, ["compact", "reset", "mcp__srv__prompt"]);
    expect(merged.map((c) => c.name).slice(-1)).toEqual(["mcp__srv__prompt"]);
    expect(merged.length).toBe(set.known.length + 1);
  });

  it("el menú se abre solo con una barra al principio y sin espacios", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/mo")).toBe("mo");
    expect(slashQuery("/model x")).toBeNull();
    expect(slashQuery("hola")).toBeNull();
  });
});

describe("menciones y modelos", () => {
  it("cita las rutas con espacios y marca las carpetas", () => {
    expect(mention("src/a.ts")).toBe("@src/a.ts");
    expect(mention("/home/u/mis cosas/a.ts")).toBe('@"/home/u/mis cosas/a.ts"');
    expect(mention("src", true)).toBe("@src/");
  });

  it("ofrece el más nuevo de cada familia, con su versión", () => {
    const known = [
      { id: "claude-opus-5-5", name: "Opus 5.5" },
      { id: "claude-opus-5", name: "Opus 5" },
      { id: "claude-haiku-4-5-20251001", name: "Haiku 4.5" },
      { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
      { id: "claude-fable-5-1", name: "Fable 5.1" },
      // Usado de verdad: el alias `haiku` ya corre en uno más nuevo que el del catálogo.
      { id: "claude-haiku-5-5", name: null },
    ];
    const lista = modelChoices(known, ["sonnet", "claude-opus-4-8"]);
    expect(lista).toEqual([
      { id: "claude-fable-5-1", label: "Fable 5.1" },
      { id: "claude-opus-5-5", label: "Opus 5.5" },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
      { id: "claude-haiku-5-5", label: "Haiku 5.5" },
    ]);
    // Uno que todavía no existe entra solo, sin tocar código.
    expect(modelChoices(known, ["claude-opus-6"])[1]).toEqual({ id: "claude-opus-6", label: "Opus 6" });
  });

  it("un alias guardado se muestra con la versión a la que apunta hoy", () => {
    const lista = [{ id: "claude-opus-5-5", label: "Opus 5.5" }];
    expect(modelShownAs("opus", lista)).toBe("Opus 5.5");
    expect(modelShownAs("claude-opus-5-5", lista)).toBe("Opus 5.5");
    expect(modelShownAs("claude-sonnet-4-6", lista)).toBe("Sonnet 4.6");
  });

  it("muestra el modelo del init legible", () => {
    expect(modelLabel("claude-haiku-5-5")).toBe("Haiku 5.5");
    expect(modelLabel("claude-opus-5")).toBe("Opus 5");
    expect(modelLabel("claude-haiku-4-5-20251001")).toBe("Haiku 4.5");
    expect(modelLabel("claude-opus-4-20250514")).toBe("Opus 4");
    expect(modelLabel("otro")).toBe("otro");
    expect(modelLabel(null)).toBeNull();
  });
});

describe("teclas como en Claude Code", () => {
  it("Shift+Tab da la vuelta normal → aceptar ediciones → plan, sin saltarse permisos", () => {
    expect(nextMode("default")).toBe("acceptEdits");
    expect(nextMode("acceptEdits")).toBe("plan");
    expect(nextMode("plan")).toBe("default");
    expect(nextMode("bypassPermissions")).toBe("default");
  });

  it("↑ recorre lo que se mandó, comandos incluidos, sin repetidos seguidos", () => {
    const items: ChatItem[] = [
      { kind: "user", id: 1, text: "arreglá el login", images: 0 },
      { kind: "text", id: 2, text: "listo", streaming: false },
      { kind: "command", id: 3, name: "compact", args: "", output: null },
      { kind: "user", id: 4, text: "otra vez", images: 0 },
      { kind: "user", id: 5, text: "otra vez", images: 0 },
      { kind: "user", id: 6, text: "", images: 1 },
    ];
    expect(promptHistory(items)).toEqual(["arreglá el login", "/compact", "otra vez"]);
  });
});

describe("medidor de contexto", () => {
  it("porcentaje de la ventana, ámbar al 70 % y rojo al 90 %", () => {
    expect(contextLevel({ used: null, window: 1000 })).toBeNull();
    expect(contextLevel({ used: 215_000, window: 1_000_000 })).toEqual({ percent: 22, tone: "calm" });
    expect(contextLevel({ used: 140_000, window: 200_000 })).toEqual({ percent: 70, tone: "warn" });
    expect(contextLevel({ used: 190_000, window: 200_000 })).toEqual({ percent: 95, tone: "full" });
    expect(contextLevel({ used: 300_000, window: 200_000 })?.percent).toBe(100);
    // Sin ventana todavía: solo los tokens.
    expect(contextLevel({ used: 5000, window: null })).toEqual({ percent: null, tone: "calm" });
  });
});
