import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { leadFigures, leadTrends } from "./lead-figures";

const format = {
  environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 as const },
  reasonText: (reason: string) => `(${reason})`,
};
const column = (name: string, rest: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name,
  type: "decimal",
  role: "measure",
  ...rest,
});
const result = (rest: Partial<WidgetResult>): WidgetResult => ({
  columns: [column("sales"), column("rate", { format: "percent", decimals: 1 }), column("goal")],
  rows: [["1200", "0.25", "1500"]],
  slots: { values: ["sales", "rate"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
  ...rest,
});
const compared = (values: unknown[], inProgress = false) => ({
  periods: {
    current: { from: "2026-02-01", to: "2026-02-28" },
    comparison: { from: "2026-01-01", to: "2026-01-31" },
    inProgress,
  },
  against: { kind: "previous_period" as const },
  measures: ["sales", "rate"],
  values: [values],
});
/** Hard spaces are compared as plain ones. */
const flat = (text: string | undefined) => text?.replace(/\s/g, " ");
const read = (main: WidgetResult, options: unknown = {}) => leadFigures(main, options, format);

describe("the figures of an indicator outside its widget", () => {
  it("come in the order of the slot, named by the person or else by the column", () => {
    const figures = read(result({}), {
      indicators: [{ label: "Venta", format: "currency" }, { label: "" }],
    });
    expect(figures.map(({ label, kind }) => [label, kind])).toEqual([
      ["Venta", "money"],
      ["rate", "percent"],
    ]);
    expect(flat(figures[1]?.text)).toBe("25,0 %");
  });

  it("also of a widget with a single value, whose options are not in a list", () => {
    const [only, ...others] = read(result({ slots: { value: ["rate"] } }), {
      label: "Margen",
      goodWhen: "down",
    });
    expect(others).toEqual([]);
    expect(only).toMatchObject({ field: "rate", label: "Margen", change: null, goal: null });
  });

  it("say the change against the other period: relative, and in points for a percentage", () => {
    const [sales, rate] = read(result({ comparison: compared(["1000", "0.27"]) }), {
      indicators: [{}, { goodWhen: "down" }],
    });
    expect(sales?.change).toMatchObject({ points: false, goodWhen: "up", pending: false });
    expect(flat(sales?.change?.text)).toBe("+20,0 %");
    expect(rate?.change).toMatchObject({ points: true, goodWhen: "down" });
    expect(rate?.change?.change).toBeCloseTo(-2);
  });

  it("against another measure of the same row", () => {
    const [sales] = read(result({ slots: { values: ["sales"], against: ["goal"] } }));
    expect(flat(sales?.change?.text)).toBe("-20,0 %");
  });

  it("do not judge a period that is not over, unless the widget does", () => {
    const main = result({ comparison: compared(["1000", "0.27"], true) });
    expect(read(main)[0]?.change?.pending).toBe(true);
    expect(read(main, { judgeOpenPeriod: true })[0]?.change?.pending).toBe(false);
  });

  it("have no change if the widget hides it, if it failed or if there is nothing to compare with", () => {
    const main = result({ comparison: compared(["1000", "0.27"]) });
    expect(read(main, { showChange: false })[0]?.change).toBeNull();
    expect(read(result({ comparison: { failed: true } }))[0]?.change).toBeNull();
    expect(read(result({ comparison: compared([null, "0"]) }))[0]?.change).toBeNull();
    expect(read(result({ comparison: compared(["0", null]) })).map((f) => f.change)).toEqual([
      null,
      null,
    ]);
  });

  it("say how much of the goal was met, only of the value that has one", () => {
    const [sales, rate] = read(result({ slots: { values: ["sales", "rate"], goal: ["goal"] } }));
    expect(sales?.goal).toMatchObject({ shown: 0.8, reached: false });
    expect(rate?.goal).toBeNull();
    const zero = result({
      rows: [["1200", "0.25", "0"]],
      slots: { values: ["sales"], goal: ["goal"] },
    });
    expect(read(zero)[0]?.goal).toBeNull();
  });

  it("are none without a row, or with other slots", () => {
    expect(read(result({ rows: [] }))).toEqual([]);
    expect(read(result({ slots: { axis: ["sales"] } }))).toEqual([]);
  });

  it("an empty value is written as such and has no change", () => {
    const [sales] = read(
      result({ rows: [[null, "0.25", null]], comparison: compared(["1000", "0.27"]) }),
    );
    expect(sales).toMatchObject({ text: "(missing)", change: null });
  });
});

describe("how each figure of an indicator is coming along", () => {
  const history = result({
    columns: [column("week", { type: "date", role: "dimension" }), column("sales"), column("rate")],
    rows: [
      ["2026-01-12", "20", "0.5"],
      ["2026-01-05", "10", null],
    ],
    slots: { axis: ["week"], values: ["sales", "rate"] },
  });

  it("goes with its own series, from oldest to newest, and is written like the figure", () => {
    const [sales, rate] = leadTrends(
      history,
      { indicators: [{ format: "currency", decimals: 0 }, { format: "percent" }] },
      2,
      format,
    );
    expect(sales?.map((point) => point.value)).toEqual([10, 20]);
    expect(flat(sales?.[1]?.text)).toBe("20 €");
    // A week without a value is not drawn as a zero.
    expect(rate?.map((point) => point.value)).toEqual([0.5]);
    expect(new Set(sales?.map((point) => point.at)).size).toBe(2);
  });

  it("is empty without a series of its own or without any", () => {
    expect(leadTrends(history, {}, 3, format)[2]).toEqual([]);
    expect(leadTrends(undefined, {}, 2, format)).toEqual([[], []]);
  });
});
