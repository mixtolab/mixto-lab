/**
 * What the layer draws for two measures that share their columns (ADR 0361): points that are not
 * joined, a line kept apart from the bars it goes over, two value axes and the names under the
 * drawing. What is painted is looked at, not the option.
 */
import { chartScale, chartTheme, factoryTheme } from "@mixto/core";
import { afterEach, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { toHex } from "./color";
import { type ChartOption, ChartOptionError, checkChartOption } from "./option";
import { pointAt } from "./point";
import { declaredTones } from "./style";
import { MARKED } from "./testing/marked-values";
import { SVG_SURFACE, svgOf } from "./testing/svg";

const theme = chartTheme(factoryTheme, "light", "card");
const START = 100;
const BOX = { width: 700, height: 300 };
const NAMES = ["North lathe", "Press", "Cutter", "Oven"];

const option = (series: readonly object[], more: object = {}): ChartOption =>
  ({
    columns: { start: START, inset: 16, within: true },
    tooltip: { trigger: "axis" },
    xAxis: { type: "category", data: NAMES },
    yAxis: { type: "value" },
    series,
    ...more,
  }) as unknown as ChartOption;

const bars = { type: "bar", name: "Pieces", data: [40, 80, 20, 60] };
const line = { type: "line", name: "Minutes", data: [5, 6, 4.5, 5.5] };
const TWO = [{ type: "value" }, { type: "value", scale: true }];

interface Rect {
  readonly y: number;
  readonly height: number;
}
interface Piece {
  readonly type: string;
  readonly z: number;
  readonly shape: Record<string, number> & { points?: ArrayLike<number> };
  readonly style: Record<string, unknown> & { text?: string; stroke?: string; fill?: unknown };
  readonly transform?: readonly number[] | null;
  getBoundingRect(): Rect & { clone(): Rect & { applyTransform(by: readonly number[]): void } };
}
const opened: { dispose(): void }[] = [];
afterEach(() => {
  for (const one of opened.splice(0)) one.dispose();
});

function drawn(given: ChartOption, pointed?: number) {
  const { chart, handle } = openChart(
    null,
    { theme, option: given, values: MARKED, language: "en", motion: false },
    { ...SVG_SURFACE, ...BOX },
  );
  opened.push(handle);
  if (pointed !== undefined) {
    pointAt(chart, pointed);
    // What is lit takes its look on being painted.
    svgOf(chart);
  }
  const pieces = chart.getZr().storage.getDisplayList(true) as unknown as Piece[];
  const model = chart as unknown as {
    getModel(): {
      getComponent(type: "grid"): {
        coordinateSystem: { getRect(): { x: number; y: number; width: number; height: number } };
      };
    };
  };
  const plot = model.getModel().getComponent("grid").coordinateSystem.getRect();
  const heightOf = (axis: number, value: number) =>
    Number(chart.convertToPixel({ yAxisIndex: axis }, value));
  return { pieces, plot, heightOf };
}
const lines = (pieces: readonly Piece[]) => pieces.filter(({ type }) => type === "ec-polyline");
const upright = (pieces: readonly Piece[]) =>
  pieces.filter(({ type, shape }) => type === "line" && shape.x1 === shape.x2);

describe("points that are not joined", () => {
  it("each one stands on a stem from zero, in the color of its series, and nothing joins them", () => {
    const { pieces, heightOf } = drawn(option([{ ...line, stems: true, palettePlace: 2 }]));
    const stems = upright(pieces);
    expect(stems).toHaveLength(NAMES.length);
    for (const [at, { shape, style }] of stems.entries()) {
      expect(shape.y1).toBeCloseTo(heightOf(0, 0));
      expect(shape.y2).toBeCloseTo(heightOf(0, line.data[at] ?? 0));
      expect(style.stroke).toBe(toHex(theme.categorical[2] ?? ""));
    }
    expect(lines(pieces).map(({ style }) => style.opacity)).toEqual([0]);
    // The ends of a line would join its first and last points with the edges.
    expect(pieces.filter(({ type, shape }) => type === "line" && shape.y1 === shape.y2)).toEqual(
      [],
    );
  });

  it("a value that is missing has no stem, and one under zero hangs from it", () => {
    const { pieces, heightOf } = drawn(option([{ ...line, data: [5, null, -3, 2], stems: true }]));
    const stems = upright(pieces);
    expect(stems).toHaveLength(3);
    expect(stems[1]?.shape.y2).toBeGreaterThan(stems[1]?.shape.y1 ?? 0);
    expect(stems[1]?.shape.y1).toBeCloseTo(heightOf(0, 0));
  });

  it("what is foreseen stands on one that is cut", () => {
    const { pieces } = drawn(
      option([
        { ...line, data: [5, 6, null, null], stems: true },
        { ...line, data: [null, null, 4, 5], stems: true, projected: true },
      ]),
    );
    expect(upright(pieces).map(({ style }) => Array.isArray(style.lineDash))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });
});

describe("what is only said, because the bars already draw it", () => {
  const seen = (pieces: readonly Piece[]) =>
    pieces.filter(({ type, style }) => /line|path|circle/.test(type) && style.opacity !== 0);
  const said = {
    type: "line",
    name: "Before",
    data: [45, 70, 30, 50],
    compared: true,
    unseen: true,
  };

  it("is not drawn, nor on pointing at its column", () => {
    for (const pointed of [undefined, 1]) {
      const alone = seen(drawn(option([bars]), pointed).pieces);
      expect(seen(drawn(option([bars, said]), pointed).pieces)).toHaveLength(alone.length);
    }
    // The same line, if it is seen, is there: what is counted does see it.
    const shown = drawn(option([bars, { ...said, unseen: false }]), 1);
    expect(seen(shown.pieces).length).toBeGreaterThan(
      seen(drawn(option([bars]), 1).pieces).length + 1,
    );
  });

  it("points on stems have no border of the ground either: nothing would be under it", () => {
    const plain = lines(drawn(option([{ ...line, stems: true }])).pieces);
    const asked = { ...line, stems: true, halo: true };
    expect(lines(drawn(option([asked])).pieces)).toHaveLength(plain.length);
  });
});

describe("a line over bars", () => {
  const over = (one: object = { halo: true }) =>
    drawn(option([bars, { ...line, yAxisIndex: 1, ...one }], { yAxis: TWO }));

  it("has the color of the ground around it, over the bars and under the line", () => {
    const [wide, own] = lines(over().pieces).sort((a, b) => a.z - b.z);
    expect(wide?.style.stroke).toBe(declaredTones(theme).ground);
    expect(wide?.style.lineWidth).toBe(chartScale.lineWidth + 4);
    expect(own?.style.stroke).toBe(toHex(theme.categorical[1] ?? ""));
    expect(Array.from(wide?.shape.points ?? [])).toEqual(Array.from(own?.shape.points ?? []));
    const bar = over().pieces.find(({ type }) => type === "rect");
    expect(wide?.z).toBeGreaterThan(bar?.z ?? Number.POSITIVE_INFINITY);
    expect(lines(over({}).pieces)).toHaveLength(1);
  });

  it("goes in the upper half if it does not start at zero, each on the middle of its column", () => {
    const { pieces, plot } = over();
    const points = Array.from(lines(pieces).at(-1)?.shape.points ?? []);
    const each = (BOX.width - START) / NAMES.length;
    NAMES.forEach((_, at) => {
      expect(points[at * 2]).toBeCloseTo(START + each * (at + 0.5));
      expect(points[at * 2 + 1]).toBeLessThan(plot.y + plot.height * 0.6);
    });
  });

  it("the lowest mark of each scale is whole over the bottom of the box", () => {
    const columns = { start: START, inset: 16, within: true, scale: true };
    const { pieces } = drawn(option([bars, { ...line, yAxisIndex: 1 }], { yAxis: TWO, columns }));
    const written = pieces.filter(({ style }) => style.text !== undefined);
    const bottoms = written.map((piece) => {
      const rect = piece.getBoundingRect().clone();
      if (piece.transform) rect.applyTransform(piece.transform);
      return rect.y + rect.height;
    });
    expect(written.length).toBeGreaterThan(6);
    expect(Math.max(...bottoms)).toBeLessThanOrEqual(BOX.height);
  });

  it("from zero, stands on the same floor as the bars", () => {
    const { heightOf } = drawn(
      option([bars, { ...line, yAxisIndex: 1 }], { yAxis: [{ type: "value" }, { type: "value" }] }),
    );
    expect(heightOf(1, 0)).toBeCloseTo(heightOf(0, 0));
  });
});

describe("what goes around the columns", () => {
  it("the names go under the drawing and do not move its columns", () => {
    const columns = { start: START, inset: 16, within: true };
    const without = drawn(option([bars]));
    const withNames = drawn(option([bars], { columns: { ...columns, categories: true } }));
    const written = withNames.pieces.map(({ style }) => style.text).filter(Boolean);
    expect(written).toEqual(expect.arrayContaining(NAMES));
    expect(withNames.plot.x).toBeCloseTo(START);
    expect(withNames.plot.width).toBeCloseTo(without.plot.width);
    expect(withNames.plot.height).toBeLessThan(without.plot.height - theme.font.size);
  });

  it("the lines start at the first column, and not under the names", () => {
    const starts = (within: boolean) =>
      drawn(option([line], { columns: { start: START, inset: 16, within } }))
        .pieces.filter(({ type, shape }) => type === "line" && shape.y1 === shape.y2)
        .map(({ shape }) => shape.x1);
    expect(starts(true)).toContain(START);
    expect(starts(true)).not.toContain(0);
    expect(starts(false)).toContain(0);
  });

  it("a level over a bar is only a mark: the bar goes as if nothing were beside it", () => {
    const fills = (pieces: object) =>
      drawn(option([{ ...bars, pieces }]))
        .pieces.filter(({ type }) => type === "rect")
        .map(({ style }) => style.fill);
    const against = [60, 60, 60, 60];
    expect(fills({ against, kind: "level" })).toEqual(fills({}));
    expect(fills({ against, kind: "compared" })).not.toEqual(fills({}));
    const { pieces, heightOf } = drawn(option([{ ...bars, pieces: { against, kind: "level" } }]));
    const marks = pieces.filter(({ type, shape }) => type === "line" && shape.y1 === shape.y2);
    expect(marks).toHaveLength(NAMES.length);
    for (const { shape } of marks) expect(shape.y1).toBeCloseTo(heightOf(0, 60));
  });
});

describe("what the layer does not draw", () => {
  const wrong = (given: ChartOption) => () => checkChartOption(given);

  it("says it before drawing", () => {
    expect(wrong(option([{ ...bars, stems: true }]))).toThrow(ChartOptionError);
    expect(wrong(option([{ ...bars, halo: true }]))).toThrow(ChartOptionError);
    expect(wrong(option([bars], { yAxis: [...TWO, { type: "value" }] }))).toThrow(ChartOptionError);
    const columns = { start: START, inset: 16 };
    expect(wrong(option([bars], { columns: { ...columns, categories: 1 } }))).toThrow(/categories/);
    expect(wrong(option([bars], { columns: { ...columns, within: 1 } }))).toThrow(/within/);
    expect(wrong(option([bars, line], { yAxis: TWO }))).not.toThrow();
  });
});
