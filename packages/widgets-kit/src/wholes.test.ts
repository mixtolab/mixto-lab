import type { WidgetColumn, WidgetData, WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { wholeFigure, wholeOf, wholesBy, wholesTogether } from "./wholes";

const result = (
  rows: unknown[][],
  measure: Partial<WidgetColumn> = {},
  slots: WidgetResult["slots"] = { category: ["part"], value: ["figure"] },
): WidgetResult => {
  const cuts = Object.values(slots)
    .flat()
    .filter((name) => name !== "figure");
  return {
    columns: [
      ...cuts.map((name) => ({ name, type: "text", role: "dimension" }) as const),
      { name: "figure", type: "decimal", role: "measure", ...measure },
    ],
    rows,
    slots,
    restRow: null,
    rowsBeforeLimit: rows.length,
    truncated: false,
  };
};
const data = (main: WidgetResult, whole?: WidgetResult | null): WidgetData => ({
  main,
  extra: {},
  ...(whole === undefined ? {} : { wholes: { whole } }),
});
/** What the source says of everything. */
const all = (figure: unknown, measure: Partial<WidgetColumn> = {}) =>
  result([[figure]], measure, { value: ["figure"] });
const read = (given: WidgetData) => wholeOf(given, "whole", "value");

describe("whether the rows add up to what the source says of all of them (ADR 0403)", () => {
  it("adds up a sum and a count without asking", () => {
    for (const agg of ["sum", "count", "count_rows"] as const) {
      expect(
        read(
          data(
            result(
              [
                ["A", 2],
                ["B", 3],
              ],
              { agg },
            ),
          ),
        ),
      ).toEqual({
        adds: true,
        figure: undefined,
        kind: "total",
      });
    }
  });

  it("never adds up an average, a lowest or a highest, even with a single row", () => {
    for (const [agg, kind] of [
      ["avg", "average"],
      ["min", "min"],
      ["max", "max"],
    ] as const) {
      const rows = result([["A", 5]], { agg });
      expect(read(data(rows, all(5, { agg })))).toEqual({ adds: false, figure: 5, kind });
    }
  });

  it("knows how a measure of the model is put together by what the source says of it", () => {
    // In the rows it only brings its name: with one row, the highest looks like a sum.
    expect(read(data(result([["A", 5]]), all(5, { agg: "max" })))).toMatchObject({
      adds: false,
      kind: "max",
    });
  });

  it("adds up a distinct count only when nobody is in two rows", () => {
    const rows = result(
      [
        ["A", 40],
        ["B", 60],
      ],
      { agg: "count_distinct" },
    );
    expect(read(data(rows, all(100))).adds).toBe(true);
    expect(read(data(rows, all(73)))).toEqual({ adds: false, figure: 73, kind: "other" });
  });

  it("adds up what comes out of a division only if the source says the same", () => {
    const thousands = result(
      [
        ["A", 1.2],
        ["B", 0.8],
      ],
      { divided: true },
    );
    expect(read(data(thousands, all(2))).adds).toBe(true);
    const ratios = result(
      [
        ["A", 0.14],
        ["B", 0.1],
      ],
      { divided: true },
    );
    expect(read(data(ratios, all(0.12)))).toMatchObject({ adds: false, figure: 0.12 });
    // One row alone always matches: it is not said that a ratio is a total.
    expect(read(data(result([["A", 0.14]], { divided: true }), all(0.14))).adds).toBe(false);
  });

  it("does not take the noise of a sum in floating point for a difference", () => {
    const rows = result(
      Array.from({ length: 1000 }, (_, i) => [`P${i}`, 0.1]),
      {},
    );
    expect(read(data(rows, all(100))).adds).toBe(true);
  });

  it("counts what is below zero and ignores what has no value", () => {
    const rows = result([
      ["A", 10],
      ["B", -4],
      ["C", null],
    ]);
    expect(read(data(rows, all("6.00"))).adds).toBe(true);
    expect(read(data(result([["C", null]]), all(null))).adds).toBe(true);
  });

  it("without an answer says no figure, and without asking goes by what the column says", () => {
    const rows = result([
      ["A", 1],
      ["B", 2],
    ]);
    expect(read(data(rows, null))).toEqual({ adds: false, figure: null, kind: "other" });
    expect(read(data(rows)).adds).toBe(true);
    expect(read(data(result([["A", 1]], { divided: true }))).adds).toBe(false);
  });

  it("with one whole for each value of a slot, looks at each of them", () => {
    const slots = { category: ["bar"], series: ["part"], value: ["figure"] };
    const main = result(
      [
        ["X", "A", 1],
        ["X", "B", 2],
        ["Y", "A", 3],
      ],
      {},
      slots,
    );
    const bars = (x: number, y: number) =>
      result(
        [
          ["Y", y],
          ["X", x],
        ],
        {},
        { category: ["bar"], value: ["figure"] },
      );
    const adds = (whole: WidgetResult) =>
      wholeOf(data(main, whole), "whole", "value", { by: "category" }).adds;
    expect(adds(bars(3, 3))).toBe(true);
    expect(adds(bars(2, 3))).toBe(false);
    // One it does not bring is not known.
    expect(adds(result([["X", 3]], {}, { category: ["bar"], value: ["figure"] }))).toBe(false);
    expect(wholesBy(data(main, bars(2, 3)), "whole", "value", "category")).toEqual(
      new Map([
        ["string:Y", 3],
        ["string:X", 2],
      ]),
    );
  });
});

describe("what the source says of everything, for a title (ADR 0426)", () => {
  const RATE = { agg: undefined, divided: true } as const;
  const main = result(
    [
      ["A", "0.10"],
      ["B", "0.40"],
    ],
    RATE,
  );
  const before = (value: unknown) => ({
    comparison: {
      against: { kind: "previous_year" as const },
      measures: ["figure"],
      values: [[value]],
      periods: null,
    },
  });
  const part = { slot: "value", position: 0 };
  const period = { position: null };
  const said = (given: WidgetData, contrast: { position: number | null } | null = period) =>
    wholeFigure(given, "whole", part, contrast);

  it("is its figure and the one of the other period, if it is compared", () => {
    const whole = { ...all("0.16", RATE), ...before("0.18") };
    expect(said(data(main, whole))).toEqual({ value: "0.16", base: "0.18" });
    expect(said(data(main, whole), null)).toEqual({ value: "0.16", base: null });
    // The whole could not be compared: its figure of now is still there.
    expect(said(data(main, all("0.16", RATE)))).toEqual({ value: "0.16", base: null });
  });

  it("is compared with another measure of its slot by what that one is in all", () => {
    const whole = result([["0.16", "0.20"]], {}, { value: ["figure", "goal"] });
    const columns = ["figure", "goal"].map(
      (name) => ({ name, type: "decimal", role: "measure" }) as const,
    );
    expect(said(data(main, { ...whole, columns }), { position: 1 })).toEqual({
      value: "0.16",
      base: "0.20",
    });
  });

  it("is not known if the source could not say it, and it is not that of only some rows", () => {
    expect(said(data(main, null))).toBeNull();
    expect(said(data(main))).toBeUndefined();
    const cut = { ...main, rowsBeforeLimit: 9 };
    expect(said(data(cut, all("0.16", RATE)))).toBeUndefined();
    // The row of the others is there: they are all of them.
    expect(said(data({ ...cut, restRow: 1 }, all("0.16", RATE)))).toMatchObject({ value: "0.16" });
  });

  it("of several is what they come to together, and before only with all of them", () => {
    const one = { value: "1.5", base: "1" };
    const other = { value: "2.25", base: "3" };
    expect(wholesTogether([one, other])).toEqual({ value: 3.75, base: 4 });
    expect(wholesTogether([one, { ...other, base: null }])).toEqual({ value: 3.75, base: null });
    expect(wholesTogether([one])).toBe(one);
    expect(wholesTogether([one, null])).toBeNull();
    expect(wholesTogether([undefined, undefined])).toBeUndefined();
  });
});
