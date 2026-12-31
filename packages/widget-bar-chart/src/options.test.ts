import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import { NO_MARKS } from "@mixto/widgets-kit/series";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { type BarOptions, MAX_NOTE, MAX_SERIES, ROWS, readOptions } from "./options";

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
  styles: [],
  colors: [],
  comparedColor: undefined,
  margins: { top: null, right: null, bottom: null, left: null },
  showParts: true,
  figures: "columns",
  columnsBy: "auto",
  order: "given",
  axes: {
    minimum: null,
    maximum: null,
    valueTitle: "",
    categoryTitle: "",
    showCategories: true,
    gridLines: true,
  },
  shade: "none",
  fill: "soft",
  headline: "total",
  measures: "together",
  showCompared: true,
  showPeriods: true,
  showValues: true,
  showComparedValue: false,
  tablePlace: "around",
  differences: "both",
  changeDecimals: null,
  words: { current: "", compared: "", difference: "" },
  goodWhen: "neither",
  judgeOpenPeriod: false,
  rest: "none",
  restName: "",
  lastInFull: true,
  lastIsOpen: false,
  highlighted: [],
  limitMoves: false,
  showShare: true,
  showCard: true,
  showRank: true,
  rows: ROWS.default,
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
      {
        styles: ["solid", "muted", "target"],
        colors: ["chart2", "auto"],
        highlighted: [false, true],
        figures: "axis",
        axisMin: -10,
        axisMax: 40.5,
        valueTitle: "Trips",
        categoryTitle: "Month",
        showCategories: false,
        gridLines: false,
        fill: "full",
      },
      {
        columnsBy: "week",
        order: "highest",
        shade: "saturday_sunday",
        headline: "met",
        measures: "single",
        showCompared: false,
        currentName: "this route",
        comparedName: "the plan",
        differenceName: "gap",
        tablePlace: "bottom",
        changeDecimals: 0,
        showPeriods: false,
        showValues: false,
        showComparedValue: true,
        differences: "percent",
        goodWhen: "down",
        judgeOpenPeriod: true,
      },
      {
        comparedColor: "chart3",
        showParts: false,
        marginTop: "none",
        marginBottom: "tiny",
        marginLeft: "huge",
        marginRight: "auto",
      },
      {
        rest: "hidden",
        restName: "Everyone else",
        lastInFull: false,
        lastIsOpen: true,
        limitMoves: true,
        showShare: false,
        showCard: false,
        showRank: false,
        figures: "both",
        rows: 30,
      },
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
      readOptions({
        styles: "solid",
        colors: 3,
        figures: "table",
        tablePlace: "side",
        changeDecimals: 1.5,
        differenceName: 4,
        axisMin: "0",
        axisMax: Number.NaN,
        rest: true,
        rows: 0,
        highlighted: "first",
        restName: null,
      }),
    ).toEqual(DEFAULTS);
    for (const wrong of [{ rows: 0 }, { rows: ROWS.max + 1 }, { axisMax: "9" }, { rest: "gone" }]) {
      expect(schema?.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
    }
    expect(
      schema?.safeParse({ names: Array.from({ length: MAX_SERIES + 1 }, () => "") }).success,
    ).toBe(false);
  });
});
