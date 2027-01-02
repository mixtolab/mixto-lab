import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[2]?.options;

describe("the options of the donut", () => {
  it("are read in the browser as the schema reads them, with the same values of their own", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { shape: "half", thickness: "thin", size: "large", says: "half", strength: "full" },
      { showShares: true, nowName: "This year", comparedName: "Last year", showPeriods: false },
      { goodWhen: "down", judgeOpenPeriod: true, changeDecimals: 2 },
      { showTotal: false, totalLabel: "Net", totalChange: "both" },
      { facts: [], columns: [], showList: false },
      { facts: [{ says: "down", name: "Worst", detail: false }, {}] },
      { columns: [{ says: "before", name: "Then" }, {}] },
      { rows: "roomy", order: "name", maxParts: 3, restName: "Rest", goneName: "Closed" },
      { mark: "none", showWithin: false, withinName: "By genre", withinOrder: "value" },
      { withinRows: 4, paint: "many", accent: "chart3" },
      { names: [{ value: "Central", accent: "chart2" }] },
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
      shape: "star",
      thickness: 3,
      size: "huge",
      says: "all",
      strength: true,
      showShares: "yes",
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
      showList: 0,
      columns: { says: "value" },
      rows: "tiny",
      order: "random",
      maxParts: 1,
      restName: long,
      goneName: [],
      mark: "star",
      showWithin: "yes",
      withinName: long,
      withinOrder: "name",
      withinRows: 0,
      paint: "red",
      accent: "#ff0000",
      names: "Central",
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
