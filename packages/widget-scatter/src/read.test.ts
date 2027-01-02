import { describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, type ScatterOptions } from "./options";
import { cutAt, loudOf, type Names, quadrantOf, readScatter } from "./read";
import { dice, following, measure, pointsOf, resultOf } from "./testing";

const NAMES: Names = {
  label: String,
  group: (value) => String(value ?? "(none)"),
  numbered: (number) => `#${number}`,
  others: "Others",
};
const read = (rows: unknown[][], chosen: Partial<ScatterOptions> = {}) =>
  readScatter(pointsOf(rows), { ...DEFAULT_OPTIONS, ...chosen }, NAMES);
const CORNERS = { normal: "corners" } as const;
const FOUR = [
  ["Alder", "North", 100, "0.10"],
  ["Birch", "North", 300, "0.30"],
  ["Cedar", "South", 100, "0.30"],
  ["Dune", "South", 300, "0.10"],
];

describe("a point per row", () => {
  it("is in its group, with its two measures as numbers and as they came", () => {
    const { points, groups } = read(FOUR);
    expect(points.map(({ name, group, x, y }) => [name, group, x, y])).toEqual([
      ["Alder", 0, 100, 0.1],
      ["Birch", 0, 300, 0.3],
      ["Cedar", 1, 100, 0.3],
      ["Dune", 1, 300, 0.1],
    ]);
    expect(points[0]?.raw).toEqual({ x: 100, y: "0.10" });
    expect(groups.map(({ name, points: own }) => [name, own.length])).toEqual([
      ["North", 2],
      ["South", 2],
    ]);
  });

  it("is called by its number when nothing names it, and has no groups without their column", () => {
    const [x, y] = [measure("visits"), measure("returns")];
    const bare = resultOf(
      [x, y],
      [
        [1, 2],
        [3, 4],
      ],
      { x: ["visits"], y: ["returns"] },
    );
    const { points, groups, columns } = readScatter(bare, DEFAULT_OPTIONS, NAMES);
    expect(points.map(({ name, group }) => [name, group])).toEqual([
      ["#1", -1],
      ["#2", -1],
    ]);
    expect(groups).toEqual([]);
    expect(columns.label).toBeUndefined();
  });

  it("calls the row of the rest what it is", () => {
    const rest = pointsOf(
      [
        ["a", "b", 1, 2],
        [null, null, 90, 80],
      ],
      undefined,
      undefined,
      {
        restRow: 1,
      },
    );
    expect(readScatter(rest, DEFAULT_OPTIONS, NAMES).points[1]?.name).toBe("Others");
  });

  it("is not drawn without one of its measures, and it is counted", () => {
    const { points, skipped, typical } = read([
      ...FOUR,
      ["Elm", "South", null, "0.9"],
      ["Fir", "South", 900, "abc"],
      ["Gum", "South", 900, Number.NaN],
    ]);
    expect(points).toHaveLength(4);
    expect(skipped).toBe(3);
    expect(typical.x).toBe(200);
  });

  it("has no place at zero or under it on an axis by times, which is another thing to say", () => {
    const rows = [
      ["a", "b", 0, 1],
      ["c", "b", -4, 1],
      ["d", "b", 10, 1],
      ["e", "b", null, 1],
    ];
    expect(read(rows, { xScale: "times" })).toMatchObject({ unplaced: 2, skipped: 1 });
    expect(read(rows)).toMatchObject({ unplaced: 0, skipped: 1 });
  });

  it("is not drawn past the cap, and what is usual comes only from those that are", () => {
    const rows = Array.from({ length: 25 }, (_, at) => [`L${at}`, "North", at, at]);
    const { points, hidden, cut } = read(rows, { ...CORNERS, maxPoints: 10 });
    expect([points.length, hidden, cut.x]).toEqual([10, 15, 4.5]);
  });

  it("has its groups in the order their model says, unless they were asked for in another", () => {
    const sizes = ["Small", "Medium", "Large"];
    const names = (groups: readonly string[], ordered?: readonly string[]) => {
      const main = pointsOf(groups.map((group, at) => [`L${at}`, group, at, at]));
      const columns = main.columns.map((one) =>
        one.name === main.slots.group?.[0] && ordered ? { ...one, ordered } : one,
      );
      const { groups: found } = readScatter({ ...main, columns }, DEFAULT_OPTIONS, NAMES);
      return found.map(({ name }) => name);
    };
    const mixed = ["Medium", "Large", "Small", "Medium"];
    expect(names(mixed)).toEqual(["Medium", "Large", "Small"]);
    expect(names(mixed, sizes)).toEqual(sizes);
    expect(names(["Large", "Large", "Medium", "Small"], sizes)).toEqual([
      "Large",
      "Medium",
      "Small",
    ]);
  });

  it("goes with those of the other groups when its own is past the cap", () => {
    const rows = ["A", "B", "C", "D"].map((group, at) => [`L${at}`, group, at, at]);
    const { groups, points } = read(rows, { maxGroups: 3 });
    expect(groups.map(({ name, rest, points: own }) => [name, rest, own.length])).toEqual([
      ["A", false, 1],
      ["B", false, 1],
      ["Others", true, 2],
    ]);
    expect(points.map(({ group }) => group)).toEqual([0, 1, 2, 2]);
  });
});

