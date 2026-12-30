import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { addsUp, goalSteps, inTime, reaches, stepName, streak } from "./goal";

const result = (rows: unknown[][], over: Partial<WidgetResult> = {}): WidgetResult => ({
  columns: [
    { name: "week", type: "date", role: "dimension" },
    { name: "sales", type: "decimal", role: "measure" },
    { name: "goal", type: "decimal", role: "measure" },
  ],
  rows,
  slots: { axis: ["week"], value: ["sales"], goal: ["goal"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...over,
});

/** Every column of these results is in the same thing. */
const same = () => true;

describe("what is counted of a goal (ADR 0311)", () => {
  it("leaves out a row without a value, without a goal, with a goal of zero, and the rest", () => {
    const steps = goalSteps(
      result(
        [
          ["2026-10-04", "90", "100"],
          ["2026-10-11", null, "100"],
          ["2026-10-18", "90", null],
          ["2026-10-25", "90", "0"],
          ["others", "900", "100"],
        ],
        { restRow: 4 },
      ),
      same,
    );
    expect(steps).toEqual([{ row: 0, value: 90, goal: 100, share: 0.9 }]);
    expect(goalSteps(result([["a", "1", "1"]], { slots: { value: ["sales"] } }), same)).toEqual([]);
  });

  it("puts them in the order of their dates, and leaves them as they come if one is not a date", () => {
    const rows = [
      ["2026-10-18", "1", "1"],
      ["2026-10-04", "2", "1"],
      ["2026-10-11", "3", "1"],
    ];
    const main = result(rows);
    expect(inTime(main, goalSteps(main, same)).map((step) => step.value)).toEqual([2, 3, 1]);
    const odd = result([...rows, ["soon", "4", "1"]]);
    expect(inTime(odd, goalSteps(odd, same)).map((step) => step.value)).toEqual([1, 2, 3, 4]);
  });

  it("counts how many of the last ones did the same", () => {
    const of = (...shares: number[]) =>
      streak(shares.map((share, row) => ({ row, value: share, goal: 1, share })));
    expect(of(0.9, 1, 1.2)).toEqual({ reached: true, length: 2 });
    expect(of(1, 0.9)).toEqual({ reached: false, length: 1 });
    expect(of()).toEqual({ reached: false, length: 0 });
    // The goal itself reaches it.
    expect(reaches({ row: 0, value: 1, goal: 1, share: 1 })).toBe(true);
  });

  it("names the step by how far apart the dates are", () => {
    expect(stepName(["2026-10-04", "2026-10-05"])).toBe("day");
    // Across the change of year and of clocks.
    expect(stepName(["2026-12-27", "2027-01-03", "2027-01-10"])).toBe("week");
    expect(stepName(["2026-01-01", "2026-02-01", "2026-03-01"])).toBe("month");
    expect(stepName(["2026-01-01", "2026-04-01", "2026-07-01"])).toBe("quarter");
    expect(stepName(["2025-01-01", "2026-01-01"])).toBe("year");
    expect(stepName(["2026-01-01", "2026-01-09", "2026-01-10"])).toBe("step");
    expect(stepName(["2026-01-01"])).toBe("step");
    expect(stepName(["one", "two"])).toBe("step");
  });
});

describe("what cannot be set against its goal or added up (ADR 0324)", () => {
  it("has no steps when the two are in different things", () => {
    const main = result([["2026-10-04", "90", "100"]]);
    expect(goalSteps(main, () => false)).toEqual([]);
  });

  it("does not add proportions, averages, distinct counts, lows or highs", () => {
    const column = { name: "c", type: "decimal" as const, role: "measure" as const };
    expect(addsUp(column)).toBe(true);
    expect(addsUp(undefined)).toBe(true);
    for (const agg of ["value", "sum", "count", "count_rows"] as const) {
      expect(addsUp({ ...column, agg })).toBe(true);
    }
    for (const agg of ["avg", "count_distinct", "min", "max"] as const) {
      expect(addsUp({ ...column, agg })).toBe(false);
    }
    expect(addsUp({ ...column, format: "percent" })).toBe(false);
    expect(addsUp({ ...column, divided: true })).toBe(false);
  });
});
