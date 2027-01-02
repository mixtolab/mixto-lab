import { roomOf } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { placeEnd, placeFigure } from "./place";

const { caption: letter } = roomOf(600, 300).letters;
const text = "+1,234";
const wide = letter.widthOf(text);
const at = { text, letter, lines: [], long: 400, full: true } as const;

describe("where the figure of a stretch goes", () => {
  it("inside it when it is strong and it fits, and beside it when not", () => {
    expect(placeFigure({ ...at, from: 100, to: 200 })).toEqual({
      text,
      x: 150 - wide / 2,
      inside: true,
      fits: true,
    });
    expect(placeFigure({ ...at, from: 100, to: 120 })).toMatchObject({ x: 125, inside: false });
    expect(placeFigure({ ...at, from: 100, to: 200, full: false })).toMatchObject({ x: 205 });
  });

  it("on the side it goes to, or on the other one if it does not fit there", () => {
    expect(placeFigure({ ...at, from: 120, to: 100 }).x).toBeCloseTo(95 - wide);
    expect(placeFigure({ ...at, from: 30, to: 10 }).x).toBe(35);
    expect(placeFigure({ ...at, from: 370, to: 390 }).x).toBeCloseTo(365 - wide);
  });

  it("never under a line that goes through every row", () => {
    for (const line of [112, 126, 140, 160]) {
      const { x } = placeFigure({ ...at, from: 100, to: 110, lines: [line, line + 12] });
      for (const one of [line, line + 12]) expect(one <= x || one >= x + wide).toBe(true);
    }
  });

  it("over a line before over its own stretch, when there is no other room", () => {
    const line = 104 + wide / 2;
    const { x } = placeFigure({
      ...at,
      from: 30,
      to: 100,
      full: false,
      lines: [line],
      long: 110 + wide,
    });
    expect(x).toBe(105);
  });

  it("stays in the drawing even if there is no room for it", () => {
    for (const [from, to] of [
      [5, 35],
      [35, 5],
    ] as const) {
      const { x, fits } = placeFigure({ ...at, from, to, full: false, long: 40 });
      expect(x).toBeGreaterThanOrEqual(0);
      expect(fits).toBe(false);
    }
  });
});

describe("the figure of an end", () => {
  it("goes after its point or its bar, and before it or inside it where it ends", () => {
    expect(placeEnd({ ...at, at: 100, zero: null })).toMatchObject({ x: 109, inside: false });
    expect(placeEnd({ ...at, at: 395, zero: null }).x).toBeCloseTo(386 - wide);
    expect(placeEnd({ ...at, at: 395, zero: 20 })).toMatchObject({ x: 389 - wide, inside: true });
    expect(placeEnd({ ...at, at: 100, zero: 20 })).toMatchObject({ x: 105, inside: false });
  });
});
