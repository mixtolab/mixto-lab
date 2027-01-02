import { describe, expect, it } from "vitest";
import { arrange, changeOf, halfOf, insideOf, type Part, type Reading } from "./reading";
import { dimension, type Given, measure, read } from "./testing";

const told = (part: Part | null) =>
  part && [part.name ?? part.key, part.now.value, part.before.value];
const LIBRARIES: Given = {
  compared: true,
  rows: [
    ["Harbour", 300, 250],
    ["Central", 600, 700],
    ["Mobile", 100, null],
  ],
};
const RATE = measure("open", { label: "Open", agg: "avg", type: "decimal", format: "percent" });

describe("the parts of something", () => {
  it("are what each one is worth and was worth, from the largest", () => {
    const { parts, whole, adds, shares, compares } = read(LIBRARIES);
    expect(parts.map(told)).toEqual([
      ["Central", 600, 700],
      ["Harbour", 300, 250],
      // It was not there before: it started from nothing.
      ["Mobile", 100, 0],
    ]);
    expect([whole.now.value, whole.before.value]).toEqual([1000, 950]);
    expect({ adds, shares, compares }).toEqual({ adds: true, shares: true, compares: true });
  });

  it("compare nothing when nothing arrives to compare them with", () => {
    const { parts, whole, compares, gone } = read({ rows: [["Central", 600]] });
    expect(compares).toBe(false);
    expect(parts.map(told)).toEqual([["Central", 600, null]]);
    expect(whole.before.value).toBeNull();
    expect(gone).toBeNull();
  });

  it("say what there was before and is not there any more, with what the source says of then", () => {
    const { gone, whole } = read({ ...LIBRARIES, whole: [1000, 1200] });
    expect(told(gone)).toEqual(["gone", 0, 250]);
    expect(whole.before.value).toBe(1200);
    expect(read({ ...LIBRARIES, whole: [1000, 950] }).gone).toBeNull();
    // It was asked for and did not come: adding up what did would hide the ones that are gone.
    expect(read({ ...LIBRARIES, whole: null }).whole.before.value).toBeNull();
  });

  it("adds what one that is gone was under zero", () => {
    expect(told(read({ ...LIBRARIES, whole: [1000, 900] }).gone)).toEqual(["gone", 0, -50]);
  });

  it("take what is below zero off the whole, and then no part has a share", () => {
    const found = read({
      rows: [
        ["Sold", 80],
        ["Returned", -50],
        ["Nothing", 0],
        ["Unknown", null],
      ],
    });
    expect(found.parts.map(told)).toEqual([["Sold", 80, null]]);
    expect(found.below.map(told)).toEqual([["Returned", -50, null]]);
    expect(found.whole.now.value).toBe(30);
    expect(found).toMatchObject({ adds: true, shares: false, skipped: 2 });
  });

  it("keep apart those that cannot be added up, with what the source says of all", () => {
    const given: Given = {
      value: RATE,
      compared: true,
      rows: [
        ["Central", 0.9, 0.8],
        ["Mobile", 0.5, 0.6],
      ],
      whole: [0.82, 0.79],
    };
    const { adds, shares, whole, kind, gone } = read(given);
    expect({ adds, shares, kind }).toEqual({ adds: false, shares: false, kind: "average" });
    expect([whole.now.value, whole.before.value]).toEqual([0.82, 0.79]);
    expect(gone).toBeNull();
    expect(read({ ...given, whole: null }).whole.now.value).toBeNull();
  });

  it("have no change between two amounts of different currencies", () => {
    const money = (name: string, currency: string) =>
      measure(name, { type: "decimal", format: "currency", currency });
    const given = { ...LIBRARIES, value: money("sold", "EUR") };
    expect(read({ ...given, against: money("bought", "EUR") }).compares).toBe(true);
    const found = read({ ...given, against: money("bought", "USD") });
    expect(found.compares).toBe(false);
    expect(found.parts.map(({ before }) => before.value)).toEqual([null, null, null]);
    expect(found.gone).toBeNull();
  });

  it("gather what the result had already gathered, and how many they are", () => {
    const { rest, whole, parts } = read({
      compared: true,
      rows: [
        ["Central", 600, 500],
        [null, 70, 90],
      ],
      rest: { row: 1, of: 12 },
    });
    expect(told(rest)).toEqual(["rest", 70, 90]);
    expect(rest).toMatchObject({ count: 12, row: null });
    expect(parts).toHaveLength(1);
    expect([whole.now.value, whole.before.value]).toEqual([670, 590]);
  });

  it("are also told as they came, with what has no size in it (ADR 0443)", () => {
    const { parts, below, arrived } = read({
      compared: true,
      whole: [550, 1000],
      rows: [
        ["Harbour", -50, 250],
        ["Central", 600, 700],
        ["Closed", 0, -20],
        ["Empty", 0, 0],
      ],
      rest: { row: 3, of: 4 },
    });
    expect([parts.length, below.length]).toEqual([1, 1]);
    expect(arrived.parts.map(told)).toEqual([
      ["Harbour", -50, 250],
      ["Central", 600, 700],
      ["Closed", 0, -20],
    ]);
    expect(told(arrived.rest)).toEqual(["rest", 0, 0]);
    expect(arrived.whole).toMatchObject({ now: { value: 550 }, before: { value: 1000 } });
    const inside = read({
      compared: true,
      within: dimension("genre"),
      rows: [
        ["Central", "Novel", -30, -10],
        ["Central", "Poetry", 50, 0],
      ],
    });
    expect(inside.inner.map(({ name }) => name)).toEqual(["Poetry"]);
    expect(inside.arrived.inner.map(({ name }) => name)).toEqual(["Novel", "Poetry"]);
  });

  it("make what the source says of all of them, also when it cut some and did not gather them", () => {
    const { arrived } = read({
      compared: true,
      whole: [1000, 900],
      rows: [
        ["Central", 600, 500],
        ["Harbour", 250, 280],
      ],
    });
    // What the rows do not say is not gone: there is as much of it as before, and somewhat more.
    expect(arrived.gone).toBeNull();
    expect(told(arrived.rest)).toEqual(["rest", 150, 120]);
    expect(arrived.whole.now.value).toBe(1000);
  });

  it("are also the one without a name, which is not what was gathered", () => {
    const { parts, rest } = read({
      rows: [
        [null, 5],
        ["Central", 4],
      ],
    });
    expect(parts.map(({ name, kind }) => [name, kind])).toEqual([
      [null, "part"],
      ["Central", "part"],
    ]);
    expect(rest).toBeNull();
  });

  it("keep a single figure as it arrived, with all its digits", () => {
    const { whole, parts } = read({ rows: [["Only", "9007199254740993"]] });
    expect(whole.now.raw).toBe("9007199254740993");
    expect(parts[0]?.now.raw).toBe("9007199254740993");
    const less = read({
      rows: [
        ["Only", "9007199254740993"],
        ["Returned", -3],
      ],
    });
    expect(less.whole.now.raw).not.toBe("9007199254740993");
  });

  it("have a whole with what was gathered in it, also when it is below zero", () => {
    const { whole, rest } = read({
      rows: [
        ["a", 60],
        [null, -25],
      ],
      rest: { row: 1, of: 3 },
    });
    expect(whole.now.value).toBe(35);
    expect(rest).toBeNull();
  });

  it("count once whoever is in two parts", () => {
    const people = measure("people", { agg: "count_distinct" });
    const rows = [
      ["Central", 3],
      ["Mobile", 4],
    ];
    expect(read({ value: people, rows, whole: [5] })).toMatchObject({
      adds: false,
      whole: { now: { value: 5 } },
    });
    expect(read({ value: people, rows, whole: [7] })).toMatchObject({ adds: true, shares: true });
  });

  it("do not let the noise of a sum pass for a part that is gone", () => {
    const given = { compared: true, value: measure("weight", { type: "float" }) };
    const rows = [
      ["a", 0.1, 0.1],
      ["b", 0.2, 0.2],
      ["c", 0.3, 0.3],
    ];
    expect(read({ ...given, rows, whole: [0.6, 0.6000000000000001] }).gone).toBeNull();
  });
});

