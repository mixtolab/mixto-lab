import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import { NO_MARKS } from "@mixto/widgets-kit/series";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { type BarOptions, MAX_NOTE, MAX_SERIES, readOptions } from "./options";

const schema = widget.versions[widget.manifest.version]?.options;
const DEFAULTS: BarOptions = {
  stacked: false,
  horizontal: false,
  names: [],
  showLegend: true,
  form: DEFAULT_FORM,
  marks: NO_MARKS,
  bySign: false,
  showValueAxis: true,
  note: "",
};

describe("las opciones de las barras", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      {
        stacked: true,
        horizontal: true,
        showLegend: false,
        format: "percent",
        decimals: 1,
        abbreviate: "never",
      },
      { names: ["Venta", ""], references: [{ label: "Meta", value: 10 }] },
      { annotations: [{ label: "Pico", at: "2026-03-02", series: 0 }] },
      { bySign: true, showValueAxis: false, note: "over or short of goal" },
    ]) {
      expect(readOptions(given)).toEqual(readOptions(schema?.parse(given)));
    }
    expect(readOptions(schema?.parse({}))).toEqual(DEFAULTS);
    expect(readOptions({})).toEqual(DEFAULTS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    expect(readOptions({ stacked: "yes", horizontal: 1, showLegend: "no", names: "a" })).toEqual(
      DEFAULTS,
    );
    expect(readOptions(null)).toEqual(DEFAULTS);
    expect(schema?.safeParse({ stacked: "yes" }).success).toBe(false);
    expect(readOptions({ bySign: 1, showValueAxis: "no", note: 7 })).toEqual(DEFAULTS);
    expect(schema?.safeParse({ note: "x".repeat(MAX_NOTE + 1) }).success).toBe(false);
    expect(schema?.safeParse({ color: "#ff0000" }).success).toBe(false);
    expect(
      schema?.safeParse({ names: Array.from({ length: MAX_SERIES + 1 }, () => "") }).success,
    ).toBe(false);
  });
});
