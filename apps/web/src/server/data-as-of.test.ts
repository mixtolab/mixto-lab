import { describe, expect, it } from "vitest";
import { older, runAsOf } from "./data-as-of";

const now = new Date("2026-03-10T12:00:00Z");

describe("when a run's data were read", () => {
  it("is now for a live read", () => {
    expect(runAsOf({ ageSeconds: null, saved: null }, now)).toEqual(now);
  });

  it("is the age of a cached result ago", () => {
    expect(runAsOf({ ageSeconds: 3600, saved: null }, now)).toEqual(
      new Date("2026-03-10T11:00:00Z"),
    );
  });

  it("is when the saved copy was read, whatever its cache age", () => {
    const readAt = new Date("2026-03-09T06:00:00Z");
    const saved = { readAt, expectedSeconds: null, late: false };
    expect(runAsOf({ ageSeconds: 5, saved }, now)).toEqual(readAt);
  });

  it("keeps the oldest of several", () => {
    const early = new Date("2026-03-01T00:00:00Z");
    expect(older(older(null, now), early)).toEqual(early);
    expect(older(early, now)).toEqual(early);
  });
});
