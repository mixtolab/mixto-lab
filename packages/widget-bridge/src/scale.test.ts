import { describe, expect, it } from "vitest";
import { scaleOf } from "./scale";

const AUTO = { fromZero: "auto", long: 400, before: 40, after: 40 } as const;

describe("the scale of the way", () => {
  it("follows the way, and leaves room for what is said at its ends", () => {
    const { at, zero } = scaleOf([9500, 9900, 9600, 9870], AUTO);
    expect(zero).toBe(false);
    expect([at(9500), at(9900)]).toEqual([40, 360]);
  });

  it("has zero where the way comes near to it, goes through it or somebody asked for it", () => {
    expect(scaleOf([100, 140], AUTO).zero).toBe(false);
    expect(scaleOf([100, 160], AUTO).zero).toBe(true);
    expect(scaleOf([-5, 9500], AUTO).zero).toBe(true);
    expect(scaleOf([-9500, -9900], AUTO).zero).toBe(false);
    const always = scaleOf([9500, 9900], { ...AUTO, fromZero: "always" });
    expect([always.zero, always.at(0), always.at(9900)]).toEqual([true, 40, 360]);
    expect(scaleOf([100, 160], { ...AUTO, fromZero: "never" }).zero).toBe(false);
    // Under zero and over it there is no way to leave it out.
    expect(scaleOf([-10, 10], { ...AUTO, fromZero: "never" }).zero).toBe(true);
    const under = scaleOf([-100, -20], AUTO);
    expect([under.at(-100), under.at(0)]).toEqual([40, 360]);
  });

  it("marks round figures that fit, and only the ones that are inside", () => {
    const { marks, at } = scaleOf([9500, 9900], AUTO);
    expect(marks).toEqual([9500, 9600, 9700, 9800, 9900]);
    for (const mark of marks) {
      expect(at(mark)).toBeGreaterThanOrEqual(0);
      expect(at(mark)).toBeLessThanOrEqual(400);
    }
    expect(scaleOf([0, 0.7], AUTO).marks).toEqual([0, 0.2, 0.4, 0.6]);
    expect(scaleOf([-30, 650], AUTO).marks).toEqual([0, 200, 400, 600]);
    expect(Object.is(scaleOf([-30, 650], AUTO).marks[0], -0)).toBe(false);
  });

  it("puts what did not move in the middle", () => {
    expect(scaleOf([50, 50], AUTO).at(50)).toBe(200);
    expect(scaleOf([0, 0], AUTO).at(0)).toBeGreaterThan(0);
    for (const level of [0, 50]) {
      const { marks } = scaleOf([level], AUTO);
      expect(marks.length).toBeGreaterThan(0);
      expect(marks.every(Number.isFinite)).toBe(true);
    }
  });
});
