/**
 * Bars measured against something (ADR 0336): what is painted is what they have over it or what they
 * lack, and full color is only of the chosen ones. The drawing is looked at, not the option.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BarPieces } from "./bar-pieces";
import { openChart } from "./chart";
import { type ChartOption, ChartOptionError, checkChartOption } from "./option";
import { declaredTones } from "./style";
import { SVG_SURFACE, svgOf } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

const theme = chartTheme(factoryTheme, "light", "card");
const tones = declaredTones(theme);
const START = 100;
const WIDTH = 700;
const HEIGHT = 220;
const [blue = "", green = ""] = factoryColors();
function factoryColors() {
  return theme.categorical.map((color) => color.toLowerCase());
}

const NAMES = ["a", "b", "c", "d"];
const option = (series: readonly object[], more: object = {}): ChartOption => ({
  columns: { start: START, inset: 16 },
  xAxis: { type: "category", data: NAMES },
  yAxis: { type: "value" },
  series: series.map((one) => ({ type: "bar" as const, ...one })),
  ...more,
});
const measured = (data: readonly (number | null)[], pieces: BarPieces) =>
  option([{ data, pieces }]);

type Fill = string | { readonly colorStops: readonly { offset: number; color: string }[] };
interface Piece {
  readonly type: string;
  readonly z: number;
  readonly shape: Record<"x" | "y" | "width" | "height" | "x1" | "x2" | "y1" | "y2", number> & {
    readonly r?: number | number[];
  };
  readonly style: {
    readonly text?: string;
    readonly stroke?: string;
    readonly fill?: Fill;
    readonly lineDash?: unknown;
  };
}
function open(drawn: ChartOption) {
  const settings = { theme, option: drawn, values: MARKED, language: "en", motion: false } as const;
  const surface = { ...SVG_SURFACE, width: WIDTH, height: HEIGHT };
  return openChart(null, settings, surface);
}
/** The bars of the library, by series, and what the layer draws around them. */
function look({ chart }: ReturnType<typeof open>) {
  svgOf(chart);
  const models = chart as unknown as {
    getModel(): {
      getSeriesByIndex(at: number): {
        getData(): { count(): number; getItemGraphicEl(at: number): Piece | undefined };
      };
    };
  };
  const bars = (series: number) => {
    const data = models.getModel().getSeriesByIndex(series).getData();
    return Array.from({ length: data.count() }, (_, at) => data.getItemGraphicEl(at));
  };
  const drawnBars = [0, 1].flatMap((at) =>
    models.getModel().getSeriesByIndex(at) ? [bars(at)] : [],
  );
  const own = new Set<unknown>(drawnBars.flat());
  const all = chart.getZr().storage.getDisplayList(true) as unknown as Piece[];
  const loose = all.filter((one) => !own.has(one));
  return {
    bars: (series: number) => drawnBars[series] ?? [],
    blocks: loose.filter(
      ({ type, shape }) => type === "rect" && shape.width > 0 && shape.width < 200,
    ),
    lines: loose.filter(({ type }) => type === "line"),
    texts: loose.flatMap(({ style }) => (style.text === undefined ? [] : [style.text])),
  };
}
function drawn(given: ChartOption) {
  const opened = open(given);
  const seen = look(opened);
  opened.handle.dispose();
  return seen;
}
/** How visible a color is, from the two figures at its end. */
const strength = (color: string) => Number.parseInt(color.slice(7), 16) / 255;
const stops = (fill: Fill | undefined) =>
  typeof fill === "object"
    ? fill.colorStops.map(({ offset, color }) => [offset, strength(color)])
    : [];

