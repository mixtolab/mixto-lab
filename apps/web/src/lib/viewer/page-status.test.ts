import { createFormatter } from "@mixto/core";
import { describe, expect, it } from "vitest";
import type { PageDataState } from "./data-state";
import type { ViewVariable } from "./model";
import { pageDataAsOf, pagePeriod, updatedParts } from "./page-status";

const range = (name: string, value: ViewVariable["value"]) =>
  ({ name, type: "date_range", value }) as ViewVariable;
const week = { kind: "fixed", from: "2026-12-14", to: "2026-12-20" } as const;

const ready = (asOf?: string) =>
  ({ kind: "ready", stale: false, data: {}, ...(asOf ? { asOf } : {}) }) as PageDataState[string];
const widgets = [
  { id: "a", hasData: true },
  { id: "b", hasData: true },
  { id: "text", hasData: false },
];

describe("the period of a page", () => {
  it("is its only date range", () => {
    expect(pagePeriod([range("period", week)])).toEqual(week);
  });

  it("is nothing with none, or with two that could differ", () => {
    expect(pagePeriod([])).toBeNull();
    expect(pagePeriod([range("one", week), range("two", week)])).toBeNull();
  });
});

describe("when a page's data are from", () => {
  it("is the oldest of what is in sight", () => {
    const data = { a: ready("2026-03-10T12:00:00Z"), b: ready("2026-03-10T06:00:00Z") };
    expect(pageDataAsOf(widgets, data)).toEqual(new Date("2026-03-10T06:00:00Z"));
  });

  it("is unknown while something loads or does not say its age", () => {
    const known = ready("2026-03-10T12:00:00Z");
    expect(pageDataAsOf(widgets, { a: known })).toBeNull();
    expect(pageDataAsOf(widgets, { a: known, b: { kind: "loading" } })).toBeNull();
    expect(pageDataAsOf(widgets, { a: known, b: ready() })).toBeNull();
  });

  it("does not count what could not be shown", () => {
    const data: PageDataState = {
      a: ready("2026-03-10T12:00:00Z"),
      b: { kind: "forbidden" },
    };
    expect(pageDataAsOf(widgets, data)).toEqual(new Date("2026-03-10T12:00:00Z"));
  });
});

describe("how that moment reads", () => {
  const formatter = createFormatter({ locale: "en-GB", timeZone: "Etc/GMT+3" });

  it("is only the time on the same day of the space's zone", () => {
    expect(
      updatedParts(new Date("2026-03-10T09:00:00Z"), new Date("2026-03-11T02:00:00Z"), formatter),
    ).toEqual({ time: "06:00", date: null });
  });

  it("names the day when it was another one", () => {
    expect(
      updatedParts(new Date("2026-03-09T09:00:00Z"), new Date("2026-03-10T12:00:00Z"), formatter),
    ).toEqual({ time: "06:00", date: "9 March 2026" });
  });

  it("says nothing without a zone to read it in", () => {
    const at = new Date("2026-03-10T09:00:00Z");
    expect(updatedParts(at, at, createFormatter({ locale: "en-GB" }))).toBeNull();
  });
});
