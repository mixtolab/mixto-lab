/**
 * What a line has to say with any data: marks of hours that are read, a last value as short as the
 * tooltip's, a point alone between two gaps, and values that end together. The drawing is looked
 * at, not the option.
 */
import { fileURLToPath } from "node:url";
import { chartTheme, createFormatter, factoryTheme } from "@mixto/core";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { openChart } from "./chart";
import type { ChartOption } from "./option";
import { SVG_SURFACE, svgOf } from "./testing/draw";

const theme = chartTheme(factoryTheme, "light", "card");
const HOUR = 3_600_000;
const START = Date.parse("2026-08-10T04:00:00Z");
const moment = { kind: "datetime", dateStyle: "medium", timeStyle: "short" };

function open(option: ChartOption, { width = 430, locale = "es-CL" } = {}) {
  const settings = {
    theme,
    option,
    values: {
      format: createFormatter({ locale, timeZone: "America/Santiago" }),
      reasonText: (reason: string) => `(${reason})`,
      weekStart: 1,
    },
    language: "es",
    motion: false,
  } as const;
  return openChart(null, settings, { ...SVG_SURFACE, width });
}

function textsOf(option: ChartOption, size = {}): string[] {
  const { chart, handle } = open(option, size);
  const found = [...svgOf(chart).matchAll(/<text[^>]*>([^<]*)</g)].map(([, text]) => text ?? "");
  handle.dispose();
  return found.map((text) => text.replace(/\s/g, " "));
}

const hourly = (hours: number): ChartOption => ({
  xAxis: { type: "time", valueFormat: moment },
  yAxis: { type: "value" },
  series: [
    { type: "line", data: Array.from({ length: hours }, (_, i) => [START + i * HOUR, 100 + i]) },
  ],
});

/** The boxes of the marks under the plot, from left to right. */
function marksUnder(option: ChartOption, width: number) {
  const { chart, handle } = open(option, { width });
  chart.getZr().flush();
  const boxes = chart
    .getZr()
    .storage.getDisplayList(true)
    .flatMap((element) => {
      const text = (element as { style?: { text?: unknown } }).style?.text;
      if (element.invisible || typeof text !== "string" || text === "") return [];
      const box = element.getBoundingRect().clone();
      box.applyTransform(element.getComputedTransform());
      return [{ text, left: box.x, right: box.x + box.width, top: box.y }];
    });
  handle.dispose();
  // A mark may have two lines, the hour and its day: they are compared line by line.
  const plot = Math.max(...boxes.filter((box) => /^[\d.,]+$/.test(box.text)).map((box) => box.top));
  return boxes
    .filter((box) => box.top > plot + 4)
    .sort((one, other) => one.top - other.top || one.left - other.left);
}

describe("the marks of an axis with hours", () => {
  it("never write one over another, wide or narrow, over two days or four months", () => {
    for (const hours of [3, 48, 24 * 120]) {
      for (const width of [320, 480, 900]) {
        const marks = marksUnder(hourly(hours), width);
        expect(marks.length, `${hours} h, ${width} px`).toBeGreaterThan(0);
        const over = marks.filter(
          (mark, i) =>
            i > 0 && mark.top === marks[i - 1]?.top && mark.left < (marks[i - 1]?.right ?? 0),
        );
        expect(over, `${hours} h, ${width} px`).toEqual([]);
      }
    }
  });

  it("say once what repeats: the day where it starts, and only the hour in the rest", () => {
    const texts = textsOf(hourly(48), { width: 900 });
    expect(texts).toContain("11 ago");
    expect(texts).toContain("12:00 p. m.");
    expect(texts.some((text) => text.startsWith("11 ago,"))).toBe(false);
    expect(textsOf(hourly(24 * 120), { width: 900 })).toEqual(
      expect.arrayContaining(["sept 2026", "oct."]),
    );
  });

  it("of a few hours say which day they are of, at any width", () => {
    // From 10:00, so no mark falls on the start of a day.
    const morning = {
      ...hourly(4),
      series: [
        { type: "line" as const, data: [0, 1, 2, 3].map((i) => [START + (10 + i) * HOUR, i]) },
      ],
    };
    for (const width of [320, 540, 900]) {
      expect(textsOf(morning, { width }), `${width} px`).toContain("10 ago");
    }
  });

  it("keep a date style someone asked for", () => {
    const asked = {
      ...hourly(48),
      xAxis: { type: "time", valueFormat: { ...moment, dateStyle: "short" } },
    };
    expect(textsOf(asked, { width: 900 }).some((text) => text.includes("11-08-26"))).toBe(true);
  });
});

