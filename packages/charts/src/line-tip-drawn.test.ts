/**
 * The tip goes where the line ends at each moment. The library draws both on its own clock, so here
 * that clock is moved by hand and what it leaves in the drawing is read.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { setPlatformAPI, use } from "echarts/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openChart } from "./chart";
import { heightAt } from "./line-tip";
import type { ChartOption } from "./option";
import { SVG_SURFACE } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

// Node has no letters: without a width of their own there is no value to leave room for.
setPlatformAPI({ measureText: (text) => ({ width: (text?.length ?? 0) * 6.8 }) });

const PACE = { duration: 800, easing: "cubic-bezier(0.23,1,0.32,1)" };
const line = (data: (number | null)[], more = {}) => ({ type: "line" as const, data, ...more });
const option = (...series: object[]): ChartOption =>
  ({
    xAxis: { type: "category", data: ["a", "b", "c", "d", "e"], boundaryGap: false },
    yAxis: { type: "value" },
    series,
  }) as ChartOption;

interface Piece {
  type: string;
  z: number;
  x: number;
  y: number;
  ignore: boolean;
  shape: { x: number; width: number; points?: ArrayLike<number> };
  __clipPaths?: Piece[];
  /** How the piece goes on the drawing: its size first, its place last. */
  getComputedTransform(): readonly number[] | null;
}

function open(drawn: ChartOption) {
  const { chart, handle } = openChart(
    null,
    {
      theme: chartTheme(factoryTheme, "light"),
      option: drawn,
      values: MARKED,
      language: "en",
      motion: PACE,
    },
    SVG_SURFACE,
  );
  const pieces = () => chart.getZr().storage.getDisplayList(true) as unknown as Piece[];
  const tips = () => pieces().filter((one) => one.type === "circle" && one.z === 10);
  /** How far the line is uncovered. */
  const edge = () => {
    const clip = pieces().find((one) => one.__clipPaths?.length)?.__clipPaths?.[0];
    return clip ? clip.shape.x + clip.shape.width : Number.NaN;
  };
  /** Where the points of the line are now. */
  const points = () => [
    ...Array.from(pieces().find((one) => one.type === "ec-polyline")?.shape.points ?? []),
  ];
  /** The points of the line that are seen at its end, this layer's and the library's. */
  const ends = () => {
    const last = Math.max(...points().filter((_, index) => index % 2 === 0));
    return pieces().filter((one) => {
      const [size = 1, , , , x = Number.NaN] = one.getComputedTransform() ?? [];
      const point = one.type === "circle" || one.type === "path";
      return point && !one.ignore && size > 0.1 && Math.abs(x - last) < 3;
    });
  };
  const at = (ms: number) => {
    vi.setSystemTime(START + ms);
    chart.getZr().animation.update(true);
    chart.getZr().flush();
  };
  return { chart, handle, tips, edge, points, ends, at };
}

let draws = 0;
let asOnAPage = false;
let clockOnDrawing = false;
use((registers) => {
  registers.registerPostUpdate((_, api) => {
    draws += 1;
    // On a canvas the library starts its clock as soon as it draws, without waiting for a frame.
    if (clockOnDrawing) api.getZr().animation.update(true);
  });
  // Without a page the library brings its points in at once. On a page they wait for their turn.
  registers.registerProcessor((model) => {
    if (asOnAPage) Object.assign(model, { ssr: false });
  });
});

