import { partKey } from "@mixto/widgets-kit/parts";
import { dimension, type Given } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { figuresOf, type Lying, opensWith, type Row, RULE, type Standing } from "./layout";
import { BUDGET, GENRES, LIBRARIES, laidOut, MANY, MONTHS } from "./testing";

type Laid = Parameters<typeof laidOut>;
const lying = (...given: Laid): Lying => {
  const found = laidOut(...given);
  if (found.kind !== "lying") throw new Error("it stands");
  return found;
};
const standing = (...given: Laid): Standing => {
  const found = laidOut(...given);
  if (found.kind !== "standing") throw new Error("it lies");
  return found;
};
const named = (row: Row): string =>
  row.kind === "step"
    ? row.step.kind === "subtotal"
      ? row.step.name
      : String(row.step.part.name ?? row.step.key)
    : row.kind === "inside"
      ? `- ${String(row.one.one?.name ?? "rest")}`
      : row.kind;

describe("lying down", () => {
  it("has a line for each cause between both ends", () => {
    const { rows, columns, headed, scrolls } = lying(LIBRARIES, [620, 360]);
    expect(rows.map(named)).toEqual([
      "start",
      "Central",
      "Harbor",
      "Hill",
      "North",
      "Van",
      "Riverside",
      "end",
    ]);
    expect(columns.map(({ key }) => key)).toEqual(["value", "percent"]);
    expect([headed, scrolls]).toEqual([true, false]);
  });

  it("without anything to compare with it does not start from a figure", () => {
    const { rows, columns } = lying(BUDGET, [620, 360]);
    expect(rows.map(named)).toEqual([
      "Members",
      "Grants",
      "Books",
      "Staff",
      "Rent",
      "Light",
      "end",
    ]);
    expect(columns).toEqual([]);
  });

  it("gathers as many as it has to, and never what there is at its ends", () => {
    for (const height of [90, 130, 180, 260, 420]) {
      const found = lying(MANY, [620, height]);
      const { rows, size, headed, scrolls } = found;
      expect([rows[0]?.kind, rows.at(-1)?.kind]).toEqual(["start", "end"]);
      expect(rows.filter((row) => row.kind === "step").length).toBeGreaterThanOrEqual(2);
      const tall = rows.length * (size.units * 4 + RULE) - RULE + (headed ? 20 : 0);
      expect(scrolls).toBe(tall > height + 1);
      if (height >= 130) expect(scrolls).toBe(false);
    }
  });

  it("opens what it gathered in the same place, and the scale does not move", () => {
    const size = [620, 260] as const;
    const folded = lying(MANY, size);
    const open = lying(MANY, size, {}, { all: true, inside: new Set() });
    expect(open.rows.filter((row) => row.kind === "step")).toHaveLength(24);
    expect(open.rows.at(-2)?.kind).toBe("fewer");
    expect(open.scrolls).toBe(true);
    expect(open.long).toBe(folded.long);
    for (const value of [21_600, 21_900]) expect(open.scale.at(value)).toBe(folded.scale.at(value));
  });

  it("shows all of them if somebody does not want them gathered", () => {
    const { rows, scrolls } = lying(MANY, [620, 260], { gather: false });
    expect([rows.length, scrolls]).toEqual([26, true]);
    expect(lying(MANY, [620, 800], { maxSteps: 5 }).rows).toHaveLength(7);
  });

  it("shows what is inside a cause under it, without moving the others", () => {
    const size = [620, 360] as const;
    const closed = lying(GENRES, size);
    const open = lying(GENRES, size, {}, { all: false, inside: new Set([partKey("Central")]) });
    expect(closed.opens).toBe(true);
    expect(open.rows.map(named)).toEqual([
      "start",
      "Central",
      "- Novel",
      "- Poetry",
      "- Comics",
      "Harbor",
      "Hill",
      "end",
    ]);
    expect(open.scale.at(9000)).toBe(closed.scale.at(9000));
    expect(lying(GENRES, size, { showInside: false }).opens).toBe(false);
  });

  it("leaves the drawing enough room: the columns go out before it gets narrow", () => {
    for (const width of [240, 300, 360, 480, 620, 900]) {
      const { long, columns } = lying(LIBRARIES, [width, 360]);
      expect(long, `${width}`).toBeGreaterThan(100);
      if (columns.length > 0) expect(long).toBeGreaterThanOrEqual(130);
    }
    expect(lying(LIBRARIES, [240, 360]).columns).toEqual([]);
  });

  it("puts a long name in two lines, whole", () => {
    const long = "Library of the old station beside the harbor";
    const given: Given = { ...LIBRARIES, rows: [...LIBRARIES.rows, [long, 900, 300]] };
    const { linesIn } = lying(given, [620, 420]);
    expect(linesIn(long)).toHaveLength(2);
    expect(linesIn(long).join(" ")).toBe(long);
    expect(linesIn("Hill")).toEqual(["Hill"]);
  });

  it("does not say its scale when it is too low for it", () => {
    expect(lying(LIBRARIES, [620, 140]).headed).toBe(false);
    expect(lying(LIBRARIES, [620, 360], { showScale: false, columns: [] }).headed).toBe(false);
  });
});

