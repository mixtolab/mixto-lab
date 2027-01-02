import { describe, expect, it } from "vitest";
import { baseOf, type TimesAsked, timesOf } from "./steps";
import { datesFrom } from "./testing";

const look = (dates: readonly unknown[], more: Partial<TimesAsked> = {}) =>
  timesOf({ dates, level: "auto", gathers: true, weekStart: 1, running: "out", ...more });
const spans = (times: ReturnType<typeof look>) =>
  times.moments.map(({ from, to }) => `${from}/${to}`);

describe("how often the data arrives", () => {
  it.each([
    ["day", datesFrom("2026-02-20", 20, "day")],
    ["week", datesFrom("2026-01-04", 8, "week")],
    ["month", datesFrom("2025-11-01", 8, "month")],
    ["quarter", datesFrom("2025-01-01", 6, "quarter")],
    ["year", datesFrom("2019-01-01", 6, "year")],
    // Told by its last day, and every other Sunday closed.
    ["month", ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]],
    ["day", datesFrom("2026-03-02", 30, "day").filter((_, at) => at % 7 !== 6)],
    ["step", ["2026-01-03", "2026-02-19", "2026-02-25", "2026-07-01"]],
    ["hour", ["2026-01-03T08:00:00", "2026-01-03T09:00:00", "2026-01-03T10:00:00"]],
  ])("finds out it is by %s", (step, dates) => {
    expect(look(dates).step).toBe(step);
  });

  it("takes as days those that come as an instant, in whatever zone they are looked at", () => {
    const dates = datesFrom("2026-01-01", 5, "day").map((day) => `${day}T00:00:00Z`);
    const times = look(dates, { timeZone: "America/Santiago" });
    expect(times.step).toBe("day");
    expect(times.moments[0]?.from).toBe("2026-01-01");
  });

  it("does not take what is not a date as one", () => {
    expect(look([null, "soon", 4, "2026-01-01"]).moments).toHaveLength(1);
    expect(look([]).moments).toEqual([]);
  });

  it("keeps the place of a month that did not come, and never invents days", () => {
    const months = datesFrom("2026-01-01", 6).filter((_, at) => at !== 3);
    expect(look(months).moments.map(({ from }) => from)).toEqual(datesFrom("2026-01-01", 6));
    const days = datesFrom("2026-03-02", 12, "day").filter((_, at) => at !== 5);
    expect(look(days).moments).toHaveLength(11);
  });
});

describe("the level somebody asked for", () => {
  const days = datesFrom("2026-01-01", 90, "day");

  it("puts days together in weeks, from the day the week starts on", () => {
    const monday = look(days, { level: "week" });
    expect(monday.step).toBe("week");
    expect(monday.gathered).toBe(true);
    // The first of January of 2026 was a Thursday: that week is not whole, and it is not looked at.
    expect(spans(monday)[0]).toBe("2026-01-05/2026-01-11");
    expect(spans(look(days, { level: "week", weekStart: 7 }))[0]).toBe("2026-01-04/2026-01-10");
  });

  it("puts them together in months, quarters and years", () => {
    expect(spans(look(days, { level: "month" }))).toEqual([
      "2026-01-01/2026-01-31",
      "2026-02-01/2026-02-28",
      "2026-03-01/2026-03-31",
    ]);
    const months = datesFrom("2023-01-01", 36);
    expect(look(months, { level: "quarter" }).moments).toHaveLength(12);
    expect(look(months, { level: "year" }).moments).toHaveLength(3);
  });

  it("looks at them as they come, and says why, if it cannot", () => {
    const finer = look(datesFrom("2026-01-01", 8), { level: "day" });
    expect([finer.step, finer.asked]).toEqual(["month", { level: "day", why: "dates" }]);
    const average = look(days, { level: "month", gathers: false });
    expect([average.step, average.asked]).toEqual(["day", { level: "month", why: "figure" }]);
    expect(look(days, { level: "day" }).asked).toBeNull();
  });
});

