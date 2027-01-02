import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import type { Contrast } from "./figures";
import { contrastIn } from "./named-columns";
import { writers } from "./numbers";

const environment = { locale: "en", timeZone: "UTC", currency: "USD" } as never;
const write = writers({ environment } as never);
const DAY: WidgetColumn = { name: "day", type: "date", role: "dimension" } as WidgetColumn;
const months = Array.from({ length: 12 }, (_, at) => `2031-${String(at + 1).padStart(2, "0")}-01`);

type Against = { kind: string; shift?: object };
const main = (before: [string, string], against: Against, now = ["2031-01-01", "2031-12-31"]) =>
  ({
    comparison: {
      against,
      periods: {
        current: { from: now[0], to: now[1] },
        comparison: { from: before[0], to: before[1] },
      },
    },
  }) as unknown as WidgetResult;
const named = (name: string, more: Partial<Contrast> = {}): Contrast => ({
  key: "comparison",
  name,
  lead: name,
  whole: true,
  dated: true,
  position: null,
  column: undefined,
  values: [],
  ...more,
});
const one = (at: number) => ({ from: at, to: at });
const called = (
  contrast: Contrast,
  group: { from: number; to: number } | null,
  given: WidgetResult,
  values: readonly string[] = months,
) => {
  const axis = { column: DAY, values };
  const t = (key: string) => key;
  const { name, whole } = contrastIn(contrast, group, {
    main: given,
    axis,
    write,
    writtenIn: environment,
    t,
  });
  return [name, whole];
};

describe("what some of the rows are compared with", () => {
  const YEAR = main(["2030-01-01", "2030-12-31"], { kind: "previous_year" });

  it("is the same months of the other period, and not all of it", () => {
    expect(called(named("2030"), one(11), YEAR)).toEqual(["Dec 2030", true]);
    expect(called(named("2030"), { from: 0, to: 2 }, YEAR)[0]).toMatch(/^Jan\W+Mar 2030$/);
  });

  it("a day goes with its year, and the days of a month, by its name", () => {
    const days = Array.from({ length: 59 }, (_, at) =>
      new Date(Date.UTC(2031, 0, at + 1)).toISOString().slice(0, 10),
    );
    expect(called(named("2030"), one(4), YEAR, days)).toEqual([
      expect.stringContaining("2030"),
      false,
    ]);
    expect(called(named("2030"), { from: 0, to: 30 }, YEAR, days)).toEqual(["Jan 2030", true]);
  });

  it("is all of it for all the rows", () => {
    expect(called(named("2030"), null, YEAR)).toEqual(["2030", true]);
    expect(called(named("2030"), { from: 0, to: 11 }, YEAR)).toEqual(["2030", true]);
  });

  it("is the month that is as far before, with the period before too", () => {
    const given = main(["2030-10-01", "2030-12-31"], { kind: "previous_period" }, [
      "2031-01-01",
      "2031-03-31",
    ]);
    expect(called(named("Oct–Dec 2030"), one(2), given, months.slice(0, 3))).toEqual([
      "Dec 2030",
      true,
    ]);
  });

  it("a day moved by weeks is called by its own date, whatever day of the month it is", () => {
    const december = Array.from(
      { length: 31 },
      (_, at) => `2031-12-${String(at + 1).padStart(2, "0")}`,
    );
    const weeks = main(
      ["2030-12-02", "2031-01-01"],
      { kind: "shift", shift: { amount: 52, unit: "week" } },
      ["2031-12-01", "2031-12-31"],
    );
    const whole = named("2 Dec 2030 – 1 Jan 2031", { whole: false });
    const [name] = called(whole, one(30), weeks, december);
    expect(name).toMatch(/1/);
    expect(name).toMatch(/Jan/);
    expect(name).toMatch(/2031/);
    expect(name).not.toMatch(/Dec|2030/);
    // The year before by the same day of the week, and a period of so many days: also by days.
    for (const kind of ["previous_year", "previous_period"]) {
      const given = main(["2030-12-02", "2031-01-01"], { kind }, ["2031-12-01", "2031-12-31"]);
      expect(called(whole, one(30), given, december)[0]).toBe(name);
    }
  });

  it("the end of a month goes with that of a shorter one: then it goes without dates", () => {
    const given = main(
      ["2031-02-28", "2031-03-30"],
      { kind: "shift", shift: { amount: 1, unit: "month" } },
      ["2031-03-31", "2031-04-30"],
    );
    const days = ["2031-03-31", "2031-04-01", "2031-04-02"];
    expect(called(named("Feb"), one(2), given, days)).toEqual(["against.before", false]);
  });

  it("without a way to know which day goes with each one, it goes without dates", () => {
    const weeks = main(["2030-01-02", "2031-01-01"], {
      kind: "shift",
      shift: { amount: 52, unit: "week" },
    });
    expect(called(named("2030"), one(3), weeks)).toEqual(["against.before", false]);
    const own = main(["2030-01-01", "2030-12-31"], { kind: "calendar" });
    expect(called(named("2030"), one(3), own)).toEqual(["against.other", false]);
  });

  it("another measure, or a name somebody wrote, is that one for each row", () => {
    const goal = named("Goal", { dated: undefined, whole: undefined, position: 1 });
    expect(called(goal, one(3), YEAR)).toEqual(["Goal", undefined]);
  });
});
