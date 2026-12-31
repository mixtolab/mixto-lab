/** What a ranking says of its data (ADR 0366), and what it does not say because it cannot be known. */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { byChange, rankingOf } from "./ranked";

const column: WidgetColumn = { name: "made", type: "integer", role: "measure", agg: "sum" };

function ranked(
  values: readonly (number | null)[],
  bases: readonly (number | null)[] | null = null,
  more: Partial<WidgetResult> = {},
  own: Partial<WidgetColumn> = {},
) {
  const main: WidgetResult = {
    columns: [{ name: "place", type: "text", role: "dimension" }, column],
    rows: values.map((value, at) => [`n${at}`, value]),
    slots: { label: ["place"], value: ["made"] },
    restRow: null,
    rowsBeforeLimit: values.length,
    truncated: false,
    ...more,
  };
  return rankingOf(
    main,
    { column: { ...column, ...own }, values },
    bases === null ? null : { column, values: bases },
  );
}
const moves = (of: ReturnType<typeof ranked>) => of.entries.map(({ moved }) => moved);

describe("the places of a ranking", () => {
  it("says how many each one went up or down since what it is compared with", () => {
    // Before: 30, 20, 50, so the third was the first.
    expect(moves(ranked([60, 40, 10], [30, 20, 50]))).toEqual([1, 1, -2]);
    // From the lowest, the first place is that of the lowest one.
    expect(moves(ranked([10, 40, 60], [50, 20, 30]))).toEqual([2, -1, -1]);
    // Those that were even did not pass each other.
    expect(moves(ranked([60, 40, 10], [20, 20, 20]))).toEqual([0, 0, 0]);
  });

  it("does not say it when somebody who is not here could have been over them", () => {
    const nobody = [null, null, null];
    expect(moves(ranked([60, 40, 10], [30, null, 50]))).toEqual(nobody);
    expect(moves(ranked([60, 40, 10], [30, 20, 50], { rowsBeforeLimit: 9 }))).toEqual(nobody);
    expect(moves(ranked([60, 40, 10], [30, 20, 50], { truncated: true }))).toEqual(nobody);
    expect(moves(ranked([60, 40, 10], [30, 20, 50], { restRow: 2 }))).toEqual([null, null]);
    // In an order that is not that of the value, the first line is not the first place.
    expect(moves(ranked([40, 60, 10], [30, 20, 50]))).toEqual(nobody);
    expect(moves(ranked([60, 40, 10]))).toEqual(nobody);
  });
});

describe("half of the total", () => {
  it("is made by the first ones, and those left out count in the total", () => {
    expect(ranked([50, 30, 20, 10]).half).toBe(2);
    expect(ranked([50, 30, 20, 300], null, { restRow: 3, rowsBeforeLimit: 12 }).half).toBe(0);
    expect(ranked([500, 30, 20, 40], null, { restRow: 3, rowsBeforeLimit: 12 })).toMatchObject({
      half: 1,
      count: 12,
      total: 590,
    });
  });

  it("is not said when it is not one: an average, something under zero, or all of them", () => {
    expect(ranked([50, 30, 20], null, {}, { agg: "avg" })).toMatchObject({ half: 0, total: null });
    expect(ranked([50, 30, -20])).toMatchObject({ half: 0, total: 60, parts: false, below: 1 });
    expect(ranked([50, 30, 20], null, { truncated: true })).toMatchObject({ half: 0, total: null });
    expect(ranked([12]).half).toBe(0);
    expect(ranked([0, 0]).half).toBe(0);
    expect(ranked([])).toMatchObject({ half: 0, count: 0, highest: null, mover: null });
    // From the lowest, those that make half are the last ones.
    expect(ranked([20, 30, 50]).half).toBe(0);
  });
});

describe("what changed the most", () => {
  it("is the largest change, for more or for less, of those that have one", () => {
    expect(ranked([60, 40, 10], [50, 70, null]).mover).toMatchObject({ place: 2, amount: -30 });
    // One alone is not the one that changed the most; and with some missing it is not known.
    expect(ranked([60, 40], [50, 40]).mover).toBeNull();
    expect(ranked([60, 40], [50, 20], { rowsBeforeLimit: 9 }).mover).toBeNull();
  });

  it("is an order too: what grew the most first, and at the end what has no change", () => {
    const { entries } = ranked([60, 40, 10, 5], [90, null, 5, 5]);
    expect(byChange(entries, ({ amount }) => amount).map(({ place }) => place)).toEqual([
      3, 4, 1, 2,
    ]);
  });
});