describe("what one measure makes expect of the other", () => {
  it("tells apart the two that are far from it, which way and by how much", () => {
    const reading = read(following(169));
    expect(reading.kind).toBe("follow");
    const loud = loudOf(reading, "none");
    expect(loud.slice(0, 2).map(({ name, off }) => [name, off])).toEqual([
      ["Library 4", 1],
      ["Library 7", -1],
    ]);
    // It was put 90 over the line.
    expect(loud[0]?.gap).toBeGreaterThan(80);
    expect(loud[0]?.gap).toBeLessThan(100);
    expect(loud.length).toBeLessThan(6);
  });

  it("says nothing of ten, and starts from as many as were asked for", () => {
    const few = read(following(10));
    expect(few.kind).toBe("few");
    expect(few.usual).toEqual([]);
    expect(loudOf(few, "none")).toEqual([]);
    expect(few.points.every(({ expected, gap }) => expected === null && gap === null)).toBe(true);
    expect(read(following(29)).kind).toBe("few");
    expect(read(following(30)).kind).toBe("follow");
    expect(read(following(10), { least: 10 }).kind).toBe("follow");
  });

  it("does not take the crumbs of a calculation for one that goes out", () => {
    const exact = Array.from({ length: 169 }, (_, at) => [`L${at}`, "A", at * 0.1, at * 0.3 + 0.1]);
    const reading = read(exact);
    expect(reading.kind).toBe("follow");
    expect(loudOf(reading, "none")).toEqual([]);
    expect(reading.points.every(({ gap }) => gap === 0)).toBe(true);
  });

  it("has none out when all of them are the same", () => {
    const same = Array.from({ length: 60 }, (_, at) => [`L${at}`, "A", 7, 3]);
    // With a single place across, one measure makes nothing expect of the other.
    expect(read(same).kind).toBe("few");
    const centered = read(same, { normal: "center" });
    expect(centered.kind).toBe("center");
    expect(loudOf(centered, "none")).toEqual([]);
    expect(centered.ties).toBeNull();
  });

  it("holds under zero too", () => {
    const moved = following(80).map(([name, kind, x, y]) => [
      name,
      kind,
      Number(x) - 3000,
      Number(y) - 400,
    ]);
    const [before, after] = [read(following(80)), read(moved)];
    expect(loudOf(after, "none").map(({ name }) => name)).toEqual(
      loudOf(before, "none").map(({ name }) => name),
    );
  });

  it("goes by times when the axis does", () => {
    const next = dice(3);
    const rows = Array.from({ length: 90 }, (_, at) => {
      const x = 10 ** (1 + next() * 4);
      return [`L${at}`, "A", x, 20 + 15 * Math.log10(x) + (next() - 0.5) * 3];
    });
    const { usual } = read(rows, { xScale: "times" });
    expect(usual[0]?.follow?.bends).toBe(false);
    expect(usual[0]?.follow?.slope).toBeCloseTo(15, 0);
    // The same ones, with the same distance for the same amount, follow a curve.
    expect(read(rows).usual[0]?.follow?.bends).toBe(true);
    expect(read(rows, { shape: "line" }).usual[0]?.follow?.bends).toBe(false);
    expect(read(rows, { xScale: "times", shape: "curve" }).usual[0]?.follow?.bends).toBe(true);
  });

  it("is that of each group if it was asked for, and only of those that have enough", () => {
    const rows = [
      ...following(60, 1).map(([name, , x, y]) => [name, "Low", x, y]),
      ...following(60, 1).map(([name, , x, y]) => [`High ${name}`, "High", x, Number(y) + 900]),
      ["Alone", "New", 100, 5000],
    ];
    const reading = read(rows, { whose: "group" });
    expect(reading.usual.map(({ group }) => group)).toEqual([0, 1]);
    expect(reading.points.at(-1)).toMatchObject({ off: 0, gap: null });
    const [low, high] = reading.usual.map(({ follow }) => follow?.at(2000) ?? 0);
    expect((high ?? 0) - (low ?? 0)).toBeGreaterThan(850);
  });

  it("lets more of them in the wider it is", () => {
    const next = dice(11);
    const rows = Array.from({ length: 400 }, (_, at) => {
      const x = next() * 100;
      return [`L${at}`, "A", x, x + (next() + next() + next() - 1.5) ** 3 * 100];
    });
    const out = (band: ScatterOptions["band"]) => loudOf(read(rows, { band }), "none").length;
    expect(out("narrow")).toBeGreaterThan(out("medium"));
    expect(out("medium")).toBeGreaterThan(out("wide"));
  });

  it("reads four thousand before anybody notices", () => {
    const rows = following(4000);
    const from = performance.now();
    const reading = read(rows, { maxPoints: 5000 });
    expect(performance.now() - from).toBeLessThan(1500);
    expect(reading.points).toHaveLength(4000);
    expect(loudOf(reading, "none").length).toBeGreaterThan(1);
  });
});

