/** What some bars are measured against, how they go together and which columns they can take (ADR 0336). */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { gather, stackColumn } from "@mixto/widgets-kit/columns";
import { measureOf } from "@mixto/widgets-kit/figures";
import { columnsIn, nameNeeds, spanIn } from "@mixto/widgets-kit/named-columns";
import { writers } from "@mixto/widgets-kit/numbers";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { describe, expect, it } from "vitest";
import {
  chosenIn,
  contrastsIn,
  metOf,
  partsIn,
  seenIn,
  sharesOf,
  sortedBy,
  sumOf,
  withoutRest,
} from "./model";
import { readOptions } from "./options";

const environment = { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 } as const;
const write = writers({ environment, reasonText: (reason) => `(${reason})` });
const summed = (name: string, more: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name,
  type: "decimal",
  role: "measure",
  agg: "sum",
  ...more,
});
const NAMES: WidgetColumn = { name: "place", type: "text", role: "dimension" };
const DATES: WidgetColumn = { name: "day", type: "date", role: "dimension" };

function result(
  columns: readonly WidgetColumn[],
  rows: readonly (readonly unknown[])[],
  more: Partial<WidgetResult> = {},
): WidgetResult {
  return {
    columns,
    rows,
    slots: { axis: [columns[0]?.name ?? ""], values: columns.slice(1).map(({ name }) => name) },
    restRow: null,
    rowsBeforeLimit: rows.length,
    truncated: false,
    ...more,
  };
}
const three = result(
  [NAMES, summed("a"), summed("b"), summed("c")],
  [
    ["north", "10", "8", "12"],
    ["south", "5", "9", "3"],
  ],
);
const seen = (main: WidgetResult, options: object, measure = 0) => {
  const chosen = readOptions(options);
  const read = seenIn(partsIn(main, chosen), chosen, measure, write.comparable);
  const names = (parts: typeof read.shown) => parts.map(({ part }) => part.name);
  return { together: read.together, shown: names(read.shown), quiet: names(read.quiet) };
};

describe("how some series go together", () => {
  it("one is on its own, with those it goes against", () => {
    expect(seen(three, { styles: ["solid", "muted", "target"] })).toEqual({
      together: "one",
      shown: ["a"],
      quiet: ["b", "c"],
    });
  });

  it("two are told apart by how far they are, if they are of the same", () => {
    const two = result([NAMES, summed("a"), summed("b")], [["north", 1, 2]]);
    expect(seen(two, {}).together).toBe("pair");
    const other = result(
      [
        NAMES,
        summed("a", { format: "number", unit: "h" }),
        summed("b", { format: "number", unit: "kg" }),
      ],
      [["north", 1, 2]],
    );
    expect(seen(other, {}).together).toBe("group");
  });

  it("several are a group, a total, or one at a time", () => {
    expect(seen(three, {}).together).toBe("group");
    expect(seen(three, { stacked: true }).together).toBe("stack");
    expect(seen(three, { measures: "single" }, 1)).toMatchObject({ together: "one", shown: ["b"] });
  });

  it("if all of them are to compare with, they are what is looked at", () => {
    expect(seen(three, { styles: ["muted", "muted", "muted"] }).shown).toEqual(["a", "b", "c"]);
  });
});

describe("what bars are measured against", () => {
  const goal = result(
    [NAMES, summed("sold"), summed("goal")],
    [
      ["north", "10", "8"],
      ["south", "5", "9"],
      [null, "40", null],
    ],
    {
      restRow: 2,
      comparison: {
        periods: null,
        against: { kind: "previous_year" },
        measures: ["sold"],
        values: [["7"], ["6"], ["30"]],
      },
    },
  );
  const against = (options: object, moved: number | null = null) => {
    const chosen = readOptions({ styles: ["solid", "target"], ...options });
    const { shown, quiet } = seenIn(partsIn(goal, chosen), chosen, 0, write.comparable);
    const own = measureOf(goal, "values", 0);
    const names = { period: { name: "last year", lead: "last year" }, reference: "reference" };
    const { references } = chosen.marks;
    const all = contrastsIn(goal, shown, own, quiet, references, write.comparable, names, moved);
    return { all, references };
  };

  it("is the other period, the goal and the reference lines, each one drawn its way", () => {
    const { all } = against({ references: [{ label: "", kind: "average" }] });
    expect(all.map(({ name, kind }) => [name, kind])).toEqual([
      ["last year", "compared"],
      ["goal", "goal"],
      ["reference", "limit"],
    ]);
    // The others together are not one more of those the average is of, nor are they measured with it.
    expect(all[2]?.values).toEqual([7.5, 7.5, null]);
  });

  it("starts with a level that was written, and then with what whoever looks chose", () => {
    const { all, references } = against({ references: [{ label: "Least", value: 6 }] });
    expect(chosenIn(all, null, references)?.name).toBe("Least");
    expect(chosenIn(all, "comparison", references)?.name).toBe("last year");
    expect(chosenIn(against({}).all, null, [])?.name).toBe("last year");
  });

  it("follows the level someone moved", () => {
    const { all } = against({ references: [{ label: "Least", value: 6 }] }, 9);
    expect(all.at(-1)?.values).toEqual([9, 9, null]);
  });

  it("says how many get there, without the one that is not over", () => {
    const own = measureOf(goal, "values", 0);
    const [, target] = against({}).all;
    if (!target) throw new Error("no goal");
    const groups = [0, 1].map((at) => ({ from: at, to: at }));
    expect(metOf(own, target, groups, false, false)).toMatchObject({ met: 1, count: 2 });
    expect(metOf(own, target, groups, true, false)).toMatchObject({ met: 1, count: 1 });
    expect(metOf(own, target, groups, false, true)).toMatchObject({ met: 1, count: 2 });
  });
});

