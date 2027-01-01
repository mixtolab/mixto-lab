/** What the color of a cell means, by what was chosen (ADR 0396). */
import { type ChartTheme, chartTheme, contrastRatio, factoryTheme } from "@mixto/core";
import type { WidgetResult } from "@mixto/widgets";
import { SCALE_TONES, SIDE_TONES } from "@mixto/widgets-kit/choices";
import { describe, expect, it } from "vitest";
import { inkOver, paletteOf, scaleOf } from "./color";
import { DEFAULT_OPTIONS, type HeatmapOptions } from "./options";
import { readMap } from "./read";
import { mapOf } from "./testing";

// Colors with a known place: how light one is says how far it is along its way.
const THEME = {
  background: "#ffffff",
  text: "#000000",
  sequential: ["#c0c0ff", "#9090ff", "#6060ff", "#3030ff", "#0000ff"],
  diverging: ["#ff0000", "#ff8080", "#ffffff", "#8080ff", "#0000ff"],
  categorical: ["#00aa00", "#aa0000"],
} as unknown as ChartTheme;
const palette = paletteOf(THEME);
const grid = (...values: (readonly (number | null)[])[]): WidgetResult =>
  mapOf(values.flatMap((row, y) => row.map((value, x) => [`c${x}`, `r${y}`, value])));
const scale = (main: WidgetResult, chosen: Partial<HeatmapOptions> = {}) =>
  scaleOf(readMap(main, {}, DEFAULT_OPTIONS), { ...DEFAULT_OPTIONS, ...chosen }, palette);
const channel = (color: string, at: number) => Number.parseInt(color.slice(at, at + 2), 16);
const red = (color: string) => channel(color, 1);
const blue = (color: string) => channel(color, 5);

