import { dimension, type Given, measure, read } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import type { BridgeOrder } from "./options";
import { levelsOf, type Path, pathOf, type Step, type SubtotalChoice } from "./path";
import { BUDGET, GENRES, LIBRARIES, MONTHS } from "./testing";

interface Asked {
  readonly order?: BridgeOrder;
  readonly limit?: number | null;
  readonly subtotals?: readonly SubtotalChoice[];
}
const walk = (given: Given, { order = "auto", limit = null, subtotals = [] }: Asked = {}): Path =>
  pathOf(read(given), { order, limit, subtotals, nameOf: ({ name }) => String(name) });
const named = (step: Step) => (step.kind === "subtotal" ? step.name : (step.part.name ?? step.key));
const told = (steps: readonly Step[]) => steps.map((step) => [named(step), step.from, step.to]);

/** Whatever is gathered, ordered or cut, each one starts where the last one ended. */
function expectWhole({ start, end, steps, up, down }: Path) {
  let at = start.value ?? 0;
  for (const step of steps) {
    if (step.kind === "subtotal") {
      at = step.folded > 0 ? step.to : at;
      expect(step.to).toBe(at);
      continue;
    }
    expect(step.from).toBe(at);
    expect(step.to).toBeCloseTo(step.from + step.delta, 9);
    at = step.to;
    if (step.kind === "gathered") expect(step.up + step.down).toBeCloseTo(step.delta, 9);
    if (step.kind === "cause" && step.inside.length > 0) {
      expect(step.inside[0]?.from).toBe(step.from);
      expect(step.inside.at(-1)?.to).toBeCloseTo(step.to, 9);
    }
  }
  expect(at).toBeCloseTo(end.value ?? Number.NaN, 9);
  expect((start.value ?? 0) + up + down).toBeCloseTo(end.value ?? Number.NaN, 9);
}

describe("the way from one figure to another", () => {
  it("goes cause by cause, and each one starts where the last one ended", () => {
    const path = walk(LIBRARIES);
    expect(told(path.steps)).toEqual([
      ["Central", 9500, 9900],
      ["Harbor", 9900, 9600],
      ["Hill", 9600, 9880],
      ["North", 9880, 9860],
      ["Van", 9860, 9870],
      ["Riverside", 9870, 9870],
    ]);
    expect([path.start.value, path.end.value, path.up, path.down]).toEqual([9500, 9870, 690, -320]);
    expectWhole(path);
  });

  it("goes in the order that was chosen", () => {
    const names = (order: BridgeOrder) => walk(LIBRARIES, { order }).steps.map(named);
    expect(names("up")).toEqual(["Central", "Hill", "Van", "Riverside", "North", "Harbor"]);
    expect(names("down")).toEqual(["Harbor", "North", "Riverside", "Van", "Hill", "Central"]);
    expect(names("given")).toEqual(["Central", "Harbor", "Riverside", "Hill", "North", "Van"]);
    expect(names("name")).toEqual(["Central", "Harbor", "Hill", "North", "Riverside", "Van"]);
  });

  it("goes by date when its parts are dates, also through one that did not move", () => {
    const { steps } = walk(MONTHS);
    expect(steps.map(named)).toEqual([
      "2031-01-01",
      "2031-02-01",
      "2031-03-01",
      "2031-04-01",
      "2031-05-01",
      "2031-06-01",
    ]);
    const weekdays = dimension("day", { ordered: ["Mon", "Tue", "Wed"] });
    const given: Given = {
      compared: true,
      category: weekdays,
      rows: [
        ["Mon", 11, 10],
        ["Tue", 50, 10],
        ["Wed", 10, 30],
      ],
    };
    expect(walk(given).steps.map(named)).toEqual(["Mon", "Tue", "Wed"]);
  });

  it("passes through what is not there any more, and through what went under zero", () => {
    const path = walk({
      compared: true,
      whole: [550, 1000],
      rows: [
        ["Harbor", -50, 250],
        ["Central", 600, 700],
      ],
    });
    expect(told(path.steps)).toEqual([
      ["Harbor", 1000, 700],
      ["Central", 700, 600],
      ["gone", 600, 550],
    ]);
    expectWhole(path);
  });

  it("without anything to compare with, the steps add up from zero in their order", () => {
    const path = walk(BUDGET);
    expect(path.compares).toBe(false);
    expect(told(path.steps).slice(0, 3)).toEqual([
      ["Members", 0, 400],
      ["Grants", 400, 650],
      ["Books", 650, 350],
    ]);
    expect([path.start.value, path.end.value]).toEqual([0, -30]);
    expectWhole(path);
  });
});

