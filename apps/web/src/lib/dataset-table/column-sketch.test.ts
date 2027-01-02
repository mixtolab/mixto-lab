import type { DatasetColumnType } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { SKETCH_BARS } from "./column-pieces";
import {
  NO_BAR,
  rangeEnds,
  SKETCH_VALUES,
  sketchColumn as sketchCells,
  sketchOf as sketchOfCells,
} from "./column-sketch";

const rows = (...values: unknown[]) => values;
const sketchColumn = (values: readonly unknown[], type: DatasetColumnType) =>
  sketchCells(values.length, (at) => values[at], type);
const sketchOf = (values: readonly unknown[], type: DatasetColumnType) =>
  sketchOfCells(values.length, (at) => values[at], type);
const sum = (bars: readonly number[]) => bars.reduce((all, one) => all + one, 0);

describe("the drawing over a column", () => {
  it("spreads numbers from the lowest to the highest, also those that arrive as text", () => {
    const sketch = sketchOf(rows("10.5", "-3", 7, "20", null), "decimal");
    if (sketch.kind !== "range") throw new Error(sketch.kind);
    expect([sketch.min, sketch.max, sketch.empty]).toEqual(["-3", "20", 1]);
    expect(sum(sketch.bars)).toBe(4);
    expect(sketch.bars[0]).toBe(1);
    expect(sketch.bars.at(-1)).toBe(1);
    // Each one starts in a round number, and the last one ends in another.
    expect(sketch.edges).toEqual(Array.from({ length: 24 }, (_, at) => at - 3));
    expect(sketch.end).toBe(21);
  });

  it("gives each whole number or each day its own bar when they fit", () => {
    expect(sketchOf(rows(1, 2, 2, 4), "integer")).toMatchObject({ bars: [1, 2, 0, 1] });
    expect(sketchOf(rows("2026-02-27", "2026-02-28", "2026-03-01"), "date")).toMatchObject({
      bars: [1, 1, 1],
      min: "2026-02-27",
      max: "2026-03-01",
    });
  });

  it("does not leave gaps that are not in the data when whole numbers do not fit one by one", () => {
    const all = sketchOf(rows(...Array.from({ length: 400 }, (_, i) => i)), "integer");
    if (all.kind !== "range") throw new Error(all.kind);
    expect(all.bars.length).toBeLessThanOrEqual(SKETCH_BARS);
    expect(all.edges.slice(0, 3)).toEqual([0, 20, 40]);
    expect(Math.min(...all.bars)).toBeGreaterThan(0);
  });

  it("says a single bar when every row says the same", () => {
    expect(sketchOf(rows(5, 5, 5), "integer")).toMatchObject({ bars: [3], min: 5, max: 5 });
    expect(sketchOf(rows("5.5", "5.5"), "decimal")).toMatchObject({ bars: [2] });
  });

  it("reads hours and moments", () => {
    expect(sketchOf(rows("08:30:00", "17:00:00"), "time")).toMatchObject({
      min: "08:30:00",
      max: "17:00:00",
    });
    expect(
      sketchOf(rows("2026-01-01T10:00:00Z", "2026-01-02T10:00:00Z"), "datetime"),
    ).toMatchObject({ kind: "range", min: "2026-01-01T10:00:00Z" });
  });

  it("counts names, the most repeated first, and how many there are", () => {
    const names = Array.from({ length: SKETCH_VALUES + 3 }, (_, at) => `n${at}`);
    const sketch = sketchOf(rows("b", ...names, "b", null), "text");
    const distinct = names.length + 1;
    expect(sketch).toMatchObject({ kind: "values", distinct, filled: distinct + 1, empty: 1 });
    if (sketch.kind !== "values") throw new Error(sketch.kind);
    expect(sketch.top).toHaveLength(SKETCH_VALUES);
    expect(sketch.top[0]).toEqual({ value: "b", count: 2 });
    expect(sketchOf(rows(true, false, true), "boolean")).toMatchObject({ distinct: 2 });
  });

  it("says in which bar each row is, and which ones are in none", () => {
    const { places, sketch } = sketchColumn(rows("2026-01-03", null, "2026-03-31"), "date");
    if (sketch.kind !== "range") throw new Error(sketch.kind);
    expect(sketch.unit).toBe("week");
    expect([...places]).toEqual([0, NO_BAR, sketch.bars.length - 1]);
    const names = sketchColumn(rows("b", "a", null, "b"), "text");
    expect([...names.places]).toEqual([0, 1, NO_BAR, 0]);
  });

  it("draws nothing without values, nor of what has neither order nor names", () => {
    expect(sketchOf([], "integer")).toEqual({ kind: "none", empty: 0 });
    expect(sketchOf(rows(null, null), "text")).toEqual({ kind: "none", empty: 2 });
    expect(sketchOf(rows({ a: 1 }, null), "json")).toEqual({ kind: "none", empty: 1 });
    // A number that does not fit in a number is not an empty one that breaks the rest.
    expect(sketchOf(rows("NaN", "3"), "float")).toMatchObject({ min: "3", empty: 1 });
  });
});

describe("the ends of a range", () => {
  it("say what they are in only once", () => {
    expect(rangeEnds("0,9 °C", "23,3 °C")).toEqual({ from: "0,9", to: "23,3 °C" });
    expect(rangeEnds("45 %", "85 %")).toEqual({ from: "45", to: "85 %" });
  });

  it("stay whole when they are not in the same or it goes before", () => {
    expect(rangeEnds("$ 5", "$ 20")).toEqual({ from: "$ 5", to: "$ 20" });
    expect(rangeEnds("8 a. m.", "5 p. m.")).toEqual({ from: "8 a. m.", to: "5 p. m." });
    expect(rangeEnds("01-01-2025", "31-12-2026")).toEqual({ from: "01-01-2025", to: "31-12-2026" });
  });
});