const START = 1_000_000;
beforeEach(() => {
  asOnAPage = false;
  clockOnDrawing = false;
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a line drawn at the pace of whoever shows it", () => {
  it("carries its point at its very tip the whole way", () => {
    const { chart, tips, edge, at } = open(option(line([3, 8, 5, 9, 7])));
    at(0);
    const seen: number[] = [];
    for (const ms of [40, 80, 160, 240, 400]) {
      at(ms);
      const [tip] = tips();
      expect(Math.abs((tip?.x ?? Number.NaN) - edge()), `at ${ms} ms`).toBeLessThan(3);
      seen.push(edge());
    }
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    // It brakes: halfway through its time it is almost there.
    expect(edge()).toBeGreaterThan(SVG_SURFACE.width * 0.85);
    chart.dispose();
  });

  it("also when the first frame comes late, as in any browser", () => {
    // The clock of the library starts on drawing, and that of whatever is put on it, a frame later.
    clockOnDrawing = true;
    const { chart, tips, edge, at } = open(option(line([3, 8, 5, 9, 7])));
    for (const ms of [16, 40, 60, 90, 160, 240]) {
      at(ms);
      const [tip] = tips();
      if (ms > 16) expect(tip?.x, `at ${ms} ms`).toBeCloseTo(edge(), 0);
    }
    chart.dispose();
  });

  it("does not move the line while it is drawn, though it leaves room for the value at its end", () => {
    const { chart, tips, points, at } = open(option(line([3, 8, 5, 9, 7], { lastValue: true })));
    at(0);
    at(120);
    const [tip] = tips();
    const early = points();
    expect(early.length).toBeGreaterThan(0);
    expect(tip?.y).toBeCloseTo(heightAt(early, tip?.x ?? Number.NaN) ?? Number.NaN, 0);
    at(790);
    expect(points()).toEqual(early);
    // The room for the value: the line ends well before the edge of the chart.
    expect(Math.max(...early.filter((_, at) => at % 2 === 0))).toBeLessThan(SVG_SURFACE.width - 30);
    chart.dispose();
  });

  // The library moves the lines from one drawing to the next: with two, the line would slide away
  // from its point.
  it("is drawn only once, with the room for the value at its end already in it", () => {
    const { series } = option(line([3, 8, 5, 9, 7], { lastValue: true }));
    const once = { xAxis: { type: "value" }, yAxis: { type: "value" }, series } as ChartOption;
    const data = [3, 8, 5, 9, 7].map((value, index) => [index, value]);
    const drawnOption = { ...once, series: [{ ...once.series[0], data }] } as ChartOption;
    draws = 0;
    const { chart, handle } = open(drawnOption);
    expect(draws).toBe(1);
    handle.setOption({
      ...drawnOption,
      series: [{ ...once.series[0], data: data.slice(1) }],
    } as ChartOption);
    expect(draws).toBe(2);
    chart.dispose();
  });

  it("goes no further than the last value, though the axis goes on", () => {
    const { chart, tips, at } = open(option(line([3, 8, 5, null, null])));
    at(0);
    at(790);
    const [tip] = tips();
    expect(tip?.x).toBeLessThan(SVG_SURFACE.width * 0.6);
    chart.dispose();
  });

  it("leaves its place to the real point once it has arrived", () => {
    const { chart, tips, at } = open(option(line([3, 8, 5, 9, 7])));
    // The clock goes frame by frame: a movement starts to count when it is first looked at.
    for (let ms = 0; ms <= 800; ms += 20) at(ms);
    expect(tips()).toHaveLength(1);
    for (let ms = 820; ms <= 2200; ms += 20) at(ms);
    expect(tips()).toHaveLength(0);
    chart.dispose();
  });

  // The library brings the real point in later than the line: whatever takes this one away before
  // that has to bring the real one, or the line is left without any.
  it.each<[string, (chart: ReturnType<typeof open>) => void]>([
    [
      "a new size",
      ({ chart, handle }) => {
        // Without a page there is no box to measure.
        const resize = chart.resize.bind(chart);
        vi.spyOn(chart, "resize").mockImplementation(() =>
          resize({ width: 640, height: SVG_SURFACE.height }),
        );
        handle.resize();
      },
    ],
    ["another theme", ({ handle }) => handle.setTheme(chartTheme(factoryTheme, "dark"))],
    ["other data", ({ handle }) => handle.setOption(option(line([1, 2, 3, 4, 5])))],
  ])("has its point at the end after %s, also before the real one was due", (_, change) => {
    asOnAPage = true;
    const opened = open(option(line([3, 8, 5, 9, 7])));
    for (let ms = 0; ms <= 600; ms += 20) opened.at(ms);
    expect(opened.ends()).toHaveLength(1);
    change(opened);
    opened.at(620);
    expect(opened.ends()).toHaveLength(1);
    for (let ms = 640; ms <= 2200; ms += 20) opened.at(ms);
    expect(opened.ends()).toHaveLength(1);
    opened.chart.dispose();
  });

  it("leaves nothing of its own when the data change halfway", () => {
    const { chart, handle, tips, at } = open(option(line([3, 8, 5, 9, 7])));
    at(0);
    at(200);
    expect(tips()).toHaveLength(1);
    handle.setOption(option(line([1, 2, 3, 4, 5])));
    expect(tips()).toHaveLength(0);
    chart.dispose();
  });
});
