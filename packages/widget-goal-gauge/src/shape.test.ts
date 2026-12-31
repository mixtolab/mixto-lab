import { describe, expect, it } from "vitest";
import { areaOf, between, crossed, lineOf, markOnArc, sector, stretch } from "./shape";

describe("the outlines of a goal", () => {
  it("says where a line crosses another, between two of its places", () => {
    const pairs = crossed([
      { x: 0, a: 0, b: 0 },
      { x: 10, a: 5, b: 15 },
      { x: 20, a: 30, b: 20 },
    ]);
    expect(pairs).toHaveLength(4);
    expect(pairs[2]).toEqual({ x: 15, a: 17.5, b: 17.5 });
  });

  it("cuts what is between two lines where they cross", () => {
    const pieces = between(
      crossed([
        { x: 0, a: 0, b: 0 },
        { x: 10, a: 5, b: 15 },
        { x: 20, a: 30, b: 20 },
        { x: 30, a: 40, b: 30 },
      ]),
    );
    expect(pieces.map(({ over }) => over)).toEqual([false, true]);
    expect(pieces[1]?.places.map(({ x }) => x)).toEqual([15, 20, 30, 30, 20, 15]);
    // One over the other all along: nothing in between.
    expect(
      between([
        { x: 0, a: 1, b: 1 },
        { x: 9, a: 4, b: 4 },
      ]),
    ).toEqual([]);
  });

  it("draws nothing without a length", () => {
    expect(lineOf([])).toBe("");
    expect(
      areaOf([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ]),
    ).toBe("");
    expect(stretch(10, 10, 0, 8)).toBe("");
    expect(sector(0.5, 0.5)).toBe("");
  });

  it("rounds only the ends it is asked to, and never more than half of what there is", () => {
    expect(stretch(0, 20, 0, 8)).toBe("M0 0H20V8H0V0Z");
    expect(stretch(0, 20, 0, 8, { left: 3 }).match(/A3 3/g)).toHaveLength(2);
    expect(stretch(0, 4, 0, 8, { left: 6, right: 6 }).match(/A2 2/g)).toHaveLength(4);
  });

  it("does not leave its arc", () => {
    expect(sector(-1, 2)).toBe(sector(0, 1));
    expect(markOnArc(3)).toBe(markOnArc(1));
  });
});
