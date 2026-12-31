/**
 * The lines of a comparison and of a goal, and the value written at a line's end (ADR 0296). The
 * drawing is looked at, not the option.
 */
import { chartScale, chartTheme, factoryTheme } from "@mixto/core";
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

  it("draws a line as thick, as filled and with as many points as it asks for", () => {
    const look = (more: object) => {
      const series = [line("now", [40, 48, 44], { areaStyle: {}, ...more })];
      const xAxis = { type: "category", data: ["one", "two", "three"] };
      const settings = { theme, option: { ...option, xAxis, series }, values: MARKED } as const;
      const { chart } = openChart(
        null,
        { ...settings, language: "en", motion: false },
        SVG_SURFACE,
      );
      const pieces = chart.getZr().storage.getDisplayList(true) as unknown as readonly {
        type: string;
        style: { lineWidth?: number; opacity?: number; stroke?: unknown };
      }[];
      const styleOf = (type: string) => pieces.find((piece) => piece.type === type)?.style;
      const said = {
        width: styleOf("ec-polyline")?.lineWidth,
        fill: styleOf("ec-polygon")?.opacity,
        // A point that is seen carries its ring.
        points: pieces.filter(
          ({ type, style }) =>
            !type.startsWith("ec-") &&
            style.opacity === 1 &&
            style.lineWidth === chartScale.endPointRing,
        ).length,
      };
      chart.dispose();
      return said;
    };
    expect(look({})).toEqual({
      width: chartScale.lineWidth,
      fill: chartScale.areaOpacity,
      points: 1,
    });
    expect(look({ weight: "thin" }).width).toBe(chartScale.thinLineWidth);
    expect(look({ weight: "thick" }).width).toBe(chartScale.thickLineWidth);
    expect(look({ areaStrength: "medium" }).fill).toBe(chartScale.mediumAreaOpacity);
    expect(look({ areaStrength: "strong" }).fill).toBe(chartScale.strongAreaOpacity);
    expect(look({ everyPoint: true }).points).toBe(3);
  });

  it("takes only what is in each list, and only on a line", () => {
    for (const bad of [
      { weight: 7 },
      { weight: "huge" },
      { areaStrength: 0.9 },
      { everyPoint: "yes" },
      { type: "bar", weight: "thick" },
      { type: "bar", dashed: true },
    ]) {
      expect(() =>
        checkChartOption({
          ...option,
          series: [{ ...line("one", [1]), ...bad } as ChartOption["series"][number]],
        }),
      ).toThrow(ChartOptionError);
    }
  });

  it("only takes them on a line", () => {
    const bars = { ...option, series: [{ type: "bar" as const, data: [1], muted: true }] };
    expect(() => checkChartOption(bars)).toThrow(ChartOptionError);
  });
});
