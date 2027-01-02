/** What the map reads of its data, and above all what it does not make up (ADR 0396). */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { COLUMNS, ROWS, readMap, WHOLE } from "./read";
import { dimension, mapOf, measure, resultOf } from "./testing";

const ALL = { maxColumns: 31, maxRows: 24, order: "given" } as const;
const ROWS_OF: WidgetResult["rows"] = [
  ["Mon", "Morning", "12"],
  ["Mon", "Evening", 30],
  ["Tue", "Morning", 7],
  ["Tue", "Evening", null],
];
const keys = (lines: readonly { key: unknown }[]) => lines.map(({ key }) => key);
const figures = (lines: readonly { figure: number | null }[]) => lines.map(({ figure }) => figure);

describe("the cells", () => {
  it("go in the order they arrive, from top to bottom and from left to right", () => {
    const read = readMap(mapOf(ROWS_OF), {}, ALL);
    expect(keys(read.columns)).toEqual(["Mon", "Tue"]);
    // The first row that arrives is the one on top.
    expect(keys(read.rows)).toEqual(["Morning", "Evening"]);
    expect(read.at(0, 0)).toEqual({ x: 0, y: 0, value: 12, row: 0 });
    expect(read.at(0, 1)).toMatchObject({ value: 30, row: 1 });
    expect(read.high).toMatchObject({ x: 0, y: 1, value: 30 });
    expect(read.low).toMatchObject({ x: 1, y: 0, value: 7 });
  });

  it("go by what their model says when the first row of each one does not tell it", () => {
    const rows = [
      ["09", "Sunday", 1],
      ["10", "Monday", 2],
      ["10", "Sunday", 3],
    ];
    const main = mapOf(rows);
    const columns = main.columns.map((column) =>
      column.name === "where" ? { ...column, ordered: ["Monday", "Sunday"] } : column,
    );
    const read = readMap({ ...main, columns }, {}, ALL);
    expect(keys(read.rows)).toEqual(["Monday", "Sunday"]);
    expect(read.at(1, 0)).toMatchObject({ value: 2, row: 1 });
    expect(keys(readMap(main, {}, ALL).rows)).toEqual(["Sunday", "Monday"]);
  });

  it("tell a crossing without a value from one that did not come", () => {
    const read = readMap(mapOf([...ROWS_OF, ["Wed", "Morning", 4]]), {}, ALL);
    expect(read.at(1, 1)).toBeNull();
    expect(read.at(2, 1)).toBeUndefined();
    expect(read.blanks).toEqual([{ x: 1, y: 1 }]);
  });

  it("keep the first one of a repeated crossing, and count the rest", () => {
    const twice = [...ROWS_OF, ["Mon", "Morning", 99], ["Tue", "Evening", 5]];
    const read = readMap(mapOf(twice), {}, ALL);
    expect(read.at(0, 0)).toMatchObject({ value: 12, row: 0 });
    // The first one had no value: the one that has it takes its place and nothing is lost.
    expect(read.at(1, 1)).toMatchObject({ value: 5, row: 5 });
    expect(read.repeated).toBe(1);
  });

  it("tell 1 from «1»", () => {
    const rows = [
      ["Mon", 1, 5],
      ["Mon", "1", 6],
    ];
    const read = readMap(mapOf(rows), {}, ALL);
    expect(keys(read.rows)).toEqual([1, "1"]);
    expect(read.repeated).toBe(0);
  });

  it("without any value, or any row, there is nothing to draw", () => {
    for (const rows of [[], [["Mon", "Morning", null]]]) {
      const read = readMap(mapOf(rows), {}, ALL);
      expect(read.cells).toEqual([]);
      expect([read.low, read.high, read.whole]).toEqual([null, null, null]);
    }
  });
});

