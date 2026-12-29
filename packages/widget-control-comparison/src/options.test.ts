import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[2]?.options;

describe("las opciones de control-comparison", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { choices: ["none"] },
      { choices: ["previous_year", "none"], showLabel: false },
      { look: "switch", switchTo: "previous_period" },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = { choices: ["shift"], showLabel: null, look: "dial", switchTo: "none" };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });
});
