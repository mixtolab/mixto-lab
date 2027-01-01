import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[2]?.options;

describe("las opciones del mapa de calor", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { paint: "sides", limit: 0.85, underColor: "high", overColor: "chart3", mark: "low" },
      { paint: "under", limit: -3, painted: "over", paintedColor: "chart2" },
      { paint: "more", against: "row", scaleFrom: "zero", color: "chart6" },
      { facts: [], figures: "none", sums: "rows", showScale: false, showCard: false },
      { facts: [{ says: "whole" }, { says: "low", name: "Peor mes", detail: false }, {}] },
      { sumsName: "Todo el año", showBars: false, names: "rows" },
      { showUsual: false, showShare: false, showEnds: false },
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
      color: "red",
      paintedColor: "auto",
      underColor: "#ff0000",
      overColor: null,
      mark: "both",
      facts: "high",
      figures: "always",
      sums: true,
      sumsName: "x".repeat(41),
      showBars: "yes",
      names: "all",
      showScale: 1,
      order: "name",
      maxColumns: 61,
      maxRows: 41,
      showCard: null,
      showUsual: 1,
      showShare: "no",
      showEnds: {},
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

  it("de una lista de cifras se deja la que no dice nada, y no la lista entera", () => {
    const facts = [{ says: "sum" }, { says: "low", name: 3, detail: "no" }, null];
    expect(readOptions({ facts }).facts).toEqual([{ says: "low", name: "", detail: true }]);
    expect(schema?.safeParse({ facts }).success).toBe(false);
  });
});