describe("the higher, the stronger", () => {
  const made = scale(grid([10, 20], [30, 40]));

  it("goes from the lowest to the highest, each one stronger than the one before", () => {
    expect([made.paint, made.from, made.to, made.limit]).toEqual(["more", 10, 40, null]);
    const reds = [10, 20, 30, 40].map((value) => red(made.of(value)));
    expect(reds).toEqual([...reds].sort((a, b) => b - a));
    expect(new Set(reds).size).toBe(4);
    expect(made.of(40)).toBe("#0000ff");
    expect([made.place(10), made.place(25), made.place(40)]).toEqual([0, 0.5, 1]);
  });

  it("from zero, what is nothing is where it starts", () => {
    expect(scale(grid([10, 40]), { scaleFrom: "zero" })).toMatchObject({ from: 0, to: 40 });
    // With everything under zero, zero is the other end.
    expect(scale(grid([-10, -40]), { scaleFrom: "zero" })).toMatchObject({ from: -40, to: 0 });
  });

  it("when all are the same, none stands out and none is without a color", () => {
    expect(scale(grid([5, 5])).of(5)).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("against its row, each row has its own strongest one", () => {
    const own = scale(grid([1, 2], [100, 200]), { against: "row" });
    expect(own.own).toBe(true);
    expect(own.of(2, 0)).toBe(own.of(200, 1));
    expect(own.of(1, 0)).toBe(own.of(100, 1));
  });
});

describe("the color that was chosen", () => {
  const main = grid([10, 20], [30, 40]);

  it("is the strongest one, and the others are on their way to it", () => {
    for (const [color, strongest] of [
      ["scale", "#0000ff"],
      ["low", "#ff0000"],
      ["chart1", "#00aa00"],
      ["chart2", "#aa0000"],
    ] as const) {
      const made = scale(main, { color });
      expect(made.of(40), color).toBe(strongest);
      const lights = [10, 20, 30, 40].map(
        (value) => contrastRatio(made.of(value), THEME.background) ?? 0,
      );
      expect(lights, color).toEqual([...lights].sort((a, b) => a - b));
      expect(new Set(lights).size, color).toBe(4);
    }
  });

  it("is that of what goes past a value too, when only that is painted", () => {
    const made = scale(main, { paint: "under", limit: 25, paintedColor: "chart1" });
    expect(made.of(10)).toBe("#00aa00");
    expect(made.of(40)).toBe(palette.calm);
  });
});

describe("on both sides of a value", () => {
  it("with figures on both sides of zero nobody has to choose it: a loss is not a pale sale", () => {
    const made = scale(grid([-30, 0, 60]));
    expect([made.paint, made.limit]).toEqual(["sides", 0]);
    expect(red(made.of(-30))).toBeGreaterThan(blue(made.of(-30)));
    expect(blue(made.of(60))).toBeGreaterThan(red(made.of(60)));
    // As far from zero, as strong: half as far is half as strong.
    expect(255 - blue(made.of(-30))).toBeLessThan(255 - red(made.of(60)));
    expect(made.of(0)).toBe(palette.calm);
    expect([-30, 0, 60].map(made.isOut)).toEqual([true, false, false]);
  });

  it("each side has the color that was chosen for it", () => {
    const made = scale(grid([-30, 60]), { underColor: "high", overColor: "low" });
    expect(red(made.of(60))).toBeGreaterThan(blue(made.of(60)));
    expect(blue(made.of(-30))).toBeGreaterThan(red(made.of(-30)));
    expect(scale(grid([-30, 60]), { overColor: "chart1" }).of(60)).toBe("#00aa00");
  });

  it("without a value, zero if it is in the middle and if not a round one near the average", () => {
    expect(scale(grid([-4, 9]), { paint: "sides" }).limit).toBe(0);
    expect(scale(grid([101, 149, 187]), { paint: "sides" }).limit).toBe(146);
    expect(scale(grid([0.81, 0.93]), { paint: "sides" }).limit).toBe(0.87);
    expect(scale(grid([7, 7]), { paint: "sides" }).limit).toBe(7);
  });

  it("the value that was chosen is inside the scale, also when no figure gets to it", () => {
    const made = scale(grid([20, 30]), { paint: "sides", limit: 50 });
    expect([made.from, made.to, made.place(50)]).toEqual([20, 50, 1]);
  });
});

describe("only what goes past a value", () => {
  const main = grid([0.7, 0.84, 0.85, 0.99]);

  it("paints that and leaves the rest as it is", () => {
    const made = scale(main, { paint: "under", limit: 0.85 });
    const [far, near, same, over] = [0.7, 0.84, 0.85, 0.99].map((value) => made.of(value));
    expect([same, over]).toEqual([palette.calm, palette.calm]);
    // What has just gone past it is already told apart.
    expect(near).not.toBe(palette.calm);
    expect(blue(far ?? "")).toBeLessThan(blue(near ?? ""));
    expect([0.7, 0.84, 0.85, 0.99].map(made.isOut)).toEqual([true, true, false, false]);
  });

  it("or what is over it", () => {
    const made = scale(main, { paint: "under", painted: "over", limit: 0.85 });
    expect([0.7, 0.84, 0.85, 0.99].map(made.isOut)).toEqual([false, false, false, true]);
    expect(made.of(0.7)).toBe(palette.calm);
  });
});

describe("the ink over a color", () => {
  it("is the one that is read better", () => {
    const ink = inkOver(THEME);
    expect([ink("#f0f0ff"), ink("#0000ff"), ink("#f0f0ff")]).toEqual([
      "text",
      "background",
      "text",
    ]);
  });

  it.each(["light", "dark"] as const)("is always read over the colors of the app, %s", (mode) => {
    const theme = chartTheme(factoryTheme, mode, "card");
    const [ink, own] = [inkOver(theme), paletteOf(theme)];
    const reading = readMap(grid([-9, 9]), {}, DEFAULT_OPTIONS);
    const ways: Partial<HeatmapOptions>[] = [
      ...SCALE_TONES.map((color) => ({ paint: "more" as const, color })),
      ...SIDE_TONES.flatMap((tone) => [
        { paint: "sides" as const, underColor: tone, overColor: tone },
        { paint: "under" as const, paintedColor: tone },
      ]),
    ];
    for (const way of ways) {
      const { strip } = scaleOf(reading, { ...DEFAULT_OPTIONS, ...way }, own);
      // In the middle of its two inks no theme gets further than this.
      const least = Math.min(...strip.map((one) => contrastRatio(theme[ink(one)], one) ?? 0));
      expect(least, JSON.stringify(way)).toBeGreaterThan(3.7);
    }
  });
});
