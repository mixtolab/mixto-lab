import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { type BridgeOptions, DEFAULT_OPTIONS, readOptions } from "./options";

const schema = widget.versions[1]?.options;
const parsed = (given: unknown) => schema?.parse(given) as Readonly<Record<string, unknown>>;
/** The ones this widget has: what all the widgets of parts read brings more. */
const own = Object.keys(parsed({}));
const readAs = (given: unknown) => {
  const found = readOptions(given);
  return Object.fromEntries(own.map((key) => [key, found[key as keyof BridgeOptions]]));
};

describe("the options of the bridge", () => {
  it("are read in the browser as the schema reads them, with the same values of their own", () => {
    for (const given of [
      {},
      { order: "down", gather: false, maxSteps: 12, showInside: false },
      { subtotals: [{ after: "Grants", name: "Income" }, { name: "Nothing" }] },
      { direction: "standing", showBand: false, showLinks: false, rows: "roomy" },
      { upColor: "chart2", downColor: "chart5", full: "all" },
      { fromZero: "always", showScale: false },
      { showChange: false, showPercent: false, showSums: false },
      { upName: "Won", downName: "Lost" },
      { columns: [{ says: "before", name: "Last year" }, {}] },
      { columns: [] },
      { nowName: "This year", comparedName: "Last year", showPeriods: false },
      { goodWhen: "down", judgeOpenPeriod: true, changeDecimals: 2 },
      { restName: "Rest", goneName: "Closed" },
      { showCard: false, cardFigures: false, cardShare: false },
      { format: "currency", decimals: 1, abbreviate: "never" },
    ]) {
      expect(readAs(given)).toEqual(parsed(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("go back to their own value when they are not of the list, and the schema refuses them", () => {
    const long = "x".repeat(300);
    const bad: Readonly<Record<string, unknown>> = {
      order: "largest",
      gather: "yes",
      maxSteps: 1,
      showInside: 0,
      subtotals: "Income",
      direction: "up",
      showBand: null,
      showLinks: 1,
      rows: "tall",
      upColor: "#00ff00",
      downColor: "red",
      full: true,
      fromZero: 0,
      showScale: "no",
      showChange: {},
      showPercent: [],
      showSums: 2,
      upName: long,
      downName: 4,
      columns: { says: "value" },
      cardFigures: "all",
      nowName: long,
      comparedName: 4,
      showPeriods: 1,
      goodWhen: "always",
      judgeOpenPeriod: null,
      changeDecimals: 2.5,
      restName: long,
      goneName: [],
      showCard: {},
      cardShare: 1,
      format: "bytes",
      decimals: 2.5,
      abbreviate: "no",
    };
    expect(Object.keys(bad).sort()).toEqual([...own].sort());
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });
});
