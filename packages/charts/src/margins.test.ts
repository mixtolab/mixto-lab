/**
 * The margins a person asks for (ADR 0339): where the drawing is, looked at in the library, and that
 * no written pair of them leaves a chart without a drawing.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { type PlotMargins, plotEdges } from "./margins";
import { type ChartOption, ChartOptionError, checkChartOption } from "./option";
import { SVG_SURFACE } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

const NONE = { top: null, right: null, bottom: null, left: null };
const theme = chartTheme(factoryTheme, "light");
const BOX = { width: 600, height: 300 };

const option = (more: object, line: object = {}): ChartOption =>
  ({
    xAxis: { type: "category", data: ["a", "b", "c"] },
    yAxis: { type: "value" },
    series: [{ type: "line", data: [3, 5, 4], ...line }],
    ...more,
  }) as ChartOption;

/** What is left between the drawing and each edge of its box. */
function around(drawn: ChartOption, next?: ChartOption) {
  const { chart, handle } = openChart(
    null,
    { theme, option: drawn, values: MARKED, language: "en", motion: false },
    { ...SVG_SURFACE, ...BOX },
  );
  if (next) handle.setOption(next);
  const { x, y, width, height } = (
    chart as unknown as {
      getModel(): {
        getComponent(type: "grid"): {
          coordinateSystem: {
            getRect(): { x: number; y: number; width: number; height: number };
          };
        };
      };
    }
  )
    .getModel()
    .getComponent("grid")
    .coordinateSystem.getRect();
  handle.dispose();
  return { top: y, right: BOX.width - x - width, bottom: BOX.height - y - height, left: x };
}

describe("the margins of a plot", () => {
  const columns = { start: 120, inset: 24 };

  it("without any written, the drawing is where it was before the box gave its own room", () => {
    const before = around(option({}));
    const now = around(option({ margins: { inset: 24, ...NONE } }));
    expect(now.top).toBeCloseTo(before.top);
    for (const side of ["right", "bottom", "left"] as const) {
      expect(now[side]).toBeCloseTo(before[side] + 24);
    }
  });

  it("each side moves only itself, from the edge of the box", () => {
    const base = around(option({ margins: { inset: 24, ...NONE } }));
    const wide = around(option({ margins: { inset: 24, ...NONE, right: 80 } }));
    expect(wide.right - base.right).toBeCloseTo(80 - 24 - theme.space);
    expect(wide.left).toBeCloseTo(base.left);
    expect(wide.top).toBeCloseTo(base.top);
    const high = around(option({ margins: { inset: 24, ...NONE, top: 60 } }));
    expect(high.top - base.top).toBeCloseTo(60 - theme.space);
    expect(high.bottom).toBeCloseTo(base.bottom);
  });

  it("keeps the room of the value at the end of a line, and gives it back", () => {
    const line = { lastValue: true };
    const tight = around(option({ margins: { inset: 24, ...NONE, right: 0 } }, line));
    expect(tight.right).toBeGreaterThan(0);
    const loose = around(option({ margins: { inset: 24, ...NONE, right: 30 } }, line));
    expect(loose.right - tight.right).toBeCloseTo(30);
    const none = around(
      option({ margins: { inset: 24, ...NONE, right: 90 } }, line),
      option({ margins: { inset: 24, ...NONE } }, line),
    );
    expect(none).toEqual(around(option({ margins: { inset: 24, ...NONE } }, line)));
  });

  it("in a plot with columns, the first one stays where its table has it", () => {
    const given: PlotMargins = { inset: 24, top: 50, right: 40, bottom: 30, left: 70 };
    expect(around(option({ columns, margins: given }))).toEqual({
      top: 50,
      right: 40,
      bottom: 30,
      left: 120,
    });
    expect(around(option({ columns, margins: { inset: 24, ...NONE } }))).toEqual(
      around(option({ columns })),
    );
  });

  it("bars stand on the bottom of their columns, whatever side is chosen", () => {
    const bars = { series: [{ type: "bar", data: [3, 5, 4], pieces: {} }], columns };
    const before = around(option(bars));
    expect(before.bottom).toBeCloseTo(0);
    const wide = around(option({ ...bars, margins: { inset: 24, ...NONE, right: 40 } }));
    expect(wide).toEqual({ ...before, right: 40 });
    const none = around(option({ ...bars, margins: { inset: 24, ...NONE, top: 0, bottom: 0 } }));
    expect(none).toEqual({ ...before, top: 0 });
  });

  it("one that says where it starts does, however long what its scale writes is", () => {
    const margins = { inset: 24, ...NONE, start: 140 };
    const short = around(option({ margins }));
    const long = around(option({ margins }, { data: [3_000_000, 5_000_000, 4_000_000] }));
    expect(short.left).toBeCloseTo(140);
    expect(long).toEqual(short);
    // Without it, each one leaves what its own figures need.
    const free = (data: readonly number[]) =>
      around(option({ margins: { inset: 24, ...NONE } }, { data })).left;
    expect(free([3_000_000, 5_000_000])).toBeGreaterThan(free([3, 5]) + 10);
  });

  it("the names under it leave the margin of the bottom, and stay in the box", () => {
    const start = (bottom: number | null) => ({ inset: 24, ...NONE, start: 90, bottom });
    const own = around(option({ margins: start(null) })).bottom;
    expect(own).toBeGreaterThan(theme.font.size);
    expect(around(option({ margins: start(40) })).bottom).toBeGreaterThanOrEqual(40);
  });

  it("always leaves a drawing", () => {
    const all = { inset: 24, top: 100, right: 100, bottom: 100, left: 100 };
    const small = plotEdges(all, undefined, theme.space, { width: 150, height: 90 });
    expect(small.left + small.right).toBeCloseTo(90);
    expect(small.top + small.bottom).toBeCloseTo(54);
  });

  it("rejects what is not a room in pixels", () => {
    for (const margins of [
      5,
      {},
      { inset: 24, ...NONE, top: -1 },
      { inset: 24, ...NONE, left: "3" },
      { inset: 24, ...NONE, start: -1 },
    ]) {
      expect(() => checkChartOption(option({ margins }))).toThrow(ChartOptionError);
    }
  });
});
