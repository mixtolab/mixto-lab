import { describe, expect, it } from "vitest";
import { goalDates, lastDayOf, stepOf } from "./steps";

const days = (from: string, count: number, each = 1) =>
  Array.from({ length: count }, (_, at) =>
    new Date(Date.parse(`${from}T00:00:00Z`) + at * each * 86_400_000).toISOString().slice(0, 10),
  );
const months = (count: number, from = 0) =>
  Array.from({ length: count }, (_, at) => `2031-${String(from + at + 1).padStart(2, "0")}-01`);
const ends = (...given: Parameters<typeof goalDates>) => {
  const dates = goalDates(...given);
  return dates && [dates.step, dates.days.length, dates.days.at(-1)];
};

describe("the dates of a goal", () => {
  it("say what each one lasts, also with some missing", () => {
    expect(stepOf(["2031-03-03", "2031-03-04", "2031-03-07"])).toBe("day");
    expect(stepOf(["2031-03-03", "2031-03-10", "2031-03-31"])).toBe("week");
    expect(stepOf(["2031-01-01", "2031-02-01", "2031-06-01"])).toBe("month");
    expect(stepOf(["2031-01-01", "2031-04-01"])).toBe("quarter");
    expect(stepOf(["2030-01-01", "2031-01-01"])).toBe("year");
    // One date alone may be a day, a month or a year.
    expect(stepOf(["2031-01-01"])).toBeNull();
  });

  it("go on until the end of what they start", () => {
    expect(ends(days("2031-10-01", 21), "auto", 1)).toEqual(["day", 31, "2031-10-31"]);
    expect(ends(days("2031-10-01", 40), "auto", 1)).toEqual(["day", 92, "2031-12-31"]);
    expect(ends(days("2031-01-01", 100), "auto", 1)).toEqual(["day", 365, "2031-12-31"]);
    expect(ends(months(10), "auto", 1)).toEqual(["month", 12, "2031-12-01"]);
    // A year of 366 days, and a month of 29.
    expect(ends(days("2028-02-01", 5), "auto", 1)).toEqual(["day", 29, "2028-02-29"]);
  });

  it("go on no further when they start in the middle of something", () => {
    expect(ends(days("2031-10-05", 21), "auto", 1)).toEqual(["day", 21, "2031-10-25"]);
    expect(ends(months(6, 3), "auto", 1)).toEqual(["month", 6, "2031-09-01"]);
    expect(ends(days("2031-03-03", 12, 7), "auto", 1)).toEqual(["week", 12, "2031-05-19"]);
  });

  it("go on until where whoever builds the page says", () => {
    expect(ends(days("2031-10-01", 21), "data", 1)).toEqual(["day", 21, "2031-10-21"]);
    expect(ends(days("2031-10-05", 3), "month", 1)).toEqual(["day", 27, "2031-10-31"]);
    expect(ends(months(2, 3), "quarter", 1)).toEqual(["month", 3, "2031-06-01"]);
    expect(ends(days("2031-10-05", 3), "year", 1)?.[2]).toBe("2031-12-31");
    // 2031-10-08 was a Wednesday: its week ends on Sunday, or on Saturday if it starts on Sunday.
    expect(ends(days("2031-10-07", 2), "week", 1)?.[2]).toBe("2031-10-12");
    expect(ends(days("2031-10-07", 2), "week", 7)?.[2]).toBe("2031-10-11");
  });

  it("know the last day of what each one starts", () => {
    expect(lastDayOf("2031-10-06", "day")).toBe("2031-10-06");
    expect(lastDayOf("2031-10-27", "week")).toBe("2031-11-02");
    expect(lastDayOf("2028-02-01", "month")).toBe("2028-02-29");
    expect(lastDayOf("2031-10-01", "quarter")).toBe("2031-12-31");
    expect(lastDayOf("2031-01-01", "year")).toBe("2031-12-31");
  });

  it("keep the place of a day that did not come, whatever the order they arrive in", () => {
    expect(goalDates(["2031-03-06", "2031-03-03", "2031-03-04"], "data", 1)?.days).toEqual([
      "2031-03-03",
      "2031-03-04",
      "2031-03-05",
      "2031-03-06",
    ]);
  });

  it("are none if they are not dates, one repeats, there is one or there are too many", () => {
    expect(goalDates(["North", "South"], "auto", 1)).toBeNull();
    expect(goalDates(["2031-03-03", null], "auto", 1)).toBeNull();
    expect(goalDates(["2031-03-03", "2031-03-03"], "auto", 1)).toBeNull();
    expect(goalDates(["2031-03-03"], "auto", 1)).toBeNull();
    expect(goalDates([], "auto", 1)).toBeNull();
    expect(goalDates(["1031-03-03", "2031-03-04"], "auto", 1)).toBeNull();
  });
});