describe("what a whole row and a whole column come to", () => {
  it("adds what can be added", () => {
    const read = readMap(mapOf(ROWS_OF), {}, ALL);
    expect(read.kind).toBe("total");
    expect(figures(read.rows)).toEqual([19, 30]);
    expect(figures(read.columns)).toEqual([42, 7]);
    expect(read.whole).toBe(49);
    expect(read.rows[0]?.usual).toBe(9.5);
  });

  it("of the lowest and the highest, it is the lowest and the highest", () => {
    const low = readMap(mapOf(ROWS_OF, measure("seen", { agg: "min" })), {}, ALL);
    expect([low.kind, low.whole, ...figures(low.rows)]).toEqual(["min", 7, 7, 30]);
    const high = readMap(mapOf(ROWS_OF, measure("seen", { agg: "max" })), {}, ALL);
    expect([high.kind, high.whole, ...figures(high.rows)]).toEqual(["max", 30, 12, 30]);
  });

  const average = measure("seen", { agg: "avg" });
  const where = dimension("where");
  const extra = {
    [ROWS]: resultOf(
      [where, average],
      [
        ["Evening", 30],
        ["Morning", 8.25],
      ],
      { y: ["where"], value: ["seen"] },
    ),
    [COLUMNS]: resultOf(
      [dimension("when"), average],
      [
        ["Mon", 13],
        ["Tue", 7],
      ],
      { x: ["when"], value: ["seen"] },
    ),
    [WHOLE]: resultOf([average], [[11.4]], { value: ["seen"] }),
  };

  it("an average is the one that was asked for, and never that of its cells", () => {
    const read = readMap(mapOf(ROWS_OF, average), extra, ALL);
    expect(read.kind).toBe("average");
    expect(figures(read.rows)).toEqual([8.25, 30]);
    expect(figures(read.columns)).toEqual([13, 7]);
    expect(read.whole).toBe(11.4);
  });

  it("is not taken from another measure, another calculation or another dimension", () => {
    const asked = (value: WidgetColumn, where: string, rows: WidgetResult["rows"]) =>
      resultOf([dimension(where), value], rows, { y: [where], value: [value.name] });
    const [row] = ROWS_OF.map(([, where]) => String(where));
    const figure = (extraOf: WidgetResult) =>
      readMap(mapOf(ROWS_OF, average), { [ROWS]: extraOf }, ALL).rows[0]?.figure;
    expect(figure(asked(average, "where", [[row, 5]]))).toBe(5);
    // Whoever changes the measure of the map still has, for a moment, what was asked before.
    expect(figure(asked({ ...average, label: "Waited" }, "where", [[row, 5]]))).toBeNull();
    expect(figure(asked({ ...average, agg: "count_distinct" }, "where", [[row, 5]]))).toBeNull();
    expect(figure(asked(average, "sent_from", [[row, 5]]))).toBeNull();
    // Another name for the same thing is the same thing.
    const label = average.label ?? average.name;
    expect(figure(asked({ ...average, name: "other", label }, "where", [[row, 5]]))).toBe(5);
  });

  it("without having asked for it, it is not known: it is not made up", () => {
    for (const agg of ["avg", "count_distinct", undefined] as const) {
      const read = readMap(mapOf(ROWS_OF, measure("seen", { agg })), {}, ALL);
      expect([...figures(read.rows), ...figures(read.columns), read.whole], String(agg)).toEqual(
        Array(5).fill(null),
      );
    }
  });

  it("of a result that came cut there is no total: what is missing is not known", () => {
    for (const more of [{ truncated: true }, { rowsBeforeLimit: 400 }]) {
      const read = readMap(mapOf(ROWS_OF, undefined, undefined, more), {}, ALL);
      expect(read.cells).toHaveLength(3);
      expect([...figures(read.rows), ...figures(read.columns), read.whole]).toEqual(
        Array(5).fill(null),
      );
      expect(read.rows[0]?.usual).toBeNull();
    }
  });
});

describe("the order and the caps", () => {
  const many = mapOf([
    ["a", "first", 1],
    ["b", "first", 2],
    ["c", "first", 90],
    ["a", "second", 10],
    ["a", "third", 5],
    ["c", "fourth", 70],
  ]);

  it("count what is not drawn, and what it comes to still counts", () => {
    const read = readMap(many, {}, { ...ALL, maxColumns: 2, maxRows: 2 });
    expect(keys(read.columns)).toEqual(["a", "b"]);
    expect(keys(read.rows)).toEqual(["first", "second"]);
    // «fourth» only crosses a column that is not drawn: it would be an empty row.
    expect([read.hiddenColumns, read.hiddenRows]).toEqual([1, 1]);
    expect(read.rows[0]?.figure).toBe(93);
    expect(read.whole).toBe(178);
    // The highest is one that is seen.
    expect(read.high?.value).toBe(10);
  });

  it("leave out a column that only crosses rows that are not drawn, unless it is a day", () => {
    const rows = [
      ["a", "first", 5],
      ["a", "second", 6],
      ["b", "third", 7],
    ];
    const read = readMap(mapOf(rows), {}, { ...ALL, maxRows: 2 });
    expect(keys(read.columns)).toEqual(["a"]);
    expect([read.hiddenColumns, read.hiddenRows]).toEqual([0, 1]);
    const days = rows.map(([day, ...rest]) => [day === "a" ? "2026-03-02" : "2026-03-03", ...rest]);
    const dated = readMap(
      mapOf(days, measure("seen"), dimension("day", { type: "date" })),
      {},
      { ...ALL, maxRows: 2 },
    );
    expect(keys(dated.columns)).toEqual(["2026-03-02", "2026-03-03"]);
  });

  it("by their figure, the largest first and what is not known last, before cutting", () => {
    const read = readMap(many, {}, { ...ALL, order: "figure", maxRows: 2 });
    expect(keys(read.rows)).toEqual(["first", "fourth"]);
    const unknown = mapOf(
      [
        ["a", "none", 1],
        ["a", "low", 2],
        ["a", "high", 3],
      ],
      measure("seen", { agg: "avg" }),
    );
    const asked = resultOf(
      [dimension("where"), measure("seen", { agg: "avg" })],
      [
        ["low", 4],
        ["high", 9],
      ],
      { y: ["where"], value: ["seen"] },
    );
    const ordered = readMap(unknown, { [ROWS]: asked }, { ...ALL, order: "figure" });
    expect(keys(ordered.rows)).toEqual(["high", "low", "none"]);
  });
});

describe("dates across", () => {
  const WHEN = dimension("when", { type: "date" });
  const on = (...days: string[]) =>
    keys(
      readMap(
        mapOf(
          days.map((day) => [day, "x", 1]),
          undefined,
          WHEN,
        ),
        {},
        ALL,
      ).columns,
    );

  it("leave room for a day that did not come", () => {
    expect(on("2031-03-01", "2031-03-02", "2031-03-04")).toEqual([
      "2031-03-01",
      "2031-03-02",
      "2031-03-03",
      "2031-03-04",
    ]);
  });

  it("stay as they are when they come from the last one, or would not fit", () => {
    expect(on("2031-03-04", "2031-03-02", "2031-03-01")).toHaveLength(3);
    expect(on("2031-01-01", "2031-01-02", "2031-06-01")).toHaveLength(3);
  });
});
