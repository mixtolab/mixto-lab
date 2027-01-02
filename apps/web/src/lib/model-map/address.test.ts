import { describe, expect, it } from "vitest";
import { type ModelPlace, modelPath, modelPlaceOf } from "./address";

const read = (path: string) =>
  modelPlaceOf(Object.fromEntries(new URL(path, "http://app.test").searchParams));

describe("the address of a part of a model", () => {
  it("opens what it was made for, whatever its name brings", () => {
    const places: (ModelPlace | null)[] = [
      null,
      { kind: "new-measure" },
      { kind: "measure", name: "rain & snow?" },
      { kind: "table", table: "loans", column: null },
      { kind: "table", table: "loans", column: "days=out" },
      { kind: "calendar" },
      { kind: "history" },
    ];
    for (const place of places) expect(read(modelPath("m1", place))).toEqual(place);
    expect(modelPath("m1")).toBe("/models/m1");
  });

  it("brings a measure that was already thought out in a table", () => {
    const measure = { name: "Rain & a half", formula: "SUM([rain] + [snow]) / 2", percent: true };
    for (const one of [measure, { ...measure, percent: false }]) {
      const place = { kind: "new-measure" as const, measure: one };
      expect(read(modelPath("m1", place))).toEqual(place);
    }
    // Without its formula there is nothing to start with.
    expect(modelPlaceOf({ open: "new-measure", name: "x" })).toEqual({ kind: "new-measure" });
    expect(modelPlaceOf({ open: "history", formula: "1" })).toEqual({ kind: "history" });
  });

  it("still leads somewhere from the tabs there were, and to the map with anything else", () => {
    expect(modelPlaceOf({ tab: "measures" })).toEqual({ kind: "new-measure" });
    expect(modelPlaceOf({ tab: "versions" })).toEqual({ kind: "history" });
    for (const tab of ["cuts", "constructor", "", ["measures"], undefined]) {
      expect(modelPlaceOf({ tab })).toBeNull();
    }
  });
});
