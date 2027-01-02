/** How much of each bar each part is, and what is gathered of them (ADR 0441). */
import { arrange, readParts } from "@mixto/widgets-kit/parts/reading";
import { write } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { type Crossing, cellOf, crossed, type Ordered } from "./crossing";
import { shapeOf } from "./shape";
import { barsData, CLASS, type Given, SEVERAL, SOLD, ZONE } from "./testing";

function cross(
  given: Given,
  more: Partial<Ordered> & { parts?: number } = {},
): Crossing & { subject: string } {
  const shaped = shapeOf(barsData(given), String);
  const reading = readParts(shaped.parts, write.comparable);
  const arranged = arrange(reading, {
    limit: more.parts ?? 12,
    order: "largest",
    nameOf: ({ name }) => String(name),
  });
  const subject = reading.parts[0]?.key ?? "";
  const shown = arranged.shown.filter(({ kind }) => kind !== "gone");
  const found = crossed(
    shaped,
    reading,
    { ...arranged, shown },
    { limit: 20, order: "share", subject, nameOf: ({ name }) => String(name), ...more },
  );
  return { ...found, subject };
}
const names = ({ bars }: Crossing) => bars.map(({ kind, name }) => (kind === "rest" ? "+" : name));
const shares = ({ bars, subject }: ReturnType<typeof cross>) =>
  bars.map((bar) => Math.round((cellOf(bar, subject)?.share ?? 0) * 100));

describe("several bars", () => {
  it("say how much of each one its parts are, now and before, and of all of them", () => {
    const found = cross(SEVERAL);
    expect(names(found)).toEqual(["North", "South", "Coast", "East"]);
    expect(shares(found)).toEqual([62, 60, 50, 30]);
    const [north] = found.bars;
    expect(north && cellOf(north, found.subject)?.was).toBeCloseTo(0.66);
    expect(found.whole && cellOf(found.whole, found.subject)?.share).toBeCloseTo(262 / 500);
    for (const bar of found.bars) {
      expect(bar.cells.reduce((sum, { share }) => sum + (share ?? 0), 0)).toBeCloseTo(1);
    }
  });

  it("go in the order that is asked for", () => {
    const order = (way: Ordered["order"]) => names(cross(SEVERAL, { order: way }));
    expect(order("least")).toEqual(["East", "Coast", "South", "North"]);
    expect(order("largest")).toEqual(["South", "North", "Coast", "East"]);
    expect(order("given")).toEqual(["North", "Coast", "South", "East"]);
    expect(order("name")).toEqual(["Coast", "East", "North", "South"]);
    expect(order("up")[0]).toBe("South");
    expect(order("down")[0]).toBe("East");
  });

  it("go by name in the order their model says, when it says one (ADR 0462)", () => {
    const category = { ...ZONE, ordered: ["North", "East", "South", "Coast"] };
    expect(names(cross({ ...SEVERAL, category }, { order: "name" }))).toEqual(category.ordered);
  });

  it("gather the smallest ones, and their shares are those of all of them together", () => {
    const found = cross(SEVERAL, { limit: 2 });
    expect(names(found)).toEqual(["South", "+"]);
    expect(found.hidden.map(({ name }) => name)).toEqual(["North", "Coast", "East"]);
    expect(shares(found)[1]).toBe(Math.round((100 * (62 + 50 + 30)) / 300));
    expect(found.bars[1]?.count).toBe(3);
    // A calendar keeps its first ones, and not its largest.
    expect(names(cross(SEVERAL, { limit: 3, order: "given" }))).toEqual(["North", "Coast", "+"]);
  });

  it("put what a part has no name for in the rest of its bar", () => {
    const found = cross(SEVERAL, { parts: 2 });
    const [north] = found.bars;
    expect(
      north?.cells.map(({ of, share }) => [of === "rest", Math.round((share ?? 0) * 100)]),
    ).toEqual([
      [false, 62],
      [true, 38],
    ]);
    expect(north?.cells[1]?.row).toBeNull();
    expect(north?.cells[0]?.row).toBe(0);
  });

  it("with what the source knows of a bar, tell what no part says", () => {
    const given: Given = {
      category: ZONE,
      series: CLASS,
      rows: [
        ["North", "Shoes", 60],
        ["North", "Bags", 20],
        ["South", "Shoes", 50],
        ["South", "Bags", 50],
        [null, null, 20],
      ],
      rest: { row: 4, of: 3 },
      bars: [
        ["North", 100],
        ["South", 100],
      ],
      parts: [
        ["Shoes", 110],
        ["Bags", 70],
      ],
      whole: [[200]],
    };
    const found = cross(given);
    const north = found.bars.find(({ name }) => name === "North");
    expect(north?.size).toBe(100);
    expect(north && cellOf(north, "rest")?.share).toBeCloseTo(0.2);
  });

  it("do not say together what is not added up, only how many there are", () => {
    const rate = { ...SOLD, agg: "count_distinct" as const };
    const given: Given = {
      ...SEVERAL,
      compared: false,
      values: [rate],
      bars: [
        ["North", 100],
        ["Coast", 100],
        ["South", 200],
        ["East", 100],
      ],
      // Somebody is in two zones: they are less than what the zones add up to.
      parts: [
        ["Shoes", 240],
        ["Clothes", 180],
        ["Bags", 40],
      ],
    };
    const found = cross(given, { limit: 2 });
    const rest = found.bars.at(-1);
    expect(rest?.kind).toBe("rest");
    expect(rest?.cells).toEqual([]);
    expect(rest?.count).toBe(3);
  });

  it("leave out what is below zero and a bar without anything", () => {
    const rows = [
      ["North", "Shoes", 50],
      ["North", "Bags", -50],
      ["South", "Shoes", 0],
    ];
    const found = cross({ category: ZONE, series: CLASS, rows });
    expect(names(found)).toEqual(["North"]);
    expect(shares(found)).toEqual([100]);
  });
});
