/** What the list and the map say of each other (ADR 0371). */
import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import { litBy, type MapChoice, modelMap } from "@/lib/model-map/graph";
import type { ModelPage } from "@/lib/model-map/pages";
import type { ChartData } from "@/lib/page-editor/chart-data";
import type { DataGroup, DataRow } from "@/lib/page-editor/data-list";
import type { EditorDataset } from "@/lib/page-editor/model";
import { chartsUsing, isLit, type PageMap, placeOf, usedFirst } from "./page-map";

const LOANS: EditorDataset = {
  id: "0190f0c4-0000-7000-8000-000000000001",
  name: "Loans",
  parameters: [],
  columns: (["day", "days_out", "room"] as const).map((name) => ({
    name,
    type: name === "day" ? "date" : "integer",
    label: null,
  })),
};
const MODEL: DataModel = {
  ...emptyDataModel(),
  tables: { loans: { datasetId: LOANS.id, kind: "rows" } },
  measures: {
    out: { table: "loans", value: { kind: "aggregate", agg: "sum", column: "days_out" } },
    loans: { table: "loans", value: { kind: "aggregate", agg: "count_rows" } },
  },
};
const READERS: readonly ModelPage[] = [
  { id: "days", name: "Days out", measures: ["out"], reads: [{ table: "loans", column: "room" }] },
  { id: "all", name: "How many", measures: [], reads: [{ table: "loans", column: null }] },
  { id: "declared", name: "Loans", measures: ["loans"] },
];
const page: PageMap = {
  map: modelMap(MODEL, new Map([[LOANS.id, LOANS]]), READERS, new Intl.Collator("en"), {
    offers: [],
  }),
  charts: READERS.map(({ id }) => ({ id }) as ChartData),
};
const lit = (choice: MapChoice, asked: MapChoice) => isLit(page, litBy(page.map, choice), asked);
const ROWS: MapChoice = { kind: "table", name: "loans" };
const column = (name: string): MapChoice => ({ kind: "column", table: "loans", column: name });

describe("the charts that use a piece of data", () => {
  it("on their own or through a measure", () => {
    expect(chartsUsing(page, column("days_out"))).toEqual(["days"]);
    expect(chartsUsing(page, column("room"))).toEqual(["days"]);
    expect(chartsUsing(page, { kind: "measure", name: "out" })).toEqual(["days"]);
    expect(chartsUsing(page, column("day"))).toEqual([]);
  });

  it("how many rows there are is used by whoever counts them, not by whoever reads the table", () => {
    expect(chartsUsing(page, ROWS)).toEqual(["all", "declared"]);
  });
});

describe("what is lit in the list", () => {
  it("that a table is on the way does not say that its rows are counted", () => {
    const days: MapChoice = { kind: "page", at: 0 };
    expect(lit(days, column("days_out"))).toBe(true);
    expect(lit(days, column("room"))).toBe(true);
    expect(lit(days, ROWS)).toBe(false);
    expect(lit({ kind: "page", at: 1 }, ROWS)).toBe(true);
    expect(lit({ kind: "page", at: 2 }, ROWS)).toBe(true);
  });
});

describe("what the page uses", () => {
  const many = (names: readonly string[]): DataModel => ({
    ...MODEL,
    tables: Object.fromEntries(names.map((name) => [name, { datasetId: LOANS.id, kind: "rows" }])),
    measures: Object.fromEntries(
      names.map((name) => [
        `total_${name}`,
        { table: name, value: { kind: "aggregate", agg: "count_rows" } } as const,
      ]),
    ),
  });
  const order = new Intl.Collator("en");
  const names = (pieces: readonly { readonly name: string }[]) => pieces.map((one) => one.name);

  it("goes first, and the rest keeps its order", () => {
    const model = many(["a", "b", "c", "d"]);
    const datasets = new Map([[LOANS.id, LOANS]]);
    const readers = [{ id: "1", name: "One", measures: ["total_c"] }];
    const map = usedFirst(modelMap(model, datasets, readers, order, { offers: [] }));
    expect(names(map.measures)).toEqual(["total_c", "total_a", "total_b", "total_d"]);
    expect(names(map.facts)).toEqual(["c", "a", "b", "d"]);
  });

  it("with no charts, nothing moves", () => {
    const map = modelMap(many(["a", "b"]), new Map([[LOANS.id, LOANS]]), [], order);
    expect(usedFirst(map)).toEqual(map);
  });
});

describe("where a row of the list is on the map", () => {
  const group = (patch: Partial<DataGroup>) =>
    ({ kind: "table", table: null, datasetId: null, ...patch }) as DataGroup;
  const row = (patch: Partial<DataRow>) => ({ column: null, datum: null, ...patch }) as DataRow;

  it("a table on its own goes by its dataset", () => {
    expect(placeOf(group({ datasetId: "ABC" }), row({ column: "title" }))).toEqual({
      kind: "column",
      table: "abc",
      column: "title",
    });
    expect(placeOf(group({ datasetId: "ABC" }), row({}))).toEqual({ kind: "table", name: "abc" });
  });

  it("one of a model, by the name it has there", () => {
    const place = placeOf(group({ table: "loans", datasetId: LOANS.id }), row({ column: "day" }));
    expect(place).toEqual(column("day"));
    expect(placeOf(group({}), row({ column: "day" }))).toBeNull();
  });
});
