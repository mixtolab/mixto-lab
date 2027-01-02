import { arrange } from "@mixto/widgets-kit/parts/reading";
import { type Given, measure, read } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { type Form, holeOf, hoopOf, slice } from "./hoop";
import { sizeFor } from "./sizes";

const LOANS: Given = {
  compared: true,
  rows: [
    ["Central", 600, 700],
    ["Harbour", 300, 250],
    ["Mobile", 100, 0],
  ],
  whole: [1000, 1000],
};
function hoop(
  given: Given,
  { form = "donut", moves = true, halves = false, writes = false, side = 200 } = {} as Partial<{
    form: Form;
    moves: boolean;
    halves: boolean;
    writes: boolean;
    side: number;
  }>,
) {
  const reading = read(given);
  const { shown } = arrange(reading, { limit: 20, order: "largest", nameOf: () => "" });
  const size = sizeFor(side, 4);
  const drawn = hoopOf(reading, shown, { form, size, thickness: "medium", writes, moves, halves });
  const of = (name: string) => {
    const piece = drawn.pieces.find(({ part }) => part.name === name || part.key === name);
    if (!piece) throw new Error(`no ${name}`);
    return piece;
  };
  return { ...drawn, of };
}

describe("the hoop", () => {
  it("goes all the way around, each part after the one before", () => {
    const { pieces } = hoop(LOANS);
    expect(pieces[0]?.from).toBe(0);
    expect(pieces.at(-1)?.to).toBeCloseTo(1);
    for (const [at, piece] of pieces.entries()) {
      expect(piece.from).toBeCloseTo(pieces[at - 1]?.to ?? 0);
    }
  });

  it("says what moved it: what came is strong, what went away is an empty stretch", () => {
    const { of } = hoop(LOANS);
    const [central, harbour, mobile] = [of("Central"), of("Harbour"), of("Mobile")];
    expect(central).toMatchObject({ added: "" });
    expect(central.lost).not.toBe("");
    expect(harbour.added).not.toBe("");
    expect(harbour.lost).toBe("");
    // It was not there: all of it came.
    expect(mobile.added).not.toBe("");
    // Each one takes the larger of its two figures.
    const [all, size] = [700 + 300 + 100 + 50, (one: typeof central) => one.to - one.from];
    expect(size(central)).toBeCloseTo(700 / all);
    expect(size(harbour)).toBeCloseTo(300 / all);
  });

  it("keeps the place of what is gone, without anything in it", () => {
    const { of } = hoop(LOANS);
    expect(of("gone").had).toBe("");
    expect(of("gone").lost).not.toBe("");
  });

  it("with nothing to compare, or if it was not asked for, only says its parts", () => {
    const rows = LOANS.rows.map(([name, now]) => [name, now]);
    for (const seen of [hoop({ rows }), hoop(LOANS, { moves: false })]) {
      expect(seen.pieces.every(({ added, lost }) => added === "" && lost === "")).toBe(true);
      expect(seen.of("Central").to - seen.of("Central").from).toBeCloseTo(0.6);
    }
  });

  it("says which ones make half of it", () => {
    const rows = [40, 30, 20, 10].map((value, at) => [`p${at}`, value]);
    const { pieces } = hoop({ rows }, { halves: true });
    expect(pieces.map(({ strong }) => strong)).toEqual([true, true, false, false]);
  });

  it("is twice as large in the same height when it is half of it", () => {
    const half = hoop(LOANS, { form: "half", side: 200 });
    expect(half.height).toBe(104);
    expect(half.width).toBe(200);
    expect(half.hole).toBe(
      holeOf(200, { form: "donut", adds: true, thickness: "medium", writes: false }),
    );
  });

  it("has no hole when it is a pie", () => {
    expect(hoop(LOANS, { form: "pie" }).hole).toBe(0);
  });
});

describe("what does not add up", () => {
  const rates: Given = {
    value: measure("open", { agg: "avg", type: "decimal", format: "percent" }),
    rows: [
      ["Central", 0.9],
      ["Harbour", 0.6],
      ["Mobile", 0.3],
    ],
    whole: [0.6],
  };

  it("takes no share: every part is as wide, and a line says the figure of all", () => {
    const { pieces, line, of } = hoop(rates);
    const wide = pieces.map(({ from, to }) => to - from);
    expect(Math.max(...wide) - Math.min(...wide)).toBeLessThan(1e-9);
    expect(line).not.toBeNull();
    expect(of("Central").added).not.toBe("");
    expect(of("Mobile").added).toBe("");
    expect(hoop(LOANS).line).toBeNull();
  });
});

it("a stretch too short to be seen is not drawn, and one alone closes the hoop", () => {
  expect(slice(50, 90, 0, 0.001, 3)).toBe("");
  expect(slice(50, 90, 0, Math.PI * 2, 0).match(/M/g)).toHaveLength(2);
  expect(hoop({ rows: [["Only", 5]] }).of("Only").had).not.toBe("");
});

it("rounds the corners of a stretch without taking it out of its edges", () => {
  const numbers = (d: string) =>
    [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)(?=[A-Z ]|$)/g)].map(([, x, y]) =>
      Math.hypot(Number(x), Number(y)),
    );
  const square = slice(50, 90, 0, 1, 4);
  const round = slice(50, 90, 0, 1, 4, 3);
  expect(square).not.toBe(round);
  expect(round.match(/Q/g)).toHaveLength(4);
  const reached = numbers(round.replace(/A[\d.]+ [\d.]+ 0 [01] [01] /g, "L"));
  expect(Math.max(...reached)).toBeLessThanOrEqual(90.01);
  expect(Math.min(...reached)).toBeGreaterThanOrEqual(49.99);
});

it("opens with a stroke of a space unit, as wide as the hoop once it is scaled", () => {
  const { sweep, width, hole } = hoop(LOANS);
  expect(sweep.scale * 4).toBeGreaterThan(width / 2 - hole);
  const [, start] = /^M0 (-?[\d.]+)/.exec(sweep.d) ?? [];
  const middle = -Number(start) * sweep.scale;
  expect(middle - sweep.scale * 2).toBeLessThan(hole);
  expect(middle + sweep.scale * 2).toBeGreaterThan(width / 2);
});
