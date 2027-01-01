/** How the map takes its room (ADR 0396), and what is at each place of it. */
import type { WidgetResult } from "@mixto/widgets";
import { writers } from "@mixto/widgets-kit/numbers";
import { describe, expect, it } from "vitest";
import { layoutOf, spotAt } from "./layout";
import { DEFAULT_OPTIONS, type HeatmapOptions } from "./options";
import { readMap } from "./read";
import { type HeatmapTexts, headsOf, sayerOf } from "./say";
import { dimension, ENVIRONMENT, mapOf, measure, roomOf } from "./testing";

const write = writers({ environment: ENVIRONMENT, reasonText: (reason) => reason });
/** The names of the texts are enough here. */
const t = ((key: string) => key) as unknown as HeatmapTexts;
const shared = t as unknown as Parameters<typeof sayerOf>[0]["shared"];

function laid(
  main: WidgetResult,
  width: number,
  { height = null, ...options }: Partial<HeatmapOptions> & { height?: number | null } = {},
) {
  const chosen = { ...DEFAULT_OPTIONS, ...options };
  const reading = readMap(main, {}, chosen);
  const say = sayerOf({ reading, chosen, write, environment: ENVIRONMENT, t, shared });
  const room = roomOf(width);
  const heads = headsOf(reading, say.columns, room, write, ENVIRONMENT);
  return { reading, layout: layoutOf({ reading, chosen, say, heads, room, space: 4, height }) };
}
const grid = (
  across: readonly string[],
  down: readonly string[],
  value = (x: number, y: number) => x + y,
) => mapOf(down.flatMap((name, y) => across.map((when, x) => [when, name, value(x, y)])));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PLACES = ["North", "South", "East"];
const headsSaid = (layout: ReturnType<typeof laid>["layout"]) =>
  layout.heads.map(({ text }) => text).filter((text) => text !== "");

describe("the room of each part", () => {
  it("is all of it, with nothing on top of anything", () => {
    for (const width of [320, 480, 640, 900, 1600]) {
      const { layout } = laid(grid(MONTHS, PLACES), width);
      expect(layout.start + layout.each * 12 + layout.end).toBeCloseTo(width);
      expect(layout.each).toBeGreaterThan(8);
      expect(layout.height).toBe(layout.top + layout.row * 3);
    }
  });

  it("has bars for what is added, and figures alone where they do not fit", () => {
    const wide = laid(grid(MONTHS, PLACES), 900).layout;
    expect(wide.bars).toBeGreaterThan(0);
    expect(wide.barRoom).toBeGreaterThan(40);
    const narrow = laid(grid(MONTHS, PLACES), 360).layout;
    expect([narrow.barRoom, narrow.byRow]).toEqual([0, true]);
  });

  it("says nothing of a single row twice, nor what was not asked for", () => {
    expect(laid(grid(MONTHS, ["North"]), 900).layout.byColumn).toBe(false);
    expect(laid(grid(["Jan"], PLACES), 900).layout.byRow).toBe(false);
    for (const [sums, byRow, byColumn] of [
      ["both", true, true],
      ["rows", true, false],
      ["columns", false, true],
      ["none", false, false],
    ] as const) {
      expect(laid(grid(MONTHS, PLACES), 900, { sums }).layout).toMatchObject({ byRow, byColumn });
    }
  });
});

describe("the figures", () => {
  it("are in all the cells or in none: some of them would say that the others have none", () => {
    expect(laid(grid(MONTHS, PLACES), 900).layout.way?.(7)).toBe("7");
    expect(
      laid(
        grid(MONTHS, PLACES, () => 123_456),
        340,
      ).layout.way,
    ).toBeNull();
    expect(laid(grid(MONTHS, PLACES), 900, { figures: "none" }).layout.way).toBeNull();
  });

  it("take the shortest form that is needed, and the same in all", () => {
    const large = laid(
      grid(MONTHS, PLACES, () => 1_234_567),
      900,
    ).layout;
    expect(large.way?.(1_234_567).length).toBeLessThan("1,234,567".length);
  });
});

describe("the heads", () => {
  it("are all there if they fit, and if not one of every so many", () => {
    expect(headsSaid(laid(grid(MONTHS, PLACES), 900).layout)).toEqual(MONTHS);
    const few = laid(grid(MONTHS, PLACES), 340, { sums: "none" }).layout;
    expect(headsSaid(few)).toEqual(["Jan", "Mar", "May", "Jul", "Sep", "Nov"]);
    // Whoever does not see them hears them all.
    expect(few.heads.map(({ full }) => full)).toEqual(MONTHS);
  });

  it("of a list, each one is cut before it is left out: the others do not say it", () => {
    const names = ["Hardware store", "Paints and varnishes", "Lighting", "Garden"];
    const { heads } = laid(grid(names, PLACES), 340).layout;
    expect(heads.map(({ text }) => text)).toEqual(names);
  });

  it("of some days, the month goes once at the corner", () => {
    const days = Array.from(
      { length: 31 },
      (_, at) => `2031-10-${String(at + 1).padStart(2, "0")}`,
    );
    const main = mapOf(
      days.flatMap((day, x) => PLACES.map((place, y) => [day, place, x + y])),
      measure("seen"),
      dimension("when", { type: "date" }),
    );
    const { layout } = laid(main, 1100);
    expect(layout.corner).toMatch(/Oct/);
    expect(layout.heads[0]?.text).not.toMatch(/Oct/);
  });
});

describe("how tall the rows are", () => {
  it("as much as the room lets them, and they scroll before they are too low to be read", () => {
    const at = (height: number | null) => laid(grid(MONTHS, PLACES), 900, { height }).layout;
    expect([at(null).row, at(null).scrolls]).toEqual([32, false]);
    expect(at(1000).row).toBe(40);
    const tight = at(190);
    expect(tight.height).toBeLessThanOrEqual(190);
    expect(tight.scrolls).toBe(false);
    expect(at(120)).toMatchObject({ row: 28, scrolls: true });
  });
});

describe("what is pointed at", () => {
  const { reading, layout } = laid(
    mapOf([
      ["Jan", "North", 1],
      ["Feb", "North", null],
      ["Jan", "South", 3],
      ["Mar", "South", 3],
    ]),
    900,
  );
  const at = (x: number, y: number) =>
    spotAt(layout, reading, {
      across: layout.start + (x + 0.5) * layout.each,
      down: layout.top + (y + 0.5) * layout.row,
    });

  it("is a cell, also one without a value, and not a crossing that did not come", () => {
    expect(at(0, 1)).toEqual({ x: 0, y: 1 });
    expect(at(1, 0)).toEqual({ x: 1, y: 0 });
    expect(at(1, 1)).toBeNull();
  });

  it("is a whole row at its name and at its bar, and a whole column over it", () => {
    const down = layout.top + layout.row * 1.5;
    expect(spotAt(layout, reading, { across: 10, down })).toEqual({ x: null, y: 1 });
    expect(spotAt(layout, reading, { across: 890, down })).toEqual({ x: null, y: 1 });
    expect(at(2, -1)).toEqual({ x: 2, y: null });
    // A column without any value has nothing to be said of it.
    expect(at(1, -1)).toBeNull();
    expect(spotAt(layout, reading, { across: 10, down: 2 })).toBeNull();
  });
});
