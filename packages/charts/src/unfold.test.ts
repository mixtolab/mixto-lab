/**
 * The parts of a chart arrive along the axis they are read by. The clock is moved by hand and what
 * is left in the drawing is read, as in `line-tip-drawn.test.ts`.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openChart } from "./chart";
import { drawingOf } from "./lib";
import type { ChartOption } from "./option";
import { SVG_SURFACE } from "./testing/draw";
import { MARKED } from "./testing/marked-values";
import { curveOf, type PartElement, type UnfoldModels, unfold } from "./unfold";

const PACE = { duration: 800, easing: "cubic-bezier(0.23,1,0.32,1)" };
const START = 1_000_000;
const NAMES = ["a", "b", "c", "d"];

function open(option: object, box: HTMLElement | null = null, onPick?: () => void) {
  const { chart, handle } = openChart(
    box,
    {
      theme: chartTheme(factoryTheme, "light"),
      option: option as ChartOption,
      values: MARKED,
      language: "en",
      motion: PACE,
      ...(onPick ? { onPick } : {}),
    },
    SVG_SURFACE,
  );
  /** The parts of each series, by series and then by data. */
  const parts = () => {
    const all: PartElement[][] = [];
    const { getModel } = chart as unknown as { getModel(): UnfoldModels };
    getModel.call(chart).eachSeries((series) => {
      const data = series.getData();
      all.push(
        Array.from({ length: data.count() }, (_, at) => data.getItemGraphicEl(at) as PartElement),
      );
    });
    return all;
  };
  const at = (ms: number) => {
    vi.setSystemTime(START + ms);
    chart.getZr().animation.update(true);
  };
  const run = (to: number, from = 0) => {
    for (let ms = from; ms <= to; ms += 20) at(ms);
  };
  return { chart, handle, parts, at, run };
}

const bars = (lying: boolean, ...data: number[][]) => {
  const names = { type: "category", data: NAMES, inverse: lying };
  return {
    xAxis: lying ? { type: "value" } : names,
    yAxis: lying ? names : { type: "value" },
    series: data.map((one) => ({
      type: "bar",
      data: one,
      ...(data.length > 1 ? { stack: "all" } : {}),
    })),
  };
};
const ring = (...data: number[]) => ({
  series: [
    {
      type: "pie",
      radius: ["60%", "90%"],
      label: { show: false },
      data: data.map((value, at) => ({ name: NAMES[at] ?? "", value })),
    },
  ],
});
const size = (part: PartElement | undefined, key: "width" | "height") =>
  Math.abs(part?.shape?.[key] ?? Number.NaN);
const turn = (part: PartElement | undefined) =>
  Math.abs((part?.shape?.endAngle ?? 0) - (part?.shape?.startAngle ?? 0));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("bars", () => {
  it.each([
    ["that stand open from left to right", false, "height"],
    ["that lie open from top to bottom", true, "width"],
  ] as const)("%s, each from its base", (_, lying, key) => {
    const { chart, parts, run } = open(bars(lying, [8, 8, 8, 8]));
    run(0);
    expect(parts()[0]?.map((one) => size(one, key))).toEqual([0, 0, 0, 0]);
    run(80, 20);
    const early = parts()[0]?.map((one) => size(one, key)) ?? [];
    // The first is well ahead of the last, that has not started.
    expect(early).toEqual([...early].sort((a, b) => b - a));
    expect(early[0]).toBeGreaterThan(0);
    expect(early[3]).toBe(0);
    run(920, 100);
    const end = parts()[0]?.map((one) => size(one, key)) ?? [];
    expect(new Set(end.map(Math.round)).size).toBe(1);
    expect(end[0]).toBeGreaterThan(50);
    chart.dispose();
  });

  it("in a plot with columns each one goes with its column, and all end in time", () => {
    const names = Array.from({ length: 12 }, (_, at) => `c${at}`);
    const { chart, parts, run } = open({
      columns: { start: 100, inset: 16 },
      xAxis: { type: "category", data: names },
      yAxis: { type: "value" },
      series: [{ type: "bar", data: names.map(() => 8) }],
    });
    run(160);
    const early = parts()[0]?.map((one) => size(one, "height")) ?? [];
    expect(early).toEqual([...early].sort((a, b) => b - a));
    // By where they are, and not only the first ones: the fourth is ahead of the eighth.
    expect(early[3]).toBeGreaterThan(early[7] ?? Number.NaN);
    expect(early[11]).toBe(0);
    run(900, 180);
    const end = parts()[0]?.map((one) => Math.round(size(one, "height"))) ?? [];
    expect(new Set(end).size).toBe(1);
    chart.dispose();
  });

  it("below zero they open downwards", () => {
    const { chart, parts, run } = open(bars(false, [-5, 5, -5, 5]));
    run(200);
    const signs = parts()[0]
      ?.slice(0, 2)
      .map((one) => Math.sign(one.shape?.height ?? 0));
    expect(new Set(signs).size).toBe(2);
    run(920, 220);
    expect(size(parts()[0]?.[0], "height")).toBeCloseTo(size(parts()[0]?.[1], "height"), 0);
    chart.dispose();
  });

  it("a stack opens as one bar: a part starts when the one before it is whole", () => {
    const { chart, parts, run } = open(bars(true, [5, 5, 5, 5], [5, 5, 5, 5]));
    const seen: [number, number][] = [];
    for (let ms = 0; ms <= 920; ms += 20) {
      run(ms, ms);
      const [below, above] = parts().map((one) => size(one[0], "width"));
      seen.push([below ?? Number.NaN, above ?? Number.NaN]);
    }
    const whole = seen.at(-1)?.[0] ?? Number.NaN;
    expect(whole).toBeGreaterThan(50);
    expect(seen.some(([below]) => below > 0 && below < whole)).toBe(true);
    for (const [below, above] of seen) if (above > 0) expect(below).toBeCloseTo(whole, 3);
    chart.dispose();
  });
});

