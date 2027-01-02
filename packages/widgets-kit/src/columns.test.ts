import { describe, expect, it } from "vitest";
import { canTotal, dayByDay, fitGroups, gather, gatherPair, isShaded, sizesOf } from "./columns";

const days = (from: string, count: number) =>
  Array.from({ length: count }, (_, at) =>
    new Date(Date.parse(from) + at * 86_400_000).toISOString().slice(0, 10),
  );
const column = (agg: "sum" | "avg" | "max" | "count_distinct" | "value") => ({
  name: "n",
  type: "decimal" as const,
  role: "measure" as const,
  agg,
});
const every = (size: number) => (groups: readonly unknown[]) => groups.map(() => size);

describe("dates that are days one after the other", () => {
  it("only if all of them follow each other", () => {
    expect(dayByDay(days("2026-02-25", 10))).toBe(true);
    expect(dayByDay([...days("2026-02-25", 10), "2026-03-09"])).toBe(false);
    expect(dayByDay(["2026-01-01"])).toBe(false);
    expect(dayByDay(["Norte", "Sur"])).toBe(false);
    expect(dayByDay(["2026-01-01", null])).toBe(false);
  });
  it("what each date stands for is never supposed: the first of each month may be one day", () => {
    expect(dayByDay(["2026-11-01", "2026-12-01", "2027-01-01"])).toBe(false);
    expect(dayByDay(["2026-01-05", "2026-01-12"])).toBe(false);
  });
  it("without days, or with figures that are not gathered, each row goes alone", () => {
    expect(sizesOf(false, true)).toEqual([1]);
    expect(sizesOf(true, false)).toEqual([1]);
    expect(sizesOf(true, true)).toEqual([1, 7, 14, 28]);
  });
});

describe("the groups of rows that fit", () => {
  const groupsFor = (count: number, width: number, needed: number) =>
    fitGroups({ count, width, sizes: [1, 7, 14, 28], widest: every(needed) });

  it("each row goes alone if its texts fit", () => {
    expect(groupsFor(28, 28 * 40, 30)).toHaveLength(28);
  });
  it("and by weeks if not, all as long and up to the last day", () => {
    expect(groupsFor(28, 280, 60)).toEqual([
      { from: 0, to: 6 },
      { from: 7, to: 13 },
      { from: 14, to: 20 },
      { from: 21, to: 27 },
    ]);
    // Two weeks and three days: the days that are left go first, and the last week is whole.
    expect(groupsFor(17, 340, 50)).toEqual([
      { from: 0, to: 2 },
      { from: 3, to: 9 },
      { from: 10, to: 16 },
    ]);
  });
  it("what is left over never makes a week longer: without room, it is not told", () => {
    // Added to another, nine days would look like more than seven.
    const month = groupsFor(30, 300, 60);
    expect(month?.map(({ from, to }) => to - from + 1)).toEqual([2, 7, 7, 7, 7]);
    expect(month?.map(({ untold }) => untold === true)).toEqual([true, false, false, false, false]);
    // Six whole weeks are better than two stretches that are not as long, with every day told.
    expect(groupsFor(44, 440, 60)?.map(({ from, to }) => to - from + 1)).toEqual([
      2, 7, 7, 7, 7, 7, 7,
    ]);
  });
  it("no group is better than half a figure", () => {
    expect(groupsFor(28, 100, 90)).toBeNull();
    expect(groupsFor(0, 100, 1)).toBeNull();
    expect(fitGroups({ count: 28, width: 280, sizes: [1], widest: every(60) })).toBeNull();
  });
});

describe("the figure of several rows", () => {
  const all = { from: 0, to: 2 };
  it("is gathered as its calculation says", () => {
    expect(gather(column("sum"), ["1.5", null, "2"], all)).toBe(3.5);
    expect(gather(column("sum"), ["0.1", "0.2", "0"], all)).toBe(0.3);
    expect(gather(column("max"), ["1.5", "9", "2"], all)).toBe(9);
    expect(gather(column("sum"), [null, null, null], all)).toBeNull();
  });
  it("is not made up when it cannot be gathered", () => {
    for (const agg of ["avg", "count_distinct", "value"] as const) {
      expect(gather(column(agg), ["1", "2", "3"], all)).toBeNull();
      expect(gather(column(agg), ["1", "2", "3"], { from: 1, to: 1 })).toBe("2");
    }
    expect([canTotal(column("sum")), canTotal(column("max"))]).toEqual([true, false]);
  });
  it("against another one, only counts the rows that have both", () => {
    expect(gatherPair(column("sum"), ["10", "20", null], ["5", null, "50"], all)).toEqual({
      value: 10,
      base: 5,
    });
  });
  it("against another one with both sides settled, a row without a figure had nothing (ADR 0471)", () => {
    const pair = (agg: "sum" | "max" | "avg", values: unknown[], base: unknown[], group = all) =>
      gatherPair(column(agg), values, base, group, true);
    // A day it was closed and one it was not open yet: each side is all there was.
    expect(pair("sum", ["10", "20", null], ["5", null, "50"])).toEqual({ value: 30, base: 55 });
    const [closed, before] = [
      { from: 2, to: 2 },
      { from: 1, to: 1 },
    ];
    expect(pair("sum", ["10", "20", null], ["5", null, "50"], closed)).toEqual({
      value: 0,
      base: "50",
    });
    expect(pair("sum", ["10", "20", null], ["5", null, "50"], before)).toEqual({
      value: "20",
      base: 0,
    });
    expect(pair("sum", [null, null, null], [null, null, null])).toEqual({
      value: null,
      base: null,
    });
    // With nothing in the whole period, it is not known: a figure of the source says it has no value.
    expect(pair("sum", [null, null, null], ["5", null, "50"])).toEqual({ value: null, base: 55 });
    expect(pair("sum", ["10", "20", null], [null, null, null]).base).toBeNull();
    // The highest of nothing is nothing, and an average is not put together.
    expect(pair("max", ["10", "20", null], ["5", null, "50"])).toEqual({ value: 20, base: 50 });
    expect(pair("max", ["10", "20", null], ["5", null, "50"], closed).value).toBeNull();
    expect(pair("avg", ["10", "20", null], ["5", null, "50"])).toEqual({ value: null, base: null });
  });
});

it("a day is shaded only if whoever builds the page said so", () => {
  expect(isShaded("saturday_sunday", "2026-10-03")).toBe(true);
  expect(isShaded("friday_saturday", "2026-10-02")).toBe(true);
  expect(isShaded("none", "2026-10-03")).toBe(false);
  expect(isShaded("sunday", "Sur")).toBe(false);
});
