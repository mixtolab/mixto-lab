import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { summaryOf } from "./goals";

const WEEKS = ["2026-11-29", "2026-12-06", "2026-12-13", "2026-12-20"];

/** Made-up stores, each with how much of a goal of 100 it made each week. */
const result = (stores: Record<string, readonly (number | null)[]>): WidgetResult => {
  const rows = Object.entries(stores).flatMap(([store, made]) =>
    made.map((value, i) => [store, WEEKS[i], value === null ? null : String(value), "100"]),
  );
  return {
    columns: [
      { name: "store", type: "text", role: "dimension" },
      { name: "week", type: "date", role: "dimension" },
      { name: "sales", type: "decimal", role: "measure" },
      { name: "goal", type: "decimal", role: "measure" },
    ],
    rows,
    slots: { member: ["store"], axis: ["week"], value: ["sales"], goal: ["goal"] },
    restRow: null,
    rowsBeforeLimit: rows.length,
    truncated: false,
  };
};

/** Every column of these results is in the same thing. */
const same = () => true;

describe("all of them in one sentence", () => {
  it("names the one furthest under its goal, and adds up the others", () => {
    const summary = summaryOf(result({ a: [80, 80], b: [110, 120], c: [95, 100] }), same);
    expect(summary).toEqual({
      worst: { member: "a", gap: -40 },
      rest: { gap: 25, count: 2 },
      count: 3,
    });
  });

  it("names none when all reach it, and says nothing without figures", () => {
    expect(summaryOf(result({ a: [110], b: [100] }), same)).toEqual({
      worst: null,
      rest: { gap: 10, count: 2 },
      count: 2,
    });
    expect(summaryOf(result({ a: [null] }), same)).toBeNull();
  });
});
