import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import { NO_MARKS } from "@mixto/widgets-kit/series";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { type LineOptions, MAX_SERIES, readOptions } from "./options";

const schema = widget.versions[widget.manifest.version]?.options;
const DEFAULTS: LineOptions = {
  area: "auto",
  names: [],
  showLegend: true,
  showPeriods: true,
  showCompared: true,
  form: DEFAULT_FORM,
  marks: NO_MARKS,
  styles: [],
  colors: [],
  endValues: true,
  axisStart: "auto",
  figures: "columns",
  headline: "total",
  measures: "together",
  differences: "both",
  goodWhen: "neither",
  judgeOpenPeriod: false,
  shade: "none",
  smooth: true,
  tablePlace: "around",
  columnDays: "auto",
  showValues: true,
  words: { current: "", compared: "", difference: "" },
  changeDecimals: null,
  showCard: true,
  showRank: true,
  axes: {
    minimum: null,
    maximum: null,
    valueTitle: "",
    showCategories: true,
    categoryTitle: "",
    gridLines: true,
  },
  showStart: true,
  margins: { top: null, right: null, bottom: null, left: null },
  look: {
    thickness: "normal",
    strength: "soft",
    points: false,
    comparedColor: undefined,
    comparedStroke: "solid",
  },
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
      { figures: "both", tablePlace: "bottom", columnDays: "7", showValues: false },
      { currentName: "This week", comparedName: "Plan", differenceName: "Gap", changeDecimals: 2 },
      { showCard: false, showRank: false, showPoints: true, thickness: "thick" },
      { areaStrength: "strong", comparedColor: "chart3", comparedStroke: "dashed" },
      { axisMin: -5, axisMax: 40, valueTitle: "Degrees", categoryTitle: "Day" },
      { showCategories: false, gridLines: false, axisMin: 3 },
      { showStart: false, marginTop: "none", marginRight: "large", marginLeft: "huge" },
      { marginBottom: "tiny", marginTop: "auto" },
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

  it("a margin that is not one of the steps goes back to the one it had", () => {
    expect(readOptions({ marginTop: "wide", marginLeft: 20 }).margins).toEqual(DEFAULTS.margins);
    expect(schema?.safeParse({ marginTop: "wide" }).success).toBe(false);
    expect(schema?.safeParse({ marginTop: 20 }).success).toBe(false);
  });

  it("an axis that would end before it starts goes where the data asks for", () => {
    const limits = (options: object) => {
      const { minimum, maximum } = readOptions(options).axes;
      return [minimum, maximum];
    };
    expect(limits({ axisMin: 10, axisMax: 5 })).toEqual([null, null]);
    expect(limits({ axisMin: 5, axisMax: 5 })).toEqual([null, null]);
    expect(limits({ axisMin: 10 })).toEqual([10, null]);
    expect(limits({ axisMin: 0, axisMax: 5 })).toEqual([0, 5]);
  });
});
