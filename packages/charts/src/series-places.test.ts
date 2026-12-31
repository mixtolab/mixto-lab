/**
 * Which color of the palette each series takes (ADR 0329): that of its place, or the one it asks
 * for. The legend of a widget paints by the same place, so the drawing is looked at, not the option.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { type ChartOption, ChartOptionError, checkChartOption } from "./option";
import { rgbOf, SVG_SURFACE, svgOf, withTooltip } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

const theme = chartTheme(factoryTheme, "light", "card");

const optionWith = (series: readonly object[]): ChartOption => ({
  xAxis: { type: "category", data: ["one", "two"] },
  yAxis: { type: "value" },
  series: series.map((one, index) => ({
    type: "line" as const,
    name: `s${index}`,
    data: [index + 1, index + 2],
    ...one,
  })),
});

/** The places of the palette a drawing has strokes of, in order. */
function placesOf(series: readonly object[]): number[] {
  const option = optionWith(series);
  const settings = { theme, option, values: MARKED, language: "en", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  const drawn = svgOf(chart);
  chart.dispose();
  return theme.categorical.flatMap((color, place) =>
    [rgbOf(color), color].some((written) => drawn.includes(`stroke="${written}"`)) ? [place] : [],
  );
}

describe("the color of each series", () => {
  it("is that of its place", () => {
    expect(placesOf([{}, {}, {}])).toEqual([0, 1, 2]);
  });

  it("stays that of its place behind a gray one, as the legend says", () => {
    expect(placesOf([{ muted: true }, {}])).toEqual([1]);
    expect(placesOf([{}, { goalLine: true }, {}])).toEqual([0, 2]);
  });

  it("is the one it asks for, and the others keep theirs", () => {
    expect(placesOf([{ palettePlace: 3 }, {}])).toEqual([1, 3]);
    // Past the last one it starts again, as the legend does.
    expect(placesOf([{ palettePlace: theme.categorical.length }])).toEqual([0]);
  });

  it("goes with its projection and with what it is compared with", () => {
    expect(
      placesOf([
        { name: "a", palettePlace: 4 },
        { name: "a", projected: true },
        { name: "b", compared: true },
        {},
      ]),
    ).toEqual([1, 4]);
  });

  it("of what it is compared with is the one it asks for, without moving the others", () => {
    expect(placesOf([{}, { compared: true, palettePlace: 4 }, {}])).toEqual([0, 1, 4]);
  });

  it("of a goal is the one it asks for: without asking, it is gray", () => {
    expect(placesOf([{ goalLine: true, palettePlace: 3 }])).toEqual([3]);
    expect(placesOf([{ goalLine: true }])).toEqual([]);
  });

  it("does not come back to a gray line in its projection nor in what it is compared with", () => {
    const gray = { muted: true };
    expect(
      placesOf([
        { ...gray, name: "a" },
        { ...gray, name: "a", projected: true },
      ]),
    ).toEqual([]);
    expect(placesOf([gray, { ...gray, compared: true }])).toEqual([]);
  });

  it("is a place of the palette, on a line or a bar", () => {
    const check = (series: object) => () => checkChartOption(optionWith([series]));
    expect(check({ type: "bar", palettePlace: 2 })).not.toThrow();
    for (const wrong of [-1, 1.5, "chart2", "#ff0000"]) {
      expect(check({ palettePlace: wrong })).toThrow(ChartOptionError);
    }
    expect(check({ type: "scatter", palettePlace: 1 })).toThrow(ChartOptionError);
    expect(() => checkChartOption({ ...optionWith([{}]), palettePlace: 1 })).toThrow(
      ChartOptionError,
    );
  });
});
