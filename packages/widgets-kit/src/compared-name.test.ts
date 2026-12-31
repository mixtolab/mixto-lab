/** What the thing a widget compares with is called, by itself and with the name of a series. */
import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { comparedNames, periodName } from "./compared-name";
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
const said = (key: string, values: Record<string, string> = {}) =>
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

  it("has no name where nothing is compared, whatever was written", () => {
    expect(periodName(own, true, write, said, "the plan")).toBeNull();
    expect(comparedNames(own, true, write, said, "the plan")).toBeNull();
  });
});
