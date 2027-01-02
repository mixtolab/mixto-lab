import { measure } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { insideOf, nameIn } from "./inside";
import type { Tile } from "./layout";
import { GENRES, LATE, LETTERS, LIBRARIES, laidOut, readIn, readOver } from "./testing";

const of = (tiles: readonly Tile[], name: string): Tile => {
  const found = tiles.find(({ item }) => item.name === name);
  if (!found) throw new Error(`no tile called ${name}`);
  return found;
};
/** How tall a piece is: from its first line to its last one. */
const tall = (d: string): number => {
  const all = [...d.matchAll(/(?:M|L)[\d.-]+ ([\d.-]+)|V([\d.-]+)/g)].map(([, at, to]) =>
    Number(at ?? to),
  );
  return all.length === 0 ? 0 : Math.max(...all) - Math.min(...all);
};

describe("each rectangle", () => {
  it("has what it had and, strong, what came; of what went away, an empty band", () => {
    const { tiles } = laidOut(LIBRARIES, [900, 400]);
    const rose = of(tiles, "Hill");
    expect(rose.lost).toBe("");
    // 280 of 700 is what came: two fifths of its height.
    expect(tall(rose.added) / rose.box.height).toBeCloseTo(0.4, 1);
    const fell = of(tiles, "Harbor");
    expect(fell.added).toBe("");
    expect(fell.lost).not.toBe("");
    const same = of(tiles, "Riverside");
    expect([same.added, same.lost]).toEqual(["", ""]);
  });

  it("has nothing of that when there is nothing to compare it with, or it was not asked", () => {
    for (const { tiles } of [
      laidOut({ ...LIBRARIES, compared: false }, [900, 400]),
      laidOut(LIBRARIES, [900, 400], { says: "none" }),
      laidOut(LIBRARIES, [900, 400], { says: "half" }),
    ]) {
      expect(tiles.every(({ added, lost }) => added === "" && lost === "")).toBe(true);
    }
    expect(
      laidOut(LIBRARIES, [900, 400], { says: "half" })
        .tiles.filter(({ strong }) => strong)
        .map(({ item }) => item.name),
    ).toEqual(["Central"]);
  });

  it("says its name and as many of its figures as fit, in the order they were chosen", () => {
    expect(readIn(laidOut(LIBRARIES, [900, 400])).slice(0, 2)).toEqual([
      "Central 5,000 +400",
      "Harbor 2,600 -300",
    ]);
    const figures = [{ says: "percent" }, { says: "share" }];
    expect(readIn(laidOut(LIBRARIES, [900, 400], { figures }))[0]).toBe("Central +8.7% 50.0%");
    expect(readIn(laidOut(LIBRARIES, [900, 400], { figures: [] }))[0]).toBe("Central");
  });

  it("writes nothing over the place where two colors meet", () => {
    const body = 0.42;
    for (let height = 20; height < 90; height += 3) {
      for (let edge = 2; edge < height; edge += 3) {
        const words = insideOf(
          "Riverside",
          [
            { text: "1,400", tone: "plain", word: null },
            { text: "+300", tone: "up", word: null },
          ],
          { width: 90, height, edge },
          LETTERS,
        );
        for (const { y, letter } of words) {
          const half = body * LETTERS[letter === "small" ? "caption" : "row"].size;
          expect(y + half <= edge || y - half >= edge, `${height} ${edge} ${y}`).toBe(true);
          expect(y + half).toBeLessThanOrEqual(height);
        }
      }
    }
  });

  it("keeps its name whole: with a smaller letter, in some lines or, in a wide one, cut", () => {
    const named = (name: string, width: number, height = 80) =>
      nameIn(name, { width, height, edge: height }, LETTERS);
    expect(named("Riverside", 100)).toMatchObject({ letter: "name", lines: ["Riverside"] });
    expect(named("Riverside", 74)).toMatchObject({ letter: "small", lines: ["Riverside"] });
    expect(named("Riverside", 60)).toBeNull();
    expect(named("Hall of the harbor", 86)).toMatchObject({ lines: ["Hall of", "the harbor"] });
    // A letter on its own is not a line.
    expect(named("18 a 29", 40)).toBeNull();
    expect(named("Department of something very long to say", 90, 30)?.lines[0]).toMatch(/…$/);
    expect(named("Riverside", 100, 10)).toBeNull();
  });
});

