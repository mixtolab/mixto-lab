import { describe, expect, it } from "vitest";
import { dateNames } from "./dates";
import { dimension, write } from "./testing";

const DAY = dimension("day", { type: "date" });
const named = (days: readonly unknown[]) => {
  const name = dateNames(days, DAY, write);
  return name && days.map(name);
};

describe("the names of some dates", () => {
  it("are those of the whole period each one starts, with its year only if there are two", () => {
    expect(named(["2031-01-01", "2031-02-01", "2031-03-01"])).toEqual(["Jan", "Feb", "Mar"]);
    expect(named(["2030-12-01", "2031-01-01"])).toEqual(["Dec 2030", "Jan 2031"]);
    expect(named(["2030-01-01", "2031-01-01"])).toEqual(["2030", "2031"]);
  });

  it("are not known of what is not a date, or of dates that do not go one after another", () => {
    expect(named(["Central", "Harbor"])).toBeNull();
    expect(named(["2031-01-01", null])).toBeNull();
    expect(named([])).toBeNull();
  });
});
