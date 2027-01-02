import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[2]?.options;

describe("the options of the treemap", () => {
  it("are read in the browser as the schema reads them, with the same values of their own", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { says: "half", strength: "full", gather: false, maxParts: 40 },
      { figures: [], titles: [{ says: "before" }, {}] },
      { nowName: "This year", comparedName: "Last year", showPeriods: false },
      { goodWhen: "down", judgeOpenPeriod: true, changeDecimals: 2 },
      { showTotal: false, totalLabel: "Net", totalChange: "both" },
      { facts: [{ says: "down", name: "Worst", detail: false }, {}] },
      { restName: "Rest", goneName: "Closed", paint: "many", accent: "chart3" },
      { names: [{ value: "Hill", accent: "chart2" }] },
      { showCard: false, cardBefore: false, cardChange: false, cardShare: false, cardPart: false },
      { format: "percent", decimals: 1, abbreviate: "never" },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("go back to their own value when they are not of the list, and the schema refuses them", () => {
    const long = "x".repeat(200);
    const bad: Readonly<Record<keyof typeof DEFAULT_OPTIONS, unknown>> = {
      says: "all",
      strength: true,
      figures: { says: "value" },
      titles: "value",
      gather: "yes",
      maxParts: 1,
      nowName: long,
      comparedName: 4,
      showPeriods: 1,
      goodWhen: "always",
      judgeOpenPeriod: null,
      changeDecimals: 2.5,
      showTotal: "no",
      totalLabel: long,
      totalChange: "ratio",
      facts: "up",
      restName: long,
      goneName: [],
      paint: "red",
      accent: "#ff0000",
      names: "Hill",
      showCard: {},
      cardBefore: 1,
      cardChange: 1,
      cardShare: 1,
      cardPart: 1,
      format: "bytes",
      decimals: 2.5,
      abbreviate: "no",
    };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });
});
