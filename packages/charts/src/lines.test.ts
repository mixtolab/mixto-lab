/**
 * The lines of a comparison and of a goal, and the value written at a line's end (ADR 0296). The
 * drawing is looked at, not the option.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { type ChartOption, ChartOptionError, checkChartOption } from "./option";
import { declaredTones } from "./style";
import { rgbOf, SVG_SURFACE, svgOf, withTooltip } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

const theme = chartTheme(factoryTheme, "light", "card");
const tones = declaredTones(theme);

const line = (name: string, data: number[], more: object = {}) => ({
  type: "line" as const,
  name,
  data,
  ...more,
});
const option: ChartOption = {
  xAxis: { type: "category", data: ["one", "two"] },
  yAxis: { type: "value" },
  series: [
    line("now", [40, 48], { lastValue: true }),
    line("before", [38, 45], { muted: true }),
    line("goal", [46, 46], { goalLine: true }),
  ],
};

function svg(drawn: ChartOption): string {
  const settings = { theme, option: drawn, values: MARKED, language: "en", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  const out = svgOf(chart);
  chart.dispose();
  return out;
}

const strokes = (drawn: string, color: string) =>
  drawn
    .split("<path")
    .filter(
      (path) => path.includes(`stroke="${rgbOf(color)}"`) || path.includes(`stroke="${color}"`),
    );

describe("a muted line, a goal line and a last value", () => {
  it("draws what is compared against in a quiet gray, and the goal dashed", () => {
    const drawn = svg(option);
    expect(tones.muted).not.toBe(tones.guide);
    expect(strokes(drawn, tones.muted).length).toBeGreaterThan(0);
    expect(strokes(drawn, tones.guide).some((path) => path.includes("stroke-dasharray"))).toBe(
      true,
    );
  });

  it("writes the last value at the end of the line that asks for it", () => {
    const without = { ...option, series: option.series.map((s) => ({ ...s, lastValue: false })) };
    expect(svg(option).split("<text").length).toBe(svg(without).split("<text").length + 1);
  });

  it("only takes them on a line", () => {
    const bars = { ...option, series: [{ type: "bar" as const, data: [1], muted: true }] };
    expect(() => checkChartOption(bars)).toThrow(ChartOptionError);
  });
});