describe("what is not whole", () => {
  const months = datesFrom("2026-01-01", 10);

  it("leaves out the month that is still going on, and says so", () => {
    const times = look(months, { today: "2026-10-12" });
    expect(times.moments).toHaveLength(9);
    expect(times.open).toMatchObject({ out: true, moment: { from: "2026-10-01" } });
    expect(times.placeOf.has("2026-10-01")).toBe(false);
  });

  it("looks at it if it was asked to, and says it too", () => {
    const times = look(months, { today: "2026-10-12", running: "in" });
    expect(times.moments).toHaveLength(10);
    expect(times.open?.out).toBe(false);
  });

  it("takes the last one as whole once it is over", () => {
    expect(look(months, { today: "2026-11-01" }).open).toBeNull();
  });

  it("finds out from the days that came, when they are put together", () => {
    const days = datesFrom("2026-01-01", 75, "day");
    const times = look(days, { level: "month" });
    expect(times.moments.map(({ from }) => from)).toEqual(["2026-01-01", "2026-02-01"]);
    expect(times.open?.moment.from).toBe("2026-03-01");
    // A month that only lacks the Sunday it always lacks is whole.
    const open = datesFrom("2026-03-01", 90, "day").filter((_, at) => at % 7 !== 0);
    expect(look(open, { level: "month" }).moments.map(({ from }) => from)).toEqual([
      "2026-03-01",
      "2026-04-01",
    ]);
  });

  it("does not look past the last day that was chosen", () => {
    const times = look(months, { until: "2026-07-31" });
    expect(times.moments.at(-1)?.from).toBe("2026-07-01");
    expect(times.open).toBeNull();
    // Half of July was chosen: it is not whole.
    expect(look(months, { until: "2026-07-15" }).open?.moment.from).toBe("2026-07-01");
  });

  it("knows what came of the days that were chosen, when it looks before them", () => {
    const chosen = (from: string, until: string, more = {}) =>
      look(months, { from, until, since: "2026-01-01", ...more });
    expect(chosen("2026-07-01", "2026-07-31").chosen).toBe("whole");
    // Half of July is all that was chosen: June is not told in its place.
    const part = chosen("2026-07-01", "2026-07-15");
    expect([part.chosen, part.moments.at(-1)?.from]).toEqual(["part", "2026-07-01"]);
    expect(part.open?.out).toBe(false);
    // With June chosen too, it is the one that is told.
    const both = chosen("2026-06-01", "2026-07-15");
    expect([both.chosen, both.moments.at(-1)?.from]).toEqual(["whole", "2026-06-01"]);
    // Somebody asked to look at it all the same.
    expect(chosen("2026-07-01", "2026-07-15", { running: "in" }).chosen).toBe("whole");
    // The month that is going on, chosen whole.
    expect(chosen("2026-10-01", "2026-10-31", { today: "2026-10-12" }).chosen).toBe("part");
    expect(chosen("2026-11-01", "2026-11-30").chosen).toBe("none");
  });

  it("does not look at a first quarter, or year, that lacks a month, however long that month is", () => {
    // April lasts 30 days, and most of them 31: it is counted by months and not by days.
    const from = (first: string) =>
      look(datesFrom(first, 12), { level: "quarter" }).moments[0]?.from;
    expect(from("2025-05-01")).toBe("2025-07-01");
    expect(from("2025-04-01")).toBe("2025-04-01");
    expect(look(datesFrom("2025-02-01", 30), { level: "year" }).moments[0]?.from).toBe(
      "2026-01-01",
    );
  });

  it("keeps the first one if the source was asked from its first day", () => {
    const days = datesFrom("2026-01-12", 80, "day");
    expect(look(days, { level: "month" }).moments[0]?.from).toBe("2026-02-01");
    expect(look(days, { level: "month", since: "2026-01-01" }).moments[0]?.from).toBe("2026-01-01");
  });
});

describe("what each one is looked at against", () => {
  const placeOf = (dates: readonly string[], against: "previous" | "week" | "year") =>
    baseOf(look(dates), against).at(-1);

  it("is the one before, or the same one a week or a year earlier", () => {
    const months = datesFrom("2025-01-01", 14);
    expect(placeOf(months, "previous")).toBe(12);
    expect(placeOf(months, "year")).toBe(1);
    const days = datesFrom("2026-01-01", 20, "day");
    expect(placeOf(days, "week")).toBe(12);
    expect(placeOf(days, "year")).toBeNull();
    expect(placeOf(datesFrom("2024-12-30", 60, "week"), "year")).toBe(7);
  });

  it("is the one before when a year, or a week, says nothing of them", () => {
    expect(placeOf(datesFrom("2019-01-01", 6, "year"), "year")).toBe(4);
    expect(placeOf(datesFrom("2026-01-01", 6), "week")).toBe(4);
  });
});
