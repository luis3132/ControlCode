import { describe, expect, it } from "vitest";

import { actionFor, filterCatalog, kindsOf, permissionKey, registryLabel, runsCode, updatesById } from "../catalog";
import type { CatalogEntry } from "../types";

function entry(over: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id: "controlcode.x",
    name: "X",
    version: "1.0.0",
    description: null,
    registry: "luis3132/controlcode-extensions",
    icon: null,
    tint: true,
    kinds: [],
    languages: [],
    permissions: [],
    backend: false,
    installed: null,
    dev: false,
    update: false,
    compatible: true,
    error: null,
    ...over,
  };
}

describe("catálogo de extensiones", () => {
  it("cada entrada ofrece lo que corresponde a su estado", () => {
    expect(actionFor(entry())).toBe("install");
    expect(actionFor(entry({ installed: "0.9.0", update: true }))).toBe("update");
    expect(actionFor(entry({ installed: "1.0.0" }))).toBe("installed");
    expect(actionFor(entry({ compatible: false }))).toBe("incompatible");
    // Una actualización que la app no puede usar no se ofrece.
    expect(actionFor(entry({ installed: "0.9.0", update: true, compatible: false }))).toBe("installed");
    // Una de desarrollo nunca se pisa, aunque el repositorio tenga una más nueva.
    expect(actionFor(entry({ installed: "0.1.0", update: true, dev: true }))).toBe("dev");
    expect(actionFor(entry({ error: "registry.json inválido" }))).toBe("error");
  });

  it("busca sin importar mayúsculas ni tildes, también por lenguaje, y ordena por lo que hay que hacer", () => {
    const list = [
      entry({ id: "a.java", name: "Java", installed: "1.0.0", languages: ["Java"] }),
      entry({ id: "a.db", name: "Base de datos", description: "PostgreSQL, MySQL y SQLite" }),
      entry({ id: "a.docker", name: "Docker", installed: "0.1.0", update: true }),
      entry({ id: "a.rust", name: "Rust", languages: ["Rust"] }),
    ];
    expect(filterCatalog(list, "").map((e) => e.id)).toEqual(["a.docker", "a.db", "a.rust", "a.java"]);
    expect(filterCatalog(list, "mysql").map((e) => e.id)).toEqual(["a.db"]);
    expect(filterCatalog(list, "BASE datós").map((e) => e.id)).toEqual(["a.db"]);
    expect(filterCatalog(list, "java").map((e) => e.id)).toEqual(["a.java"]);
    expect(filterCatalog(list, "nada")).toEqual([]);
  });

  it("los permisos conocidos se cuentan en palabras; los otros, tal cual", () => {
    expect(permissionKey("fs:workspace:read")).toBe("extensions.catalog.perm.read");
    expect(permissionKey("fs:workspace:write")).toBe("extensions.catalog.perm.write");
    expect(permissionKey("secrets")).toBe("extensions.catalog.perm.secrets");
    expect(permissionKey("network")).toBeNull();
  });

  it("avisa que corre un programa si tiene backend o suma lenguajes", () => {
    expect(runsCode(entry())).toBe(false);
    expect(runsCode(entry({ backend: true }))).toBe(true);
    expect(runsCode(entry({ kinds: ["languages"], languages: ["Rust"] }))).toBe(true);
  });

  it("cuenta lo que suma en un orden fijo", () => {
    expect(kindsOf(entry({ kinds: ["tools", "languages", "views"] }))).toEqual(["views", "tools", "languages"]);
    expect(kindsOf(entry({ languages: ["Java"] }))).toEqual(["languages"]);
  });

  it("muestra el repositorio corto", () => {
    expect(registryLabel("luis3132/controlcode-extensions")).toBe("luis3132/controlcode-extensions");
    expect(registryLabel("https://github.com/acme/exts.git")).toBe("acme/exts");
    expect(registryLabel("https://github.com/acme/exts/tree/main")).toBe("acme/exts");
    expect(registryLabel("/home/ana/mis-extensiones/")).toBe("mis-extensiones");
    expect(registryLabel("C:\\Users\\ana\\exts")).toBe("exts");
  });

  it("las actualizaciones por id son solo las que se pueden aplicar", () => {
    const updates = updatesById([
      entry({ id: "a", installed: "1.0.0", update: true }),
      entry({ id: "b", installed: "1.0.0" }),
      entry({ id: "c", installed: "0.1.0", update: true, dev: true }),
    ]);
    expect([...updates.keys()]).toEqual(["a"]);
  });
});
