/**
 * Bars as they are painted (ADR 0332): that they are seen however many there are, what they write
 * beside them and what gathers the others. All is measured on the drawing, in pixels.
 */
import { chartTheme, contrastRatio, createFormatter, factoryTheme } from "@mixto/core";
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

const touches = (a: PaintedBox, b: PaintedBox) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const textOf = (texts: readonly PaintedText[], text: string) => {
  const found = texts.find((one) => one.text === text);
  if (!found) throw new Error(`«${text}» is not written: ${texts.map((one) => one.text)}`);
  return found;
};
const said = (texts: readonly PaintedText[]) => texts.map((one) => one.text);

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

const NAMES = ["Zorzal", "Cachudito", "Picaflor", "Huairavo"];
const DATA = [1890, 1750, -320, 0];

describe("what bars write", () => {
  it.each([
    ["upright", upright],
    ["lying", lying],
  ] as const)("each one its value, beside it and in the shape of the tooltip: %s", (_, make) => {
    const { bars, texts } = paint(make(NAMES, [bar(DATA, { barValues: true })]));
    for (const text of ["1.890", "1.750", "-320"]) {
      const one = textOf(texts, text);
      for (const box of bars[0] ?? []) expect(touches(one, box)).toBe(false);
      expect(one.x).toBeGreaterThanOrEqual(0);
      expect(one.x + one.width).toBeLessThanOrEqual(520);
      expect(one.y).toBeGreaterThanOrEqual(0);
    }
    // What is under zero is written on its side.
    const [, , under] = bars[0] ?? [];
    const text = textOf(texts, "-320");
    if (!under) throw new Error("no bar");
    if (make === upright) expect(text.y).toBeGreaterThanOrEqual(under.y + under.height);
    else expect(text.x + text.width).toBeLessThanOrEqual(under.x);
  });

  it("a gap writes nothing", () => {
    const { texts } = paint(upright(["a", "b"], [bar([12, null], { barValues: true })]));
    expect(said(texts)).toEqual(expect.arrayContaining(["12"]));
    expect(said(texts)).not.toContain("sin dato");
  });

  it("if they do not fit none is written, and they come back when they do", () => {
    const names = Array.from({ length: 30 }, (_, i) => `n${i}`);
    const data = names.map((_, i) => 1_000_000 + i);
    const option = upright(names, [bar(data, { barValues: true })]);
    const written = (width: number) =>
      said(paint(option, { width }).texts).filter((text) => /^1\.000\.0/.test(text)).length;
    expect(written(420)).toBe(0);
    expect(written(2200)).toBe(30);
  });

  it("no value touches another nor a bar that is not its own, at any width", () => {
    const series = [
      bar([120, 90, 40, 77], { name: "a", barValues: true }),
      bar([80, 130, 45, 70], { name: "b", barValues: true }),
    ];
    for (const make of [upright, lying]) {
      for (let width = 240; width <= 900; width += 60) {
        const { bars, texts } = paint(make(NAMES, series), { width });
        const own = texts.filter((one) => /^(120|90|40|77|80|130|45|70)$/.test(one.text));
        const boxes = bars.flat();
        for (const [index, one] of own.entries()) {
          for (const other of own.slice(index + 1)) {
            // The axis may say the same number: it is far from here.
            expect(touches(one, other)).toBe(false);
          }
          for (const box of boxes) expect(touches({ ...one, height: 1 }, box)).toBe(false);
        }
      }
    }
  });

  it("the axis of the values leaves while they are written, if it was asked to", () => {
    const axes = { y: { unlessWritten: true } };
    const few = paint(upright(["a", "b"], [bar([12, 7], { barValues: true })], axes));
    expect(said(few.texts)).toEqual(expect.arrayContaining(["12", "7"]));
    expect(said(few.texts)).not.toContain("0");
    const names = Array.from({ length: 60 }, (_, i) => `n${i}`);
    const many = paint(
      upright(
        names,
        [
          bar(
            names.map((_, i) => 1000 + i),
            { barValues: true },
          ),
        ],
        axes,
      ),
    );
    expect(said(many.texts)).toContain("0");
    // Without the declaration the axis stays.
    const kept = paint(upright(["a", "b"], [bar([12, 7], { barValues: true })]));
    expect(said(kept.texts)).toContain("0");
  });
});

