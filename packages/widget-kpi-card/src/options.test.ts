import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[widget.manifest.version]?.options;

describe("las opciones de la tarjeta", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { goodWhen: "down" },
      { format: "percent", decimals: 0, abbreviate: "always" },
      { decimals: 10, abbreviate: "never", accent: "chart6" },
      { showChange: false, showGoal: false, showTrend: false },
      { goodWhen: "neither", format: "currency", decimals: null },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      goodWhen: "sideways",
      format: "bytes",
      decimals: 2.5,
      abbreviate: "yes",
      showChange: "no",
      showGoal: 0,
      showTrend: null,
      accent: "#ff0000",
    };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ decimals: 11 })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ decimals: -1 })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
    // A free color does not get in: only a place of the theme palette.
    expect(schema?.safeParse({ accent: "chart7" }).success).toBe(false);
    expect(schema?.safeParse({ decimals: 11 }).success).toBe(false);
  });
});
