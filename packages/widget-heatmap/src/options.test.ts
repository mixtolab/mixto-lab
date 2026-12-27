import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[1]?.options;

describe("las opciones del mapa de calor", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { showValues: true, showScale: false, scaleFrom: "zero" },
      { maxColumns: 60, maxRows: 40 },
      { maxColumns: 2, maxRows: 2, format: "percent", decimals: 1, abbreviate: "never" },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      showValues: "si",
      showScale: 1,
      scaleFrom: "max",
      maxColumns: 61,
      maxRows: 41,
      format: "bytes",
      decimals: 2.5,
      abbreviate: "no",
    };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ maxColumns: 1, maxRows: 1 })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });
});