describe("where most of them are", () => {
  const rows = [
    ...Array.from({ length: 40 }, (_, at) => [`L${at}`, "A", 50 + (at % 7), 20 + (at % 5)]),
    ["Across", "A", 400, 22],
    ["Up", "A", 53, 900],
    ["Both", "A", -300, -500],
  ];

  it("says which measure takes each one out of it", () => {
    const reading = read(rows, { normal: "center" });
    const at = (name: string) => reading.points.find((point) => point.name === name);
    expect(at("Across")).toMatchObject({ off: 1, by: "x", out: { x: 1, y: 0 } });
    expect(at("Up")).toMatchObject({ off: 1, by: "y", out: { x: 0, y: 1 } });
    expect(at("Both")).toMatchObject({ off: -1, out: { x: -1, y: -1 } });
    expect(loudOf(reading, "none").map(({ name }) => name)).toEqual(["Up", "Both", "Across"]);
    expect(at("Up")?.expected).toBeNull();
  });
});

describe("the four parts two lines leave", () => {
  it("splits at the average, at the middle one, at a value set by hand, or not at all", () => {
    expect(cutAt([1, 2, 9], "average", null)).toBe(4);
    expect(cutAt([9, 1, 2], "median", null)).toBe(2);
    expect(cutAt([4, 1, 3, 2], "median", null)).toBe(2.5);
    expect(cutAt([1, 2], "value", 7)).toBe(7);
    expect(cutAt([1, 2], "value", null)).toBeNull();
    expect(cutAt([1, 2], "none", 7)).toBeNull();
    expect(cutAt([], "average", null)).toBeNull();
    expect(cutAt([], "median", null)).toBeNull();
  });

  it("counts one on a line above or to the right", () => {
    expect(quadrantOf(5, 5, 5, 5)).toBe("topRight");
    expect(quadrantOf(4, 5, 5, 5)).toBe("topLeft");
    expect(quadrantOf(5, 4, 5, 5)).toBe("bottomRight");
    expect(quadrantOf(4, 4, 5, 5)).toBe("bottomLeft");
  });

  it("counts each part, and tells apart the one that matters", () => {
    const reading = read(FOUR, CORNERS);
    expect(reading.cut).toEqual({ x: 200, y: expect.closeTo(0.2, 12) });
    expect(reading.counts).toEqual({ topRight: 1, topLeft: 1, bottomLeft: 1, bottomRight: 1 });
    expect(loudOf(reading, "topLeft").map(({ name }) => name)).toEqual(["Cedar"]);
    expect(loudOf(reading, "none")).toEqual([]);
  });

  it("has no parts with a single line, and it needs no more points than one", () => {
    const half = read(FOUR, { ...CORNERS, xLine: "value", xValue: 150, yLine: "none" });
    expect(half).toMatchObject({ cut: { x: 150, y: null }, counts: null, kind: "corners" });
    expect(loudOf(half, "topRight")).toEqual([]);
    expect(read(FOUR.slice(0, 1), CORNERS).counts?.topRight).toBe(1);
  });
});

describe("with nothing to read", () => {
  it("is empty, and gives nobody a figure that is not one", () => {
    const none = read([]);
    expect(none).toMatchObject({ kind: "few", points: [], groups: [], ties: null });
    expect(none.typical.x).toBeNaN();
    expect(read([], CORNERS)).toMatchObject({ cut: { x: null, y: null }, counts: null });
  });
  it("says which place each one has", () => {
    const { points } = read([
      ["a", "k", 5, 1],
      ["b", "k", 9, 1],
      ["c", "k", 5, 7],
    ]);
    expect(points.map(({ rank }) => [rank.x, rank.y])).toEqual([
      [2, 2],
      [1, 2],
      [2, 1],
    ]);
  });
});
