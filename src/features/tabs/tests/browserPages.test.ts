import { describe, expect, it } from "vitest";

import { addPage, bringToFront, detachPage, frontOf, heirOf, movePage, pagesOf, slotOf } from "../browserPages";
import type { BrowserView, FileView, ViewTab } from "../viewTabs";

const page = (id: string, extra: Partial<BrowserView> = {}): BrowserView => ({ kind: "browser", id, cwd: "/p", title: id, url: `http://${id}`, ...extra });
const file: FileView = { kind: "file", id: "f", cwd: "/p", title: "f", path: "/p/f" };
const ids = (views: ViewTab[], slot: string) => pagesOf(views, slot).map((v) => `${v.id}${v.behind ? "" : "*"}`).join(" ");

describe("las pestañas de un navegador", () => {
  const three = addPage(addPage([page("a"), file], page("b"), "a", false), page("c"), "a", true);

  it("entran a la derecha de la que las abre, sin moverle el lugar al navegador", () => {
    expect(ids(three, "a")).toBe("a c* b");
    expect(frontOf(three, "a")?.id).toBe("c");
    expect(three.map(slotOf)).toEqual(["a", "a", "a", "f"]);
  });

  it("siempre hay una sola adelante", () => {
    expect(ids(bringToFront(three, "b"), "a")).toBe("a c b*");
    expect(bringToFront(three, "c")).toBe(three);
  });

  it("al cerrar la de adelante le toca a la vecina, y cerrar una de atrás no cambia nada", () => {
    expect(heirOf(three, "c")?.id).toBe("b");
    expect(heirOf(bringToFront(three, "b"), "b")?.id).toBe("c");
    expect(heirOf(three, "a")).toBeNull();
    expect(heirOf([page("a")], "a")).toBeNull();
  });

  /// El lugar es el id de la primera página: cerrarla a ella no puede mudar la tab de grupo.
  it("el lugar sobrevive a la página que lo estrenó", () => {
    const left = three.filter((v) => v.id !== "a");
    expect(ids(left, "a")).toBe("c* b");
  });

  it("se reordenan sin tocar a las demás vistas", () => {
    const mixed = [three[0]!, file, three[1]!, three[2]!];
    expect(movePage(mixed, "b", 0).map((v) => v.id)).toEqual(["b", "f", "a", "c"]);
    expect(movePage(mixed, "a", 99).map((v) => v.id)).toEqual(["c", "f", "b", "a"]);
  });

  it("una se puede sacar a su propia tab, y el navegador sigue con otra adelante", () => {
    const apart = detachPage(three, "c", "nuevo");
    expect(ids(apart, "nuevo")).toBe("c*");
    expect(ids(apart, "a")).toBe("a b*");
    expect(detachPage([page("a")], "a", "nuevo")).toEqual([page("a")]);
  });
});