describe("a value that is known but has no place in the drawing", () => {
  it("is said by the pointer, and by whoever reads the chart aloud", () => {
    const shape = { kind: "number", decimals: null, compact: false };
    const option: ChartOption = {
      tooltip: { trigger: "axis" },
      xAxis: { type: "category", data: ["a", "b", "c"] },
      yAxis: { type: "value" },
      series: [
        { type: "line", name: "Uno", data: [1, { value: null, said: 761 }, 3], valueFormat: shape },
      ],
    };
    const { chart, handle } = open(option);
    const [series] = chart.getOption().series as { tooltip: { valueFormatter: Formatter } }[];
    expect(series?.tooltip.valueFormatter(null, 1)).toBe("761");
    expect(series?.tooltip.valueFormatter(3, 2)).toBe("3");
    handle.dispose();
  });
});

type Formatter = (value: unknown, index: number) => string;

describe("the last value of a line", () => {
  it("of an average is as short as in the tooltip, not with every decimal", () => {
    const shape = { kind: "number", decimals: null, compact: false, short: true };
    const texts = textsOf({
      xAxis: { type: "category", data: ["a", "b"] },
      yAxis: { type: "value", valueFormat: shape },
      series: [{ type: "line", data: [20, 6.9708333333333], lastValue: true, valueFormat: shape }],
    });
    expect(texts).toContain("6,97");
    expect(texts.some((text) => text.startsWith("6,970"))).toBe(false);
  });

  it("is written like its own column, not like the first of the axis", () => {
    const highest = { kind: "number", decimals: 1, compact: false };
    const mean = { kind: "number", decimals: null, compact: false, short: true };
    const texts = textsOf({
      xAxis: { type: "category", data: ["a", "b"] },
      yAxis: { type: "value", valueFormat: { ...highest, decimals: null } },
      series: [
        { type: "line", data: [30, 14], lastValue: true, valueFormat: highest },
        { type: "line", data: [20, 6.9708333333333], lastValue: true, valueFormat: mean },
      ],
    });
    expect(texts).toContain("14,0");
    expect(texts).toContain("6,97");
    expect(texts.some((text) => text.startsWith("6,970"))).toBe(false);
  });

  it("is abbreviated when its axis is, with the unit of its own column", () => {
    const axis = { kind: "number", decimals: null, compact: true };
    const texts = textsOf({
      xAxis: { type: "category", data: ["a", "b"] },
      yAxis: { type: "value", valueFormat: axis },
      series: [
        {
          type: "line",
          data: [20_000_000, 44_500_000],
          lastValue: true,
          valueFormat: { kind: "number", decimals: 3, compact: false, unit: "kg" },
        },
      ],
    });
    expect(texts).toContain("44,5 M kg");
  });

  it("two that end together are pushed apart in what the app loads, not only in Node", async () => {
    // A bundler drops the module that registers the pushing: `echarts/core` does it on loading and
    // its package does not say so. That is why the bundle is run, and not this process' library.
    const result = await build({
      entryPoints: [fileURLToPath(new URL("./testing/ends-page.ts", import.meta.url))],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    const code = Buffer.from(result.outputFiles[0]?.contents ?? []).toString("base64");
    const { endHeights } = (await import(
      /* @vite-ignore */ `data:text/javascript;base64,${code}`
    )) as {
      endHeights(): number[];
    };
    const [first = 0, second = 0] = endHeights().sort((a, b) => a - b);
    expect(second - first).toBeGreaterThanOrEqual(10);
  }, 30_000);
});

describe("a point alone between two gaps", () => {
  it("is drawn even when the axis has more days than names", () => {
    const days = Array.from({ length: 120 }, (_, i) => `day ${i}`);
    const dots = (data: (number | null)[]) => {
      const { chart, handle } = open({
        xAxis: { type: "category", data: days },
        yAxis: { type: "value" },
        series: [{ type: "line", data }],
      });
      chart.getZr().flush();
      const seen = chart
        .getZr()
        .storage.getDisplayList(true)
        .filter((element) => {
          const { style, type } = element as { type: string; style?: { opacity?: number } };
          return type === "circle" || (type === "path" && element.parent?.type === "group")
            ? (style?.opacity ?? 0) === 1 &&
                (element as { __isEmptyBrush?: boolean }).__isEmptyBrush !== true
            : false;
        });
      handle.dispose();
      return seen.length;
    };
    const whole = days.map((_, i) => 60 + (i % 7));
    const alone = whole.map((value, i) => (i === 40 || i === 42 ? null : value));
    expect(dots(alone)).toBe(dots(whole) + 1);
  });
});
