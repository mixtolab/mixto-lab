import { expect, it } from "vitest";
import { partsWriters } from "./writers";

const write = (locale: string) =>
  partsWriters({ environment: { locale, timeZone: "UTC", weekStart: 1 }, reasonText: () => "" });
const said = (locale: string, from: string, to: string, withYear = false) =>
  write(locale).range(from, to, withYear).replace(/\s/gu, " ");

it("says a period as short as it can be", () => {
  expect(said("es", "2026-01-01", "2026-12-31", true)).toBe("2026");
  expect(said("en", "2024-01-01", "2026-12-31", true)).toBe("2024 – 2026");
  expect(said("en", "2026-02-01", "2026-02-28")).toBe("Feb");
  expect(said("en", "2028-02-01", "2028-02-29", true)).toBe("Feb 2028");
  expect(said("en", "2026-01-01", "2026-03-31")).toBe("Jan – Mar");
});

it("does not call a whole month what is not", () => {
  // A leap year has one day more.
  expect(said("en", "2028-02-01", "2028-02-28")).toBe("Feb 1 – 28");
  expect(said("en", "2026-01-02", "2026-12-31")).toBe("Jan 2 – Dec 31");
  expect(said("en", "2026-12-01", "2026-12-30")).toBe("Dec 1 – 30");
  expect(said("en", "yesterday", "today")).toBe("yesterday – today");
});
