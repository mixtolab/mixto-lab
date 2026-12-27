import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[1]?.options;

describe("las opciones de la dispersión", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { xLine: "median", yLine: "value", yValue: 0.25, xValue: -3 },
      { topRight: "Estrellas", topLeft: " Promesas ", bottomLeft: "Dudas", bottomRight: "Vacas" },
      { showCounts: false, showLegend: false, xDecimals: 0, yDecimals: 2 },
      { maxPoints: 2000, maxGroups: 12 },
      { xLine: "none", maxPoints: 10, maxGroups: 2 },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      xLine: "mode",
      yLine: 3,
      xValue: "10",
      yValue: Number.POSITIVE_INFINITY,
      topRight: "x".repeat(31),
      topLeft: false,
      bottomLeft: 4,
      bottomRight: ["Vacas"],
      showCounts: "si",
      showLegend: 0,
      xDecimals: 11,
      yDecimals: 0.5,
      maxPoints: 2001,
      maxGroups: 1,
    };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });
});