describe("the ones that are too small to say their name", () => {
  it("go under one title with their figure, and they are still there", () => {
    const { tiles, regions, gathered } = laidOut(LIBRARIES, [420, 220]);
    expect(regions).toHaveLength(1);
    expect(gathered.length).toBeGreaterThan(1);
    expect(readOver(regions)[0]).toMatch(/^Others \(\d\)/);
    expect(tiles).toHaveLength(8);
    const own = tiles.filter(({ item }) => !gathered.includes(item));
    expect(own.every(({ words }) => words.length > 0)).toBe(true);
  });

  it("are never a single one, nor one that is much of the whole", () => {
    const sized = (rows: readonly (readonly [string, number])[], width: number, height: number) =>
      laidOut({ rows }, [width, height]);
    for (let width = 60; width < 700; width += 40) {
      const { gathered, regions } = laidOut(LIBRARIES, [width, 150]);
      expect(gathered.length).not.toBe(1);
      expect(regions.every(({ title }) => title.every(({ text }) => !text.endsWith("…")))).toBe(
        true,
      );
    }
    const three = sized(
      [
        ["A very long name to write", 50],
        ["Another very long name to write", 40],
        ["And the last long name to write", 20],
      ],
      200,
      70,
    );
    expect(three.gathered).toEqual([]);
    expect(three.tiles).toHaveLength(3);
  });

  it("stay where they are when whoever made it does not want them together", () => {
    const { regions, tiles } = laidOut(LIBRARIES, [420, 220], { gather: false });
    expect(regions).toEqual([]);
    expect(tiles).toHaveLength(8);
  });

  it("are the ones past the cap too, and what the source had gathered goes with them", () => {
    const { regions, gathered } = laidOut(LIBRARIES, [900, 400], { maxParts: 4, gather: false });
    expect(gathered.map(({ name }) => name)).toEqual([
      "Hill",
      "Old Town",
      "North",
      "Van one",
      "Van two",
    ]);
    expect(readOver(regions)[0]).toBe("Others (5) 1,000 +37.9%");
    // As many rectangles as were asked for, and the last one does not say again what its title says.
    const { tiles } = laidOut(LIBRARIES, [900, 400], { maxParts: 4, gather: false });
    expect(readIn({ tiles })).toEqual([
      "Central 5,000 +400",
      "Harbor 2,600 -300",
      "Riverside 1,400 0",
      "",
    ]);
    const rest = laidOut({ ...LIBRARIES, rest: { row: 7, of: 12 } }, [900, 400], {
      maxParts: 4,
      gather: false,
    });
    expect(readOver(rest.regions)[0]).toMatch(/^Others \(16\)/);
  });

  it("do not say what they are worth together when it does not add up", () => {
    const { regions } = laidOut(LATE, [500, 200], { maxParts: 2, gather: false });
    expect(readOver(regions)).toEqual(["Others (2)"]);
  });

  it("are seen closer when their title is touched, and the ones left are under it again", () => {
    const closer = laidOut(LIBRARIES, [420, 220], {}, { part: null, deeper: 1 });
    expect(closer.head?.title[0]?.text).toMatch(/^Others/);
    expect(closer.tiles.every(({ item }) => item.name !== "Central")).toBe(true);
    expect(readIn(closer)[0]).not.toBe("");
    // Going closer than there is to see is staying there.
    const far = laidOut(LIBRARIES, [420, 220], {}, { part: null, deeper: 9 });
    expect(far.tiles.length).toBeGreaterThan(0);
  });

  it("goes together what nobody could point at", () => {
    const rows = Array.from({ length: 150 }, (_, at) => [`Branch ${at}`, 1000 / (at + 1)]);
    const { tiles } = laidOut({ rows }, [300, 120]);
    expect(tiles.length).toBeLessThan(150);
    for (const { box } of tiles.slice(0, -1)) {
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(4);
    }
    expect(tiles.at(-1)?.item.one.kind).toBe("rest");
  });
});

