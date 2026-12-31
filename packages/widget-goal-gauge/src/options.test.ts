import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[2]?.options;

describe("las opciones del medidor", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { goal: 80 },
      { goal: 0.5, abbreviate: "always", format: "currency", decimals: 2 },
      { showValue: false, accent: "chart5", highlightReached: false },
      { form: "path", fill: false, goalName: "Quota", target: "limit", goalRows: "whole" },
      { until: "quarter", showPace: false, close: "last", showRange: false },
      { showSummary: false, lead: "share", figures: "axis", showCard: false },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      goal: "80",
      format: "bytes",
      decimals: 1.5,
      abbreviate: "yes",
      showValue: "no",
      accent: "#ff0000",
      highlightReached: 1,
      form: "circle",
      fill: "yes",
      goalName: 7,
      target: "exact",
      goalRows: "some",
      until: "tomorrow",
      showPace: 0,
      close: "best",
      showRange: null,
      showSummary: "no",
      lead: "both",
      figures: "all",
      showCard: 1,
    };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ goal: Number.POSITIVE_INFINITY })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });
});
