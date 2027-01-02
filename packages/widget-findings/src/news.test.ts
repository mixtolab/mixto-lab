import { describe, expect, it } from "vitest";
import { type Given, ranked, reachOf, type Series, seriesOf, toldOf } from "./news";
import { type GoalIs, NEWS } from "./options";
import { proofOf } from "./proof";

const given = (values: Given["values"], goal: number | null = null, at = 0): Given => ({
  who: `n${at}`,
  at,
  row: at,
  values,
  raw: values,
  goals: values.map(() => goal),
  rawGoals: values.map(() => goal),
});
const before = (values: readonly unknown[], back = 1) =>
  values.map((_, at) => (at < back ? null : at - back));
const read = (
  values: Given["values"],
  {
    goal = null,
    goalIs = "reach",
    back = 1,
  }: { goal?: number | null; goalIs?: GoalIs; back?: number } = {},
): Series => seriesOf(given(values, goal), { base: before(values, back), goalIs });
const all = new Set(NEWS);
const first = (one: Series, often = 0.25) => toldOf(one, often, all)[0];
const said = (one: Series) => toldOf(one, 0.25, all).map(({ kind, size }) => `${kind} ${size}`);

/** It goes up and down around a hundred, and nothing in it is worth telling. */
const CALM = [100, 104, 99, 103, 98, 105, 99, 104, 101, 103, 99, 102];

describe("what happened the last time", () => {
  it("counts how far back another one as high, or as low, is", () => {
    expect(reachOf([3, 1, 2, null, 5, 5], 1)).toEqual([0, 0, 1, 0, 3, 0]);
    expect(reachOf([3, 1, 2, null, 0], -1)).toEqual([0, 1, 0, 0, 3]);
  });

  it("tells nothing when nothing is out of the ordinary", () => {
    expect(said(read(CALM))).toEqual([]);
    expect(said(read([4, 4]))).toEqual([]);
    expect(said(read([]))).toEqual([]);
  });

  it("tells the highest and the lowest in a long time, and if it is of them all", () => {
    expect(first(read([...CALM, 130]))).toMatchObject({ kind: "highest", size: 12, all: true });
    expect(first(read([150, ...CALM, 130]))).toMatchObject({
      kind: "highest",
      size: 12,
      all: false,
    });
    expect(first(read([...CALM, 70]))?.kind).toBe("lowest");
  });

  it("does not tell of what always goes up that it is at its highest", () => {
    const growing = Array.from({ length: 30 }, (_, at) => 100 + at * 3 + (at % 2));
    expect(said(read(growing))).toEqual([]);
  });

  it("tells the largest change, though the level is an ordinary one", () => {
    const high = [200, 204, 198, 203, 199, 205, 150, 152, 149, 153, 148, 151, 203];
    expect(first(read(high))).toMatchObject({ kind: "rise", size: 11, all: true });
  });

  it("tells several in a row, and the one that ends them", () => {
    expect(said(read([...CALM, 103, 104, 104.5]))).toContain("up 4");
    expect(said(read([...CALM, 103, 104, 104.5, 101]))).toContain("broke 4");
    expect(said(read([...CALM, 101, 100, 99, 103]))).toContain("back 3");
  });

  it("does not count that it goes on going up as rising after falling", () => {
    // Only the turn itself is one: here it turned once, a while ago, and it kept on.
    const turned = [100, 99, 98, 97, 101, 102, 103, 104, 105, 103, 102, 101, 104];
    const back = read(turned).news.find(({ kind }) => kind === "back");
    expect(back).toMatchObject({ size: 3 });
    expect(back?.often).toBe(1 / 8);
  });

  it("tells a figure that stopped moving, one that is missing and one that is new", () => {
    expect(first(read([...CALM, 104, 104, 104]))).toMatchObject({ kind: "still", size: 3 });
    expect(first(read([...CALM, null]))?.kind).toBe("gone");
    expect(first(read([null, null, null, null, 9]))).toMatchObject({ kind: "new", size: 4 });
    // One that comes every now and then is not missing.
    expect(said(read([1, null, null, 3, null, null, 5, null]))).toEqual([]);
  });

  it("counts in a row against a year before as each one over its own", () => {
    const years = [10, 20, 30, 40, 50, 12, 21, 33, 44, 55];
    expect(read(years, { back: 5 }).news.find(({ kind }) => kind === "up")).toMatchObject({
      size: 5,
      rare: 0.5 ** 5,
    });
  });
});

