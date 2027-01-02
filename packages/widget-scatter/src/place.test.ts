import { describe, expect, it } from "vitest";
import type { Box } from "./frame";
import { cardPlace, type Kept } from "./place";

const WITHIN: Box = [0, -60, 360, 340];
const CARD = [230, 130] as const;
const meets = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const around = (x: number, y: number, by = 8): Box => [x - by, y - by, x + by, y + by];
const placed = (x: number, y: number, kept: readonly Kept[], within = WITHIN): Box => {
  const [left, top] = cardPlace({ at: [x, y], card: CARD, within, kept });
  return [left, top, left + CARD[0], top + CARD[1]];
};

describe("where what is said of a point goes", () => {
  it("is never over the point, wherever it is, and never out of the piece", () => {
    for (let x = 10; x <= 350; x += 17) {
      for (let y = 10; y <= 270; y += 13) {
        const own = around(x, y);
        const box = placed(x, y, [{ box: own, weight: 100 }]);
        expect(meets(box, own), `${x},${y}`).toBe(false);
        expect(box[0]).toBeGreaterThanOrEqual(0);
        expect(box[2]).toBeLessThanOrEqual(360);
        expect(box[1]).toBeGreaterThanOrEqual(-60);
        expect(box[3]).toBeLessThanOrEqual(340);
      }
    }
  });

  it("leaves its name and that of the one beside it to be read", () => {
    const [x, y] = [180, 120];
    const names: Box[] = [
      [190, 110, 300, 126],
      [60, 140, 170, 156],
    ];
    const box = placed(x, y, [
      { box: around(x, y), weight: 100 },
      ...names.map((name) => ({ box: name, weight: 10 })),
    ]);
    for (const name of names) expect(meets(box, name)).toBe(false);
  });

  it("is beside it when nothing is in the way", () => {
    const wide: Box = [0, 0, 1200, 400];
    const [left, top, , bottom] = placed(300, 200, [{ box: around(300, 200), weight: 100 }], wide);
    expect(left).toBeGreaterThan(300);
    expect(left).toBeLessThan(330);
    expect(top).toBeLessThan(200);
    expect(bottom).toBeGreaterThan(200);
  });
});
