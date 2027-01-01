import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[2]?.options;

describe("las opciones del mapa de calor", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { paint: "sides", limit: 0.85, red: "over", mark: "low" },
      { paint: "under", limit: -3, painted: "over" },
      { paint: "more", against: "row", scaleFrom: "zero" },
      { showSummary: false, figures: "none", sums: "rows", showScale: false, showCard: false },
      { order: "figure", maxColumns: 60, maxRows: 40 },
      { maxColumns: 2, maxRows: 2, format: "percent", decimals: 1, abbreviate: "never" },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      paint: "rainbow",
      against: "column",
      scaleFrom: "max",
      limit: "85",
      painted: "both",
      red: "none",
      mark: "both",
      showSummary: "yes",
      figures: "always",
      sums: true,
      showScale: 1,
      order: "name",
      maxColumns: 61,
      maxRows: 41,
      showCard: null,
      format: "bytes",
      decimals: 2.5,
      abbreviate: "no",
    };
    expect(Object.keys(bad).sort()).toEqual(Object.keys(DEFAULT_OPTIONS).sort());
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ maxColumns: 1, maxRows: 1 })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });
});
