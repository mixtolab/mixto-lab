import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import type { Point } from "./read";
import { type Item, itemsOf, LIST_PAD, usualPlace } from "./rows";
import { following, knownOf, pointsOf } from "./testing";

const MORE = new Map([
  [11, 62],
  [20, -58],
  [31, 55],
  [41, 49],
]);
const many = pointsOf(
  following(80).map(([who, kind, x, y], at) => [who, kind, x, Number(y) + (MORE.get(at) ?? 0)]),
);

const itemsFor = (
  main: WidgetResult,
  {
    options = {},
    room = null,
    open = false,
    found,
    isLit = () => true,
    tall = () => false,
  }: {
    options?: unknown;
    room?: number | null;
    open?: boolean;
    found?: (point: Point) => boolean;
    isLit?: (point: Point) => boolean;
    tall?: (point: Point) => boolean;
  } = {},
) => {
  const { reading, chosen, loud } = knownOf(main, options);
  return itemsOf({
    reading,
    star: chosen.star,
    loud,
    isLit,
    found: found ? reading.points.filter(found) : null,
    open,
    heights: { room, row: 7, head: 6, usual: 8, isTall: tall },
  });
};
const tall = (items: readonly Item[]) => items.reduce((sum, { units }) => sum + units, 0);
/** The list in short: what each line is, and whose. */
const said = (items: readonly Item[]) =>
  items.map((item) =>
    item.is === "point"
      ? item.point.name.replace("Library ", "")
      : item.is === "head"
        ? item.of
        : item.is === "more"
          ? `${item.first ? "all " : "+"}${item.count}`
          : `(${item.count})`,
  );

describe("what the list says", () => {
  it("goes as the drawing does: over, those that are usual, and under", () => {
    const items = itemsFor(many);
    expect(said(items)).toEqual(["over", "4", "32", "12", "42", "(74)", "under", "21", "7"]);
    const gaps = items.flatMap((item) => (item.is === "point" ? [item.point.gap ?? 0] : []));
    expect(gaps).toEqual([...gaps].sort((a, b) => b - a));
  });

  it("keeps the two ends when it does not fit, and says how many more there are", () => {
    expect(said(itemsFor(many, { room: 54 }))).toEqual([
      "over",
      "4",
      "+3",
      "(74)",
      "under",
      "21",
      "7",
    ]);
    // With none of a side in it, it is not «so many more»: it is how many there are.
    expect(said(itemsFor(many, { room: 45 }))).toEqual([
      "over",
      "all 4",
      "(74)",
      "under",
      "+1",
      "7",
    ]);
  });

  it("is never taller than its room, whatever is in it", () => {
    const sources = [
      many,
      pointsOf(following(50)),
      pointsOf(following(12)),
      pointsOf(following(3)),
    ];
    const ways = [{}, { normal: "center" }, { normal: "corners" }, { normal: "none" }];
    for (const main of sources) {
      for (const options of ways) {
        // The least the layout gives: a line for each side.
        for (let room = 37; room <= 150; room += 3) {
          const items = itemsFor(main, {
            options,
            room,
            tall: ({ at }) => at % 3 === 0,
          });
          expect(tall(items) + LIST_PAD * 2).toBeLessThanOrEqual(room);
        }
      }
    }
  });

  it("is of one group when one was chosen, also those that are usual", () => {
    const items = itemsFor(many, { isLit: ({ group }) => group === 0 });
    const points = items.flatMap((item) => (item.is === "point" ? [item.point] : []));
    expect(points.length).toBeGreaterThan(0);
    expect(points.every(({ group }) => group === 0)).toBe(true);
    expect(items.find(({ is }) => is === "usual")).toMatchObject({ count: 16 - points.length });
  });

  it("has all of them when it is open, and those that were looked for", () => {
    const all = itemsFor(many, { open: true, room: 40 });
    expect(all).toHaveLength(81);
    expect(all[0]).toMatchObject({ is: "head", of: "all", count: 80 });
    const found = itemsFor(many, { found: ({ name }) => name.endsWith("2"), room: 40 });
    expect(said(found)).toEqual(["found", "2", "12", "22", "32", "42", "52", "62", "72"]);
    expect(said(itemsFor(many, { found: () => false }))).toEqual(["found"]);
  });

  it("with too few to mark what is usual, it is all of them from the highest", () => {
    const items = itemsFor(pointsOf(following(10)));
    expect(items[0]).toMatchObject({ is: "head", of: "all", count: 10 });
    const ups = items.flatMap((item) => (item.is === "point" ? [item.point.y] : []));
    expect(ups).toEqual([...ups].sort((a, b) => b - a));
    expect(ups).toHaveLength(10);
  });

  it("says where the line of those that are usual is, for the band to get to it", () => {
    expect(usualPlace(itemsFor(many))).toEqual([LIST_PAD + 6 + 4 * 7, LIST_PAD + 6 + 4 * 7 + 8]);
    expect(usualPlace(itemsFor(pointsOf(following(5))))).toBeNull();
  });
});
