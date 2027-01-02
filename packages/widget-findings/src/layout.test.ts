import { describe, expect, it } from "vitest";
import { sharedSince } from "./columns";
import { columnsIn, layoutOf } from "./layout";
import type { Series } from "./news";
import { readOptions } from "./options";
import {
  eachOf,
  fitGroups,
  type Group,
  type GroupKey,
  groupsOf,
  type Placing,
  placeGroups,
  type Row,
} from "./rows";
import { knownOf, resultOf } from "./testing";

const one = (at: number) => ({ at, who: `n${at}`, values: [at] }) as unknown as Series;
const row = (at: number): Row => ({ one: one(at), news: [] });
const group = (key: GroupKey, count: number, from = 0): Group => ({
  key,
  rows: Array.from({ length: count }, (_, at) => row(from + at)),
});
const placing = (groups: readonly Group[], more: Partial<Placing> = {}): Placing => ({
  groups,
  columns: 3,
  each: 5,
  most: 9,
  isOpen: () => false,
  unitsOf: () => 7,
  ...more,
});
const told = (columns: ReturnType<typeof placeGroups>) =>
  columns.columns.map((sections) =>
    sections.map(({ key, rows, hidden }) => `${key} ${rows.length}${hidden ? ` +${hidden}` : ""}`),
  );

describe("the columns of the list", () => {
  it("put each group where there is less written, and say how many more there are", () => {
    const groups = [group("gone", 1), group("rise", 9), group("up", 3), group("first", 1)];
    const placed = placeGroups(placing(groups));
    expect(told(placed)).toEqual([["gone 1", "first 1"], ["rise 5 +4"], ["up 3"]]);
    expect(placed.hidden).toBe(0);
    expect(placed.columns[0]?.map(({ isFirst }) => isFirst)).toEqual([true, false]);
  });

  it("show one more instead of saying that there is one more", () => {
    const groups = [group("rise", 6), group("up", 7)];
    expect(told(placeGroups(placing(groups)))).toEqual([["rise 6"], ["up 5 +2"]]);
  });

  it("go on from one to the next with a single group", () => {
    expect(told(placeGroups(placing([group("up", 10)])))).toEqual([["up 4"], ["up 4"], ["up 2"]]);
    expect(told(placeGroups(placing([group("up", 2)])))).toEqual([["up 2"]]);
  });

  it("show as many as fit while nothing can be told yet, whatever number was chosen", () => {
    const chosen = readOptions({ each: 2, limit: 3 });
    expect([eachOf(chosen, false), eachOf({ ...chosen, together: false }, false)]).toEqual([2, 3]);
    const list = (units: number) =>
      told(
        fitGroups(placing([group("quiet", 12)], { columns: 1, each: eachOf(chosen, true) }), units),
      );
    expect(list(200)).toEqual([["quiet 12"]]);
    expect(list(60)[0]?.[0]).toMatch(/^quiet [4-9] \+/);
  });

  it("show whole the one somebody opens", () => {
    const groups = [group("rise", 20), group("up", 3)];
    const open = placeGroups(placing(groups, { isOpen: (key) => key === "rise" }));
    expect(told(open)).toEqual([["rise 20"], ["up 3"]]);
  });

  it("take what fits: all the things first, and as many of each as there is room for", () => {
    const groups = [group("rise", 9), group("up", 9), group("first", 9)];
    const all = placing(groups, { columns: 1 });
    for (const units of [60, 75, 90, 110, 140]) {
      const fits = fitGroups(all, units);
      expect(fits.height).toBeLessThanOrEqual(units);
      expect(fits.columns.flat().length + fits.hidden).toBe(3);
    }
    // There is room for one more of the first one, and not of all of them.
    const counts = fitGroups(all, 75)
      .columns.flat()
      .map(({ rows }) => rows.length);
    expect(counts).toEqual([2, 1, 1]);
  });
});

