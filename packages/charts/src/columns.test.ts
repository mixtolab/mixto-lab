/**
 * A plot that shares its columns with a table (ADR 0335): each point falls in the middle of its
 * column, the lines get to both edges and say their names without meeting. The drawing is looked
 * at, not the option.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { namePlaces } from "./level-ends";
import { type ChartOption, ChartOptionError, checkChartOption } from "./option";
import type { ChartPoint } from "./point";
import { SVG_SURFACE, svgOf, withTooltip } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

const theme = chartTheme(factoryTheme, "light", "card");
const START = 100;
const WIDTH = 700;
const COLUMN = (WIDTH - START) / 4;
const middle = (index: number) => START + COLUMN * (index + 0.5);

const option = (series: readonly object[], more: object = {}): ChartOption => ({
  columns: { start: START, inset: 16 },
  tooltip: { trigger: "axis" },
  xAxis: { type: "category", data: ["a", "b", "c", "d"] },
  yAxis: { type: "value" },
  series: series.map((one) => ({ type: "line" as const, ...one })),
  ...more,
});

function open(drawn: ChartOption, onPoint?: (point: ChartPoint | null) => void) {
  const settings = { theme, option: drawn, values: MARKED, language: "en", motion: false } as const;
  return openChart(null, { ...settings, onPoint }, { ...SVG_SURFACE, width: WIDTH });
}

interface Piece {
  readonly type: string;
  readonly shape: Record<string, number> & { points?: ArrayLike<number> };
  readonly style: { text?: string; stroke?: string; fill?: string; x?: number; y?: number };
  transformCoordToGlobal(x: number, y: number): number[];
  getBoundingRect(): { y: number; height: number };
}
const piecesOf = ({ chart }: ReturnType<typeof open>) =>
  chart.getZr().storage.getDisplayList(true) as unknown as Piece[];
const level = (opened: ReturnType<typeof open>) =>
  piecesOf(opened)
    // The lines of a scale go from one margin to the other, and never up to an edge.
    .filter(({ type, shape }) => type === "line" && (shape.x1 === 0 || shape.x2 === WIDTH))
    .map(({ shape }) => [shape.x1, shape.x2]);

describe("a plot that shares its columns with a table", () => {
  it("puts each point in the middle of its column, with nothing written around", () => {
    const opened = open(option([{ data: [1, 3, 2, 4] }]));
    const line = piecesOf(opened).find(({ type }) => type === "ec-polyline");
    const xs = Array.from(line?.shape.points ?? []).filter((_, at) => at % 2 === 0);
    expect(xs.map(Math.round)).toEqual([0, 1, 2, 3].map(middle).map(Math.round));
    expect(svgOf(opened.chart)).not.toContain("<text");
    opened.handle.dispose();
  });

  it("says the value at its bottom when it is not zero, and no other", () => {
    const said = (yAxis: object, data: number[]) => {
      const opened = open(
        option([{ data, leadName: "Now" }], { yAxis: { type: "value", ...yAxis } }),
      );
      const texts = piecesOf(opened)
        .filter(({ type, style }) => (type === "text" || type === "tspan") && style.text)
        .map((piece) => {
          const { y, height } = piece.getBoundingRect();
          const [, top = 0] = piece.transformCoordToGlobal(0, y);
          return { text: piece.style.text, top, bottom: top + height };
        });
      opened.handle.dispose();
      return [...new Map(texts.map((one) => [one.text, one])).values()];
    };
    expect(said({}, [10, 30, 20, 40]).map(({ text }) => text)).toEqual(["Now"]);
    const close = said({ scale: true }, [84, 93, 86, 87]);
    expect(close.map(({ text }) => text).sort()).toEqual(["Now", expect.stringContaining("84")]);
    expect(said({ min: 50 }, [84, 93, 86, 87])).toHaveLength(2);
    // The name of a line that starts at the very bottom does not go over it.
    const [name, bottom] = [
      close.find(({ text }) => text === "Now"),
      close.find(({ text }) => text !== "Now"),
    ];
    expect(name?.bottom).toBeLessThanOrEqual(bottom?.top ?? 0);
    // From zero nothing is written there, and the name of the lowest line goes under it.
    const two = open(
      option(
        [
          { data: [3, 9], leadName: "Low" },
          { data: [11, 9], leadName: "High" },
        ],
        { yAxis: { type: "value", max: 60 } },
      ),
    );
    const low = piecesOf(two).find(({ style }) => style.text === "Low");
    const line = piecesOf(two).find(({ type }) => type === "ec-polyline");
    expect(low?.style.y ?? 0).toBeGreaterThan(line?.shape.points?.[1] ?? 0);
    two.handle.dispose();
  });

  it("takes a line to both edges, and not to one it does not reach", () => {
    const whole = open(option([{ data: [1, 3, 2, 4] }]));
    expect(level(whole)).toEqual([
      [0, middle(0)],
      [middle(3), WIDTH],
    ]);
    const alone = open(option([{ data: [5] }], { xAxis: { type: "category", data: ["a"] } }));
    expect(level(alone)).toEqual([
      [0, (START + WIDTH) / 2],
      [(START + WIDTH) / 2, WIDTH],
    ]);
    alone.handle.dispose();
    const short = open(option([{ data: [null, 3, 2, null] }]));
    expect(level(short)).toEqual([]);
    whole.handle.dispose();
    short.handle.dispose();
  });

  it("follows the data and the width, and goes when the plot has no columns", () => {
    const opened = open(option([{ data: [1, 3, 2, 4] }]));
    opened.handle.setOption(option([{ data: [null, 3, 2, 4] }]));
    expect(level(opened)).toEqual([[middle(3), WIDTH]]);
    const { columns: _none, ...plain } = option([{ data: [1, 3, 2, 4] }]);
    opened.handle.setOption(plain as ChartOption);
    expect(level(opened)).toEqual([]);
    opened.handle.dispose();
  });

  it("says the name of each line on its first stretch", () => {
    const opened = open(
      option([
        { name: "now", data: [4, 3, 2, 4], leadName: "Now" },
        { name: "before", data: [2, 3, 2, 4], leadName: "Before", compared: true, muted: true },
      ]),
    );
    const said = piecesOf(opened).filter(({ style }) => style.text !== undefined);
    expect(said.map(({ style }) => style.text)).toEqual(["Now", "Before"]);
    opened.handle.dispose();
  });

  it("tells which column is pointed at, where it is and where the lines go", () => {
    const seen: (ChartPoint | null)[] = [];
    const opened = open(option([{ data: [1, 3, 2, 4] }]), (point) => seen.push(point));
    opened.handle.point(2);
    opened.handle.point(2);
    opened.handle.point(null);
    expect(seen.map((point) => point?.index ?? null)).toEqual([2, null]);
    expect(seen[0]?.x).toBeCloseTo(middle(2), 0);
    expect(seen[0]?.marks).toHaveLength(4);
    opened.handle.dispose();
  });

  it("picks the column under the pointer, also without a point of a line there", async () => {
    const picks: unknown[] = [];
    const data = [1, null, 2, 4].map((value, row) => ({ value, row }));
    const settings = { theme, option: option([{ data }]), values: MARKED, language: "en" } as const;
    const { chart, handle } = openChart(
      null,
      { ...settings, motion: false, onPick: (pick) => picks.push(pick) },
      { ...SVG_SURFACE, width: WIDTH },
    );
    for (const offsetX of [middle(1), WIDTH + 50]) {
      chart.getZr().trigger("click", { offsetX, offsetY: 200 });
      await Promise.resolve();
    }
    expect(picks).toEqual([{ row: 1, series: null }]);
    handle.dispose();
  });

  it("with a scale, its marks go before the first column and the lines start there", () => {
    const columns = { start: START, inset: 16, scale: true };
    const opened = open(
      option([{ data: [1, 3, 2, 4] }], { columns, yAxis: { type: "value", name: "Degrees" } }),
    );
    const written = piecesOf(opened)
      .map(({ style }) => style.text)
      .filter((text) => text !== undefined);
    expect(written).toContain("Degrees");
    expect(written.length).toBeGreaterThan(3);
    const from = piecesOf(opened)
      .filter(({ type, shape }) => type === "line" && shape.x2 === middle(0))
      .map(({ shape }) => shape.x1);
    expect(from).toEqual([START]);
    opened.handle.dispose();
  });

  it("does not take to an edge a line the axis leaves out", () => {
    const limited = open(option([{ data: [1, 3, 2, 9] }], { yAxis: { type: "value", max: 5 } }));
    expect(level(limited)).toEqual([[0, middle(0)]]);
    limited.handle.dispose();
    const named = open(
      option([{ data: [9, 3, 2, 1], leadName: "Name" }], { yAxis: { type: "value", max: 5 } }),
    );
    expect(level(named)).toEqual([[middle(3), WIDTH]]);
    expect(svgOf(named.chart)).not.toContain("Name");
    named.handle.dispose();
  });

  it("rejects what has no columns to share", () => {
    const series = [{ data: [1] }];
    for (const bad of [
      option(series, { columns: { start: 10, inset: 0, scale: "yes" } }),
      option(series, { columns: { start: -1, inset: 0 } }),
      option(series, { columns: { start: 10 } }),
      option(series, { xAxis: { type: "time" } }),
      option(series, { yAxis: [{ type: "value" }, { type: "value" }] }),
      option([{ type: "scatter", data: [[1, 1]] }]),
      option([{ type: "bar", data: [1], leadName: "Name" }]),
    ]) {
      expect(() => checkChartOption(bad)).toThrow(ChartOptionError);
    }
  });
});

describe("where the names of the lines go", () => {
  const SIZE = 12;
  it("the one on top over its line and the other one under its own", () => {
    expect(namePlaces([{ y: 60 }, { y: 50 }], SIZE, 200)).toEqual([66, 32]);
  });
  it("without room under it, both over and one over the other", () => {
    const [low = 0, high = 0] = namePlaces([{ y: 98 }, { y: 95 }], SIZE, 100);
    expect(low + SIZE).toBeLessThanOrEqual(98);
    expect(high + SIZE).toBeLessThanOrEqual(low);
  });
});
