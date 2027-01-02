import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { dotsOf } from "./dots";
import { FOOT, type Frame, frameOf, HEAD, reach, stepsOf } from "./frame";
import { labelsOf } from "./labels";
import { isLoud } from "./read";
import { following, knownOf, pointsOf, roomOf } from "./testing";

const SIZES = [
  [316, 220],
  [480, 300],
  [662, 356],
  [1200, 640],
] as const;

const drawnWith = (
  main: WidgetResult,
  [width, height]: readonly [number, number],
  options: unknown = {},
) => {
  const known = knownOf(main, options);
  const { reading, chosen, loud } = known;
  const { inset, widthOf } = roomOf(width);
  const frame = frameOf({ ...known, width, height, inset, toEdge: false, widthOf });
  const dots = dotsOf(frame, {
    size: chosen.size,
    isLoud: (point) => isLoud(reading, chosen.star, point),
    isLit: () => true,
    hueOf: () => "ink",
  });
  const labels = labelsOf({
    ...known,
    frame,
    loud,
    asked: null,
    searched: [],
    radius: dots.loudRadius,
    heaped: dots.heaped,
    small: width < 520,
    widthOf,
  });
  return { ...known, frame, labels, widthOf };
};

const DATA: Readonly<Record<string, WidgetResult>> = {
  one: pointsOf([["Alone", "Town", 3, 4]]),
  two: pointsOf([
    ["A", "Town", 3, 4],
    ["B", "Town", 5, 9],
  ]),
  ten: pointsOf(following(10)),
  many: pointsOf(following(169)),
  "below zero": pointsOf(
    following(60).map(([who, kind, x, y]) => [who, kind, Number(x) - 3000, -Number(y)]),
  ),
  "all the same": pointsOf(Array.from({ length: 40 }, (_, at) => [`Same ${at}`, "Town", 12, 7])),
  "the same across": pointsOf(Array.from({ length: 40 }, (_, at) => [`Up ${at}`, "Town", 12, at])),
  "all zero": pointsOf(Array.from({ length: 35 }, (_, at) => [`Zero ${at}`, "Town", 0, 0])),
};

const isInside = ({ left, right, top, bottom }: Frame, x: number, y: number) =>
  x >= left - 0.01 && x <= right + 0.01 && y >= top - 0.01 && y <= bottom + 0.01;

describe("where everything goes", () => {
  it("is inside the drawing, whatever the data is and however large it is", () => {
    for (const [name, main] of Object.entries(DATA)) {
      for (const size of SIZES) {
        for (const normal of ["follow", "center", "corners", "none"]) {
          const { frame } = drawnWith(main, size, { normal });
          for (const { x, y } of frame.marks)
            expect([name, isInside(frame, x, y)]).toEqual([name, true]);
          expect(frame.top).toBeGreaterThanOrEqual(HEAD);
          expect(frame.bottom).toBe(size[1] - FOOT);
        }
      }
    }
  });

  it("has figures in its axes that are told apart and do not run into each other", () => {
    for (const main of Object.values(DATA)) {
      for (const size of SIZES) {
        const { frame, widthOf } = drawnWith(main, size);
        expect(frame.xTicks.length).toBeGreaterThan(0);
        expect(new Set(frame.xTicks.map(({ text }) => text)).size).toBe(frame.xTicks.length);
        frame.xTicks.slice(1).forEach(({ at, text }, index) => {
          const before = frame.xTicks[index];
          if (!before) return;
          expect(at - widthOf(text) / 2).toBeGreaterThan(before.at + widthOf(before.text) / 2);
        });
      }
    }
  });

  it("does not let a few that are very far take the room of the others", () => {
    const near = Array.from({ length: 100 }, (_, at) => 10 + (at % 20));
    expect(reach([...near, 5000])).toEqual([10, 29]);
    expect(reach([...near, 31])).toEqual([10, 31]);
    // With few of them, none is far: that is where they are.
    expect(reach([1, 2, 3, 5000])).toEqual([1, 5000]);
    expect(reach([7, 7, 7])).toEqual([7, 7]);

    const rows = following(80);
    const far = pointsOf([...rows, ["Far", "Town", 2_000_000, 200]]);
    const { frame } = drawnWith(far, [662, 356]);
    const mark = frame.marks.find(({ point }) => point.name === "Far");
    expect(mark?.edge).toBe("right");
    expect(frame.marks.filter(({ edge }) => edge === "right")).toHaveLength(1);
    expect(frame.marks.filter(({ edge }) => edge === "left")).toHaveLength(0);
  });

  it("puts them in their place when a line for each one takes more than their own axis would", () => {
    const rows = following(120).map(([who, kind, x], at) => [who, kind, x, at % 13]);
    const out = (counts: number, high: number) =>
      drawnWith(
        // All at the same place across: no two of them fit in the same line.
        pointsOf([
          ...rows,
          ...Array.from({ length: counts }, (_, at) => [`Out ${at}`, "Town", 1000, high]),
        ]),
        [480, 300],
      ).frame.marks.filter(({ edge }) => edge === "top").length;
    expect(out(1, 400)).toBe(1);
    expect(out(4, 24)).toBe(0);
    expect(out(4, 400)).toBe(4);
  });

  it("goes by round figures, or by times", () => {
    expect(stepsOf(3, 47, 5, "even").map(({ value }) => value)).toEqual([10, 20, 30, 40]);
    expect(stepsOf(-0.3, 0.3, 3, "even").map(({ value }) => value)).toEqual([-0.2, 0, 0.2]);
    expect(stepsOf(1, 4, 6, "times").map(({ value }) => value)).toEqual([
      10, 30, 100, 300, 1000, 3000, 10_000,
    ]);
  });
});

describe("what is written over the drawing", () => {
  it("covers nothing else that is written, and is not cut by the edges", () => {
    for (const [name, main] of Object.entries(DATA)) {
      for (const size of SIZES) {
        for (const normal of ["follow", "center", "corners"]) {
          const { labels } = drawnWith(main, size, { normal });
          const boxes = labels.labels.map(({ box }) => box);
          boxes.forEach((a, at) => {
            expect([name, a[0] >= 0, a[2] <= size[0]]).toEqual([name, true, true]);
            for (const b of boxes.slice(at + 1)) {
              const isOver = a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
              expect([name, normal, size, isOver]).toEqual([name, normal, size, false]);
            }
          });
        }
      }
    }
  });

  it("is of the ones that go out, and no more than what was asked for", () => {
    // Six out of it, and none so far that the drawing ends before.
    const rows = following(169).map(([who, kind, x, y], at) => [
      who,
      kind,
      x,
      Number(y) + (at % 28 === 10 ? 40 : 0) - (at === 3 ? 60 : 0),
    ]);
    const named = (options: unknown) => {
      const { labels, loud } = drawnWith(pointsOf(rows), [1200, 640], options);
      // One at the edge is not where it says: which one it is is always said.
      const out = labels.labels.filter(({ loud: isOut, mark }) => isOut && !mark.edge);
      for (const { mark } of out) expect(loud).toContain(mark.point);
      return out.length;
    };
    expect(named({})).toBeGreaterThan(2);
    expect(named({ maxLabels: 2 })).toBe(2);
    expect(named({ labels: "none" })).toBe(0);
  });
});