describe("a bar measured against another amount", () => {
  it("is painted where it goes over it, with the level on it", () => {
    const { bars, blocks, lines } = drawn(
      measured([200, 100, 50, 80], { against: [150, 100, 40, 80], kind: "compared" }),
    );
    const [first, second] = bars(0);
    // A quarter of the first one goes over: from its tip, stronger and without a blur.
    const [[from, strong] = [], [edge] = [], [after, soft] = []] = stops(first?.style.fill);
    expect([from, edge, after]).toEqual([0, 0.25, 0.25]);
    expect(strong).toBeGreaterThan((soft ?? 1) * 2);
    // One that is the same has nothing to tell apart.
    expect(typeof second?.style.fill).toBe("string");
    expect(blocks).toEqual([]);
    expect(lines).toHaveLength(4);
    const height = Math.abs(first?.shape.height ?? 0);
    expect(lines[0]?.shape.y1).toBeCloseTo((first?.shape.y ?? 0) - height * 0.75, 0);
  });

  it("what it lacks goes on from its tip up to there, in gray", () => {
    const { bars, blocks } = drawn(
      measured([50, 200, 200, 200], { against: [100, 200, 200, 200], kind: "compared" }),
    );
    const [bar] = bars(0);
    const [gap] = blocks;
    expect(blocks).toHaveLength(1);
    expect(gap?.shape.x).toBeCloseTo(bar?.shape.x ?? 0);
    expect(gap?.shape.width).toBeCloseTo(bar?.shape.width ?? 0);
    expect(gap?.shape.height).toBeCloseTo(Math.abs(bar?.shape.height ?? 0));
    expect((gap?.shape.y ?? 0) + (gap?.shape.height ?? 0)).toBeCloseTo(
      (bar?.shape.y ?? 0) + (bar?.shape.height ?? 0),
    );
    expect(String(gap?.style.fill).startsWith(tones.muted)).toBe(true);
    // The round tip is of what goes last.
    expect([bar?.shape.r].flat().every((one) => !one)).toBe(true);
    expect([gap?.shape.r].flat().some(Boolean)).toBe(true);
  });

  it("both have the color that was chosen for them, and it changes nothing else", () => {
    const against = [150, 100, 100, 100];
    const pieces = { against, kind: "compared" as const };
    const gray = drawn(measured([200, 50, 100, 100], pieces));
    const own = drawn(measured([200, 50, 100, 100], { ...pieces, place: 1 }));
    const [gap] = own.blocks;
    expect(String(gap?.style.fill).startsWith(green)).toBe(true);
    expect(own.lines.map(({ style }) => style.stroke)).toEqual([green, green, green, green]);
    expect(gray.lines.some(({ style }) => String(style.stroke).startsWith(green))).toBe(false);
    expect(own.bars(0).map((bar) => bar?.style.fill)).toEqual(
      gray.bars(0).map((bar) => bar?.style.fill),
    );
    // What is bad to lack still says so.
    const bad = drawn(measured([50, 50, 50, 50], { against, kind: "goal", bad: true, place: 1 }));
    expect(String(bad.blocks[0]?.style.fill).startsWith(tones.down)).toBe(true);
    expect(bad.lines[0]?.style.stroke).toBe(green);
  });

  it("what it is measured against is always in view", () => {
    const { lines } = drawn(measured([1, 2, 1, 2], { against: [90, 90, 90, 90], kind: "goal" }));
    expect(lines).toHaveLength(4);
    for (const { shape } of lines) expect(shape.y1).toBeGreaterThanOrEqual(0);
  });

  it("under zero the piece is at its other end, and crossing it, all of the bar", () => {
    const { bars, lines } = drawn(
      measured([-200, 100, -100, 0], { against: [-150, -50, 50, 100], kind: "compared" }),
    );
    const [under, crosses] = bars(0);
    const [[, soft] = [], [edge] = [], [, strong] = []] = stops(under?.style.fill);
    expect(edge).toBeCloseTo(0.75);
    expect(strong).toBeGreaterThan((soft ?? 1) * 2);
    expect(typeof crosses?.style.fill).toBe("string");
    // The line of zero goes from the first column to the edge, and says it is zero.
    expect(lines.some(({ shape }) => shape.x1 === START && shape.x2 === WIDTH)).toBe(true);
  });

  it("without an amount nothing is made up: neither a bar nor a lack", () => {
    const { blocks, lines } = drawn(
      measured([null, 5, 5, 5], { against: [5, null, 5, 5], kind: "compared" }),
    );
    expect(blocks).toEqual([]);
    // The level is said where it is known, also over an empty column.
    expect(lines).toHaveLength(3);
  });
});