describe("what was there before and is not now", () => {
  it("is an empty rectangle with what it was, once all of it is known", () => {
    const given = {
      compared: true,
      rows: [
        ["Central", 500, 450],
        ["Harbor", 300, 280],
      ],
      whole: [800, 900] as const,
    };
    const { tiles } = laidOut(given, [600, 200]);
    const gone = of(tiles, "No longer there");
    expect(gone.had).toBe("");
    expect(gone.lost).not.toBe("");
    expect(readIn({ tiles: [gone] })).toEqual(["No longer there -170"]);
    expect(of(laidOut(given, [600, 200], { goneName: "Closed" }).tiles, "Closed")).toBeDefined();
  });
});

describe("a part with others inside", () => {
  it("has its title with its figure, and what is inside it in its own place", () => {
    const { regions, tiles, head } = laidOut(GENRES, [900, 400]);
    expect(head).toBeNull();
    expect(readOver(regions)).toEqual([
      "Central 5,000 +8.7%",
      "Harbor 2,600 -10.3%",
      "Hill 700 +66.7%",
    ]);
    expect(tiles).toHaveLength(7);
    for (const { item, box } of tiles) {
      const region = regions.find(({ part }) => part.key === item.of?.key);
      expect(region).toBeDefined();
      expect(box.x).toBeGreaterThanOrEqual((region?.box.x ?? 0) - 0.001);
      expect(box.y).toBeGreaterThanOrEqual((region?.box.y ?? 0) + 18);
    }
    expect(readOver(laidOut(GENRES, [900, 400], { titles: [] }).regions)[0]).toBe("Central");
  });

  it("is seen alone when its title is touched", () => {
    const all = laidOut(GENRES, [900, 400]);
    const central = all.regions[0]?.part.key ?? "";
    const { head, tiles, regions } = laidOut(GENRES, [900, 400], {}, { part: central, deeper: 0 });
    expect(head?.title[0]?.text).toBe("Central");
    expect(regions).toEqual([]);
    expect(tiles.map(({ item }) => item.name)).toEqual(["Novel", "Comic", "Poetry"]);
    // One that is not there any more, with other data, is all of it again.
    const gone = laidOut(GENRES, [900, 400], {}, { part: "nobody", deeper: 0 });
    expect(gone.regions).toHaveLength(3);
  });

  it("says what its figure has and none of them says, and gathers what is past the cap", () => {
    const given = {
      ...GENRES,
      parts: [
        ["Central", 5600, 5000],
        ["Harbor", 2600, 2900],
        ["Hill", 700, 420],
      ],
      whole: [8900, 8320] as const,
    };
    expect(readIn(laidOut(given, [900, 400]))).toContain("Others 600 +200");
    const capped = laidOut(GENRES, [900, 400], { maxParts: 2 });
    expect(capped.tiles.map(({ item }) => item.name)).toEqual([
      "Novel",
      "Others (2)",
      "Novel",
      "Comic",
      "Novel",
      "Poetry",
    ]);
  });
});

describe("its figures", () => {
  it("are written as the column says", () => {
    const value = measure("fines", { type: "decimal", format: "currency", currency: "EUR" });
    const { tiles } = laidOut({ ...LIBRARIES, value }, [900, 400]);
    expect(readIn({ tiles })[0]).toContain("€5,000");
  });
});
