/** What the conversion writes of a scatter made before (ADR 0413). */
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { fromVersion1 } from "./upgrade";

const before = widget.versions[1]?.options;
const schema = widget.versions[2]?.options;
const from = (options: Record<string, unknown>) => {
  expect(before?.safeParse(options).success).toBe(true);
  const made = fromVersion1(options);
  // Whatever it writes, version 2 takes it as it is.
  expect(schema?.parse(made)).toMatchObject(made);
  return made;
};
const QUIET = {
  normal: "corners",
  star: "none",
  labels: "none",
  facts: [],
  list: "none",
  showSearch: false,
  tint: "always",
  groups: "row",
  groupOrder: "given",
  far: "stretch",
  showUsual: false,
  showPlace: false,
  maxPoints: 500,
  maxGroups: 6,
};

describe("a scatter made before", () => {
  it("says what it said, and nothing it did not say", () => {
    expect(from({})).toEqual(QUIET);
    expect(from({ showLegend: true })).toEqual(QUIET);
    expect(from({ showLegend: false })).toEqual({ ...QUIET, groups: "none" });
  });

  it("without its lines it had no parts, and with one of them it keeps it", () => {
    expect(from({ xLine: "none", yLine: "none" })).toMatchObject({ normal: "none" });
    expect(from({ xLine: "none" })).toMatchObject({ normal: "corners", xLine: "none" });
  });

  it("keeps everything else somebody chose", () => {
    const chosen = {
      xLine: "value",
      yLine: "median",
      xValue: 1200,
      yValue: null,
      topRight: "Stars",
      topLeft: "Promises",
      bottomLeft: "Doubts",
      bottomRight: null,
      showCounts: false,
      xDecimals: 0,
      yDecimals: 1,
      maxPoints: 2000,
      maxGroups: 12,
    };
    expect(from({ ...chosen, showLegend: false })).toEqual({
      ...QUIET,
      groups: "none",
      ...chosen,
    });
  });
});
