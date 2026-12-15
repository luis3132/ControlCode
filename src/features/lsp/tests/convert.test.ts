import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";

import {
  completionType, editsToChanges, fromLsp, hoverHtml, isInside, lspSnippetToCm, relativePath, toLintDiagnostics, toLsp,
} from "../convert";
import type { LspDiagnostic } from "../types";

const doc = (s: string) => Text.of(s.split("\n"));
const range = (l1: number, c1: number, l2: number, c2: number) => ({ start: { line: l1, character: c1 }, end: { line: l2, character: c2 } });

describe("posiciones", () => {
  it("van y vuelven en UTF-16, igual que JS", () => {
    // El emoji ocupa dos unidades UTF-16: para el protocolo y para JS es lo mismo.
    const d = doc("let a = 1;\nconst 🦀 = x;");
    const pos = d.line(2).from + "const 🦀 ".length;
    expect(toLsp(d, pos)).toEqual({ line: 1, character: 9 });
    expect(fromLsp(d, { line: 1, character: 9 })).toBe(pos);
  });

  it("lo que cae afuera se recorta al documento", () => {
    const d = doc("ab\ncd");
    expect(fromLsp(d, { line: 0, character: 99 })).toBe(2);
    expect(fromLsp(d, { line: 7, character: 0 })).toBe(d.length);
    expect(fromLsp(d, { line: -1, character: 3 })).toBe(0);
    expect(toLsp(d, 999)).toEqual({ line: 1, character: 2 });
  });
});

describe("autocompletado", () => {
  it("cada tipo del protocolo tiene un icono de CodeMirror", () => {
    expect(completionType(3)).toBe("function");
    expect(completionType(6)).toBe("variable");
    expect(completionType(22)).toBe("class");
    expect(completionType(undefined)).toBeUndefined();
    expect(completionType(999)).toBeUndefined();
  });

  it("los snippets pasan a la sintaxis con llaves", () => {
    expect(lspSnippetToCm("println!(\"$1\")$0")).toBe("println!(\"${1}\")${0}");
    expect(lspSnippetToCm("for (let ${1:i} = 0; $1 < ${2:n}; $1++) {\n\t$0\n}"))
      .toBe("for (let ${1:i} = 0; ${1} < ${2:n}; ${1}++) \\{\n\t${0}\n\\}");
    expect(lspSnippetToCm("${1|public,private|} x")).toBe("${1:public} x");
    expect(lspSnippetToCm("$TM_FILENAME ok")).toBe(" ok");
    expect(lspSnippetToCm("precio \\$5")).toBe("precio $5");
  });
});

describe("diagnósticos", () => {
  it("se recortan al texto de ahora y uno vacío se estira a un carácter", () => {
    const d = doc("fn main() {\n  x\n}");
    const diags: LspDiagnostic[] = [
      { range: range(1, 2, 1, 3), severity: "error", message: "no existe `x`", source: "rustc", code: "E0425" },
      { range: range(1, 2, 1, 2), severity: "warning", message: "vacío" },
      { range: range(40, 0, 41, 0), severity: "hint", message: "de una línea borrada" },
    ];
    const out = toLintDiagnostics(d, diags);
    const x = d.line(2).from + 2;
    expect(out[0]).toEqual({ from: x, to: x + 1, severity: "error", message: "no existe `x`", source: "rustc (E0425)" });
    expect(out[1]).toMatchObject({ from: x, to: x + 1, severity: "warning" });
    // Al final del documento no hay carácter siguiente: toma el anterior.
    expect(out[2]).toMatchObject({ from: d.length - 1, to: d.length, severity: "hint" });
  });
});

describe("formatear", () => {
  it("los cambios valen contra el documento de antes, en cualquier orden", () => {
    const d = doc("a  =1\nb=  2");
    const changes = editsToChanges(d, [
      { range: range(1, 1, 1, 4), newText: " = " },
      { range: range(0, 1, 0, 4), newText: " = " },
    ]);
    expect(ChangeSet.of(changes, d.length).apply(d).toString()).toBe("a = 1\nb = 2");
  });
});

describe("hover", () => {
  it("bloques de código, código suelto y párrafos; todo escapado", () => {
    const html = hoverHtml("```rust\nfn f<T>() -> T\n```\n\nDevuelve `T` **siempre**.\nVer [docs](https://x).\n\n<script>alert(1)</script>");
    expect(html).toBe(
      "<pre><code>fn f&lt;T&gt;() -&gt; T</code></pre>"
      + "<p>Devuelve <code>T</code> <strong>siempre</strong>. Ver docs.</p>"
      + "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>",
    );
  });

  it("una línea de guiones separa", () => {
    expect(hoverHtml("uno\n---\ndos")).toBe("<p>uno</p><hr><p>dos</p>");
  });
});

describe("rutas", () => {
  it("adentro de la carpeta, con / o con \\", () => {
    expect(isInside("/p/src/a.ts", "/p")).toBe(true);
    expect(isInside("/p", "/p/")).toBe(true);
    expect(isInside("/pp/a.ts", "/p")).toBe(false);
    expect(isInside("C:\\p\\src\\a.ts", "C:\\p")).toBe(true);
    expect(relativePath("/p/src/a.ts", "/p")).toBe("src/a.ts");
    expect(relativePath("C:\\p\\src\\a.ts", "C:\\p")).toBe("src/a.ts");
  });
});
