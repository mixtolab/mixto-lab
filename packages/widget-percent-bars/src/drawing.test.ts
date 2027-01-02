/** The drawing of the bars, in pixels: the lengths say what the figures say (ADR 0441). */
import { planned } from "@mixto/widgets-kit/parts/columns";
import { roomOf, saying } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { bandsOf, clearOf } from "./bands";
import type { Bar } from "./crossing";
import { insideOf } from "./inside";
import { readOptions } from "./options";
import { standingOf } from "./standing";
import { stripOf, widthsOf } from "./strip";

const letters = roomOf(600, 200).letters;
const PARTS = {
  compared: true,
  rows: [
    ["Shoes", 600, 700],
    ["Clothes", 300, 200],
    ["Bags", 100, 100],
  ],
};

describe("a single bar", () => {
  const { reading, chosen, say } = saying(PARTS, {}, readOptions);
  const strip = stripOf(reading, reading.parts, {
    width: 1000,
    height: 40,
    moves: true,
    halves: false,
  });

  it("gives each part the larger of its two figures, and ends at the edge", () => {
    expect(strip[0]?.from).toBe(0);
    expect(strip.at(-1)?.to).toBeCloseTo(1000);
    const long = strip.map(({ from, to }) => to - from);
    // 700, 300 and 100 of 1100.
    expect((long[0] ?? 0) / (long[2] ?? 1)).toBeCloseTo(7);
    expect((long[1] ?? 0) / (long[2] ?? 1)).toBeCloseTo(3);
  });

  it("draws what went away as an empty stretch, and what came, strong", () => {
    const [shoes, clothes, bags] = strip;
    expect(shoes?.lost).not.toBe("");
    expect(shoes?.added).toBe("");
    expect(clothes?.added).not.toBe("");
    expect(clothes?.lost).toBe("");
    expect([bags?.added, bags?.lost]).toEqual(["", ""]);
  });

  it("without what moved it, each part is only as long as it is", () => {
    const plain = stripOf(reading, reading.parts, {
      width: 1000,
      height: 40,
      moves: false,
      halves: true,
    });
    expect(plain.every(({ lost, added }) => lost === "" && added === "")).toBe(true);
    expect(plain.map(({ strong }) => strong)).toEqual([true, false, false]);
  });

  it("shows what is almost nothing, and the others make room for it", () => {
    const wide = widthsOf([1_000_000, 1, 0], 500);
    expect(wide[1]).toBeGreaterThan(1);
    expect(wide[2]).toBe(0);
    expect(wide.reduce((sum, one) => sum + one, 0)).toBeCloseTo(500);
    expect(widthsOf([0, 0], 500)).toEqual([0, 0]);
  });

  it("writes in a stretch all of it or only its name, and never half a figure", () => {
    const [part] = reading.parts;
    if (!part) throw new Error("no part");
    const columns = planned(chosen.columns, reading.parts, say, letters, 4)[0] ?? [];
    const inside = (width: number, height: number, figures = true) =>
      insideOf(part, width, height, { say, letters, columns, figures });
    expect(inside(300, 64).tells).toBe(true);
    expect(inside(300, 64).words[0]?.text).toBe("Shoes");
    expect(inside(300, 64).words.length).toBeGreaterThan(2);
    expect(inside(60, 64)).toMatchObject({ tells: false, words: [{ text: "Shoes" }] });
    expect(inside(20, 64).words).toEqual([]);
    expect(inside(300, 64, false).words).toHaveLength(1);
  });
});

describe("one bar of several", () => {
  const cell = (of: string, share: number, was: number | null) => ({
    key: of,
    of,
    now: { raw: share, value: share },
    before: { raw: was, value: was },
    row: 0,
    share,
    was,
  });
  const bar: Bar = {
    key: "b",
    kind: "bar",
    name: "B",
    count: 1,
    place: 0,
    size: 1,
    cells: [cell("x", 0.3, 0.2), cell("s", 0.5, 0.6), cell("y", 0.2, 0.2)],
  };

  it("starts with the part they are compared by, and the rest keep their order", () => {
    const { bands } = bandsOf(bar, "s", 100, "none", null);
    expect(bands.map(({ cell, from, to }) => [cell.of, Math.round(from), to])).toEqual([
      ["s", 0, 50],
      ["x", 52, 80],
      ["y", 82, 100],
    ]);
  });

  it("tells apart what is over what it is compared with, and what is missing", () => {
    expect(bandsOf(bar, "s", 100, "whole", 0.4)).toMatchObject({
      had: [0, 40],
      added: [40, 50],
      lost: [0, 0],
    });
    expect(bandsOf(bar, "s", 100, "change", 0.4)).toMatchObject({
      had: [0, 50],
      added: [0, 0],
      lost: [50, 60],
    });
    // Nobody knows with what: nothing is told apart.
    expect(bandsOf(bar, "s", 100, "whole", null)).toMatchObject({ had: [0, 50], added: [0, 0] });
  });

  it("writes in the middle of a stretch, out of the way of the line that crosses it", () => {
    expect(clearOf([0, 100], 40, null)).toBe(30);
    expect(clearOf([0, 100], 40, 20)).toBe(40);
    expect(clearOf([0, 100], 40, 90)).toBe(25);
    expect(clearOf([0, 60], 40, 30)).toBeNull();
  });
});

describe("the bars that stand", () => {
  const says = {
    share: (one: { share: number | null } | undefined) =>
      `${((one?.share ?? 0) * 100).toFixed(1)}%`,
    round: (one: { share: number | null } | undefined) => `${Math.round((one?.share ?? 0) * 100)}%`,
    whole: 0.5,
  };
  const cells = (count: number) =>
    Array.from({ length: count }, () => ({ share: 0.555 }) as Bar["cells"][number]);
  const stand = (count: number, width: number, dated = true, name = "May") =>
    standingOf({
      names: Array.from({ length: count }, () => name),
      dated,
      shares: cells(count),
      says,
      total: ["Total"],
      lined: true,
      width,
      height: 200,
      thickness: "medium",
      letters,
    });

  it("say their shares all in the same way: whole, without decimals or not at all", () => {
    const written = (count: number) => {
      const found = stand(count, 600).inscribed;
      return found && `${found.letter} ${found.text(cells(1)[0])}`;
    };
    expect(written(6)).toBe("small 55.5%");
    expect(written(13)).toBe("caption 55.5%");
    expect(written(16)).toBe("caption 56%");
    expect(written(40)).toBeNull();
  });

  it("say every so many dates, always the last one, and all the names", () => {
    const found = stand(40, 600).names;
    expect(found.at(-1)).toEqual(["May"]);
    expect(found.filter((lines) => lines.length > 0).length).toBeLessThan(40);
    const zones = stand(8, 600, false, "Metropolitan east").names;
    expect(zones.every((lines) => lines.length === 2)).toBe(true);
  });

  it("leave room for what the line says, if it does not take too much", () => {
    expect(stand(12, 600).plot).toBeLessThan(600);
    expect(stand(12, 600).tag).toEqual(["Total"]);
    const narrow = stand(12, 120);
    expect(narrow.plot).toBe(120);
    expect(narrow.tag).toBeNull();
  });
});
