/**
 * Bars as they are painted (ADR 0336): that they are seen however many there are, and
 * how what gathers the others is told apart. All is measured on the drawing, in pixels.
 */
import { chartTheme, createFormatter, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { type ChartOption, ChartOptionError, drawableOption } from "./option";
import { declaredTones } from "./style";
import { drawnBoxes, type PaintedBox, type PaintedText, type Paper } from "./testing/boxes";
import { rgbOf } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

const theme = chartTheme(factoryTheme, "light");
const tones = declaredTones(theme);
const values = {
  format: createFormatter({ locale: "es-CL", timeZone: "UTC" }),
  reasonText: () => "sin dato",
  weekStart: 1,
};
const number = { kind: "number", decimals: null, compact: false } as const;
const same = (fill: string, color: string) => String(rgbOf(fill)) === String(rgbOf(color));

const paint = (option: ChartOption, paper: Paper = {}) =>
  drawnBoxes(option, { width: 520, height: 260, values, ...paper });
const upright = (
  names: readonly string[],
  series: ChartOption["series"],
  axes: { x?: Record<string, unknown>; y?: Record<string, unknown> } = {},
): ChartOption => ({
  xAxis: { type: "category", data: names, ...axes.x },
  yAxis: { type: "value", valueFormat: number, ...axes.y },
  series,
});
const lying = (
  names: readonly string[],
  series: ChartOption["series"],
  axes: { x?: Record<string, unknown>; y?: Record<string, unknown> } = {},
): ChartOption => ({
  yAxis: { type: "category", data: names, inverse: true, ...axes.y },
  xAxis: { type: "value", valueFormat: number, ...axes.x },
  series,
});
const bar = (data: readonly (number | null)[], more: Record<string, unknown> = {}) => ({
  type: "bar" as const,
  name: "Readings",
  data,
  valueFormat: number,
  ...more,
});

const said = (texts: readonly PaintedText[]) => texts.map((one) => one.text);

const touches = (a: PaintedBox, b: PaintedBox) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe("the air between bars", () => {
  const many = (count: number, more: Record<string, unknown> = {}) =>
    upright(
      Array.from({ length: count }, (_, i) => `n${i}`),
      [
        bar(
          Array.from({ length: count }, (_, i) => 27 - i / 100),
          more,
        ),
      ],
    );

  it.each([
    [120, 340],
    [120, 420],
    [120, 480],
    [120, 700],
    [365, 340],
    [365, 1200],
  ])("%i bars at %i px are all seen", (count, width) => {
    for (const more of [{}, { stack: "s" }]) {
      const [bars = []] = paint(many(count, more), { width }).bars;
      expect(bars).toHaveLength(count);
      const band = (width - 40) / count;
      for (const one of bars) {
        // At least half of what the library gives each one, or a pixel.
        expect(one.width).toBeGreaterThanOrEqual(Math.min(1, band * 0.5));
        expect(one.height).toBeGreaterThan(20);
      }
    }
  });

  it.each(["light", "dark"] as const)("120 days in 402 px are seen, in %s", (mode) => {
    // One was 0.9 px wide and its border, of the color of the background, 1 px: nothing was left.
    const paper = { width: 402, height: 300, theme: chartTheme(factoryTheme, mode) };
    const count = 120;
    const days = Array.from({ length: count }, (_, i) => `d${i}`);
    const warm = days.map((_, i) => 18 + 6 * Math.sin(i / 14));
    const one = [bar(warm)];
    const stacked = [bar(warm, { stack: "s" }), bar(warm, { stack: "s", name: "b" })];
    for (const series of [one, stacked]) {
      for (const [option, thick, long] of [
        [upright(days, series), "width", "height"],
        [lying(days, series), "height", "width"],
      ] as const) {
        const { bars } = paint(option, paper);
        expect(bars).toHaveLength(series.length);
        for (const part of bars) {
          expect(part).toHaveLength(count);
          // What is left of each one, without its border: a pixel, or most of what it is given.
          for (const box of part) {
            expect(box[thick]).toBeGreaterThanOrEqual(0.9);
            expect(box[long]).toBeGreaterThan(10);
          }
        }
      }
    }
  });

  it("few bars keep the air they had, and start on the axis", () => {
    const series = [bar([5, 8], { name: "a" }), bar([3, 4], { name: "b" })];
    const { bars } = paint(upright(["x", "y"], series));
    const [[a] = [], [b] = []] = bars;
    if (!a || !b) throw new Error("no bars");
    expect(b.x - (a.x + a.width)).toBeCloseTo(2);
    expect(a.y + a.height).toBeCloseTo(b.y + b.height);
  });

  it("between the parts of a stack, on both sides of zero, and none on the axis", () => {
    const series = [
      bar([5], { stack: "s", name: "a" }),
      bar([3], { stack: "s", name: "b" }),
      bar([-2], { stack: "s", name: "c" }),
      bar([-4], { stack: "s", name: "d" }),
    ];
    const [[a] = [], [b] = [], [c] = [], [d] = []] = paint(upright(["x"], series)).bars;
    if (!a || !b || !c || !d) throw new Error("no bars");
    expect(a.y - (b.y + b.height)).toBeCloseTo(2);
    expect(d.y - (c.y + c.height)).toBeCloseTo(2);
    expect(a.y + a.height).toBeCloseTo(c.y);
  });

  it("a very small part of a stack is still there", () => {
    const series = [bar([1000], { stack: "s" }), bar([2], { stack: "s", name: "b" })];
    const [, [small] = []] = paint(upright(["x"], series)).bars;
    expect(small?.height).toBeGreaterThan(0);
  });
});

describe("the category that gathers the others", () => {
  const names = ["Zorzal", "Cachudito", "Others (34)"];
  const data = [189, 175, 2413];
  const rest = (drawn: string) => ({ at: 2, drawn });

  it("in gray, with its bar", () => {
    const axes = { y: { rest: rest("muted") } };
    const [[first, , last] = []] = paint(lying(names, [bar(data)], axes)).bars;
    expect(last?.width).toBeGreaterThan((first?.width ?? 0) * 10);
    expect(same(last?.fill ?? "", tones.muted)).toBe(true);
    expect(same(first?.fill ?? "", theme.categorical[0] ?? "")).toBe(true);
  });

  it("as one more", () => {
    const axes = { y: { rest: rest("bar") } };
    const [[first, , last] = []] = paint(lying(names, [bar(data)], axes)).bars;
    expect(last?.fill).toBe(first?.fill);
  });

  it("among dates its name is a word", () => {
    const date = { kind: "date", dateStyle: "medium" } as const;
    const axes = { x: { valueFormat: date, rest: rest("muted") } };
    const { texts } = paint(upright(["2026-07-01", "2026-07-02", "Others"], [bar(data)], axes));
    expect(said(texts)).toEqual(expect.arrayContaining(["1 jul 2026", "2 jul", "Others"]));
  });
});

describe("the colors of the sign", () => {
  it("going up may be bad", () => {
    const fills = (more: Record<string, unknown>) =>
      paint(upright(["a", "b"], [bar([5, -3], { bySign: true, ...more })])).bars[0]?.map((one) =>
        String(rgbOf(one.fill)),
      );
    const [up, down] = [String(rgbOf(tones.up)), String(rgbOf(tones.down))];
    expect(fills({})).toEqual([up, down]);
    expect(fills({ upIs: "good" })).toEqual([up, down]);
    expect(fills({ upIs: "bad" })).toEqual([down, up]);
  });
});

describe("a goal", () => {
  const goal = (value: number) => ({
    markLine: { data: [{ name: "Goal", yAxis: value, valueIs: "entered" }] },
  });
  it.each(["bar", "line"] as const)("over all the data of a %s chart is seen", (type) => {
    const { texts } = paint(upright(["a", "b"], [{ ...bar([3, 5], goal(90)), type }]));
    const text = texts.find((one) => one.text.startsWith("Goal"));
    expect(text?.text).toBe("Goal 90");
    expect(text?.y).toBeGreaterThanOrEqual(0);
  });
  it("within them moves nothing", () => {
    const [[plain] = []] = paint(upright(["a", "b"], [bar([3, 5])])).bars;
    const [[marked] = []] = paint(upright(["a", "b"], [bar([3, 5], goal(4))])).bars;
    expect(marked?.height).toBeCloseTo(plain?.height ?? 0);
  });
});

describe("the names under and beside the bars", () => {
  const LONG = [
    "Reception of the sample in the central laboratory",
    "Validation by a second person",
  ];
  const inside = (texts: readonly PaintedText[], width: number) => {
    for (const one of texts) {
      expect(one.x).toBeGreaterThanOrEqual(-0.5);
      expect(one.x + one.width).toBeLessThanOrEqual(width + 0.5);
    }
  };

  it("the last date is not cut at the edge of the canvas", () => {
    const date = { kind: "date", dateStyle: "medium" } as const;
    for (const count of [7, 30, 117, 120]) {
      const days = Array.from({ length: count }, (_, i) =>
        new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10),
      );
      const option = upright(days, [bar(days.map((_, i) => 1 + i))], { x: { valueFormat: date } });
      for (const width of [340, 420, 480, 700]) {
        const { texts } = paint(option, { width });
        expect(texts.filter((one) => /jul|ago|sept|oct/.test(one.text)).length).toBeGreaterThan(1);
        inside(texts, width);
      }
    }
  });

  it("a long name that lies keeps its start and goes on in another line", () => {
    const { texts } = paint(lying(LONG, [bar([5, 3])]), { width: 300 });
    inside(texts, 300);
    const all = said(texts).join(" ");
    for (const word of LONG.join(" ").split(" ")) expect(all).toContain(word);
  });

  it("a long name under its bar goes on in another line", () => {
    const { texts } = paint(upright(LONG, [bar([5, 3])]), { width: 420 });
    inside(texts, 420);
    const all = said(texts).join(" ");
    for (const word of LONG.join(" ").split(" ")) expect(all).toContain(word);
  });
});

