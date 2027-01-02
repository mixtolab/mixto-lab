import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { calendarGroups, gatherBase, gatherRows, levelsOf, pickRows, startsOf } from "./gathered";

const days = (first: string, count: number) =>
  Array.from({ length: count }, (_, at) =>
    new Date(Date.parse(`${first}T00:00:00Z`) + at * 86_400_000).toISOString().slice(0, 10),
  );
const summed: WidgetColumn = { name: "n", type: "integer", role: "measure", agg: "sum" };
const averaged: WidgetColumn = { ...summed, name: "m", type: "decimal", agg: "avg" };

describe("the days that go together", () => {
  it("are those of a week, that starts the day the workspace says", () => {
    // The first of March of 2031 is a Saturday.
    const march = days("2031-03-01", 11);
    expect(calendarGroups(march, "week", 1)).toEqual([
      { from: 0, to: 1 },
      { from: 2, to: 8 },
      { from: 9, to: 10 },
    ]);
    expect(calendarGroups(march, "week", 7)?.[0]).toEqual({ from: 0, to: 0 });
  });

  it("are those of a month, also across a year", () => {
    expect(calendarGroups(days("2031-12-30", 4), "month", 1)).toEqual([
      { from: 0, to: 1 },
      { from: 2, to: 3 },
    ]);
  });

  it("are none if they are not days one after another, or if all of them make one", () => {
    expect(calendarGroups(["a", "b"], "month", 1)).toBeNull();
    expect(calendarGroups(["2031-01-01", "2031-02-01"], "month", 1)).toBeNull();
    expect(calendarGroups(days("2031-03-01", 5), "month", 1)).toBeNull();
  });

  it("are only tried with figures that can be added up", () => {
    const march = days("2031-03-01", 40);
    expect(levelsOf(march, true, 1).map(({ level }) => level)).toEqual(["row", "week", "month"]);
    expect(levelsOf(march, false, 1).map(({ level }) => level)).toEqual(["row"]);
  });
});

describe("what a date starts", () => {
  it("is a month or a year when each one is the first of its own", () => {
    expect(startsOf(["2031-01-01", "2031-02-01", "2031-04-01"])).toBe("month");
    expect(startsOf(["2029-01-01", "2030-01-01"])).toBe("year");
  });
  it("is nothing on its own, twice, or with another day among them", () => {
    expect(startsOf(["2031-01-01"])).toBeNull();
    expect(startsOf(["2031-01-01", "2031-01-01"])).toBeNull();
    expect(startsOf(["2031-01-01", "2031-01-02"])).toBeNull();
    expect(startsOf(["2031-01-01", null])).toBeNull();
  });
});

describe("the rows as they are drawn", () => {
  const main: WidgetResult = {
    columns: [{ name: "day", type: "date", role: "dimension" }, summed],
    rows: days("2031-03-01", 3).map((day, at) => [day, String(at + 1)]),
    slots: { axis: ["day"], values: ["n"] },
    restRow: null,
    rowsBeforeLimit: 3,
    truncated: false,
    comparison: {
      periods: null,
      against: { kind: "previous_year" },
      measures: ["n"],
      values: [["10"], ["20"], [null]],
    },
  };

  it("add up those that go together, and each one keeps what it is compared with", () => {
    const drawn = gatherRows(main, [
      { from: 0, to: 1 },
      { from: 2, to: 2 },
    ]);
    expect(drawn?.rows.map((row) => Number(row[1]))).toEqual([3, 3]);
    expect(drawn?.rows.map((row) => row[0])).toEqual(["2031-03-01", "2031-03-03"]);
  });

  it("are picked with their comparison and their place of the others", () => {
    const picked = pickRows({ ...main, restRow: 2 }, [2, 0]);
    expect(picked.rows.map((row) => row[1])).toEqual(["3", "1"]);
    expect(picked.restRow).toBe(0);
    expect(picked.comparison).toMatchObject({ values: [[null], ["10"]] });
  });

  it("are not compared with less than what they are", () => {
    const own = ["1", "2", "3"];
    // The third day has nothing to be compared with: with the other two, it would look like growing.
    expect(gatherBase(summed, own, ["10", "20", null], { from: 0, to: 2 })).toBeNull();
    expect(Number(gatherBase(summed, own, ["10", "20", null], { from: 0, to: 1 }))).toBe(30);
    expect(gatherBase(averaged, own, ["10", "20", "30"], { from: 0, to: 1 })).toBeNull();
  });

  it("with both periods settled, have all there was before, also of a day it is closed now (ADR 0471)", () => {
    const week = { from: 0, to: 2 };
    expect(Number(gatherBase(summed, ["1", null, "3"], ["10", "20", null], week, true))).toBe(30);
    expect(gatherBase(summed, ["1", "2", "3"], [null, null, null], week, true)).toBeNull();
    const against = (complete: boolean | undefined) => {
      const periods = {
        current: { from: "2031-03-01", to: "2031-03-03" },
        comparison: { from: "2030-03-01", to: "2030-03-03" },
        inProgress: false,
      };
      const given = {
        ...main,
        rows: main.rows.map((row, at) => (at === 1 ? [row[0], null] : row)),
      };
      const comparison = { ...main.comparison, periods, complete, values: [["10"], ["20"], ["5"]] };
      const drawn = gatherRows({ ...given, comparison } as WidgetResult, [week]);
      const found = drawn?.comparison;
      return found && !("failed" in found) ? Number(found.values[0]?.[0]) : null;
    };
    expect([against(true), against(undefined)]).toEqual([35, 15]);
  });
});
