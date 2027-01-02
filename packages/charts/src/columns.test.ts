/**
 * A plot that shares its columns with a table (ADR 0339): each point falls in the middle of its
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
  readonly z: number;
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

  /** What is written in a plot, with where each text starts and ends. */
  const writtenIn = (given: ChartOption) => {
    const opened = open(given);
    const texts = piecesOf(opened)
      .filter(({ type, style }) => (type === "text" || type === "tspan") && style.text)
      .map((piece) => {
        const { y, height } = piece.getBoundingRect();
        const [, top = 0] = piece.transformCoordToGlobal(0, y);
        return { text: String(piece.style.text), top, bottom: top + height };
      });
    opened.handle.dispose();
    return [...new Map(texts.map((one) => [one.text, one])).values()];
  };
  const asked = (more: object, yAxis: object, ...data: number[][]) =>
    option(
      data.map((one, at) => ({ data: one, leadName: `Line ${at + 1}` })),
      { yAxis: { type: "value", ...yAxis }, columns: { start: 300, inset: 24, ...more } },
    );
  const BEGINS = { begins: "Starts at {value}" };

  it("says in words where the values begin when it is not zero, and never a value alone", () => {
    const said = (more: object, yAxis: object, ...data: number[][]) =>
      writtenIn(asked(more, yAxis, ...data)).map(({ text }) => text);
    expect(said(BEGINS, {}, [10, 30, 20, 40])).toEqual(["Line 1"]);
    const close = writtenIn(asked(BEGINS, { scale: true }, [84, 93, 86, 87]));
    expect(close.map(({ text }) => text).sort()).toEqual([
      "Line 1",
      expect.stringMatching(/^Starts at .*84/),
    ]);
    // The name of a line that starts at the very bottom does not go over it.
    const [name, words] = [
      close.find(({ text }) => text === "Line 1"),
      close.find(({ text }) => text !== "Line 1"),
    ];
    expect(name?.bottom).toBeLessThanOrEqual(words?.top ?? 0);
    // Without room for one line it takes two, and the name goes over both.
    const narrow = writtenIn(asked({ ...BEGINS, start: 90 }, { scale: true }, [84, 93, 86, 87]));
    expect(narrow).toHaveLength(3);
    const [first, ...others] = narrow.sort((a, b) => a.top - b.top);
    expect(first?.text).toBe("Line 1");
    expect(first?.bottom).toBeLessThanOrEqual(others[0]?.top ?? 0);
    // Nor are its words cut where even one line of them does not fit: each one takes its own.
    const tight = writtenIn(asked({ ...BEGINS, start: 72 }, { scale: true }, [84, 93, 86, 87]));
    expect(tight.map(({ text }) => text)).toEqual(expect.arrayContaining(["Starts", "at"]));
    // Nobody asked for it, or a scale beside it already says it.
    expect(said({}, { scale: true }, [84, 93, 86, 87])).toEqual(["Line 1"]);
    expect(said({ ...BEGINS, scale: true }, { scale: true }, [84, 93, 86, 87])).not.toContainEqual(
      expect.stringContaining("Starts"),
    );
  });

  it("draws the line of zero when it is inside the plot, with its name like any other", () => {
    const rules = (more: object, ...data: number[][]) => {
      const opened = open(asked(more, {}, ...data));
      const zero = piecesOf(opened).filter(({ type, z }) => type === "line" && z === 1);
      const height = opened.chart.getHeight();
      const at = zero.map(({ shape }) => (shape as unknown as { y1: number }).y1);
      opened.handle.dispose();
      return at.map((y) => y > 0 && y < height);
    };
    expect(rules(BEGINS, [21, 14, -1], [34, 20, 15])).toEqual([true]);
    expect(rules({ ...BEGINS, scale: true }, [21, 14, -1])).toEqual([true]);
    expect(rules(BEGINS, [21, 14, 1])).toEqual([]);
    expect(rules({}, [21, 14, -1])).toEqual([]);
    const texts = writtenIn(asked(BEGINS, {}, [21, 14, -1], [34, 20, 15]));
    expect(texts).toHaveLength(3);
    expect(texts.map(({ text }) => text)).not.toContainEqual(expect.stringContaining("Starts"));
    // None of the three goes over another.
    const order = texts.sort((a, b) => a.top - b.top);
    for (const [at, one] of order.entries()) {
      expect(one.bottom).toBeLessThanOrEqual((order[at + 1]?.top ?? Number.POSITIVE_INFINITY) + 1);
    }
  });

  it("gives the name of the lowest line the room under it when the values begin at zero", () => {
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
      option(series, { yAxis: [{ type: "value" }, { type: "value" }, { type: "value" }] }),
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

describe("a single line and what it is compared with", () => {
  const strokes = (series: readonly object[], columns = true) => {
    const { columns: shared, ...alone } = option(series);
    return piecesOf(open(columns ? { ...alone, columns: shared } : alone))
      .filter(({ type }) => type === "ec-polyline")
      .map(({ style }) => [style.stroke, (style as { opacity?: number }).opacity]);
  };
  const own = { data: [1, 3, 2, 4] };
  const before = { data: [2, 2, 1, 3], compared: true, muted: true };

  it("is read as well on an axis as in columns: its figure goes beside (ADR 0424)", () => {
    expect(strokes([own, before], false)).toEqual(strokes([own, before]));
  });

  it("stays quiet when there are several lines, each with its own", () => {
    const several = [own, before, { data: [4, 4, 4, 4] }, before];
    expect(strokes(several, false)[1]).not.toEqual(strokes(several)[1]);
  });
});
