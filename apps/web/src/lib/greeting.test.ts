import { describe, expect, it } from "vitest";
import { partOfDay } from "./greeting";

describe("the part of the day", () => {
  it.each([
    ["2026-07-01T04:59:00Z", "UTC", "evening"],
    ["2026-07-01T05:00:00Z", "UTC", "morning"],
    ["2026-07-01T11:59:00Z", "UTC", "morning"],
    ["2026-07-01T12:00:00Z", "UTC", "afternoon"],
    ["2026-07-01T19:59:00Z", "UTC", "afternoon"],
    ["2026-07-01T20:00:00Z", "UTC", "evening"],
    // The same instant is another part of the day in another place, also across midnight.
    ["2026-07-01T00:30:00Z", "Asia/Tokyo", "morning"],
    ["2026-07-01T02:00:00Z", "America/New_York", "evening"],
    ["1969-12-31T13:00:00Z", "UTC", "afternoon"],
  ])("at %s in %s it is %s", (at, zone, part) => {
    expect(partOfDay(new Date(at), zone)).toBe(part);
  });
});
