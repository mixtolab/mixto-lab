import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[2]?.options;

describe("las opciones del indicador con viñeta", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { goal: 80, scaleTo: 100 },
      { goal: -5, scaleTo: null, abbreviate: "always", format: "currency", decimals: 2 },
      { goodWhen: "down", accent: "chart5", highlightReached: false },
      { goodWhen: "neither", showGoal: false, showScale: false, scaleTo: -10.5 },
      { form: "path", tint: "all", fillOut: false, redOut: false, showFarthest: false },
      { order: "name", shown: "out", limit: 1, figures: "none", showBack: false },
      {
        zones: [{}, { name: " Alta ", from: 3.5, is: "bad" }],
        showSummary: false,
        showCard: false,
      },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      goal: "80",
      scaleTo: "100",
      format: "bytes",
      decimals: 1.5,
      abbreviate: "yes",
      goodWhen: "sideways",
      accent: "#ff0000",
      highlightReached: 1,
      showGoal: "no",
      showScale: null,
      form: "pie",
      zones: "low",
      tint: "some",
      fillOut: 1,
      redOut: "yes",
      showFarthest: null,
      order: "random",
      shown: "none",
      limit: 0,
      showSummary: 0,
      figures: "chart",
      showBack: "no",
      showCard: null,
    };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ goal: Number.POSITIVE_INFINITY })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ scaleTo: Number.NaN })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ limit: 2.5 })).toEqual(DEFAULT_OPTIONS);
    // A zone that says something else keeps what can be read of it.
    expect(readOptions({ zones: [{ name: 3, from: "4", is: "fine" }] }).zones).toEqual([
      { name: "", from: null, is: "good" },
    ]);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
    // What the ranges by hand said is written as zones (ADR 0376).
    expect(schema?.safeParse({ ranges: [1, 2] }).success).toBe(false);
  });
});
