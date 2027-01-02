import type { WidgetData, WidgetResult } from "@mixto/widgets";
import { comparedValue } from "@mixto/widgets-kit/numbers";
import { describe, expect, it } from "vitest";
import { totalsOf } from "./totals";

const column = (name: string, given: Partial<WidgetResult["columns"][number]> = {}) =>
  ({ name, type: "integer", role: "measure", agg: "sum", ...given }) as const;
const result = (given: Partial<WidgetResult> = {}): WidgetResult => ({
  columns: [
    { name: "branch", type: "text", role: "dimension" },
    column("loans"),
    column("late", { type: "decimal", agg: undefined, divided: true }),
  ],
  rows: [
    ["North", 1500, 0.1],
    ["South", 500, 0.5],
    ["Gone", null, null],
  ],
  slots: { columns: ["branch", "loans", "late"] },
  restRow: null,
  rowsBeforeLimit: 3,
  truncated: false,
  ...given,
});
const data = (main: WidgetResult, given: Partial<WidgetData> = {}): WidgetData => ({
  main,
  extra: {},
  ...given,
});
const named = (total: WidgetResult | undefined) =>
  total && Object.fromEntries(total.columns.map(({ name }, at) => [name, total.rows[0]?.[at]]));

describe("the total of everything", () => {
  it("is the one the page asks for, before any other", () => {
    const asked = result({ columns: [column("loans")], rows: [[7]] });
    const whole = result({ columns: [column("loans")], rows: [[8]] });
    const both = data(result(), { extra: { totals: asked }, wholes: { totals: whole } });
    expect(totalsOf(both)).toBe(asked);
  });

  it("is what the source says when adding up the rows does not give it", () => {
    const whole = result({
      columns: [column("loans"), column("late", { agg: undefined })],
      rows: [[2000, 0.2]],
    });
    // Neither 0.6, which is the sum, nor 0.3, which is the average.
    expect(named(totalsOf(data(result(), { wholes: { totals: whole } })))).toEqual({
      loans: 2000,
      late: 0.2,
    });
  });

  it("is none if the source was asked and could not say it", () => {
    expect(totalsOf(data(result(), { wholes: { totals: null } }))).toBeUndefined();
  });

  it("adds up only what adds up, and what it was before with the rows that are gone", () => {
    const comparison = {
      against: { kind: "previous_year" },
      measures: ["loans", "late"],
      values: [
        [1000, 0.1],
        [400, 0.4],
        [600, 0.9],
      ],
      periods: null,
    } as const;
    const total = totalsOf(data(result({ comparison })));
    expect(named(total)).toEqual({ loans: 2000 });
    expect(total && comparedValue(total, 0, "loans")).toBe(2000);
  });

  it("is not made up with some of the rows, nor with what may not be added up", () => {
    expect(totalsOf(data(result({ truncated: true })))).toBeUndefined();
    expect(totalsOf(data(result({ rowsBeforeLimit: 9 })))).toBeUndefined();
    // With the others gathered in a row, they are all here.
    expect(named(totalsOf(data(result({ rowsBeforeLimit: 9, restRow: 2 }))))).toEqual({
      loans: 2000,
    });
    const one = (given: Partial<WidgetResult["columns"][number]>) =>
      totalsOf(data(result({ columns: [column("loans", given)], rows: [[1], [2], [3]] })));
    for (const agg of ["avg", "min", "max", "count_distinct", "value", undefined] as const) {
      expect(one({ agg }), String(agg)).toBeUndefined();
    }
    // A photo of each date, and what whoever looks may not see.
    expect(one({ agg: undefined, perDate: "sum" })).toBeUndefined();
    expect(one({ masked: true })).toBeUndefined();
    expect(totalsOf(data(result({ rows: [], rowsBeforeLimit: 0 })))).toBeUndefined();
  });
});
