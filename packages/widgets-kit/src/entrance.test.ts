import { describe, expect, it } from "vitest";
import {
  arrival,
  countSteps,
  countUp,
  inTime,
  inView,
  rowTurnAt,
  titleShows,
  turnAt,
} from "./entrance";

describe("when the uncovering line reaches a place", () => {
  it("starts at the left edge, ends at the right one and never goes back", () => {
    expect(arrival(0)).toBeCloseTo(0);
    expect(arrival(1)).toBeCloseTo(1);
    const places = Array.from({ length: 21 }, (_, i) => arrival(i / 20));
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it("runs ahead of the clock, because the line brakes as it arrives", () => {
    expect(arrival(0.5)).toBeLessThan(0.25);
  });

  it("keeps what is outside the axis at its edges", () => {
    expect([arrival(-3), arrival(7)]).toEqual([arrival(0), arrival(1)]);
  });
});

describe("whether a cell is seen", () => {
  const cell = (top: number, height: number) => ({ top, bottom: top + height });
  it("not when only its title shows above the bottom menu of a phone", () => {
    expect(inView(cell(745, 330), 844, false)).toBe(false);
    expect(inView(cell(690, 330), 844, false)).toBe(true);
  });
  it("one taller than the screen, when it takes a part of the screen", () => {
    expect(inView(cell(700, 9000), 844, false)).toBe(false);
    expect(inView(cell(600, 9000), 844, false)).toBe(true);
  });
  it("a small one at the very end of the page, as soon as it is whole", () => {
    expect(inView(cell(790, 50), 844, true)).toBe(true);
  });
  it("not one that already went by above", () => {
    expect(inView(cell(-400, 300), 844, false)).toBe(false);
  });

  it("its title is read from its first 32 px, or with all of it if it is lower", () => {
    expect(titleShows(0, 300)).toBe(false);
    expect(titleShows(1, 300)).toBe(false);
    expect(titleShows(31.6, 300)).toBe(true);
    expect(titleShows(20, 24)).toBe(false);
    expect(titleShows(24, 24)).toBe(true);
    expect(titleShows(0, 0)).toBe(false);
  });
});

describe("the turn of each one", () => {
  it("goes one after the other up to the fourth, and the rest come with it", () => {
    expect([0, 1, 2, 3, 4, 500].map(turnAt)).toEqual([0, 35, 70, 100, 100, 100]);
    expect([0, 1, 2, 3, 4, 500].map(rowTurnAt)).toEqual([0, 30, 60, 90, 90, 90]);
  });
});

describe("everything ends before a second", () => {
  it("a late turn comes sooner, and one that is in time is left alone", () => {
    expect(inTime(900, 520)).toBe(460);
    expect(inTime(100, 520)).toBe(100);
    expect(inTime(5, 2000)).toBe(0);
  });
});

describe("what a figure says on its way", () => {
  const money = (value: unknown) => `$${Number(value).toLocaleString("en-US")}`;
  const short = (value: unknown) =>
    Number(value) >= 1e6 ? `${Number(value) / 1e6} M` : `${Number(value) / 1e3} K`;

  it("ends exactly as it is written, also with more digits than a number holds", () => {
    const raw = "12345678901234567890";
    const write = (value: unknown) => String(value);
    expect(countUp(raw, write)?.(1)).toBe(raw);
  });

  it("invents no decimals in a whole number and no more than the value has", () => {
    expect(countUp(1001, money)?.(0.333)).toBe("$333");
    expect(countUp("56.1", String)?.(0.333)).toBe("18.7");
  });

  it("does not count what is not a number, nor a zero", () => {
    expect([null, undefined, "", "n/a", 0].map((value) => countUp(value, money))).toEqual(
      Array(5).fill(undefined),
    );
  });

  it("never shows a unit or a sign that is not the one it ends with", () => {
    const up = countSteps(countUp(1_200_000, short) as (share: number) => string);
    for (let i = 0; i <= 50; i += 1) expect(up(i / 50)).toMatch(/ M$/);
    const down = countSteps(countUp(-500, String) as (share: number) => string);
    for (let i = 0; i <= 50; i += 1) expect(down(i / 50)).toMatch(/^-/);
  });
});
