import { describe, expect, it } from "vitest";
import {
  edgesOf,
  judge,
  spanOf,
  type ZoneAsked,
  type ZoneNames,
  zonesBetween,
  zonesByHand,
} from "./zones";

const NAMES: ZoneNames = {
  of: "range",
  good: "In range",
  low: "Low",
  lower: "Very low",
  high: "High",
  higher: "Very high",
  other: (number) => `Zone ${number}`,
};
const zone = (name: string, is: ZoneAsked["is"], from: number | null = null): ZoneAsked => ({
  name,
  is,
  from,
});
const byHand = (...asked: ZoneAsked[]) => zonesByHand(asked, NAMES);
const between = (limits: readonly (number | null)[], goodWhen: "up" | "down" = "up") =>
  zonesBetween(limits, [], goodWhen, NAMES) ?? [];

describe("the zones written by hand", () => {
  it("go from the lowest, however they were written", () => {
    const zones = byHand(
      zone("Critical", "bad", 45),
      zone("Normal", "good"),
      zone("Slow", "watch", 30),
    );
    expect(zones.map(({ name }) => name)).toEqual(["Normal", "Slow", "Critical"]);
    expect(edgesOf(zones)).toEqual([30, 45]);
  });

  it("the lowest one is open below even if it was given a start", () => {
    const zones = byHand(zone("Normal", "good", 0), zone("Slow", "watch", 30));
    expect(judge(zones, -5)?.zone.name).toBe("Normal");
  });

  it("one that was just added and starts nowhere does not count yet", () => {
    const zones = byHand(zone("Normal", "good"), zone("Slow", "watch", 30), zone("", "bad"));
    expect(zones).toHaveLength(2);
    expect(byHand(zone("Normal", "good"))).toEqual([]);
  });

  it("of two that start in the same place the last one counts", () => {
    const zones = byHand(zone("A", "good"), zone("B", "watch", 5), zone("C", "bad", 5));
    expect(zones.map(({ name }) => name)).toEqual(["A", "C"]);
  });

  it("without a name they are called by the side of the good one they are on", () => {
    const zones = byHand(
      zone("", "bad"),
      zone(" ", "watch", 1),
      zone("", "good", 2),
      zone("", "watch", 3),
      zone("", "bad", 4),
    );
    expect(zones.map(({ name }) => name)).toEqual([
      "Very low",
      "Low",
      "In range",
      "High",
      "Very high",
    ]);
    expect(byHand(zone("", "bad"), zone("", "watch", 1)).map(({ name }) => name)).toEqual([
      "Zone 1",
      "Zone 2",
    ]);
  });
});

describe("the zones between the limits of the data", () => {
  it("with two, what is between them is good, and the limits themselves too", () => {
    const zones = between([70, 100]);
    expect(zones.map(({ is }) => is)).toEqual(["watch", "good", "watch"]);
    expect([69, 70, 85, 100, 101].map((value) => judge(zones, value)?.off)).toEqual([
      true,
      false,
      false,
      false,
      true,
    ]);
  });

  it("with one, the good side is the one that was said to be good", () => {
    expect(judge(between([50], "up"), 50)?.off).toBe(false);
    expect(judge(between([50], "up"), 49)?.off).toBe(true);
    expect(judge(between([50], "down"), 50)?.off).toBe(false);
    expect(judge(between([50], "down"), 51)?.off).toBe(true);
  });

  it("one that did not come leaves its side open", () => {
    const upTo = between([null, 200]);
    expect(judge(upTo, -1000)).toMatchObject({
      off: false,
      home: { name: "In range", called: "range" },
    });
    expect(judge(upTo, 214)).toMatchObject({ off: true, out: 14, over: true });
    const from = between([30, null]);
    expect(judge(from, 1e9)).toMatchObject({ off: false });
    expect(judge(from, 18)).toMatchObject({ off: true, out: -12, over: false });
  });

  it("without any, or upside down, nothing is said of a value", () => {
    expect(zonesBetween([null, null], [], "up", NAMES)).toBeNull();
    expect(zonesBetween([100, 70], [], "up", NAMES)).toBeNull();
  });

  it("take their names and what they are from the ones written by hand, in their order", () => {
    const zones = zonesBetween(
      [15, 24, 28],
      [zone("Cold", "watch", 99), zone("Good", "good"), zone("Hot", "watch"), zone("Burns", "bad")],
      "up",
      NAMES,
    );
    expect(zones?.map(({ name, is, from }) => [name, is, from])).toEqual([
      ["Cold", "watch", Number.NEGATIVE_INFINITY],
      ["Good", "good", 15],
      ["Hot", "watch", 24],
      ["Burns", "bad", 28],
    ]);
  });
});