describe("what opens", () => {
  it("has its place before every name, also if it is long names that leave no room for all", () => {
    const given: Given = {
      compared: true,
      rows: Array.from({ length: 6 }, (_, at) => [
        `Library of the old station beside the harbor ${at + 1}`,
        100 + 10 * at,
        90,
      ]),
    };
    const { rows, opens } = lying(given, [330, 260]);
    expect(rows.some((row) => row.kind === "step" && row.step.kind === "gathered")).toBe(true);
    expect(opens).toBe(true);
  });

  it("is not a cause with a single thing in it that has no name", () => {
    const given: Given = {
      ...GENRES,
      rows: [
        ["Central", null, 300, 200],
        ["Harbor", "Novel", 100, 90],
        ["Hill", null, 50, 40],
        ["Hill", "Novel", 30, 20],
      ],
    };
    const canOpen = opensWith({ showInside: true });
    const found = lying(given, [700, 300]).rows.flatMap((row) =>
      row.kind === "step" && canOpen(row.step) ? [named(row)] : [],
    );
    expect(found).toEqual(["Hill", "Harbor"]);
  });
});

describe("what several moved", () => {
  const moved = (delta: number) => (Math.round(delta) === 0 ? "0" : delta.toFixed(0));
  const said = (up: number, down: number) => {
    const several = { kind: "gathered", up, down, delta: up + down } as Parameters<
      typeof figuresOf
    >[0];
    return figuresOf(several, { moved });
  };

  it("is what they add and what they take, and not the side that is read as nothing", () => {
    expect(said(8, -3)).toBe("8  -3");
    expect(said(0.01, -3)).toBe("-3");
    expect(said(0.01, -0.01)).toBe("0");
  });
});

describe("standing", () => {
  it("is for dates, when there is room for each one", () => {
    const { steps, each, thick, names } = standing(MONTHS, [700, 300]);
    expect(steps).toHaveLength(6);
    expect(thick).toBeLessThan(each);
    expect(names.map((lines) => lines.join(" "))).toEqual([
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
    ]);
    expect(laidOut(MONTHS, [230, 300]).kind).toBe("lying");
    expect(laidOut(MONTHS, [700, 300], { direction: "lying" }).kind).toBe("lying");
  });

  it("writes its figures round before lying down, when all of them only fit like that", () => {
    const given: Given = {
      ...MONTHS,
      rows: Array.from({ length: 12 }, (_, at) => [
        `2031-${String(at + 1).padStart(2, "0")}-01`,
        1_000_000 + 129_500 * (at + 1),
        1_000_000,
      ]),
    };
    const ways = Array.from({ length: 30 }, (_, at) => {
      const found = laidOut(given, [1200 - 30 * at, 300]);
      return found.kind === "lying" ? "lying" : found.moved(129_500);
    });
    expect([...new Set(ways)]).toEqual(["+129.5K", "+130K", "lying"]);
  });

  it("dates are never gathered", () => {
    const { rows } = lying(MONTHS, [230, 120]);
    expect(rows).toHaveLength(8);
  });

  it("is for anything else if somebody wants it, and what does not fit is gathered", () => {
    expect(laidOut(LIBRARIES, [700, 300]).kind).toBe("lying");
    const found = standing(MANY, [700, 300], { direction: "standing" });
    expect(found.steps.at(-1)?.kind).toBe("gathered");
    expect(found.each).toBeGreaterThanOrEqual(62);
    // What was gathered is seen where there is room for all of them.
    const open = { all: true, inside: new Set<string>() };
    expect(laidOut(MANY, [700, 300], { direction: "standing" }, open).kind).toBe("lying");
  });

  it("lies down by itself when there is something inside its dates", () => {
    const given: Given = {
      ...MONTHS,
      within: dimension("genre", { label: "Genre" }),
      rows: MONTHS.rows.map(([day, now, before]) => [day, "Novel", now, before]),
    };
    expect(laidOut(given, [700, 300]).kind).toBe("lying");
    expect(laidOut(given, [700, 300], { showInside: false }).kind).toBe("standing");
  });

  it("everything is inside of what there is", () => {
    const { floor, scale, steps, end, each, width } = standing(MONTHS, [700, 300]);
    for (const { from, to } of steps) {
      for (const level of [from, to]) {
        expect(floor - scale.at(level)).toBeGreaterThanOrEqual(0);
        expect(floor - scale.at(level)).toBeLessThanOrEqual(floor);
      }
    }
    expect(2 * end + steps.length * each).toBeCloseTo(width, 6);
  });
});
