import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import { NO_MARKS } from "@mixto/widgets-kit/series";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { type ComboOptions, MAX_SERIES, readOptions } from "./options";

const schema = widget.versions[2]?.options;
const DEFAULTS: ComboOptions = {
  stacked: false,
  barNames: [],
  lineNames: [],
  showLegend: true,
  smooth: true,
  leftForm: DEFAULT_FORM,
  rightForm: DEFAULT_FORM,
  marks: NO_MARKS,
};

describe("las opciones del combinado", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { smooth: false },
      { stacked: true, showLegend: false, barNames: ["Venta"], lineNames: ["", "Tasa"] },
      { leftFormat: "currency", leftDecimals: 0, rightFormat: "percent", rightAbbreviate: "never" },
      { references: [{ kind: "average" }], annotations: [{ at: "2026-03-02", series: 1 }] },
    ]) {
      expect(readOptions(given)).toEqual(readOptions(schema?.parse(given)));
    }
    expect(readOptions(schema?.parse({}))).toEqual(DEFAULTS);
    expect(readOptions({})).toEqual(DEFAULTS);
    expect(readOptions({ rightFormat: "percent", rightDecimals: 1 }).rightForm).toEqual({
      ...DEFAULT_FORM,
      format: "percent",
      decimals: 1,
    });
    expect(readOptions({ rightFormat: "percent" }).leftForm).toEqual(DEFAULT_FORM);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    expect(readOptions({ stacked: "yes", leftFormat: "bytes", barNames: 3 })).toEqual(DEFAULTS);
    expect(readOptions(null)).toEqual(DEFAULTS);
    expect(schema?.safeParse({ leftFormat: "bytes" }).success).toBe(false);
    expect(schema?.safeParse({ format: "number" }).success).toBe(false);
    expect(
      schema?.safeParse({ lineNames: Array.from({ length: MAX_SERIES + 1 }, () => "") }).success,
    ).toBe(false);
  });
});
