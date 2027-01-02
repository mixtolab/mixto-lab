import { describe, expect, it } from "vitest";
import { dice } from "./testing";
import {
  averageOf,
  curved,
  fences,
  medianOf,
  type Place,
  ranksOf,
  straight,
  together,
} from "./usual";

const cloud = (count: number, v: (u: number, chance: number) => number, seed = 7): Place[] => {
  const next = dice(seed);
  return Array.from({ length: count }, () => {
    const u = next() * 100;
    return { u, v: v(u, next() - 0.5) };
  });
};

describe("what is usual", () => {
  it("takes the middle one, and the one between the two in the middle", () => {
    expect(medianOf([9, 1, 5])).toBe(5);
    expect(medianOf([9, 1, 5, 6])).toBe(5.5);
    expect(medianOf([])).toBeNaN();
    expect(averageOf([1, 2, 6])).toBe(3);
  });

  it("goes from the half in the middle, so many times its width at each side", () => {
    expect(fences([0, 1, 2, 3, 4], 0)).toEqual([1, 3]);
    expect(fences([0, 1, 2, 3, 4], 1.5)).toEqual([-2, 6]);
  });

  it("is nothing wide when all of them say the same", () => {
    expect(fences([4, 4, 4, 4], 1.5)).toEqual([4, 4]);
  });

  it("does not leave out whatever is not the same as most", () => {
    // Six of every ten owe nothing: owing one or two is usual too, and owing twenty is not.
    const owed = [...Array(60).fill(0), ...Array(25).fill(1), ...Array(14).fill(2), 20];
    const [, most] = fences(owed, 1.5);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThan(20);
  });

  it("knows whether the two measures go together, and which way", () => {
    expect(together(cloud(80, (u) => u * 3))).toEqual({ up: true, share: 1 });
    expect(together(cloud(80, (u) => -u))).toEqual({ up: false, share: 1 });
    expect(together(cloud(400, (_, chance) => chance))?.share).toBeLessThan(0.56);
    expect(together([{ u: 1, v: 1 }])).toBeNull();
    expect(together(Array.from({ length: 9 }, () => ({ u: 1, v: 1 })))).toBeNull();
  });

  it("is not taken in by rows that repeat every so many, with more than it can compare", () => {
    // Every row of a turn has its own: taking one of every so many would only see one of them.
    for (const turn of [2, 3, 4, 5, 6, 7, 10, 12]) {
      const rows = Array.from({ length: 4000 }, (_, at) => ({
        u: at / 100,
        v: at / 100 + ((at % turn) * 40) / turn,
      }));
      let [same, all] = [0, 0];
      rows.forEach((a, at) => {
        for (const b of rows.slice(at + 1)) {
          all += a.v === b.v ? 0 : 1;
          same += (a.u - b.u) * (a.v - b.v) > 0 ? 1 : 0;
        }
      });
      expect(Math.abs((together(rows)?.share ?? 0) - same / all), `${turn}`).toBeLessThan(0.03);
      if (turn < 5) continue;
      // One of each turn goes another way: the line is that of the others.
      const other = rows.map(({ u }, at) => ({ u, v: at % turn === 0 ? 9 * u : u }));
      expect(straight(other).slope, `${turn}`).toBeLessThan(1.5);
    }
  });

  it("finds the line although one of every five is very far from it", () => {
    const line = straight(cloud(100, (u, chance) => 2 * u + 10 + chance + (u > 80 ? 900 : 0)));
    expect(line.slope).toBeCloseTo(2, 0);
    expect(line.at(50)).toBeGreaterThan(105);
    expect(line.at(50)).toBeLessThan(115);
  });

  it("has a level line when nothing is at a different place across", () => {
    const line = straight([1, 2, 9].map((v) => ({ u: 5, v })));
    expect(line.slope).toBe(0);
    expect(line.at(5)).toBe(2);
  });

  it("follows a curve, and is not taken away by the one that goes out of it", () => {
    const bend = (u: number) => 40 * Math.log10(u + 1);
    const points = cloud(200, (u, chance) => bend(u) + chance * 4);
    const clean = curved(points);
    const moved = curved([...points, { u: 50, v: 5000 }]);
    for (const u of [20, 50, 80]) {
      expect(Math.abs(clean(u) - bend(u))).toBeLessThan(4);
      expect(Math.abs(moved(u) - clean(u))).toBeLessThan(1);
    }
  });

  it("is the same curve with figures as large as an amount or as small as a rate", () => {
    const points = cloud(60, (u, chance) => u + chance * 8);
    const sized = (by: number) => curved(points.map(({ u, v }) => ({ u: u * by, v: v * by })));
    for (const by of [1e9, 1e-6]) {
      expect(sized(by)(50 * by) / by).toBeCloseTo(curved(points)(50), 5);
    }
    // And far from zero, as years are.
    const late = curved(points.map(({ u, v }) => ({ u: u + 1e6, v })));
    expect(late(1e6 + 50)).toBeCloseTo(curved(points)(50), 4);
  });

  it("gives the same place to two that are the same", () => {
    expect(ranksOf([5, 9, 5, 1])).toEqual([2, 1, 2, 4]);
  });
});
