/** The invented file of the sample (ADR 0304): its dates, its amounts and that it never changes. */
import { describe, expect, it } from "vitest";
import { LOCALES } from "@/i18n/locales";
import { SAMPLE_CONTENT } from "./content";
import { amountsOf, SHOWN_WEEKS, sampleDates, sampleFile } from "./file";

const DAY = 86_400_000;
const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY + 1;
const rowsOf = (file: string) =>
  file
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => line.split(","));

describe("the dates of the sample", () => {
  it.each([
    // A Tuesday, with weeks from Monday: up to the Sunday before.
    ["2031-05-13", 1, "2031-05-11"],
    // The first day of a week: that week has not finished, not even with a day.
    ["2031-05-12", 1, "2031-05-11"],
    ["2031-05-11", 1, "2031-05-04"],
    // With weeks from Sunday, the same Sunday starts one.
    ["2031-05-11", 7, "2031-05-10"],
    // In the first days of a year they go back to the one before.
    ["2031-01-01", 1, "2030-12-29"],
  ])("on %s with weeks from day %i, they end on %s", (today, weekStart, to) => {
    const dates = sampleDates(today, weekStart);
    expect(dates.to).toBe(to);
    expect(days(dates.from, dates.to)).toBe(SHOWN_WEEKS * 7);
    // A whole year before what is shown, in whole weeks.
    expect(days(dates.first, dates.to)).toBe((52 + SHOWN_WEEKS) * 7);
  });
});

describe("the amounts of the sample", () => {
  it("a currency without cents has no decimals and larger prices", () => {
    expect(amountsOf("USD")).toEqual({ decimals: 2, priceScale: 1 });
    expect(amountsOf("JPY")).toEqual({ decimals: 0, priceScale: 1000 });
  });
});

describe("the file of the sample", () => {
  const dates = sampleDates("2031-05-13", 1);

  it.each(LOCALES)(
    "in %s it has one row per day, store and product, and is always the same",
    (l) => {
      const content = SAMPLE_CONTENT[l];
      const file = sampleFile(content, dates, "USD");
      expect(sampleFile(content, dates, "USD")).toBe(file);
      const rows = rowsOf(file);
      expect(rows).toHaveLength(
        days(dates.first, dates.to) * content.stores.length * content.products.length,
      );
      expect(new Set(rows.map((row) => row.length))).toEqual(new Set([10]));
      // Every name of the language is there: none was left empty.
      expect(rows.flat().every((value) => value !== "")).toBe(true);
      expect(new Set(rows.map((row) => row[2])).size).toBe(4);
      expect(new Set(rows.map((row) => row[3])).size).toBe(3);
      expect(new Set(rows.map((row) => row[4])).size).toBe(4);
      expect(new Set(rows.map((row) => row[5])).size).toBe(12);
      // Each week starts on the day of the workspace.
      expect(new Set(rows.map((row) => new Date(`${row[1]}T00:00:00Z`).getUTCDay()))).toEqual(
        new Set([1]),
      );
    },
  );

  it("the figures are the same in every language", () => {
    const figures = LOCALES.map((l) =>
      rowsOf(sampleFile(SAMPLE_CONTENT[l], dates, "USD")).map((row) => row.slice(6)),
    );
    for (const other of figures) expect(other).toEqual(figures[0]);
  });
});
