/** How far a value axis goes at least (ADR 0336). The scale that is drawn is looked at. */
import { chartTheme, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { type ChartOption, checkChartOption } from "./option";
import { SVG_SURFACE } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

const theme = chartTheme(factoryTheme, "light", "card");

function scaleOf(data: readonly number[], yAxis: object, more: object = {}): number[] {
  const option = {
    xAxis: { type: "category", data: data.map((_, at) => `n${at}`) },
    yAxis: { type: "value", ...yAxis },
    series: [{ type: "bar", data }],
    ...more,
  } as ChartOption;
  const settings = { theme, option, values: MARKED, language: "en", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  const model = chart as unknown as {
    getModel(): {
      getComponent(name: "yAxis"): { axis: { scale: { getExtent(): number[] } } };
    };
  };
  const ends = model.getModel().getComponent("yAxis").axis.scale.getExtent();
  chart.dispose();
  return ends;
}

describe("how far a value axis goes", () => {
  it("is at least what is asked, and what its values take when they go further", () => {
    expect(scaleOf([20, 30], { reach: { from: -10, to: 100 } })).toEqual([-10, 100]);
    expect(scaleOf([20, 130], { reach: { to: 100 } })[1]).toBeGreaterThanOrEqual(130);
    expect(scaleOf([-40, 30], { reach: { from: -10 } })[0]).toBeLessThanOrEqual(-40);
  });

  it("changes nothing when it is not further than the values", () => {
    expect(scaleOf([20, 30], { reach: { from: 0, to: 25 } })).toEqual(scaleOf([20, 30], {}));
  });

  it("is also that of bars that stand in columns, without the air a scale leaves", () => {
    const columns = { columns: { start: 100, inset: 16 } };
    expect(scaleOf([20, 30], {}, columns)).toEqual([0, 30]);
    expect(scaleOf([20, 30], { reach: { to: 100 } }, columns)).toEqual([0, 100]);
  });

  it("is rejected if it cannot be read", () => {
    const option = (reach: unknown) =>
      ({
        xAxis: { type: "category", data: ["a"] },
        yAxis: { type: "value", reach },
        series: [{ type: "bar", data: [1] }],
      }) as unknown as ChartOption;
    expect(() => checkChartOption(option({ to: 10 }))).not.toThrow();
    expect(() => checkChartOption(option({ to: "10" }))).toThrow();
    expect(() => checkChartOption(option(10))).toThrow();
  });
});
