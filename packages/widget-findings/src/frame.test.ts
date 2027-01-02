import { describe, expect, it } from "vitest";
import { type Frame, type FrameSayer, frameOf, ticksOf } from "./frame";
import type { News } from "./news";
import { type FindingsOptions, readOptions } from "./options";
import { datesFrom, knownOf, resultOf } from "./testing";

const SAY: FrameSayer = {
  measured: ({ values }, at) => `${values[at]}`,
  goal: ({ goals }, at) => `Goal ${goals[at]}`,
  change: (value) => `${value > 0 ? "+" : ""}${value}`,
  ticks: () => (value) => `${value}`,
  tick: (at) => `t${at}`,
  year: () => "2026",
  now: "now",
  on: (at) => `in t${at}`,
  name: ({ who }) => `${who}`,
  span: ({ size }) => `${size} times`,
  missing: "No data",
};
const RISES = [60, 90, 70, 72, 71, 74, 70, 73, 71, 75, 72, 110];

function made(
  values: readonly (number | null)[],
  {
    goals,
    kind,
    width = 900,
    height = 200,
    others = {},
    options = {},
    chosen,
  }: {
    goals?: number;
    kind?: News["kind"];
    width?: number;
    height?: number;
    others?: Record<string, readonly number[]>;
    options?: Partial<FindingsOptions>;
    /** The days that were chosen, when it looks before them. */
    chosen?: { from: string; to: string };
  } = {},
): Frame {
  const main = resultOf(
    { A: values, ...others },
    {
      dates: datesFrom("2026-01-01", 12),
      ...(goals === undefined ? {} : { goals: { A: goals } }),
      ...(chosen ? { more: { before: { current: chosen, from: "2026-01-01" } } } : {}),
    },
  );
  const { reading } = knownOf(main, { often: "more" });
  const one = reading.series.find(({ who }) => who === "A");
  if (!one) throw new Error("It is not there.");
  const news = one.news.find((other) => kind === undefined || other.kind === kind) ?? null;
  return frameOf({
    one,
    news,
    times: reading.times,
    chosen: { ...readOptions({}), ...options },
    say: SAY,
    width,
    height,
    inset: 14,
    widthOf: (text) => text.length * 7,
  });
}
const textsOf = ({ labels }: Frame) => labels.map(({ text }) => text);
const boxOf = ({ x, y, text }: Frame["labels"][number]) =>
  [x, y - 11, x + text.length * 7, y + 3] as const;