describe("drawn again in the middle", () => {
  it("the parts are whole at the end, even if drawing moves the clocks, as in a browser", () => {
    const { chart, parts, run } = open(bars(false, [4, 8, 6, 2]));
    run(1000);
    const whole = parts()[0]?.map((one) => size(one, "height"));
    expect(Math.min(...(whole ?? []))).toBeGreaterThan(0);
    vi.setSystemTime(START);
    const { getModel } = chart as unknown as { getModel(): UnfoldModels };
    const again = unfold(() => getModel.call(chart), drawingOf(chart), PACE);
    again?.redraw(() => chart.getZr().animation.update(true));
    expect(parts()[0]?.map((one) => size(one, "height"))).toEqual([0, 0, 0, 0]);
    run(1000);
    expect(parts()[0]?.map((one) => size(one, "height"))).toEqual(whole);
    chart.dispose();
  });
});

describe("the cells of a heat map", () => {
  it("rise and appear, column by column", () => {
    const names = { type: "category", data: ["a", "b"] };
    const { chart, parts, run } = open({
      xAxis: names,
      yAxis: names,
      visualMap: { min: 0, max: 9, show: false },
      series: [
        {
          type: "heatmap",
          data: [
            [0, 0, 3],
            [1, 0, 6],
            [0, 1, 9],
          ],
        },
      ],
    });
    const seen = () => parts()[0]?.map((one) => one.style?.opacity ?? 1) ?? [];
    run(20);
    const [first = 0, second = 0, third = 0] = seen();
    expect(first).toBeGreaterThan(0);
    expect([second, third]).toEqual([0, first]);
    run(920, 40);
    expect(seen()).toEqual([1, 1, 1]);
    chart.dispose();
  });
});

describe("a ring", () => {
  it("closes in one turn: a part starts when the one before it is whole", () => {
    const { chart, parts, run } = open(ring(50, 30, 20));
    run(0);
    run(60, 20);
    const [first, second, third] = parts()[0] ?? [];
    expect(turn(first)).toBeGreaterThan(0);
    expect([turn(second), turn(third)]).toEqual([0, 0]);
    run(920, 80);
    expect((parts()[0] ?? []).map((one) => turn(one) / (2 * Math.PI))).toEqual([
      expect.closeTo(0.5, 5),
      expect.closeTo(0.3, 5),
      expect.closeTo(0.2, 5),
    ]);
    chart.dispose();
  });

  it("also with a single part and with parts of nothing", () => {
    for (const data of [[7], [0, 7, 0], [0]]) {
      const { chart, parts, run } = open(ring(...data));
      run(920);
      for (const one of parts()[0] ?? []) expect(Number.isFinite(turn(one))).toBe(true);
      chart.dispose();
    }
  });
});

describe("whatever changes halfway", () => {
  // The box of a chart tells its size as soon as someone watches it, though nothing changed.
  it("the first word of its box, that changes nothing, does not end it", () => {
    // Without a page there is no box: this one only tells its size.
    const box = {
      clientWidth: SVG_SURFACE.width,
      clientHeight: SVG_SURFACE.height,
      setAttribute: () => undefined,
    };
    const { chart, handle, parts, run } = open(ring(50, 30, 20), box as unknown as HTMLElement);
    run(60);
    handle.resize();
    run(80, 80);
    expect(turn(parts()[0]?.[2])).toBe(0);
    chart.dispose();
  });

  // A click went to the part under the finger, and half open there was none.
  it("a finger on a chart that is picked from ends it, before the library looks for the part", () => {
    const heard = new Map<string, () => void>();
    const box = {
      clientWidth: SVG_SURFACE.width,
      clientHeight: SVG_SURFACE.height,
      setAttribute: () => undefined,
      addEventListener: (name: string, hear: () => void, how?: { capture?: boolean }) => {
        if (how?.capture) heard.set(name, hear);
      },
      removeEventListener: (name: string) => heard.delete(name),
    };
    const { chart, handle, parts, run } = open(
      ring(50, 30, 20),
      box as unknown as HTMLElement,
      () => undefined,
    );
    run(60);
    expect(turn(parts()[0]?.[2])).toBe(0);
    heard.get("pointerdown")?.();
    const whole = (parts()[0] ?? []).reduce((sum, one) => sum + turn(one), 0);
    expect(whole).toBeCloseTo(2 * Math.PI, 5);
    handle.dispose();
    expect(heard.size).toBe(0);
    expect(chart.isDisposed()).toBe(true);
  });

  it("other data leave the parts as they end up", () => {
    const { chart, handle, parts, run } = open(bars(true, [8, 8, 8, 8]));
    run(100);
    handle.setOption(bars(true, [8, 4, 8, 8]) as ChartOption);
    for (let ms = 120; ms <= 2400; ms += 20) run(ms, ms);
    const [first, second] = parts()[0] ?? [];
    // The edge of a bar takes part of its size.
    expect(Math.abs(size(second, "width") * 2 - size(first, "width"))).toBeLessThan(3);
    chart.dispose();
  });
});

describe("the curve", () => {
  it("is the one of CSS", () => {
    const curve = curveOf(PACE.easing);
    expect([curve(0), curve(1)]).toEqual([0, 1]);
    expect(curve(0.5)).toBeGreaterThan(0.95);
    expect(curveOf("linear")(0.25)).toBe(0.25);
  });
});