describe("while the bars grow", () => {
  afterEach(() => void vi.useRealTimers());
  // Read on an axis, what went around them stayed where it was in the first frame: at zero.
  it.each([
    ["in columns", {}],
    ["on an axis", { columns: undefined }],
  ])("what goes around them follows them, %s", (_name, more) => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { columns, ...rest } = measured([120, 60], { against: [100, 100] });
    const given = "columns" in more ? rest : { columns, ...rest };
    const motion = { duration: 800, easing: "linear" };
    const settings = { theme, option: given, values: MARKED, language: "en", motion } as const;
    const { chart } = openChart(null, settings, { ...SVG_SURFACE, width: WIDTH, height: HEIGHT });
    for (let ms = 0; ms <= 1500; ms += 20) {
      vi.setSystemTime(1_000_000 + ms);
      chart.getZr().animation.update(true);
    }
    const level = chart.convertToPixel({ yAxisIndex: 0 }, 100);
    const all = chart.getZr().storage.getDisplayList(true) as unknown as Piece[];
    const lines = all.filter(({ type, z }) => type === "line" && z === 3);
    expect(lines.map(({ shape }) => Math.round(shape.y1))).toEqual(
      [1, 2].map(() => Math.round(level)),
    );
    chart.dispose();
  });
});

describe("a scale beside the columns", () => {
  const topOf = (scale: boolean) => {
    const columns = { start: START, inset: 16, scale };
    const { chart, handle } = open(option([{ data: [12, 31, 20, 47] }], { columns }));
    const tallest = { top: chart.convertToPixel({ yAxisIndex: 0 }, 47) };
    const written = svgOf(chart).match(/<text[^>]*>[^<]*<\/text>/g)?.length ?? 0;
    handle.dispose();
    return { ...tallest, written };
  };

  it("ends in a round number, and without it the tallest bar takes all the height", () => {
    const [bare, scaled] = [topOf(false), topOf(true)];
    expect(bare.written).toBe(0);
    expect(scaled.written).toBeGreaterThan(3);
    // Its last mark is 50: over 47 there is what is left to get there.
    expect(scaled.top).toBeGreaterThan(bare.top);
  });

  it("without one nothing is written, also with bars under zero", () => {
    const { chart, handle } = open(option([{ data: [12, -31, 20, 47] }]));
    expect(svgOf(chart)).not.toContain("<text");
    handle.dispose();
  });

  it("has room for what it is called, over it", () => {
    const columns = { start: START, inset: 16, scale: true };
    const yAxis = { type: "value", name: "Trips", nameLocation: "middle" };
    const { chart, handle } = open(option([{ data: [12, 31, 20, 47] }], { columns, yAxis }));
    const title = /translate\(([\d.]+) (-?[\d.]+)\)[^>]*>Trips</.exec(svgOf(chart));
    // It is written from there up: over the edge of the box it would not be seen.
    expect(Number(title?.[2])).toBeGreaterThanOrEqual(12);
    handle.dispose();
  });
});

describe("full color", () => {
  it("is only of the chosen ones", () => {
    const { bars } = drawn(measured([5, 6, 7, 8], { full: [3] }));
    const fills = bars(0).map((bar) => strength(String(bar?.style.fill)));
    expect(fills[3]).toBe(1);
    expect(Math.max(...fills.slice(0, 3))).toBeLessThan(0.5);
  });

  it("each bar keeps the color of its series", () => {
    const { bars } = drawn(
      option([
        { data: [5, 6, 7, 8], pieces: { full: true }, stack: "s", palettePlace: 1 },
        { data: [5, 6, 7, 8], pieces: { strength: "behind" }, stack: "s", palettePlace: 0 },
      ]),
    );
    expect(String(bars(0)[0]?.style.fill).startsWith(green)).toBe(true);
    expect(String(bars(1)[0]?.style.fill).startsWith(blue)).toBe(true);
  });

  it("under zero, a single series goes in gray", () => {
    const { bars } = drawn(measured([5, -6, 7, 8], { quietUnder: true }));
    expect(String(bars(0)[1]?.style.fill).startsWith(tones.muted)).toBe(true);
    expect(String(bars(0)[0]?.style.fill).startsWith(blue)).toBe(true);
  });
});

