/** From the rows of a result to where each figure is in its range (ADR 0376). */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS } from "./options";
import { farthestOf, listOf, type Reading, readRange, streakOf } from "./read";
import type { ZoneNames } from "./zones";

const NAMES: ZoneNames = {
  of: "range",
  good: "In range",
  low: "Low",
  lower: "Very low",
  high: "High",
  higher: "Very high",
  other: (number) => `Zone ${number}`,
};
const GOAL: ZoneNames = { ...NAMES, of: "goal", good: "On goal", low: "Under", high: "Over" };
const measure = (name: string, more: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name,
  type: "integer",
  role: "measure",
  agg: "sum",
  ...more,
});
const WHEN: WidgetColumn = { name: "when", type: "date", role: "dimension" };
const NAME: WidgetColumn = { name: "thing", type: "text", role: "dimension" };
const result = (
  columns: readonly WidgetColumn[],
  rows: WidgetResult["rows"],
  slots: WidgetResult["slots"],
  more: Partial<WidgetResult> = {},
): WidgetResult => ({
  columns,
  rows,
  slots,
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...more,
});
const read = (main: WidgetResult, options: Partial<typeof DEFAULT_OPTIONS> = {}) =>
  readRange(main, { ...DEFAULT_OPTIONS, ...options }, (a, b) => a?.unit === b?.unit, NAMES, GOAL);
const as = <K extends Reading["kind"]>(reading: Reading, kind: K) => {
  if (reading.kind !== kind) throw new Error(`it is ${reading.kind}`);
  return reading as Extract<Reading, { kind: K }>;
};
const UNDER_30 = [
  { name: "", from: null, is: "good" },
  { name: "", from: 30, is: "watch" },
] as const;
const dated = { axis: ["when"], value: ["read"] };
const days = (rows: WidgetResult["rows"], more: Partial<WidgetColumn> = {}) =>
  result([{ ...WHEN, ...more }, measure("read")], rows, dated);

describe("dates", () => {
  it("go in order and leave the place of the one that did not come, without counting it", () => {
    const main = days([
      ["2031-10-04", 40],
      ["2031-10-01", 20],
      ["2031-10-02", 35],
      ["2031-10-05", 41],
    ]);
    const reading = as(read(main, { zones: UNDER_30 }), "dates");
    expect(reading.keys).toEqual([1, 2, 3, 4, 5].map((day) => `2031-10-0${day}`));
    expect(reading.places.map(({ value }) => value)).toEqual([20, 35, null, 40, 41]);
    expect(reading.places.map(({ judged }) => judged?.off ?? null)).toEqual([
      false,
      true,
      null,
      true,
      true,
    ]);
    expect([reading.lasts, reading.now, streakOf(reading.places)]).toEqual(["day", 4, 3]);
    expect(farthestOf(reading.places)).toBe(4);
  });

  it("the days of the week on which nothing is measured are not missing", () => {
    const work = Array.from({ length: 21 }, (_, at) => new Date(Date.UTC(2031, 9, 6 + at)))
      .filter((day) => day.getUTCDay() % 6 !== 0)
      .map((day, at) => [day.toISOString().slice(0, 10), at]);
    const reading = as(read(days(work), { zones: UNDER_30 }), "dates");
    expect(reading.places).toHaveLength(15);
    expect(reading.places.every(({ value }) => value !== null)).toBe(true);
  });

  it("a few loose dates go one beside another, and are called measurements", () => {
    const main = days([
      ["2031-01-03", 20],
      ["2031-02-19", 35],
      ["2031-06-07", 28],
    ]);
    const reading = as(read(main, { zones: UNDER_30 }), "dates");
    expect([reading.step, reading.lasts, reading.places.length]).toEqual([null, "other", 3]);
  });

  it("only hours one after another are called hours", () => {
    const hour = (at: number) => `2031-10-01T0${at}:00:00Z`;
    const at = (hours: readonly number[]) =>
      as(
        read(
          days(
            hours.map((one) => [hour(one), 20]),
            { type: "datetime" },
          ),
        ),
        "dates",
      ).lasts;
    expect(at([1, 2, 3, 4])).toBe("hour");
    expect(at([1, 2, 4, 5])).toBe("other");
  });

  it("each one is judged with its own limits, and those of a missing one are of the one before", () => {
    const main = result(
      [WHEN, measure("read"), measure("high"), measure("low")],
      [
        ["2031-10-01", 26, 25, 10],
        ["2031-10-03", 26, 30, 10],
      ],
      { ...dated, ranges: ["high", "low"] },
    );
    const { places, even } = as(read(main), "dates");
    expect(even).toBe(false);
    expect(places.map(({ zones }) => zones.map(({ from }) => from))).toEqual([
      [Number.NEGATIVE_INFINITY, 10, 25],
      [Number.NEGATIVE_INFINITY, 10, 25],
      [Number.NEGATIVE_INFINITY, 10, 30],
    ]);
    expect(places.map(({ judged }) => judged?.zone.name ?? null)).toEqual([
      "High",
      null,
      "In range",
    ]);
  });
});