describe("the drawing of what happened", () => {
  it("has its window from the last time something like it happened until now", () => {
    const frame = made(RISES, { kind: "highest" });
    expect(frame.window).toEqual({
      from: Math.round(frame.x(0) * 10) / 10,
      to: Math.round(frame.x(11) * 10) / 10,
    });
    const other = made([60, 90, 70, 72, 120, 74, 70, 73, 71, 75, 72, 110], { kind: "highest" });
    expect(other.window?.from).toBeCloseTo(other.x(4), 0);
    expect(textsOf(other)).toEqual(expect.arrayContaining(["6 times", "110", "120 in t4"]));
    expect(other.rings).toHaveLength(1);
    expect(other.level).toMatch(/^M[\d.]+ [\d.]+H/);
  });

  it("marks the step that was the largest, and the one before that got as far", () => {
    const { steps, labels } = made(RISES, { kind: "rise" });
    expect(steps.map(({ isNow }) => isNow)).toEqual([true, false]);
    expect(labels.map(({ text }) => text)).toEqual(
      expect.arrayContaining(["+38", "+30 in t1", "110"]),
    );
  });

  it("marks each of those in a row", () => {
    const frame = made([80, 70, 82, 71, 80, 72, 84, 70, 75, 81, 88, 96], { kind: "up" });
    expect(frame.steps).toHaveLength(4);
    expect(textsOf(frame)).toEqual(expect.arrayContaining(["+5", "+6", "+7", "+8"]));
  });

  it("leaves what is not whole apart from the line: joined to it, it would look like a fall", () => {
    const linesOf = ({ line }: Frame) => line.split("M").map((part) => part.split("L").length);
    const whole = made(RISES, { chosen: { from: "2026-12-01", to: "2026-12-31" } });
    expect(linesOf(whole)).toEqual([1, 12]);
    const part = made(RISES, { chosen: { from: "2026-12-01", to: "2026-12-15" } });
    expect(linesOf(part)).toEqual([1, 11, 1]);
    // It is seen all the same, with its figure.
    expect(part.now).toEqual(whole.now);
    expect(textsOf(part)).toContain("110");
  });

  it("joins it with what it is compared with when that is not the one before", () => {
    const main = resultOf(
      { A: [10, 12, 11, 12, 10, 12, 11, 12, 10, 12, 11, 12, 11, 13, 12, 13, 11, 13, 12, 40] },
      { dates: datesFrom("2025-01-01", 20) },
    );
    const { reading } = knownOf(main, { against: "year", often: "more" });
    const [one] = reading.series;
    if (!one) throw new Error("It is not there.");
    const frame = frameOf({
      one,
      news: one.news.find(({ kind }) => kind === "rise") ?? null,
      times: reading.times,
      chosen: readOptions({}),
      say: SAY,
      width: 900,
      height: 200,
      inset: 14,
      widthOf: (text) => text.length * 7,
    });
    expect(frame.steps).toEqual([]);
    expect(frame.reach).toMatch(/^M[\d.]+ [\d.]+H[\d.]+V[\d.]+$/);
  });

  it("leaves its place to the figure that did not come", () => {
    const frame = made([...RISES.slice(0, 11), null], { others: { B: RISES }, kind: "gone" });
    expect(frame.gone).not.toBeNull();
    expect(frame.now).toBeNull();
    expect(frame.window).toBeNull();
    expect(textsOf(frame)).toContain("No data");
  });

  it("breaks the line where there is no figure, and does not join over it", () => {
    const frame = made([60, 90, null, 72, 71, 74, 70, 73, 71, 75, 72, 110]);
    expect(frame.line.match(/M/g)).toHaveLength(2);
  });

  it("writes the goal, and tells which times did not meet it", () => {
    const frame = made([60, 90, 70, 72, 71, 74, 70, 73, 71, 75, 72, 99], {
      goals: 80,
      kind: "reached",
    });
    expect(textsOf(frame)).toContain("Goal 80");
    expect(frame.goals.map(({ met }) => met).filter(Boolean)).toHaveLength(2);
    expect(made(RISES, { goals: 80, options: { showGoal: false } }).goal).toBe("");
  });

  it("writes nothing over anything else, nor out of the drawing", () => {
    for (const width of [330, 520, 900, 1400]) {
      for (const height of [110, 160, 320]) {
        for (const kind of ["highest", "rise", "missed", "reached"] as const) {
          const frame = made(RISES, { goals: 75, width, height, kind });
          const boxes = frame.labels.map(boxOf);
          for (const [at, [left, top, right, bottom]] of boxes.entries()) {
            expect(left).toBeGreaterThanOrEqual(0);
            expect(right).toBeLessThanOrEqual(width);
            expect(top).toBeGreaterThanOrEqual(0);
            expect(bottom).toBeLessThanOrEqual(height);
            for (const other of boxes.slice(at + 1)) {
              const isOver =
                left < other[2] && right > other[0] && top < other[3] && bottom > other[1];
              expect(isOver, `${width}×${height} ${kind}`).toBe(false);
            }
          }
        }
      }
    }
  });

  it("starts at zero what never goes under it, and not what is far from it", () => {
    expect(made([0.5, 9, 3, 4, 5, 4, 3, 4, 5, 3, 4, 8]).grid.map(({ text }) => text)).toContain(
      "0",
    );
    expect(made(RISES).grid.map(({ text }) => text)).not.toContain("0");
    expect(made(RISES, { options: { showGrid: false } }).grid).toEqual([]);
  });

  it("draws those that are all the same in the middle", () => {
    const frame = made(Array.from({ length: 12 }, () => 4));
    expect(frame.line).not.toMatch(/NaN|Infinity/);
    expect(frame.now?.y).toBeGreaterThan(frame.top);
    expect(frame.now?.y).toBeLessThan(frame.bottom);
  });
});

describe("the figures of the scale", () => {
  it("are round ones, and about as many as asked", () => {
    expect(ticksOf(0, 100, 4)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(ticksOf(-12, 31, 3)).toEqual([-10, 0, 10, 20, 30]);
    expect(ticksOf(3, 3, 3)).toEqual([]);
    expect(ticksOf(0, Number.POSITIVE_INFINITY, 3)).toEqual([]);
  });
});