describe("the other things a bar is measured against", () => {
  it("a goal is a mark past its sides, and what is still to come goes in dashes", () => {
    const { bars, blocks, lines } = drawn(
      measured([90, 120, 70, null], { against: [100, 100, 100, 100], kind: "goal", open: [2] }),
    );
    const [bar] = bars(0);
    expect(lines).toHaveLength(4);
    expect(lines[0]?.shape.x1).toBeLessThan(bar?.shape.x ?? 0);
    expect(blocks.map(({ style }) => Array.isArray(style.lineDash))).toEqual([false, true]);
  });

  it("a limit is one line for all, and what is missing says that it is bad only when it is", () => {
    const { blocks, lines } = drawn(
      measured([90, 80, 70, 95], { against: [85, 85, 85, 85], kind: "limit", bad: true }),
    );
    expect(lines.map(({ shape }) => [shape.x1, shape.x2])).toEqual([[START, WIDTH]]);
    expect(blocks).toHaveLength(2);
    for (const { style } of blocks) expect(String(style.fill).startsWith(tones.down)).toBe(true);
  });

  it("two bars side by side only tell apart what one has over the other", () => {
    const [one, other] = [
      [90, 80, 70, 95],
      [40, 80, 90, 20],
    ];
    const { bars, blocks, lines } = drawn(
      option([
        { data: one, pieces: { against: other, kind: "peer" } },
        { data: other, pieces: { against: one, kind: "peer" } },
      ]),
    );
    expect([blocks, lines]).toEqual([[], []]);
    expect(stops(bars(0)[0]?.style.fill)).toHaveLength(4);
    expect(typeof bars(1)[0]?.style.fill).toBe("string");
  });
});

it("on an axis it is measured the same, and what it is compared with is said without being drawn", () => {
  const { columns: _none, ...plain } = option([
    { name: "now", data: [50, 95], pieces: { against: [90, 90], kind: "compared" } },
    { type: "line", name: "before", data: [90, 90], compared: true, unseen: true },
  ]);
  const { blocks, lines, bars } = drawn(plain as ChartOption);
  expect(blocks).toHaveLength(1);
  expect(
    lines.filter(({ shape }) => shape.y1 === shape.y2 && shape.x2 - shape.x1 < 330),
  ).not.toEqual([]);
  expect(stops(bars(0)[1]?.style.fill)).toHaveLength(4);
});

it("follows the data, and goes when nothing is measured", () => {
  const opened = open(measured([50, 50, 50, 50], { against: [90, 90, 90, 90], kind: "compared" }));
  expect(look(opened).blocks).toHaveLength(4);
  opened.handle.setOption(
    measured([50, 95, 95, 95], { against: [90, 90, 90, 90], kind: "compared" }),
  );
  expect(look(opened).blocks).toHaveLength(1);
  const { columns: _none, ...plain } = option([{ data: [1, 3, 2, 4] }]);
  opened.handle.setOption(plain as ChartOption);
  expect(look(opened).blocks).toEqual([]);
  opened.handle.dispose();
});

describe("a declaration that cannot be read is rejected", () => {
  const lying = {
    series: measured([1], {}).series,
    xAxis: { type: "value" },
    yAxis: { type: "category", data: NAMES },
  };
  it.each([
    ["series[0].pieces", lying satisfies ChartOption],
    ["series[0].pieces", option([{ type: "line", data: [1], pieces: {} }])],
    ["series[0].pieces.against", measured([1], { against: ["2"] } as never)],
    ["series[0].pieces.kind", measured([1], { kind: "best" } as never)],
    ["series[0].pieces.place", measured([1], { place: 1.5 })],
    ["series[0].pieces.full", measured([1], { full: [-1] })],
    ["series[0].pieces.color", measured([1], { color: 3 } as never)],
  ])("%s", (path, wrong) => {
    const read = () => checkChartOption(wrong);
    expect(read).toThrow(ChartOptionError);
    expect(read).toThrow(path);
  });
});