describe("where a value is", () => {
  const wait = byHand(
    zone("Normal", "good"),
    zone("Slow", "watch", 30),
    zone("Critical", "bad", 45),
  );

  it("says how far it is from the good one, across the ones in between", () => {
    expect(judge(wait, 24)).toMatchObject({
      off: false,
      out: 0,
      edge: null,
      home: { name: "Normal", called: "name" },
    });
    expect(judge(wait, 38)).toMatchObject({
      at: 1,
      off: true,
      out: 8,
      edge: 30,
      home: { name: "Normal", called: "name" },
    });
    expect(judge(wait, 52)).toMatchObject({
      at: 2,
      off: true,
      out: 22,
      edge: 30,
      home: { name: "Normal", called: "name" },
    });
  });

  it("right at a limit written by hand it already is in the zone that starts there", () => {
    expect(judge(wait, 30)).toMatchObject({ off: true, out: 0, edge: 30 });
  });

  it("with good ones at both sides it goes back to the nearest", () => {
    const zones = byHand(zone("Cold", "good"), zone("Risky", "bad", 5), zone("Hot", "good", 60));
    expect(judge(zones, 10)).toMatchObject({
      out: 5,
      over: true,
      home: { name: "Cold", called: "name" },
    });
    expect(judge(zones, 58)).toMatchObject({
      out: -2,
      over: false,
      home: { name: "Hot", called: "name" },
    });
  });

  it("without a good one, nothing is out of its range", () => {
    const zones = byHand(zone("Calm", "watch"), zone("Storm", "bad", 60));
    expect(judge(zones, 80)).toMatchObject({ known: false, off: false, out: 0, home: null });
  });
});

describe("from where to where it is drawn", () => {
  it("the zones at the ends take what those inside take, or up to the figure that goes further", () => {
    expect(spanOf([15, 24, 28], [25])).toEqual([8.5, 34.5]);
    expect(spanOf([15, 24, 28], [40])[1]).toBeCloseTo(40.78);
  });

  it("does not go under zero with nothing under it, and it does with something", () => {
    expect(spanOf([30, 45], [24])[0]).toBe(15);
    expect(spanOf([3, 10], [4])[0]).toBe(0);
    expect(spanOf([3, 10], [-4])[0]).toBeLessThan(-4);
    expect(spanOf([-5, 10], [4])[0]).toBe(-20);
  });

  it("a share does not go over the whole, unless one of them does", () => {
    expect(spanOf([0.8, 0.9], [0.93], { share: true })[1]).toBe(1);
    expect(spanOf([0.8, 0.9], [1.2], { share: true })[1]).toBeGreaterThan(1.2);
    // Whoever builds the page may want to see further, and never less.
    expect(spanOf([15, 24, 28], [25], { atLeast: 60 })).toEqual([8.5, 60]);
    expect(spanOf([15, 24, 28], [25], { atLeast: 20 })).toEqual([8.5, 34.5]);
  });

  it("always has some height: with a single limit, at zero, or without any", () => {
    for (const [edges, values] of [
      [[0], [0]],
      [[50], [50]],
      [[], [7]],
      [[], [0]],
      [[], [3, 3, 3]],
      [[5, 5], [5]],
    ] as const) {
      const [low, high] = spanOf(edges, values);
      expect(high).toBeGreaterThan(low);
      expect(Number.isFinite(high - low)).toBe(true);
    }
  });
});
