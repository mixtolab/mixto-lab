import { describe, expect, it } from "vitest";
import { type GoalAsked, levelOf, neededIn, runOf, standingOf } from "./pace";

const asked = (more: Partial<GoalAsked>): GoalAsked => ({
  values: [10, 20, 30, null, null, null],
  goals: null,
  goal: 120,
  target: "reach",
  close: "average",
  ...more,
});

describe("a figure against its goal", () => {
  it("says what part is done, what is missing and whether it is met", () => {
    expect(standingOf(90, 120, "reach")).toMatchObject({ share: 0.75, missing: 30, met: false });
    expect(standingOf(132, 120, "reach")).toMatchObject({ missing: -12, met: true });
    // Not going over something is met until it goes over.
    expect(standingOf(90, 120, "limit")?.met).toBe(true);
    expect(standingOf(120, 120, "limit")?.met).toBe(true);
    expect(standingOf(132, 120, "limit")?.met).toBe(false);
    expect(standingOf(0.3, 0.5, "reach")?.missing).toBe(0.2);
  });

  it("is not known without a value or without a goal over zero", () => {
    expect(standingOf(null, 120, "reach")).toBeNull();
    for (const goal of [null, 0, -5]) expect(standingOf(90, goal, "reach")).toBeNull();
  });
});

describe("what adds up along its dates", () => {
  it("compares with an even pace and ends where it goes on like this", () => {
    const run = runOf(asked({}));
    expect(run).toMatchObject({ done: 60, passed: 3, count: 6, missing: 60 });
    expect(run?.run).toEqual([10, 30, 60]);
    expect(run?.even).toEqual([20, 40, 60, 80, 100, 120]);
    // 20 each date, and three to go.
    expect(run?.estimate).toMatchObject({ close: 120, crosses: null });
  });

  it("says what each date had to bring, and what those to come have to", () => {
    const run = runOf(asked({}));
    if (!run) throw new Error("no run");
    const needed = (from: number, to = from) => Math.round(neededIn(run, from, to) * 10) / 10;
    // 120 between 6, then 110 between 5 and 90 between 4; from now on, 60 between 3.
    expect([0, 1, 2, 3, 4, 5].map((at) => needed(at))).toEqual([20, 22, 22.5, 20, 20, 20]);
    // Two together: twice what was missing when they started.
    expect(needed(1, 2)).toBe(44);
    expect(needed(3, 5)).toBe(60);
    const done = runOf(asked({ goal: 50 }));
    expect(done && neededIn(done, 3, 5)).toBe(0);
  });

  it("may look only at the last three, and says how much it may vary", () => {
    const values = [10, 10, 10, 40, 40, 40, null, null];
    const all = runOf(asked({ values, goal: 400 }))?.estimate;
    expect(all?.close).toBe(200);
    expect(all?.range).toEqual({ low: 170, high: 230 });
    expect(runOf(asked({ values, goal: 400, close: "last" }))?.estimate?.close).toBe(230);
    expect(runOf(asked({ values, close: "none" }))?.estimate).toBeNull();
  });

  it("says where it gets to the goal, with the part of its date", () => {
    // 60 done, 20 each one: the 90 are there in the middle of the fifth.
    expect(runOf(asked({ goal: 90 }))?.estimate?.crosses).toBeCloseTo(4.5);
    // It already got there, or it does not.
    expect(runOf(asked({ goal: 50 }))?.estimate?.crosses).toBeNull();
    expect(runOf(asked({ goal: 500 }))?.estimate?.crosses).toBeNull();
  });

  it("does not estimate with one or two dates, nor when none is left", () => {
    expect(runOf(asked({ values: [10, 20, null, null] }))?.estimate).toBeNull();
    expect(runOf(asked({ values: [10, 20, 30] }))?.estimate).toBeNull();
  });

  it("follows the goal of each date when they are not all the same", () => {
    // Half of what was due so far: half of what is still to come.
    const run = runOf(
      asked({ values: [5, 5, 10, null, null], goals: [10, 10, 20, 100, 60], goal: 999 }),
    );
    expect(run).toMatchObject({ goal: 200, done: 20 });
    expect(run?.even).toEqual([10, 20, 40, 140, 200]);
    expect(run?.estimate).toMatchObject({ close: 100, each: [50, 30] });
  });

  it("counts as nothing a date in between without a figure", () => {
    expect(runOf(asked({ values: [10, null, 30, null] }))?.run).toEqual([10, 10, 40]);
    expect(runOf(asked({ values: [null, null] }))).toBeNull();
    expect(runOf(asked({ values: [0, 0, 0, null] }))?.estimate?.close).toBe(0);
  });

  it("adds without the noise of its decimals", () => {
    expect(runOf(asked({ values: [0.1, 0.2, 0.3, null] }))?.run).toEqual([0.1, 0.3, 0.6]);
  });
});

describe("what is looked at one by one", () => {
  it("counts how many met their goal, of those that can be looked at", () => {
    const level = levelOf(asked({ values: [0.8, 0.95, null, 0.9, 0.85, null], goal: 0.9 }));
    expect(level).toMatchObject({ done: 0.85, met: false, reached: 2, looked: 4, passed: 5 });
    expect(level?.hits).toEqual([false, true, null, true, false, null]);
    const limit = levelOf(asked({ values: [3, 5, 8], goal: 5, target: "limit" }));
    expect(limit).toMatchObject({ reached: 2, met: false });
  });

  it("looks at each with its own goal", () => {
    const level = levelOf(asked({ values: [5, 5, 5], goals: [4, 6, null], goal: null }));
    // The last one has no goal: there is nothing to say of now.
    expect(level).toBeNull();
    expect(levelOf(asked({ values: [5, 5], goals: [4, 6] }))).toMatchObject({
      reached: 1,
      goal: 6,
    });
  });
});