describe("what does not fit", () => {
  it("goes in one with what it adds and what it takes, and the way still ends at its place", () => {
    for (const limit of [2, 3, 4, 5, 6]) {
      const path = walk(LIBRARIES, { limit });
      expect(path.steps).toHaveLength(limit);
      expectWhole(path);
      // What was gathered does not change what everything added and took.
      expect([path.up, path.down]).toEqual([690, -320]);
    }
    const last = walk(LIBRARIES, { limit: 4 }).steps.at(-1);
    expect(last).toMatchObject({ kind: "gathered", up: 10, down: -20, delta: -10, opens: true });
    expect(last?.kind === "gathered" && last.part.count).toBe(3);
  });

  it("stays with what the source had already gathered, which cannot be opened", () => {
    const given: Given = {
      ...LIBRARIES,
      rows: [...LIBRARIES.rows, [null, 300, 350]],
      rest: { row: 6, of: 40 },
    };
    const all = walk(given).steps.at(-1);
    expect(all).toMatchObject({ kind: "gathered", up: 0, down: -50, opens: false });
    const some = walk(given, { limit: 3 });
    const last = some.steps.at(-1);
    expect(last).toMatchObject({ kind: "gathered", up: 290, down: -70, opens: true });
    expect(last?.kind === "gathered" && last.part.count).toBe(44);
    expectWhole(some);
  });

  it("is folded first in what it adds up to", () => {
    const subtotals = [
      { after: "Grants", name: "Income" },
      { after: "Nobody", name: "Never" },
      { after: "Books", name: "" },
    ];
    const open = walk(BUDGET, { subtotals });
    expect(open.steps.map(named).slice(0, 4)).toEqual(["Members", "Grants", "Income", "Books"]);
    expect(open.steps[2]).toMatchObject({ kind: "subtotal", from: 0, to: 650, folded: 0 });
    expectWhole(open);
    const folded = walk(BUDGET, { subtotals, limit: 5 });
    expect(folded.steps.map(named)).toEqual(["Income", "Books", "Staff", "Rent", "Light"]);
    expect(folded.steps[0]).toMatchObject({ kind: "subtotal", to: 650, folded: 2 });
    expectWhole(folded);
    const tight = walk(BUDGET, { subtotals, limit: 3 });
    expect(tight.steps.map(named)).toEqual(["Income", "Staff", "rest"]);
    expectWhole(tight);
  });
});

describe("what is inside a cause", () => {
  it("goes from where it starts to where it ends", () => {
    const path = walk(GENRES);
    const [first] = path.steps;
    expect(
      first?.kind === "cause" && first.inside.map(({ one, delta }) => [one?.name, delta]),
    ).toEqual([
      ["Novel", 300],
      ["Poetry", 160],
      ["Comics", -60],
    ]);
    expectWhole(path);
  });

  it("says apart what its rows do not explain", () => {
    const path = walk({
      ...GENRES,
      parts: [
        ["Central", 5600, 5000],
        ["Harbor", 2600, 2900],
        ["Hill", 700, 420],
      ],
      whole: [8900, 8320],
    });
    const [first] = path.steps;
    expect(first?.kind === "cause" && first.delta).toBe(600);
    expect(first?.kind === "cause" && first.inside.at(-1)).toMatchObject({ one: null, delta: 200 });
    expectWhole(path);
  });
});

it("gets to what the source says, also when it cut some of its rows", () => {
  const path = walk({
    compared: true,
    whole: [1000, 900],
    rows: [
      ["Central", 600, 500],
      ["Harbor", 250, 280],
    ],
  });
  expect(path.steps.map(named)).toEqual(["Central", "Harbor", "rest"]);
  expect(path.steps.at(-1)).toMatchObject({ kind: "gathered", up: 30, down: 0, opens: false });
  expectWhole(path);
});

describe("what weighs", () => {
  const strong = (given: Given) =>
    walk(given)
      .steps.filter((step) => step.kind === "cause" && step.strong)
      .map(named);

  it("is the largest of each side and what comes near to it", () => {
    expect(strong(LIBRARIES)).toEqual(["Central", "Harbor"]);
    const near = { ...LIBRARIES, rows: [...LIBRARIES.rows, ["Market", 350, 0]] };
    expect(strong(near)).toEqual(["Central", "Market", "Harbor"]);
  });

  it("is not the largest of a side that is small beside the other, nor what did not move", () => {
    const given: Given = {
      compared: true,
      rows: [
        ["Central", 900, 100],
        ["Harbor", 90, 100],
        ["Hill", 50, 50],
      ],
    };
    expect(strong(given)).toEqual(["Central"]);
    const still: Given = { compared: true, rows: [["Hill", 50, 50]] };
    expect(strong(still)).toEqual([]);
  });
});

describe("the figures", () => {
  it("do not bring the noise of adding with decimals", () => {
    const value = measure("fines", { type: "decimal" });
    const path = walk({
      value,
      compared: true,
      rows: [
        ["Central", "0.3", "0.1"],
        ["Harbor", "0.7", "0.6"],
        ["Hill", "1.1", "1.4"],
      ],
    });
    expect(path.steps.map(({ delta }) => delta)).toEqual([-0.3, 0.2, 0.1]);
    expect(path.steps.map(({ to }) => to)).toEqual([1.8, 2, 2.1]);
    expectWhole(path);
  });

  it("are all those the way goes through, also inside", () => {
    const path = walk(GENRES, { limit: 2 });
    const levels = levelsOf(path);
    for (const step of path.steps) {
      expect(levels).toContain(step.to);
      if (step.kind === "cause") for (const { to } of step.inside) expect(levels).toContain(to);
      if (step.kind === "gathered") expect(levels).toContain(step.from + step.up);
    }
  });

  it("are none of nothing", () => {
    const path = walk({ rows: [] });
    expect([path.steps, path.up, path.down, path.end.value]).toEqual([[], 0, 0, 0]);
  });
});
