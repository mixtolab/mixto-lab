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

  it("still leads somewhere from the tabs there were, and to the map with anything else", () => {
    expect(modelPlaceOf({ tab: "measures" })).toEqual({ kind: "new-measure" });
    expect(modelPlaceOf({ tab: "versions" })).toEqual({ kind: "history" });
    for (const tab of ["cuts", "constructor", "", ["measures"], undefined]) {
      expect(modelPlaceOf({ tab })).toBeNull();
    }
  });
});
