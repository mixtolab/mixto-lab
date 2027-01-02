import { describe, expect, it } from "vitest";
import { type Box, squared } from "./squares";

const BOX: Box = { x: 10, y: 20, width: 400, height: 200 };
const SIZES = [50, 30, 20, 12, 8, 5, 3, 1];
const area = ({ width, height }: Box) => width * height;
const ends = ({ x, y, width, height }: Box) => [x + width, y + height] as const;

describe("a surface split in rectangles", () => {
  it.each([1, 1.7, 4])("gives each one as much as it is worth, %s times as wide", (wide) => {
    const boxes = squared(SIZES, BOX, wide);
    const all = SIZES.reduce((sum, size) => sum + size, 0);
    expect(boxes).toHaveLength(SIZES.length);
    for (const [at, box] of boxes.entries()) {
      expect(area(box) / area(BOX)).toBeCloseTo((SIZES[at] ?? 0) / all, 6);
    }
  });

  it("fills it, and none is over another one", () => {
    const boxes = squared(SIZES, BOX, 1.7);
    expect(boxes.reduce((sum, box) => sum + area(box), 0)).toBeCloseTo(area(BOX), 4);
    for (const [at, box] of boxes.entries()) {
      const [right, bottom] = ends(box);
      expect(box.x).toBeGreaterThanOrEqual(BOX.x - 0.001);
      expect(right).toBeLessThanOrEqual(BOX.x + BOX.width + 0.001);
      expect(bottom).toBeLessThanOrEqual(BOX.y + BOX.height + 0.001);
      for (const other of boxes.slice(at + 1)) {
        const [otherRight, otherBottom] = ends(other);
        const wide = Math.min(right, otherRight) - Math.max(box.x, other.x);
        const tall = Math.min(bottom, otherBottom) - Math.max(box.y, other.y);
        expect(Math.min(wide, tall)).toBeLessThan(0.001);
      }
    }
  });

  it("makes them wider than tall, because a name is a line", () => {
    const shape = (wide: number) => {
      const boxes = squared([6, 5, 4, 3, 2, 1], BOX, wide);
      return boxes.reduce((sum, { width, height }) => sum + width / height, 0) / boxes.length;
    };
    expect(shape(2.5)).toBeGreaterThan(shape(1));
  });

  it("leaves nothing for what is worth nothing, and nothing at all without room", () => {
    const [some, none] = squared([4, 0], BOX);
    expect(area(some as Box)).toBeCloseTo(area(BOX), 4);
    expect(area(none as Box)).toBe(0);
    expect(squared([0, 0], BOX).map(area)).toEqual([0, 0]);
    expect(squared([1, 2], { ...BOX, width: 0 }).map(area)).toEqual([0, 0]);
    expect(squared([], BOX)).toEqual([]);
  });
});