describe("totals, shares and orders", () => {
  it("add up what is known, without the noise of the sum", () => {
    expect(
      sumOf([
        ["0.1", null],
        ["0.2", null],
      ]).map((one) => (one === null ? null : Number(one))),
    ).toEqual([0.3, null]);
  });

  it("a share is only of what adds up to a whole and arrived whole", () => {
    const main = result(
      [NAMES, summed("a")],
      [
        ["x", "1"],
        ["y", "3"],
      ],
    );
    const own = measureOf(main, "values", 0);
    expect(sharesOf(main, own)).toEqual([0.25, 0.75]);
    expect(sharesOf({ ...main, truncated: true }, own)).toBeNull();
    const average = result(
      [NAMES, summed("a", { agg: "avg" })],
      [
        ["x", "1"],
        ["y", "3"],
      ],
    );
    expect(sharesOf(average, measureOf(average, "values", 0))).toBeNull();
  });

  it("the others go last, whatever the order, and so does what has no figure", () => {
    const main = result(
      [NAMES, summed("a")],
      [
        [null, "90"],
        ["x", "1"],
        ["y", null],
        ["z", "3"],
      ],
      { restRow: 0 },
    );
    const { values } = measureOf(main, "values", 0);
    expect(sortedBy(main, values, true)).toEqual([3, 1, 2, 0]);
    expect(sortedBy(main, values, false)).toEqual([1, 3, 2, 0]);
    expect(withoutRest(main).rows).toHaveLength(3);
    expect(withoutRest(main).restRow).toBeNull();
  });
});

describe("the columns some rows can take", () => {
  const room: PlotRoom = {
    width: 600,
    inset: 20,
    names: [64, 80, 96, 112, 128, 144],
    margins: { none: 0, tiny: 8, small: 16, medium: 32, large: 64, huge: 144 },
    widthOf: (text) => text.length * 7,
  };
  /** The thin spaces of a span, as any other. */
  const plain = (text: string | null) => text?.replace(/\s/gu, " ") ?? null;
  const levels = (main: WidgetResult, others = "Others") =>
    columnsIn(main, measureOf(main, "axis", 0), others, room, environment, write).map(
      ({ level, heads, corner }) => [
        level,
        plain(corner),
        heads.slice(0, 3).map(({ text }) => plain(text)),
      ],
    );
  const from = (first: string, count: number) =>
    Array.from({ length: count }, (_, at) => [
      new Date(Date.parse(`${first}T00:00:00Z`) + at * 86_400_000).toISOString().slice(0, 10),
      "1",
    ]);

  it("are those of its days, its weeks and its months", () => {
    expect(levels(result([DATES, summed("a")], from("2031-03-01", 60)))).toEqual([
      ["row", "Mar – Apr", ["1", "2", "3"]],
      ["week", "2031", ["1–2", "3–9", "10–16"]],
      ["month", "2031", ["Mar", "Apr"]],
    ]);
  });

  it("are only its days when its figures cannot be added up", () => {
    const main = result([DATES, summed("a", { agg: "avg" })], from("2031-03-01", 60));
    expect(levels(main).map(([level]) => level)).toEqual(["row"]);
  });

  it("dates that start a month are called as that month", () => {
    const main = result(
      [DATES, summed("a")],
      [
        ["2031-01-01", 1],
        ["2031-02-01", 2],
      ],
    );
    expect(levels(main)).toEqual([["row", "2031", ["Jan", "Feb"]]]);
    const span = { from: 0, to: 1 };
    expect(plain(spanIn(measureOf(main, "axis", 0), span, write, { locale: "en" }))).toBe(
      "Jan – Feb 2031",
    );
    const years = result(
      [DATES, summed("a")],
      [
        ["2030-01-01", 1],
        ["2031-01-01", 2],
      ],
    );
    expect(levels(years)).toEqual([["row", null, ["2030", "2031"]]]);
  });

  it("the row of the others is called as whoever builds the page says", () => {
    const main = result(
      [NAMES, summed("a")],
      [
        ["x", 1],
        [null, 2],
      ],
      { restRow: 1 },
    );
    expect(levels(main, "The rest")).toEqual([["row", null, ["x", "The rest"]]]);
  });

  it("a name breaks in up to three lines, and with more it does not go under a bar", () => {
    const { widthOf } = room;
    expect(nameNeeds("Costa Norte", 50, widthOf)).toBe(43);
    expect(nameNeeds("Hospital Regional de la Costa Norte", 60, widthOf)).toBe(
      Number.POSITIVE_INFINITY,
    );
    // One long word is cut with a hyphen: it does not need a column as wide as itself.
    expect(nameNeeds("Circunvalación", 70, widthOf)).toBe(50);
  });
});

describe("a stack with a part that is not added up (ADR 0403)", () => {
  const AVERAGE: WidgetColumn = { ...summed("b"), agg: "avg" };
  it("is written like its first part, and is added up over several rows only if all of them are", () => {
    expect(stackColumn([summed("a"), summed("c")])).toEqual(summed("a"));
    for (const order of [
      [summed("a"), AVERAGE],
      [AVERAGE, summed("a")],
    ]) {
      const column = stackColumn(order);
      expect(column?.name).toBe(order[0]?.name);
      expect(gather(column, [10, 20], { from: 0, to: 1 })).toBeNull();
      // A single row is what whoever built it stacked.
      expect(gather(column, [10, 20], { from: 1, to: 1 })).toBe(20);
    }
    expect(gather(stackColumn([summed("a"), summed("c")]), [10, 20], { from: 0, to: 1 })).toBe(30);
  });
});
