import { describe, expect, it } from "vitest";

import { applyMention, mentionQuery, rankFiles } from "../fileMention";

const files = [
  "README.md", "package.json", "src/", "src/App.tsx", "src/features/chat/Composer.tsx",
  "src/features/chat/message.ts", "src/shared/ui/Markdown.tsx", "docs/my notes.md",
];

describe("menciones con @", () => {
  it("se abren con @ al principio o después de un espacio, hasta el cursor", () => {
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQuery("mirá @src/Ap", 12)).toEqual({ start: 5, query: "src/Ap" });
    // Un mail no es una mención.
    expect(mentionQuery("ana@correo", 10)).toBeNull();
    // Ya cerrada con un espacio.
    expect(mentionQuery("@src/App.tsx y", 14)).toBeNull();
    // Lo que importa es dónde está el cursor.
    expect(mentionQuery("@comp y más", 5)).toEqual({ start: 0, query: "comp" });
  });

  it("elegir escribe la mención como Claude Code y deja el cursor después", () => {
    const at = mentionQuery("revisá @comp por favor", 12)!;
    expect(applyMention("revisá @comp por favor", at, 12, "src/features/chat/Composer.tsx")).toEqual({
      text: "revisá @src/features/chat/Composer.tsx por favor",
      caret: "revisá @src/features/chat/Composer.tsx ".length,
    });
    const space = applyMention("@my", mentionQuery("@my", 3)!, 3, "docs/my notes.md");
    expect(space.text).toBe('@"docs/my notes.md" ');
    expect(applyMention("@s", mentionQuery("@s", 2)!, 2, "src/").text).toBe("@src/ ");
  });

  it("ordena por parecido: nombre, después ruta, después letras en orden", () => {
    expect(rankFiles(files, "comp")).toEqual(["src/features/chat/Composer.tsx"]);
    // Los tres cuyo nombre empieza con "m", el de ruta más corta primero; después el resto.
    expect(rankFiles(files, "m").slice(0, 3)).toEqual([
      "docs/my notes.md", "src/shared/ui/Markdown.tsx", "src/features/chat/message.ts",
    ]);
    expect(rankFiles(files, "fcm")).toEqual(["src/features/chat/message.ts", "src/features/chat/Composer.tsx"]);
    expect(rankFiles(files, "zzz")).toEqual([]);
  });

  it("sin nada escrito, lo de la raíz primero", () => {
    expect(rankFiles(files, "", 4)).toEqual(["src/", "README.md", "package.json", "src/App.tsx"]);
  });
});
