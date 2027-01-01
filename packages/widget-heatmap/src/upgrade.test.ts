/** What the conversion writes of a heat map made before (ADR 0396). */
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { fromVersion1 } from "./upgrade";

const schema = widget.versions[2]?.options;
const from = (options: Record<string, unknown>) => {
  const made = fromVersion1(options);
  // Whatever it writes, version 2 takes it as it is.
  expect(schema?.parse(made)).toMatchObject(made);
  return made;
};
const QUIET = { paint: "more", mark: "none", showSummary: false, sums: "none" };

describe("a heat map made before", () => {
  it("says what it said, and nothing it did not say", () => {
    expect(from({})).toEqual({ ...QUIET, figures: "none" });
    expect(from({ showValues: false })).toEqual({ ...QUIET, figures: "none" });
    expect(from({ showValues: true })).toEqual({ ...QUIET, figures: "fit" });
  });

  it("keeps everything else somebody chose", () => {
    const chosen = {
      showScale: false,
      scaleFrom: "zero",
      maxColumns: 12,
      maxRows: 7,
      format: "percent",
      decimals: 1,
      abbreviate: "never",
    };
    expect(from({ ...chosen, showValues: true })).toEqual({ ...QUIET, figures: "fit", ...chosen });
  });
});
