import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { type Layout, LEAST_PLOT, LIST_LINE, layoutOf } from "./layout";
import { following, knownOf, measure, pointsOf, roomOf } from "./testing";

const SPACE = 4;
const LONG = measure("spent", { label: "Health spending per person", type: "decimal" });
const DATA = {
  many: pointsOf(following(169)),
  long: pointsOf(following(60), LONG),
  ten: pointsOf(following(10)),
  alone: pointsOf(following(40).map(([who, , x, y]) => [who, null, x, y])),
};

const layoutFor = (
  main: WidgetResult,
  width: number,
  height: number | null,
  options: unknown = {},
  open = false,
): Layout => {
  const known = knownOf(main, options, "es");
  return layoutOf({ ...known, room: roomOf(width), space: SPACE, height, open });
};

const WIDTHS = [340, 540, 640, 760, 900, 1200];
/** What the drawing asks for before anything else gets its part. */
const ASKS = { small: 69, middle: 78, full: 84 };

describe("the room of each part", () => {
  it("adds up to what the cell leaves, and not a pixel more", () => {
    for (const main of Object.values(DATA)) {
      for (const width of WIDTHS) {
        for (let height = 180; height <= 900; height += 90) {
          const { plot, listRoom, groupUnits } = layoutFor(main, width, height);
          expect((plot + listRoom + groupUnits) * SPACE).toBeCloseTo(height, 6);
        }
      }
    }
  });

  it("is taken from the list and from the table before it is taken from the drawing", () => {
    for (const main of Object.values(DATA)) {
      for (const width of WIDTHS) {
        for (let height = 180; height <= 900; height += 90) {
          const { size, plot, listRoom, groups } = layoutFor(main, width, height);
          // Under what it asks for, nothing is left that could still give way.
          if (plot < ASKS[size]) expect([listRoom, groups]).not.toContain("table");
          if (plot < ASKS[size]) expect(listRoom).toBeLessThanOrEqual(LIST_LINE.units);
        }
      }
    }
  });

  it("gives the groups a table when there is room, their names in a line when not", () => {
    expect(layoutFor(DATA.many, 1200, 640).groups).toBe("table");
    expect(layoutFor(DATA.many, 1200, 260).groups).toBe("row");
    expect(layoutFor(DATA.alone, 1200, 640).groups).toBe("none");
    expect(layoutFor(DATA.many, 1200, 640, { groups: "none" }).groups).toBe("none");
  });

  it("does not leave a list that only says how many there are", () => {
    for (let height = 300; height <= 900; height += 20) {
      const { listed, listRoom, head, usual, row } = layoutFor(DATA.many, 540, height);
      if (!listed) continue;
      expect(listRoom).toBeGreaterThanOrEqual(3 + head.units + 6 + usual.units + 2 * row.units);
    }
  });

  it("always leaves a way to the others where the list does not fit, unless nobody wants one", () => {
    for (const main of Object.values(DATA)) {
      for (let height = 120; height <= 900; height += 60) {
        const { aside, listed, folded, listRoom } = layoutFor(main, 340, height);
        expect([aside, listed !== folded]).toEqual([false, true]);
        if (folded) expect(listRoom).toBe(LIST_LINE.units);
        expect(layoutFor(main, 340, height, { list: "none" }).folded).toBe(false);
      }
    }
    // On a phone a page of six rows leaves this much.
    expect(layoutFor(DATA.many, 356, 330)).toMatchObject({ listed: false, folded: true });
  });

  it("grows when all the groups are asked for, with one more line to go back", () => {
    const many = pointsOf(
      following(169).map(([who, , x, y], at) => [who, `Kind ${at % 10}`, x, y]),
    );
    const before = layoutFor(many, 1200, 560);
    const after = layoutFor(many, 1200, 560, {}, true);
    expect(before.groupRows).toBeLessThan(10);
    expect(after).toMatchObject({ grown: true, groupRows: 11, plot: before.plot });
    expect(after.least * SPACE).toBeGreaterThan(560);
    // With all of them in sight there is nothing to grow for.
    expect(layoutFor(DATA.many, 1200, 640, {}, true).grown).toBe(false);
  });

  it("asks for no more than what is still a drawing", () => {
    expect(layoutFor(DATA.alone, 340, null).least).toBe(LEAST_PLOT);
  });
});

describe("the list beside the drawing", () => {
  it("is there from where each one has enough, and under it if not", () => {
    expect(layoutFor(DATA.many, 639, 700)).toMatchObject({ aside: false, listed: true });
    expect(layoutFor(DATA.many, 640, 700).aside).toBe(true);
    expect(layoutFor(DATA.many, 1200, 700, { list: "under" }).aside).toBe(false);
    expect(layoutFor(DATA.many, 1200, 700, { list: "none" })).toMatchObject({
      aside: false,
      listed: false,
    });
  });

  it("has the line of those that are usual whole, and never more than half of the cell", () => {
    for (const width of [700, 760, 900, 1200]) {
      const { say, chosen, reading } = knownOf(DATA.many, {}, "es");
      const { listWidth } = layoutFor(DATA.many, width, 700);
      const follow = reading.usual[0]?.follow;
      const said = `${say.t("inside", { count: "169" })}${say.expected(follow?.high ?? 0)}± `;
      expect(chosen.normal).toBe("follow");
      // With the air around it: what it takes is what was measured, at the size it is written.
      expect(listWidth.units * SPACE).toBeGreaterThan(said.length * 7);
      expect(listWidth.units * SPACE).toBeLessThanOrEqual(width / 2 + 24);
    }
  });

  it("says less when there is less room: first the places go, and then the two measures", () => {
    const of = (width: number) => layoutFor(DATA.many, width, 700).columns;
    expect(of(1200)).toMatchObject({ both: true, ranks: true, gap: true });
    expect(of(900)).toMatchObject({ both: true, ranks: false, gap: true });
    expect(of(700)).toMatchObject({ both: false, ranks: false, gap: true });
  });

  it("has a taller line over it when a name takes two", () => {
    expect(layoutFor(DATA.long, 1200, 700).head.units).toBe(9);
    expect(layoutFor(DATA.long, 700, 700).head.units).toBe(6);
    // What is over the names goes in one line in every width that has room for it, whatever the
    // size of the letters of the theme: the list takes that width.
    for (const width of [640, 700, 760, 840]) {
      expect(layoutFor(DATA.long, width, 700).head.units, `${width}`).toBe(6);
    }
  });
});
