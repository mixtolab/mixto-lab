import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateDataModel } from "./data-model";
import { type OwnColumns, ownDateKey, withOwnColumns } from "./data-model-columns";
import { validateDataModelQuestion } from "./data-model-question";
import { parseFormula } from "./formula/text";

const url = new URL("../fixtures/data-model/v2-all-parts.json", import.meta.url);
const checked = validateDataModel(JSON.parse(readFileSync(url, "utf8")));
if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
const { model } = checked;

const named = (kind: "rows" | "snapshot") => {
  const found = Object.entries(model.tables).find(([, table]) => table.kind === kind);
  if (!found) throw new Error(`The example has no table of ${kind}`);
  return found[0];
};
const rows = named("rows");
const snapshot = named("snapshot");
const ask = (question: object) =>
  validateDataModelQuestion({ model: "0190bbbb-0000-7000-8000-0000000000aa", ...question }, model);
const problems = (question: object) => {
  const result = ask(question);
  return result.ok ? [] : result.problems.map((p) => `${p.path} ${p.reason}`);
};

describe("a column a question brings goes by what the model says of it (ADR 0462)", () => {
  const [named, cut] =
    Object.entries(model.dimensions).find(([, one]) => one.date === undefined) ?? [];
  if (named === undefined || cut === undefined) throw new Error("The example has no plain cut");
  const ordered = {
    ...model,
    dimensions: { ...model.dimensions, [named]: { ...cut, orderBy: "place" } },
  };
  const brought = (column: string) =>
    withOwnColumns(ordered, { _x: { kind: "dimension", table: cut.table, column } }).dimensions._x;

  it("and only that one", () => {
    expect(brought(cut.column)).toMatchObject({ orderBy: "place" });
    expect(brought("another")).not.toHaveProperty("orderBy");
  });
});

describe("the measures of the page a question brings (ADR 0390)", () => {
  const formula = (text: string) => {
    const parsed = parseFormula(text, { kind: "model" });
    if (!parsed.ok) throw new Error(`Not a formula: ${text}`);
    return { kind: "formula", label: "Mine", formula: parsed.formula } as const;
  };

  it("become measures of the model, and are asked for like any other", () => {
    const columns = {
      _double: { ...formula("[venta] * 2"), format: { kind: "number", decimals: 1 } as const },
      _share: formula("[_double] / [venta]"),
    };
    expect(withOwnColumns(model, columns).measures._double).toEqual({
      label: "Mine",
      format: { kind: "number", decimals: 1 },
      value: { kind: "formula", formula: columns._double.formula },
    });
    const sort = [{ field: "_share", direction: "desc" }];
    expect(problems({ columns, measures: ["venta", "_share"], sort })).toEqual([]);
  });

  it.each<[string, object, string[]]>([
    [
      "a measure that is not there",
      formula("[nobody] * 2"),
      ["/columns/_x/formula broken_formula"],
    ],
    [
      "a table that is not there",
      formula("SUM([moon].[a])"),
      ["/columns/_x/formula broken_formula"],
    ],
    ["itself", formula("[_x] + 1"), ["/columns/_x/formula broken_formula"]],
    [
      "a snapshot without saying how it is put together over time",
      formula(`SUM([${snapshot}].[a])`),
      ["/columns/_x/overTime over_time_required"],
    ],
    [
      "movements put together over time",
      { ...formula(`SUM([${rows}].[a])`), overTime: "last" },
      ["/columns/_x/overTime over_time_not_allowed"],
    ],
  ])("refuses one that names %s", (_, one, expected) => {
    expect(problems({ columns: { _x: one }, measures: ["_x"] })).toEqual(expected);
  });

  it("a running total cannot rule the order, as in the model", () => {
    const columns = { _so_far: formula("RUNNING([venta])") };
    const sort = [{ field: "_so_far", direction: "asc" }];
    expect(problems({ columns, measures: ["_so_far"], sort })).toEqual([
      "/sort/0/field sort_by_running",
    ]);
  });
});

describe("the columns a question brings (ADR 0368)", () => {
  it("become a measure and a cut of the model, and nothing it declares changes", () => {
    const own: OwnColumns = {
      _height: { kind: "measure", table: rows, column: "Height (m)", agg: "avg" },
      _place: { kind: "dimension", table: rows, column: "place" },
    };
    const wider = withOwnColumns(model, own);
    expect(wider.measures).toEqual({
      ...model.measures,
      _height: {
        label: "Height (m)",
        table: rows,
        value: { kind: "aggregate", agg: "avg", column: "Height (m)" },
      },
    });
    expect(wider.dimensions).toEqual({
      ...model.dimensions,
      _place: { label: "place", table: rows, column: "place" },
    });
    expect(withOwnColumns(model, {})).toBe(model);
  });

  it("are asked for like any other", () => {
    const asked = {
      columns: {
        _height: { kind: "measure", table: rows, column: "height", agg: "max" },
        _place: { kind: "dimension", table: rows, column: "place" },
      },
      measures: ["_height"],
      by: [{ dimension: "_place" }],
      filters: [{ field: "_place", op: "not_null" }],
      sort: [{ field: "_height", direction: "desc" }],
    };
    expect(problems(asked)).toEqual([]);
  });

  it("how a date is read is said by the model, where it says it", () => {
    const [declared] = Object.entries(model.dimensions).filter(([, one]) => one.date === "local");
    if (!declared) throw new Error("The example has no local date");
    const { table, column } = declared[1];
    const said = (at: string) =>
      withOwnColumns(
        model,
        { _day: { kind: "dimension", table, column: at, date: true } },
        new Set([column, "another_column"].map((one) => ownDateKey({ table, column: one }))),
      ).dimensions._day?.date;
    expect(said(column)).toBe("local");
    // And where it does not, by its values: they turned out to bring their zone.
    expect(said("another_column")).toBe("instant");
    expect(said("one_not_read_yet")).toBe("local");
  });

  it("how many rows there are is called like its table, unless the person says otherwise", () => {
    const labelOf = (label?: string) =>
      withOwnColumns(model, {
        _rows: { kind: "rows", table: rows, ...(label === undefined ? {} : { label }) },
      }).measures._rows?.label;
    expect(labelOf()).toBe(model.tables[rows]?.label ?? rows);
    expect(labelOf("Stations")).toBe("Stations");
  });

  it.each<[string, object, string[]]>([
    [
      "a table the model does not have",
      { _x: { kind: "dimension", table: "moon", column: "a" } },
      ["/columns/_x/table unknown_name", "/measures/0 unknown_name"],
    ],
    [
      "a snapshot without saying how it is put together over time",
      { _x: { kind: "measure", table: snapshot, column: "a", agg: "sum" } },
      ["/columns/_x/overTime over_time_required"],
    ],
    [
      "movements put together over time",
      { _x: { kind: "measure", table: rows, column: "a", agg: "sum", overTime: "last" } },
      ["/columns/_x/overTime over_time_not_allowed"],
    ],
    [
      "a cut used as a figure",
      { _x: { kind: "dimension", table: rows, column: "a" } },
      ["/measures/0 unknown_name"],
    ],
    [
      "a name the model could have",
      { x: { kind: "measure", table: rows, column: "a", agg: "sum" } },
      ["/columns/x bad_name"],
    ],
  ])("refuses %s", (_, columns, expected) => {
    expect(problems({ columns, measures: ["_x"] })).toEqual(expected);
  });
});
