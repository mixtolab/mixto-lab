import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { readOptions } from "./options";
import { readGoal } from "./read";

type Row = readonly [date: string | null, value: number | null, goal?: number | null];
const months = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, at) => `2031-${String(from + at).padStart(2, "0")}-01`);

function given(
  rows: readonly Row[],
  {
    value = {},
    goal = {},
    ...more
  }: { value?: Partial<WidgetColumn>; goal?: Partial<WidgetColumn> } & Partial<WidgetResult> = {},
): WidgetResult {
  const measure = (name: string, own: Partial<WidgetColumn>): WidgetColumn => ({
    name,
    type: "integer",
    role: "measure",
    agg: "sum",
    ...own,
  });
  const withGoal = rows.some((row) => row.length > 2);
  return {
    columns: [
      { name: "when", type: "date", role: "dimension" },
      measure("made", value),
      ...(withGoal ? [measure("due", goal)] : []),
    ],
    rows: rows.map((row) => [...row]),
    slots: { axis: ["when"], value: ["made"], ...(withGoal ? { goal: ["due"] } : {}) },
    restRow: null,
    rowsBeforeLimit: rows.length,
    truncated: false,
    ...more,
  };
}

const read = (main: WidgetResult, options: object = {}, same = true) =>
  readGoal(main, readOptions(options), 1, () => same);

describe("what is known of a goal", () => {
  it("adds the dates and goes on until the year they start ends", () => {
    const rows = months(1, 10).map((month): Row => [month, 10]);
    const found = read(given(rows), { goal: 150 });
    expect(found).toMatchObject({
      kind: "run",
      of: { done: 100, goal: 150, count: 12, passed: 10 },
    });
    if (found.kind === "run") expect(found.of.estimate?.close).toBe(120);
  });

  it("takes the goal of each date when it adds up, and only up to the last one", () => {
    const rows = months(1, 4).map((month, at): Row => [month, at < 3 ? 10 : null, 20]);
    expect(read(given(rows))).toMatchObject({ kind: "run", of: { goal: 80, count: 4, passed: 3 } });
    // The same one in every row, said by how it is calculated or by whoever builds the page.
    const whole = { kind: "run", of: { goal: 20, count: 12 } };
    expect(read(given(rows, { goal: { agg: "max" } }))).toMatchObject(whole);
    expect(read(given(rows), { goalRows: "whole" })).toMatchObject(whole);
    expect(read(given(rows, { goal: { agg: "max" } }), { goalRows: "each" })).toMatchObject({
      of: { goal: 80 },
    });
  });

  it("looks one by one at what does not add up", () => {
    const rows = months(1, 3).map((month, at): Row => [month, 0.8 + at / 10]);
    const found = read(given(rows, { value: { agg: "avg" } }), { goal: 0.9 });
    expect(found).toMatchObject({ kind: "level", of: { done: 1, reached: 2, looked: 3 } });
  });

  it("puts in order the rows that arrive in another one, and leaves out the one that gathers", () => {
    const rows: Row[] = [
      ["2031-03-01", 3],
      ["2031-01-01", 1],
      ["2031-02-01", 2],
      [null, 99],
    ];
    const found = read(given(rows, { restRow: 3 }), { goal: 10 });
    expect(found).toMatchObject({ kind: "run", values: [1, 2, 3, ...Array(9).fill(null)] });
  });

  it("without dates says only how much is done", () => {
    const single = given([[null, 90, 120]], {});
    const { axis: _axis, ...slots } = single.slots;
    expect(read({ ...single, slots })).toMatchObject({ kind: "single", of: { missing: 30 } });
    // One date does not say how long each one is.
    expect(read(given([["2031-01-01", 90, 120]]))).toMatchObject({ kind: "single" });
  });

  it("says why it knows nothing", () => {
    const rows: Row[] = [
      ["2031-01-01", 5],
      ["2031-02-01", 7],
    ];
    expect(read(given(rows))).toMatchObject({ kind: "none", why: "noGoal", value: 12 });
    expect(read(given(rows), { goal: 0 })).toMatchObject({ why: "noGoal" });
    expect(read(given([]), { goal: 9 })).toMatchObject({ why: "noValue" });
    expect(read(given(rows, { truncated: true }), { goal: 9 })).toMatchObject({ why: "cut" });
    const other = read(given([["2031-01-01", 5, 8]]), {}, false);
    expect(other).toMatchObject({ why: "otherUnit", goal: { value: 8 } });
  });
});