describe("what is inside each part", () => {
  const inside: Given = {
    compared: true,
    within: dimension("genre", { label: "Genre" }),
    rows: [
      ["Central", "Novels", 400, 500],
      ["Central", "Comics", 200, 150],
      ["Harbour", "Novels", 300, 250],
    ],
  };

  it("adds up to it, and keeps who it is of", () => {
    const { parts, inner } = read(inside);
    expect(parts.map(told)).toEqual([
      ["Central", 600, 650],
      ["Harbour", 300, 250],
    ]);
    expect(inner.map(({ name, now }) => [name, now.value])).toEqual([
      ["Novels", 400],
      ["Comics", 200],
      ["Novels", 300],
    ]);
    expect(new Set(inner.map(({ key }) => key)).size).toBe(3);
  });

  it("is what the source says of each part, when it was asked", () => {
    const { parts, whole } = read({
      ...inside,
      whole: [900, 1000],
      parts: [
        ["Central", 600, 720],
        ["Harbour", 300, 280],
      ],
    });
    // 70 of Central were of a genre that is not lent any more.
    expect(parts.map(told)).toEqual([
      ["Central", 600, 720],
      ["Harbour", 300, 280],
    ]);
    expect(whole.before.value).toBe(1000);
  });

  it("of what does not add up is not worked out: without the source, there is no figure", () => {
    const rates = { ...inside, value: RATE, whole: [0.7, 0.6] as const };
    const rows = [
      ["Central", "Novels", 0.9, 0.8],
      ["Central", "Comics", 0.3, 0.4],
    ];
    expect(read({ ...rates, rows }).parts).toEqual([]);
    const parts = [["Central", 0.75, 0.7]];
    expect(read({ ...rates, rows, parts }).parts.map(told)).toEqual([["Central", 0.75, 0.7]]);
  });

  it("leaves the parts in the order its model says, whichever comes first (ADR 0462)", () => {
    const given: Given = {
      category: dimension("size", { ordered: ["Small", "Large"] }),
      within: dimension("library"),
      rows: [
        ["Large", "Central", 1],
        ["Small", "Harbour", 1],
        ["Large", "Harbour", 1],
      ],
    };
    const { parts } = read(given);
    const nameOf = ({ name }: Part) => String(name);
    const names = (reading: Reading) =>
      arrange(reading, { limit: 9, order: "given", nameOf }).shown.map(nameOf);
    expect(names(read(given))).toEqual(["Small", "Large"]);
    // And its color is that of its place, not of whoever came first.
    expect(parts.map((part) => [nameOf(part), part.place])).toContainEqual(["Small", 0]);
    // Within Harbour «Large» comes first: whoever asked for it so gets it so.
    const asked = { ...given, rows: [0, 2, 1].map((at) => given.rows[at] ?? []) };
    expect(names(read(asked))).toEqual(["Large", "Small"]);
  });

  it("goes by what changed the most, of one part or of all", () => {
    const reading = read(inside);
    const names = (part: string | null, order: "change" | "value") =>
      insideOf(reading, part, order).map(({ name, now }) => [name, now.value]);
    expect(names(null, "change")[0]).toEqual(["Novels", 400]);
    expect(names(null, "value").map(([, value]) => value)).toEqual([400, 300, 200]);
    const harbour = reading.parts[1]?.key ?? "";
    expect(names(harbour, "change")).toEqual([["Novels", 300]]);
  });
});

