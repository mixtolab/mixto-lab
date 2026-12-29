/** The value at the end of a line is written whole or not at all. */
import { chartTheme, factoryTheme } from "@mixto/core";
import { setPlatformAPI } from "echarts/core";
import { describe, expect, it, vi } from "vitest";
import { openChart } from "./chart";
import type { ChartOption } from "./option";
import { SVG_SURFACE } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

const theme = chartTheme(factoryTheme, "light");
const WEEKS = 52;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** Node has no letters: each character takes what the theme's letter takes in a browser, about. */
const CHAR = 6.8;
setPlatformAPI({ measureText: (text) => ({ width: (text?.length ?? 0) * CHAR }) });

/** Draws a line that reaches the right edge and writes `text` at its end, on a chart so wide. */
function drawn(text: string, width: number) {
  const values = {
    ...MARKED,
    format: {
      ...MARKED.format,
      of: (shape: { kind: string }) => () => ({
        ok: true as const,
        text: shape.kind === "datetime" ? "d" : text,
      }),
    },
  };
  const option: ChartOption = {
    xAxis: { type: "time" },
    yAxis: { type: "value" },
    series: [
      {
        type: "line",
        data: Array.from({ length: WEEKS }, (_, i) => [i * WEEK_MS, i + 1]),
        lastValue: true,
      },
    ],
  };
  const settings = { theme, option, values, language: "es", motion: false } as const;
  const surface = { ...SVG_SURFACE, width };
  const { chart, handle } = openChart(null, settings, surface);
  /** The boxes of the texts written at the right of the plot. */
  const ends = () => {
    chart.getZr().flush();
    return chart
      .getZr()
      .storage.getDisplayList(true)
      .flatMap((element) => {
        const style = (element as { style?: { text?: unknown } }).style;
        if (element.invisible || style?.text !== text) return [];
        const box = element.getBoundingRect().clone();
        box.applyTransform(element.getComputedTransform());
        // The axes write the same text here: only what is past the middle is the end of the line.
        return box.x > chart.getWidth() / 2 ? [{ left: box.x, right: box.x + box.width }] : [];
      });
  };
  return { chart, handle, ends };
}

describe("the value at the end of a line", () => {
  it.each(["CLP 44.5M", "$123,4 mil M", "44,5 M CLP"])("is written whole: %s", (text) => {
    const { chart, ends } = drawn(text, 600);
    expect(ends()).toHaveLength(1);
    expect(ends()[0]?.right).toBeLessThanOrEqual(600);
    chart.dispose();
  });

  it("is not written at all on a chart too narrow for it, and comes back with room", () => {
    const text = "CLP 123,456,789,012";
    const { chart, handle, ends } = drawn(text, 240);
    expect(ends()).toHaveLength(0);
    // Without a page the library cannot measure its box: it is told the new width.
    const resize = chart.resize.bind(chart);
    const wider = vi
      .spyOn(chart, "resize")
      .mockImplementation(() => resize({ width: 900, height: SVG_SURFACE.height }));
    handle.resize();
    wider.mockRestore();
    expect(ends()).toHaveLength(1);
    expect(ends()[0]?.right).toBeLessThanOrEqual(900);
    chart.dispose();
  });
});
