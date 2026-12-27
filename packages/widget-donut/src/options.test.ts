import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[1]?.options;

describe("las opciones de la dona", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { shape: "pie", showTotal: false, totalLabel: "Venta neta" },
      { showLegend: false, legendValues: "share", maxSlices: 24 },
      { maxSlices: 2, format: "currency", decimals: 2, abbreviate: "always" },
      { totalLabel: "  Con espacios  " },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      shape: "ring",
      showTotal: "no",
      totalLabel: "x".repeat(41),
      showLegend: 1,
      legendValues: "all",
      maxSlices: 25,
      format: "bytes",
      decimals: 1.5,
      abbreviate: "yes",
    };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ maxSlices: 1 })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
    expect(schema?.safeParse({ maxSlices: 1 }).success).toBe(false);
  });
});
