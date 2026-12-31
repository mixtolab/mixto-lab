import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import { NO_MARKS } from "@mixto/widgets-kit/series";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { MAX_SERIES, readOptions } from "./options";

const schema = widget.versions[4]?.options;

describe("the options of the combo", () => {
  it("are read in the browser as the schema says, with their factory values", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { smooth: false, layout: "over", first: "bars", lineHeight: "large", join: "never" },
      { stacked: true, showLegend: false, barNames: ["Loans"], lineNames: ["", "Rate"] },
      { barColors: ["chart4"], lineColors: ["auto", "chart2"], fill: "full", lineHalo: false },
      { leftFormat: "currency", leftDecimals: 0, rightFormat: "percent", rightAbbreviate: "never" },
      { leftMin: -4, leftMax: 90, leftTitle: "Loans", rightMin: 1, rightMax: 7, rightTitle: "%" },
      {
        headline: "lines",
        sayTogether: false,
        figures: "both",
        differences: "both",
        shade: "sunday",
      },
      { barsGoodWhen: "up", linesGoodWhen: "down", comparedColor: "chart5", marginTop: "huge" },
      { comparedName: "Before", differenceName: "Change", showCompared: false, showCard: false },
      { references: [{ kind: "average", axis: "right" }], annotations: [{ at: "x", series: 1 }] },
    ]) {
      expect(readOptions(given)).toEqual(readOptions(schema?.parse(given)));
    }
    expect(readOptions({})).toMatchObject({
      layout: "apart",
      first: "lines",
      figures: "columns",
      headline: "both",
      join: "dates",
      stacked: false,
      marks: NO_MARKS,
    });
  });

  it("each axis has what is its own, and both share the rest", () => {
    const read = readOptions({
      rightFormat: "percent",
      rightDecimals: 1,
      rightMin: 2,
      leftTitle: "Loans",
      gridLines: false,
    });
    expect(read.rightForm).toEqual({ ...DEFAULT_FORM, format: "percent", decimals: 1 });
    expect(read.leftForm).toEqual(DEFAULT_FORM);
    expect(read.leftAxes).toMatchObject({ minimum: null, valueTitle: "Loans", gridLines: false });
    expect(read.rightAxes).toMatchObject({ minimum: 2, valueTitle: "", gridLines: false });
  });

  it("what is not on the list falls back to the factory value, and the schema rejects it", () => {
    const factory = readOptions({});
    expect(
      readOptions({ stacked: "yes", leftFormat: "bytes", barNames: 3, layout: "tilted" }),
    ).toEqual(factory);
    expect(readOptions(null)).toEqual(factory);
    expect(schema?.safeParse({ leftFormat: "bytes" }).success).toBe(false);
    expect(schema?.safeParse({ layout: "tilted" }).success).toBe(false);
    expect(schema?.safeParse({ format: "number" }).success).toBe(false);
    expect(
      schema?.safeParse({ lineNames: Array.from({ length: MAX_SERIES + 1 }, () => "") }).success,
    ).toBe(false);
  });
});
