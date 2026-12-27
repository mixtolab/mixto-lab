import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[1]?.options;

describe("las opciones del indicador con viñeta", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { goal: 80, ranges: [40, 60, 100] },
      { goal: -5, ranges: [], abbreviate: "always", format: "currency", decimals: 2 },
      { goodWhen: "down", accent: "chart5", highlightReached: false },
      { goodWhen: "neither", showGoal: false, showScale: false, ranges: [10] },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      goal: "80",
      ranges: [1, 2, 3, 4],
      format: "bytes",
      decimals: 1.5,
      abbreviate: "yes",
      goodWhen: "sideways",
      accent: "#ff0000",
      highlightReached: 1,
      showGoal: "no",
      showScale: null,
    };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ goal: Number.POSITIVE_INFINITY })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ ranges: [1, "2"] })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ ranges: [1, Number.NaN] })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
    expect(schema?.safeParse({ ranges: [1, "2"] }).success).toBe(false);
  });
});