describe("the figures of an axis of values that lies", () => {
  it.each([200, 260, 340, 420, 700])("at %i px go one after another, none skipped", (width) => {
    for (const top of [22, 940, 1_234_567]) {
      const { texts } = paint(lying(["Análisis", "b", "c"], [bar([top, top / 2, 3])]), { width });
      const marks = texts
        .filter((one) => /^[\d.]+$/.test(one.text))
        .map((one) => ({ ...one, value: Number(one.text.replaceAll(".", "")) }))
        .sort((a, b) => a.value - b.value);
      expect(marks.length).toBeGreaterThanOrEqual(2);
      const steps = marks.slice(1).map((one, index) => one.value - (marks[index]?.value ?? 0));
      expect(new Set(steps).size).toBe(1);
      for (const [index, one] of marks.entries()) {
        const next = marks[index + 1];
        if (next) expect(touches(one, next)).toBe(false);
      }
    }
  });
});

describe("a declaration of bars that says nothing is rejected", () => {
  const rejects = (option: ChartOption, path: string) => {
    const read = () => drawableOption(option, false, MARKED);
    expect(read).toThrow(ChartOptionError);
    expect(read).toThrow(path);
  };
  it.each([
    ["series[0].upIs", upright(["a"], [bar([1], { upIs: "bad" })])],
    ["series[0].upIs", upright(["a"], [bar([1], { bySign: true, upIs: "worse" })])],
    ["xAxis.rest", upright(["a"], [bar([1])], { x: { rest: { at: 0, drawn: "hidden" } } })],
    ["xAxis.rest", upright(["a"], [bar([1])], { x: { rest: { at: -1, drawn: "bar" } } })],
  ] as const)("%s", (path, option) => {
    rejects(option as ChartOption, path);
  });
});
