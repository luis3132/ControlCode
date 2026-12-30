import { describe, expect, it } from "vitest";

import { pickLanguage } from "@/shared/systemLanguage";

describe("pickLanguage", () => {
  it("toma el primero de la Mac, sin la región", () => {
    expect(pickLanguage(["en-CO", "es-419"])).toBe("en");
    expect(pickLanguage(["es-419", "en-CO"])).toBe("es");
  });
  it("saltea los que la app no habla", () => {
    expect(pickLanguage(["ja-JP", "pt-BR"])).toBe("pt");
    expect(pickLanguage(["ja-JP"])).toBe("en");
  });
});
