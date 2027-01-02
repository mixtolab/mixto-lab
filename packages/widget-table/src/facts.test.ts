import { describe, expect, it } from "vitest";
import type { TableColumn } from "./cell";
import { comesSorted, factsOf, medianOf, outlineOf, rankOf, widestChanges } from "./facts";

const of = (figures: readonly (number | null)[]) =>
  factsOf(
    figures.map((figure) => [figure]),
    (row) => row[0] as number | null,
  );

describe("what is known of the figures of a column", () => {
  it("finds the one in the middle, leaving out what is missing", () => {
    expect(medianOf(of([9, null, 1, 5]))).toBe(5);
    expect(medianOf(of([4, 1, 3, 2]))).toBe(2.5);
    expect(medianOf(of([null, null]))).toBeNull();
    expect(medianOf(of([]))).toBeNull();
    expect(of([9, null, Number.NaN]).missing).toBe(2);
  });

  it("gives the same place to equal figures, and the next one goes after them", () => {
    const facts = of([10, 30, 20, 30, -5]);
    expect([30, 20, 10, -5].map((figure) => rankOf(facts, figure))).toEqual([1, 3, 4, 5]);
  });

  it("draws from zero, and what is under zero goes to its other side", () => {
    const { base, at } = outlineOf(of([-10, 30]));
    expect(base).toBe(25);
    expect([at(-10), at(0), at(30)]).toEqual([0, 25, 100]);
    expect(outlineOf(of([5, 20])).base).toBe(0);
  });

  it("draws from the goal when there is one", () => {
    const { base, at } = outlineOf(of([0.9, 1.1]), 1);
    expect([at(0.9), base, at(1.1)]).toEqual([0, 50, 100]);
  });

  it("always has its limit in sight", () => {
    expect(outlineOf(of([5, 20]), 0, 40).at(40)).toBeLessThan(100);
    expect(outlineOf(of([5, 20]), 0, -10).at(-10)).toBe(0);
    expect(outlineOf(of([5, 80]), 0, 40).at(80)).toBe(100);
  });

  it("does not break without figures, or with all of them zero", () => {
    expect(outlineOf(of([])).at(0)).toBe(0);
    expect(outlineOf(of([0, 0])).at(0)).toBe(0);
  });
});

it("knows by which column the rows come sorted, either way and with what is missing at the end", () => {
  const sorted = (...figures: readonly (number | null)[]) =>
    comesSorted(
      figures.map((figure) => [figure]),
      (row) => row[0] as number | null,
    );
  expect(sorted(9, 7, 7, 2, null)).toBe(true);
  expect(sorted(-3, 0, 4)).toBe(true);
  expect(sorted(9, 7, 8)).toBe(false);
  // All the same, one alone or none say no order.
  for (const figures of [[5, 5, 5], [5], [null, null], []]) expect(sorted(...figures)).toBe(false);
});

it("finds the widest changes wherever they come, and one that is missing", () => {
  const widest = (...changes: readonly (number | null)[]) =>
    widestChanges(
      { at: 0, moved: { figure: (value: unknown) => value } } as unknown as TableColumn,
      changes.map((change) => [change]),
    );
  // The first row is also the one that goes down the most.
  expect(widest(-90, 5, null, 12, -3, null)).toEqual([3, 0, 2]);
  expect(widest(-5, -90)).toEqual([0, 1]);
  expect(widest(7)).toEqual([0]);
  expect(widest(null)).toEqual([0]);
  expect(widest()).toEqual([]);
});
