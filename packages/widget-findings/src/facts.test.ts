import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { factsOf, lastStep, summaryOf } from "./facts";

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

const kinds = (stores: Record<string, readonly (number | null)[]>, limit = 10) =>
  factsOf(result(stores), limit, same).map((fact) => [fact.member, fact.kind, fact.times]);

describe("what is worth saying of each one (ADR 0311)", () => {
  it("says the first that holds, from the rarest to the most common", () => {
    expect(kinds({ a: [120, 101, 100, 130] })).toEqual([["a", "always", 4]]);
    expect(kinds({ a: [80, 90, 85, 82] })).toEqual([["a", "never", 4]]);
    expect(kinds({ a: [80, 90, 85, 72] })).toEqual([["a", "lowest", 4]]);
    expect(kinds({ a: [110, 90, 102, 105] })).toEqual([["a", "reaching", 2]]);
    expect(kinds({ a: [110, 90, 102, 120] })).toEqual([["a", "highest", 4]]);
    expect(kinds({ a: [110, 80, 90, 95] })).toEqual([["a", "missing", 3]]);
    expect(kinds({ a: [90, 110, 120, 95] })).toEqual([["a", "missed", 2]]);
  });

  it("reaching the goal for once is told as that, though it is also the best one", () => {
    expect(kinds({ a: [90, 91, 92, 103] })).toEqual([["a", "reached", 1]]);
  });

  it("does not speak of a record with two moments", () => {
    expect(kinds({ a: [90, 80] })).toEqual([["a", "missing", 2]]);
    expect(kinds({ a: [90, 110] })).toEqual([["a", "reached", 1]]);
  });

  it("joins those that did it every time, told by the one that did best the last time", () => {
    const facts = factsOf(result({ a: [110, 110, 110, 105], b: [120, 120, 120, 121] }), 10, same);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ member: "b", kind: "always", also: ["a"], share: 1.21 });
  });

  it("puts what went wrong first, and keeps to the limit", () => {
    const stores = { a: [120, 120, 120, 120], b: [90, 110, 90, 70], c: [90, 90, 90, 101] };
    expect(kinds(stores).map(([member]) => member)).toEqual(["b", "c", "a"]);
    expect(kinds(stores, 1)).toHaveLength(1);
  });

  it("a week without a figure does not count, and a store without any is not named", () => {
    expect(kinds({ a: [null, 120, 110, 105], b: [null, null, null, null] })).toEqual([
      ["a", "always", 3],
    ]);
    expect(factsOf(result({}), 10, same)).toEqual([]);
  });
});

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

describe("the dates", () => {
  it("come once each, without what is not a date", () => {
    expect(lastStep(result({ a: [1, 1], b: [1, 1] }))).toEqual(WEEKS.slice(0, 2));
    const plain = result({ a: [1] });
    expect(lastStep({ ...plain, slots: { member: ["store"] } })).toEqual([]);
    expect(lastStep({ ...plain, rows: [["a", "soon", "1", "1"]] })).toEqual([]);
  });
});