describe("the total of a stack", () => {
  const parts = [
    bar([5, -3, 4], { stack: "s", name: "a", barValues: true }),
    bar([31, -4, 1], { stack: "s", name: "b", barValues: true }),
  ];
  const total = bar([36, -7, 5], { stack: "s", name: "Total", stackTotal: true });
  const option = upright(["x", "y", "z"], [...parts, total]);

  it("goes at the tip, on the side the stack grows to", () => {
    const { bars, texts } = paint(option);
    const boxes = bars.slice(0, 2).flat();
    const over = textOf(texts, "36");
    expect(over.y + over.height).toBeLessThanOrEqual(Math.min(...boxes.map((one) => one.y)) + 1);
    const under = textOf(texts, "-7");
    const lowest = Math.max(...boxes.map((one) => one.y + one.height));
    expect(under.y).toBeGreaterThanOrEqual(lowest - 1);
    // It draws no bar.
    for (const one of bars[2] ?? []) expect(one.height).toBeLessThan(0.01);
  });

  it("each part writes its own only where it fits, in an ink that is read over it", () => {
    const { bars, texts } = paint(option);
    const inside = textOf(texts, "31");
    const box = bars[1]?.[0];
    if (!box) throw new Error("no bar");
    expect(touches(inside, box)).toBe(true);
    expect(contrastRatio(inside.fill, box.fill) ?? 0).toBeGreaterThanOrEqual(4.5);
    expect(said(texts)).not.toContain("1");
  });

  it("does not count twice in the stack in shares nor spend a color", () => {
    const more = bar([1, 1, 1], { name: "c" });
    const [, , , c = []] = paint(upright(["x", "y", "z"], [...parts, total, more])).bars;
    expect(same(c[0]?.fill ?? "", theme.categorical[2] ?? "")).toBe(true);
  });
});

describe("the category that gathers the others", () => {
  const names = ["Zorzal", "Cachudito", "Others (34)"];
  const data = [189, 175, 2413];
  const rest = (drawn: string) => ({ at: 2, drawn });

  it("only its figure: it has no bar and does not set the scale", () => {
    const axes = { y: { rest: rest("figure") } };
    const { bars, texts } = paint(lying(names, [bar(data, { barValues: true })], axes));
    const [first, , last] = bars[0] ?? [];
    expect(first?.width).toBeGreaterThan(250);
    expect(last?.width ?? 0).toBeLessThan(0.01);
    const text = textOf(texts, "2.413");
    expect(same(text.fill, tones.guide)).toBe(true);
    expect(said(texts)).toContain("Others (34)");
  });

  it("its figure is written even if the bars write none", () => {
    const axes = { x: { rest: rest("figure") } };
    const { texts } = paint(upright(names, [bar(data)], axes));
    expect(said(texts)).toContain("2.413");
    expect(said(texts)).not.toContain("189");
  });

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
    const axes = { x: { valueFormat: date, rest: rest("figure") } };
    const { texts } = paint(upright(["2026-07-01", "2026-07-02", "Others"], [bar(data)], axes));
    expect(said(texts)).toEqual(expect.arrayContaining(["1 jul 2026", "2 jul", "Others"]));
  });
});

describe("what a bar is compared with", () => {
  const series = [
    bar([18, 25], { name: "now", barValues: true }),
    bar([14, 28], { name: "before", barValues: true, compared: true }),
    bar([5, 6], { name: "other" }),
  ];

  it.each([
    ["upright", upright],
    ["lying", lying],
  ] as const)("goes before its bar, in gray, and spends no color: %s", (_, make) => {
    const [[now] = [], [before] = [], [other] = []] = paint(make(["a", "b"], series)).bars;
    if (!now || !before || !other) throw new Error("no bars");
    expect(same(before.fill, tones.muted)).toBe(true);
    expect(same(other.fill, theme.categorical[1] ?? "")).toBe(true);
    if (make === upright) expect(before.x + before.width).toBeLessThan(now.x);
    else expect(before.y + before.height).toBeLessThan(now.y);
  });

  it("its value stays behind", () => {
    const { texts } = paint(upright(["a", "b"], series));
    expect(same(textOf(texts, "14").fill, tones.guide)).toBe(true);
    expect(same(textOf(texts, "18").fill, tones.text)).toBe(true);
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
  const line = { type: "line" as const, data: [1, 2] };
  it.each([
    ["series[0].barValues", upright(["a"], [{ ...line, barValues: true }])],
    ["series[0].stackTotal", upright(["a"], [bar([1], { stackTotal: true })])],
    ["series[0].upIs", upright(["a"], [bar([1], { upIs: "bad" })])],
    ["series[0].upIs", upright(["a"], [bar([1], { bySign: true, upIs: "worse" })])],
    ["xAxis.rest", upright(["a"], [bar([1])], { x: { rest: { at: 0, drawn: "hidden" } } })],
    ["xAxis.rest", upright(["a"], [bar([1])], { x: { rest: { at: -1, drawn: "bar" } } })],
    ["yAxis.unlessWritten", upright(["a"], [bar([1])], { y: { unlessWritten: "yes" } })],
  ] as const)("%s", (path, option) => {
    rejects(option as ChartOption, path);
  });
});
