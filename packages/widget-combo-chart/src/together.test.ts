/** What two measures have to do with each other: a figure that can be counted on the chart. */
import { describe, expect, it } from "vitest";
import { relationOf, stepOf } from "./together";

const days = (count: number, step = 1) =>
  Array.from({ length: count }, (_, at) =>
    new Date(Date.UTC(2031, 0, 6 + at * step)).toISOString().slice(0, 10),
  );
const over = (keys: readonly unknown[], bars: readonly unknown[], line: readonly unknown[]) =>
  relationOf({ keys, dated: true, bars, line, rest: null });
const among = (bars: readonly unknown[], line: readonly unknown[], rest: number | null = null) =>
  relationOf({ keys: bars.map((_, at) => `n${at}`), dated: false, bars, line, rest });

describe("over dates", () => {
  it("counts the steps where they went the way they go most", () => {
    // Up and down, down and up, up and up, up and down.
    expect(over(days(5), [10, 20, 15, 25, 30], [5, 3, 6, 8, 2])).toEqual({
      kind: "moves",
      way: "opposite",
      rows: [1, 2, 4],
      of: 4,
      step: "day",
    });
    expect(over(days(4), [1, 2, 3, 2], ["10", "11", "12", "9"])).toMatchObject({
      way: "same",
      rows: [1, 2, 3],
      of: 3,
    });
  });

  it("one that stays where it was is a step that goes neither way", () => {
    expect(over(days(4), [1, 2, 2, 3], [9, 8, 7, 6])).toMatchObject({ rows: [1, 3], of: 3 });
    expect(over(days(3), [4, 4, 4], [1, 2, 3])).toBeNull();
  });

  it("a date without one of the two is not counted, nor is what is only foreseen", () => {
    expect(over(days(5), [1, 2, null, 3, 4], [9, 8, 7, 6, 5])).toMatchObject({
      rows: [1, 4],
      of: 2,
    });
    expect(over(days(5), [1, 2, 3, 4, 5], [9, 8, 7, null, null])).toMatchObject({ of: 2 });
  });

  it("of one step, or of nothing, there is nothing to say", () => {
    expect(over(days(2), [1, 2], [2, 1])).toBeNull();
    expect(over([], [], [])).toBeNull();
    expect(over(days(3), [1, 2, 3], [null, null, null])).toBeNull();
    // As often one way as the other is neither, and so is a line that never moves.
    expect(over(days(3), [1, 2, 3], [1, 2, 1])).toBeNull();
    expect(over(days(3), [1, 2, 3], [5, 5, 5])).toBeNull();
  });

  it("says of what each step is", () => {
    expect(stepOf(days(4))).toBe("day");
    expect(stepOf(days(4, 7))).toBe("week");
    expect(stepOf(["2031-01-01", "2031-02-01", "2031-03-01"])).toBe("month");
    expect(stepOf(["2029-01-01", "2030-01-01", "2031-01-01"])).toBe("year");
    expect(stepOf(["2031-01-01", "2031-01-04", "2031-01-05"])).toBe("other");
    expect(stepOf(["2031-01-01T10:00:00Z", "2031-01-01T11:00:00Z"])).toBe("other");
    expect(stepOf(["2031-01-01"])).toBe("other");
  });
});

describe("over names", () => {
  it("says which is the highest of the line, and whether its bar is the lowest", () => {
    expect(among([300, 200, 50], [1, 4, 9])).toEqual({ kind: "highest", rows: [2], lowest: true });
    expect(among([300, 20, 50], [1, 4, 9])).toMatchObject({ rows: [2], lowest: false });
    // Shared, the lowest is not one of them.
    expect(among([300, 50, 50], [1, 4, 9])).toMatchObject({ lowest: false });
    expect(among([300, 200, null], [1, 4, 9])).toMatchObject({ rows: [2], lowest: false });
  });

  it("all the others together are not one more", () => {
    expect(among([300, 50, 10], [1, 4, 90], 2)).toEqual({
      kind: "highest",
      rows: [1],
      lowest: true,
    });
  });

  it("with all of them the same, or only one, none is the highest", () => {
    expect(among([1, 2, 3], [5, 5, 5])).toBeNull();
    expect(among([1], [5])).toBeNull();
    expect(among([1, 2], [5, null])).toBeNull();
  });
});