describe("the order of the parts", () => {
  const many: Given = {
    compared: true,
    rows: [
      ["Delta", 50, 10],
      ["Alfa", 40, 60],
      ["Charlie", 30, 30],
      ["Bravo", 20, 25],
    ],
    whole: [140, 145],
  };
  const nameOf = ({ name, key }: Part) => String(name ?? key);
  const shown = (limit: number, order: Parameters<typeof arrange>[1]["order"]) =>
    arrange(read(many), { limit, order, nameOf }).shown.map(nameOf);

  it("is the one that was chosen, and what is gone goes last", () => {
    expect(shown(9, "largest")).toEqual(["Delta", "Alfa", "Charlie", "Bravo", "gone"]);
    expect(shown(9, "smallest")).toEqual(["Bravo", "Charlie", "Alfa", "Delta", "gone"]);
    expect(shown(9, "name")).toEqual(["Alfa", "Bravo", "Charlie", "Delta", "gone"]);
    expect(shown(9, "up")[0]).toBe("Delta");
    expect(shown(9, "down")[0]).toBe("Alfa");
  });

  it("gathers the smallest when they do not fit, whatever goes first", () => {
    const { shown: lines, hidden } = arrange(read(many), { limit: 4, order: "smallest", nameOf });
    expect(lines.map(told)).toEqual([
      ["Alfa", 40, 60],
      ["Delta", 50, 10],
      ["rest", 50, 55],
      ["gone", 0, 20],
    ]);
    expect(hidden.map(nameOf)).toEqual(["Charlie", "Bravo"]);
  });

  it("says no figure of several that do not add up", () => {
    const rates = read({ ...many, value: RATE, whole: [0.3, 0.3] });
    const { shown: lines } = arrange(rates, { limit: 3, order: "largest", nameOf });
    expect(lines.at(-1)).toMatchObject({ kind: "rest", count: 2, now: { value: null } });
  });
});

describe("half of them", () => {
  const halves = (...values: number[]) =>
    halfOf(read({ rows: values.map((value, at) => [`p${at}`, value]) })).map(({ name }) => name);

  it("is made by the largest that reach it", () => {
    expect(halves(50, 30, 20)).toEqual(["p0"]);
    expect(halves(30, 30, 20, 20)).toEqual(["p0", "p1"]);
  });
  it("is not of one that is only bigger than the others together with what was gathered", () => {
    const reading = read({
      rows: [
        ["a", 10],
        [null, 90],
      ],
      rest: { row: 1, of: 40 },
    });
    expect(halfOf(reading)).toEqual([]);
  });
});

it("a change is from what it was, and from nothing when it is new", () => {
  const amount = (value: number | null) => ({ raw: value, value });
  expect(changeOf({ now: amount(5), before: amount(8) })).toBe(-3);
  expect(changeOf({ now: amount(5), before: amount(null) })).toBeNull();
  expect(changeOf({ now: amount(0.3), before: amount(0.1) })).toBe(0.2);
});