describe("the limits", () => {
  const one = (value: number, more: readonly number[], slots: WidgetResult["slots"]) =>
    result(
      [measure("read"), measure("due"), measure("top")],
      [[value, ...more, ...Array(2 - more.length).fill(null)]],
      { value: ["read"], ...slots },
    );

  it("a goal on its own is one, on the side that is good; beside others it is only a mark", () => {
    const goal = { goal: ["due"] };
    const over = as(read(one(90, [100], goal)), "one").place;
    expect([over.judged?.zone.name, over.judged?.off, over.judged?.out, over.goal]).toEqual([
      "Under",
      true,
      -10,
      null,
    ]);
    const under = as(read(one(90, [100], goal), { goodWhen: "down" }), "one").place;
    expect([under.judged?.zone.name, under.judged?.off]).toEqual(["On goal", false]);
    const beside = as(read(one(90, [100], goal), { zones: UNDER_30 }), "one").place;
    expect([beside.judged?.zone.name, beside.goal]).toEqual(["High", 100]);
  });

  it("those that come rule over those by hand, which still say what each zone is called", () => {
    const zones = [
      { name: "Fine", from: null, is: "good" },
      { name: "Late", from: 1000, is: "bad" },
    ] as const;
    const { judged } = as(read(one(120, [100], { ranges: ["due"] }), { zones }), "one").place;
    expect([judged?.zone.name, judged?.zone.is, judged?.out]).toEqual(["Late", "bad", 20]);
  });

  it("in another unit nothing is compared, and without a figure there is nothing to say", () => {
    const other = result(
      [measure("read", { unit: "min" }), measure("due", { unit: "h" })],
      [[1, 2]],
      {
        value: ["read"],
        goal: ["due"],
      },
    );
    expect(read(other)).toEqual({ kind: "none", why: "otherUnit" });
    expect(read(days([]))).toEqual({ kind: "none", why: "noValue" });
    expect(read(days([["2031-10-01", null]]))).toEqual({ kind: "none", why: "noValue" });
  });
});

describe("names", () => {
  const listed = { label: ["thing"], value: ["read"], ranges: ["low", "high"] };
  const several = result(
    [NAME, measure("read"), measure("low"), measure("high")],
    [
      ["Potassium", 4, 3, 5],
      ["Glucose", 112, 70, 100],
      ["Iron", null, 60, 170],
      ["Thyrotropin", 6, 0, 4],
      ["Cholesterol", 190, null, 200],
    ],
    listed,
  );
  const nameOf = ({ name }: { name: unknown }) => String(name);

  it("first those furthest out of their range, by what it takes, and last those without a figure", () => {
    const { rows, label, even } = as(read(several), "names");
    expect(even).toBe(false);
    const order = (options: Partial<Parameters<typeof listOf>[1]>) =>
      listOf({ rows, label }, { order: "out", shown: "all", ...options }, nameOf, "en").map(nameOf);
    expect(order({})).toEqual(["Thyrotropin", "Glucose", "Potassium", "Cholesterol", "Iron"]);
    expect(order({ order: "name" })[0]).toBe("Cholesterol");
    expect(order({ order: "given" })[0]).toBe("Potassium");
    // By name is as its model says, if it says it.
    const said = { name: "thing", type: "text", role: null, ordered: ["Iron", "Glucose"] } as const;
    expect(
      listOf({ rows, label: said }, { order: "name", shown: "all" }, nameOf, "en").map(nameOf),
    ).toEqual(["Iron", "Glucose", "Potassium", "Thyrotropin", "Cholesterol"]);
    expect(order({ shown: "out" })).toEqual(["Thyrotropin", "Glucose"]);
  });

  it("a limit that a row does not bring leaves that side open", () => {
    const { rows } = as(read(several), "names");
    expect(rows.at(-1)?.judged?.zone.name).toBe("In range");
  });

  it("with dates, each one is where it was on its last one with a figure", () => {
    const main = result(
      [NAME, WHEN, measure("read")],
      [
        ["A", "2031-10-02", 40],
        ["B", "2031-10-02", null],
        ["A", "2031-10-01", 20],
        ["B", "2031-10-01", 25],
      ],
      { label: ["thing"], axis: ["when"], value: ["read"] },
    );
    const { rows, when } = as(read(main, { zones: UNDER_30 }), "names");
    expect(rows.map(({ name, value }) => [name, value])).toEqual([
      ["A", 40],
      ["B", 25],
    ]);
    // They are not of the same date: none is said of all.
    expect(when).toBeNull();
  });

  it("two rows with the same name are two things, and the row of the rest is none", () => {
    const main = result(
      [NAME, measure("read")],
      [
        ["A", 1],
        ["A", 50],
        ["Rest", 900],
      ],
      {
        label: ["thing"],
        value: ["read"],
      },
      { restRow: 2 },
    );
    const { rows } = as(read(main, { zones: UNDER_30 }), "names");
    expect(new Set(rows.map(({ key }) => key)).size).toBe(2);
  });
});