describe("what goes together", () => {
  const calm = [5, 4, 5, 4, 5, 4, 5, 4, 5, 4, 5, 4, 5, 4];
  const main = resultOf({
    Up: [...calm, 5, 6, 7, 8],
    "Up too": [...calm, 5, 6, 7, 8].map((value) => value * 10),
    Calm: [...calm, 5, 4, 5, 4],
  });
  const { edition, say } = knownOf(main, { news: [{ says: "up", name: "" }] });

  it("says since when once if all of them share it, and each one says its own if not", () => {
    const of = (given: typeof edition, together: boolean) => [
      ...sharedSince(groupsOf(given, { together, found: null, isCalm: true }), say),
    ];
    expect(of(edition, true)).toEqual([["up", "4 months"]]);
    // In a list where each one says what happened there is nothing over them.
    expect(of(edition, false)).toEqual([]);
    const other = resultOf({ Up: [...calm, 5, 6, 7, 8], Later: [...calm, 4, 5, 6, 8] });
    const mixed = knownOf(other, { news: [{ says: "up", name: "" }] }).edition;
    expect(mixed.told.length).toBeGreaterThan(1);
    expect(of(mixed, true)).toEqual([]);
  });

  it("is what the same thing happened to, with all of them together first", () => {
    const [up, ...rest] = groupsOf(edition, { together: true, found: null, isCalm: false });
    expect(rest).toEqual([]);
    expect(up?.key).toBe("up");
    expect(up?.rows[0]?.one.at).toBe(-1);
    expect(up?.rows).toHaveLength(3);
  });

  it("brings those nothing happened to when they are asked for, or looked for", () => {
    const isCalm = groupsOf(edition, { together: true, found: null, isCalm: true });
    expect(isCalm.map(({ key }) => key)).toEqual(["up", "quiet"]);
    const found = groupsOf(edition, {
      together: true,
      found: ({ who }) => who === "Calm",
      isCalm: false,
    });
    expect(found.map(({ key, rows }) => [key, rows.length])).toEqual([["quiet", 1]]);
  });

  it("goes in a single list when somebody says so", () => {
    const groups = groupsOf(edition, { together: false, found: null, isCalm: false });
    expect(groups.map(({ key, rows }) => [key, rows.length])).toEqual([["all", 3]]);
  });
});

describe("how the room is shared out", () => {
  const groups = [group("rise", 9), group("up", 9), group("first", 9)];
  const at = (width: number, height: number, more: Partial<Parameters<typeof layoutOf>[0]> = {}) =>
    layoutOf({
      width,
      height,
      said: 100,
      space: 4,
      drawing: "auto",
      quiet: true,
      isOpen: false,
      placing: placing(groups, { columns: columnsIn(width) }),
      ...more,
    });

  it("puts what it says beside the drawing when there is width for both", () => {
    expect(at(1200, 400).beside).toBe(true);
    expect(at(500, 400).beside).toBe(false);
    expect(at(1200, 400, { drawing: null }).beside).toBe(false);
  });

  it("fills what it is given, and never more", () => {
    for (const width of [340, 700, 1200]) {
      for (const height of [420, 520, 800]) {
        const { plot, list, least, beside } = at(width, height);
        const used = (beside ? Math.max(100, plot) : 100 + plot) + list.height * 4 + 34;
        expect(used).toBeLessThanOrEqual(Math.max(height, least));
        expect(used).toBeGreaterThan(Math.max(height, least) - 1);
      }
    }
  });

  it("asks for more height before the line stops being read", () => {
    const { plot, least } = at(340, 0);
    expect(plot).toBe(120);
    expect(least).toBeGreaterThan(300);
  });

  it("keeps the height somebody chose, and takes none without a drawing", () => {
    expect(at(1200, 800, { drawing: "small" }).plot).toBe(120);
    expect(at(1200, 800, { drawing: "large" }).plot).toBe(224);
    expect(at(1200, 800, { drawing: null }).plot).toBe(0);
  });

  it("grows when somebody asks to see more", () => {
    const open = at(1200, 200, {
      isOpen: true,
      placing: placing(groups, { columns: 3, isOpen: () => true }),
    });
    expect(open.list.columns.flat().every(({ hidden }) => hidden === 0)).toBe(true);
    expect(open.least).toBeGreaterThan(at(1200, 200).least);
  });
});
