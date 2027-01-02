import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[2]?.options;

describe("the options of the 100 % bars", () => {
  it("are read in the browser as the schema reads them, with the same values of their own", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { orientation: "vertical", thickness: "thin", says: "half", against: "change" },
      { strength: "full", others: "full", writes: "name", lists: "missing", shares: "all" },
      { subject: "Shoes", barsOrder: "down", maxBars: 7 },
      { figures: [], showWhole: false, showLine: false, showNames: false },
      { figures: [{ says: "value", name: "Sold" }, {}] },
      { nowName: "This year", comparedName: "Last year", showPeriods: false },
      { goodWhen: "down", judgeOpenPeriod: true, changeDecimals: 2 },
      { showTotal: false, totalLabel: "Net", totalChange: "both" },
      { facts: [], columns: [], showList: false },
      { facts: [{ says: "down", name: "Worst", detail: false }, {}] },
      { columns: [{ says: "before", name: "Then" }, {}] },
      { rows: "roomy", order: "name", maxParts: 3, restName: "Rest", goneName: "Closed" },
      { mark: "none", paint: "many", accent: "chart3" },
      { names: [{ value: "Shoes", accent: "chart2" }] },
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
      orientation: "diagonal",
      thickness: 3,
      says: "all",
      against: "goal",
      strength: true,
      others: "gray",
      writes: "some",
      lists: 1,
      shares: "last",
      subject: long,
      barsOrder: "random",
      maxBars: 1,
      figures: { says: "value" },
      showWhole: "yes",
      showLine: 1,
      showNames: null,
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
      paint: "red",
      accent: "#ff0000",
      names: "Shoes",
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
