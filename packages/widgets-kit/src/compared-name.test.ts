/** What the thing a widget compares with is called, by itself and with the name of a series. */
import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { comparedNames, periodName, periodNames } from "./compared-name";
import { writers } from "./numbers";

const environment = { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 } as const;
const write = writers({ environment, reasonText: (reason) => `(${reason})` });
const own: WidgetResult = {
  columns: [{ name: "trips", type: "integer", role: "measure", agg: "sum" }],
  rows: [[7]],
  slots: { values: ["trips"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
};
const compared: WidgetResult = {
  ...own,
  comparison: {
    against: { kind: "previous_year" },
    rows: [[5]],
    restRow: null,
    truncated: false,
    periods: {
      current: { from: "2031-03-01", to: "2031-03-31" },
      comparison: { from: "2030-03-01", to: "2030-03-31" },
    },
  } as unknown as NonNullable<WidgetResult["comparison"]>,
};
const said = (key: string, values: Record<string, unknown> = {}) =>
  `${key.split(".").at(-1)}: ${values.series ?? ""} ${values.name ?? ""}`.trim();

describe("what it is compared with", () => {
  it("is called as whoever builds the page wrote, everywhere", () => {
    expect(periodName(compared, true, write, said, "the plan")).toEqual({
      name: "the plan",
      lead: "the plan",
    });
    expect(comparedNames(compared, true, write, said, "the plan")?.("Trips")).toBe(
      "measure: Trips the plan",
    );
  });

  it("and, if nothing was written, as what it is", () => {
    expect(periodName(compared, true, write, said)?.lead).toContain("2030");
    expect(periodName(compared, false, write, said)?.name).toContain("previous_year");
  });

  it("whole months are called by their name, and a figure is «in» them", () => {
    expect(periodName(compared, true, write, said)).toEqual({
      name: "Mar 2030",
      lead: "Mar 2030",
      whole: true,
      dated: true,
    });
  });

  it("two whole months say their year only if they are of two", () => {
    const { comparison } = compared;
    if (comparison === undefined || "failed" in comparison) throw new Error("it compares");
    const against = (from: string, to: string): WidgetResult => ({
      ...compared,
      comparison: {
        ...comparison,
        periods: { ...comparison.periods, comparison: { from, to } },
      } as typeof comparison,
    });
    expect(periodNames(against("2031-02-01", "2031-02-28"), write)).toEqual({
      current: "Mar",
      compared: "Feb",
    });
    expect(periodNames(against("2030-03-01", "2030-03-31"), write)).toEqual({
      current: "Mar 2031",
      compared: "Mar 2030",
    });
  });

  it("some time before is called so, and by its dates only if they are shown", () => {
    const { comparison } = compared;
    if (comparison === undefined || "failed" in comparison) throw new Error("it compares");
    const before = (shift?: { amount: number; unit: "week" }): WidgetResult => ({
      ...compared,
      comparison: { ...comparison, against: { kind: "shift", ...(shift ? { shift } : {}) } },
    });
    const told = (key: string, values: Record<string, unknown> = {}) =>
      `${key.split(".").at(-1)} ${values.series ?? ""} ${values.amount} ${values.unit}`;
    const weeks = before({ amount: 52, unit: "week" });
    expect(periodName(weeks, false, write, told)?.name).toBe("before  52 week");
    expect(comparedNames(weeks, false, write, told)?.("Trips")).toBe("before Trips 52 week");
    expect(periodName(weeks, true, write, told)?.name).toContain("2030");
    // Dates that are not those of whole months are long: where they do not fit, it says how long before.
    if (weeks.comparison === undefined || "failed" in weeks.comparison) throw new Error("no");
    const days = {
      current: { from: "2031-03-03", to: "2031-03-30" },
      comparison: { from: "2030-03-04", to: "2030-03-31" },
    };
    const loose = { ...weeks, comparison: { ...weeks.comparison, periods: days } } as WidgetResult;
    expect(periodName(loose, true, write, told)).toMatchObject({
      name: expect.stringContaining("2030"),
      brief: "before  52 week",
    });
    // Without knowing how long, it is not said wrong.
    expect(periodName(before(), false, write, told)?.name).toContain("other");
  });

  it("has no name where nothing is compared, whatever was written", () => {
    expect(periodName(own, true, write, said, "the plan")).toBeNull();
    expect(comparedNames(own, true, write, said, "the plan")).toBeNull();
  });
});