describe("against its goal", () => {
  it("tells who met it again, who stopped meeting it and for how long", () => {
    expect(said(read([9, 9, 12, 9, 9, 9, 9, 9, 11], { goal: 10 }))).toContain("reached 5");
    expect(said(read([11, 12, 11, 12, 11, 12, 11, 12, 9], { goal: 10 }))).toContain("missed 8");
    expect(said(read([11, 12, 11, 12, 9, 8, 9], { goal: 10 }))).toContain("missing 3");
    expect(said(read([11, 12, 11], { goal: 10 }))).toEqual(["always 3"]);
    expect(said(read([1, 2, 1], { goal: 10 }))).toEqual(["never 3"]);
  });

  it("tells two in a row of whoever that seldom happens to, and not of the others", () => {
    const twice = (values: readonly number[]) => said(read([...values, 9, 9], { goal: 10 }));
    expect(twice([11, 12, 11, 12, 11, 12, 11, 12])).toContain("missing 2");
    expect(twice([9, 9, 11, 9, 9, 11, 12, 11])).toEqual([]);
  });

  it("is seldom that it meets it again after missing it for long, however often it meets it", () => {
    const usual = [11, 12, 11, 12, 11, 12, 11, 12, 11];
    const reached = (values: readonly number[]) =>
      read(values, { goal: 10 }).news.find(({ kind }) => kind === "reached")?.often;
    expect(reached([...usual, 9, 9, 9, 9, 11])).toBe(1 / 14);
    // Missing it once in a while and going back to how it always is happens to it all the time.
    expect(reached([...usual, 9, 11])).toBe(10 / 11);
  });

  it("is the other way round if it is not to be gone over", () => {
    expect(said(read([1, 2, 1], { goal: 10, goalIs: "stay" }))).toEqual(["always 3"]);
    expect(said(read([10, 2, 10], { goal: 10, goalIs: "stay" }))).toEqual(["always 3"]);
  });

  it("says nothing of a goal set only once or twice", () => {
    expect(said(read([11, 12], { goal: 10 }))).toEqual([]);
  });
});

describe("who is the first", () => {
  const among = (each: readonly Given["values"][]) =>
    ranked(
      each.map((values, at) =>
        seriesOf(given(values, null, at), { base: before(values), goalIs: "reach" }),
      ),
    );

  it("tells who got there, and whose place it was", () => {
    const [a, b] = among([
      [5, 5.1, 5, 5.2, 5, 5.1, 5, 5.2, 4.4],
      [4, 4.1, 4, 4.2, 4, 4.1, 4, 4.2, 4.5],
      [1, 1.1, 1, 1.2, 1, 1.1, 1, 1.2, 1],
    ]);
    const news = b?.news.find(({ kind }) => kind === "first");
    expect(news).toMatchObject({ size: 8, all: true });
    expect(news?.from?.who).toBe(a?.who);
    expect([a?.rank, b?.rank]).toEqual([2, 1]);
  });

  it("does not tell it between two, where one always is, nor when two are at the same height", () => {
    expect(
      among([
        [5, 5, 1],
        [4, 4, 4],
      ]).flatMap(({ news }) => news.map(({ kind }) => kind)),
    ).not.toContain("first");
    const tied = among([
      [5, 5, 4],
      [4, 4, 4],
      [1, 1, 1],
    ]);
    expect(tied.flatMap(({ news }) => news.map(({ kind }) => kind))).not.toContain("first");
  });
});

describe("what proves it", () => {
  const proof = (one: Series) => {
    const news = first(one);
    if (!news) throw new Error("There is nothing to prove.");
    return proofOf(one, news);
  };

  it("goes back to the last time that it was as high", () => {
    const one = read([150, ...CALM, 130]);
    expect(proof(one)).toMatchObject({
      from: 1,
      start: 0,
      level: 130,
      other: { at: 0, is: "value" },
    });
  });

  it("is all there is if it never was, with the one that got the closest", () => {
    expect(proof(read([...CALM, 130]))).toMatchObject({ from: 0, other: { at: 5, is: "value" } });
  });

  it("marks the steps of several in a row, and only the last of too many", () => {
    const one = read([...CALM, 103, 104, 105, 106]);
    const up = one.news.find(({ kind }) => kind === "up");
    if (!up) throw new Error("It went up five times.");
    expect(proofOf(one, up).steps).toEqual([15, 14, 13, 12, 11]);
    expect(proofOf(one, { ...up, size: 12 }).steps).toEqual([15]);
  });

  it("marks each time against its goal", () => {
    const one = read([11, 12, 11, 12, 9, 8, 9], { goal: 10 });
    expect(proof(one)).toMatchObject({ from: 4, goal: true });
  });
});
