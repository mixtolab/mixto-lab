import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import { NO_MARKS } from "@mixto/widgets-kit/series";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { type LineOptions, MAX_SERIES, readOptions } from "./options";

const schema = widget.versions[widget.manifest.version]?.options;
const DEFAULTS: LineOptions = {
  area: "filled",
  names: [],
  showLegend: true,
  showPeriods: true,
  showCompared: true,
  form: DEFAULT_FORM,
  marks: NO_MARKS,
  styles: [],
  colors: [],
  endValues: true,
  fromZero: true,
  figures: "columns",
  headline: "total",
  measures: "together",
  differences: "both",
  goodWhen: "neither",
  judgeOpenPeriod: false,
  shade: "none",
  smooth: true,
};

describe("las opciones de la línea", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { area: "stacked", showLegend: false, format: "percent", decimals: 1, abbreviate: "never" },
      { names: ["Venta", ""], references: [{ label: "Meta", value: 10 }] },
      { annotations: [{ label: "Pico", at: "2026-03-02", series: 0 }] },
      { colors: ["auto", "chart5"] },
      { figures: "axis", headline: "last", measures: "single", differences: "amount" },
      { goodWhen: "down", judgeOpenPeriod: true, shade: "friday_saturday", smooth: false },
    ]) {
      expect(readOptions(given)).toEqual(readOptions(schema?.parse(given)));
    }
    expect(readOptions(schema?.parse({}))).toEqual(DEFAULTS);
    expect(readOptions({})).toEqual(DEFAULTS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    expect(readOptions({ area: "dotted", showLegend: "no", names: "a" })).toEqual(DEFAULTS);
    expect(readOptions(null)).toEqual(DEFAULTS);
    expect(schema?.safeParse({ area: "dotted" }).success).toBe(false);
    expect(schema?.safeParse({ color: "#ff0000" }).success).toBe(false);
    expect(
      schema?.safeParse({ names: Array.from({ length: MAX_SERIES + 1 }, () => "") }).success,
    ).toBe(false);
  });
});
