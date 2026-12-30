import { describe, expect, it } from "bun:test";

import { inline, parseMarkdown } from "../markdown";

describe("markdown", () => {
  it("separa los bloques que escriben los agentes", () => {
    const kinds = parseMarkdown("# Título\nHola\nmundo\n\n- uno\n  sigue\n  - dos\n1. tres\n- [x] hecho\n\n> cita\n\n---\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n\n```ts\nconst a = 1;\n\n# no es título\n```\nfin");
    expect(kinds.map((b) => b.kind)).toEqual(["heading", "paragraph", "item", "item", "item", "item", "quote", "rule", "table", "code", "paragraph"]);
    expect(kinds[1]).toMatchObject({ spans: [{ text: "Hola\nmundo" }] });
    expect(kinds[2]).toMatchObject({ depth: 0, marker: "•", spans: [{ text: "uno\nsigue" }] });
    expect(kinds[3]).toMatchObject({ depth: 1 });
    expect(kinds[4]).toMatchObject({ marker: "1." });
    expect(kinds[5]).toMatchObject({ marker: "☑" });
    expect(kinds[8]).toMatchObject({ rows: [[[{ text: "a" }], [{ text: "b" }]], [[{ text: "1" }], [{ text: "2" }]]] });
    expect(kinds[9]).toMatchObject({ lang: "ts", text: "const a = 1;\n\n# no es título" });
  });

  it("un bloque de código a medio escribir ya es código", () => {
    expect(parseMarkdown("va:\n```sh\nls -la")).toEqual([
      { kind: "paragraph", spans: [{ text: "va:" }] },
      { kind: "code", lang: "sh", text: "ls -la" },
    ]);
  });

  it("entiende lo que va adentro de una línea", () => {
    expect(inline("un **texto con `código`** y *esto*")).toEqual([
      { text: "un " }, { bold: true, text: "texto con " }, { bold: true, text: "código", code: true }, { text: " y " }, { italic: true, text: "esto" },
    ]);
    expect(inline("[doc](https://a.b/c_(d)) y https://x.y/z.")).toEqual([
      { text: "doc", href: "https://a.b/c_(d)" }, { text: " y " }, { text: "https://x.y/z", href: "https://x.y/z" }, { text: "." },
    ]);
    // Nombres y cuentas no son formato.
    expect(inline("mi_variable_larga y 2 * 3 * 4")).toEqual([{ text: "mi_variable_larga y 2 * 3 * 4" }]);
  });

  it("un texto largo y raro no lo cuelga", () => {
    const start = performance.now();
    parseMarkdown("**a _b [c](".repeat(2_000));
    parseMarkdown(`${"| - ".repeat(3_000)}\n${"| - ".repeat(3_000)}x`);
    parseMarkdown("`".repeat(20_000));
    expect(performance.now() - start).toBeLessThan(1500);
  });
});
