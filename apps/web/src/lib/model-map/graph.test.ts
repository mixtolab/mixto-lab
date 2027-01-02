import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import type { EditorDataset } from "@/lib/page-editor/model";
import {
  directKey,
  endKey,
  joinKey,
  litBy,
  type MapTable,
  measureKey,
  modelMap,
  offeredKey,
  pageKey,
  stillThere,
} from "./graph";

const id = (at: number) => `00000000-0000-4000-8000-00000000000${at}`;
const dataset = (
  at: number,
  name: string,
  columns: Readonly<Record<string, EditorDataset["columns"][number]["type"]>>,
): EditorDataset => ({
  id: id(at),
  name,
  parameters: [],
  columns: Object.entries(columns).map(([column, type]) => ({ name: column, type, label: null })),
});

const LOANS = dataset(1, "Loans", {
  day: "date",
  book_id: "integer",
  days_out: "integer",
  note: "text",
});
const BOOKS = dataset(2, "Books", { book_id: "integer", title: "text", shelf_id: "integer" });
const SHELVES = dataset(3, "Shelves", { shelf_id: "integer", room: "text" });
const DATASETS = new Map([LOANS, BOOKS, SHELVES].map((one) => [one.id, one]));

const MODEL: DataModel = {
  ...emptyDataModel(),
  tables: {
    shelves: { datasetId: id(3), kind: "rows", key: ["shelf_id"] },
    books: { datasetId: id(2), kind: "rows", key: ["book_id"], label: "Catalogue" },
    loans: {
      datasetId: id(1),
      kind: "rows",
      date: { column: "day", kind: "local", grain: "day" },
    },
  },
  relations: {
    book: {
      from: "loans",
      to: "books",
      on: [{ from: "book_id", to: "book_id" }],
      cardinality: "many_to_one",
      default: false,
    },
    shelf: {
      from: "books",
      to: "shelves",
      on: [{ from: "shelf_id", to: "shelf_id" }],
      cardinality: "many_to_one",
      default: false,
    },
  },
  dimensions: { room: { table: "shelves", column: "room" } },
  measures: {
    out: { table: "loans", value: { kind: "aggregate", agg: "sum", column: "days_out" } },
    loans: { table: "loans", value: { kind: "aggregate", agg: "count_rows" } },
  },
};
const PAGES = [
  { id: "p1", name: "Reading room", measures: ["out"] },
  { id: "", name: "", measures: ["loans"] },
];
const ORDER = new Intl.Collator("es");
const map = modelMap(MODEL, DATASETS, PAGES, ORDER);
const names = (tables: readonly MapTable[]) => tables.map((one) => one.name);
const used = (table: MapTable | undefined) => table?.used.map((one) => one.name);

describe("the map of a model", () => {
  it("goes by the names of things, not by the order of the document", () => {
    const back = <T>(pieces: Record<string, T>): Record<string, T> =>
      Object.fromEntries(Object.entries(pieces).reverse());
    const turned = modelMap(
      { ...MODEL, tables: back(MODEL.tables), measures: back(MODEL.measures) },
      DATASETS,
      PAGES,
      ORDER,
    );
    expect(turned.measures).toEqual(map.measures);
    expect([turned.facts, turned.lookups]).toEqual([map.facts, map.lookups]);
  });

  it("puts what is counted beside the measures, and what is looked up in the order it is reached", () => {
    expect(names(map.facts)).toEqual(["loans"]);
    // The document says the shelves first: what leads to them is above.
    expect(names(map.lookups)).toEqual(["books", "shelves"]);
    expect(map.lookups[0]).toMatchObject({ title: "Catalogue", rowOf: ["book_id"] });
  });

  it("shows the columns the model uses and keeps the others apart", () => {
    expect(used(map.facts[0])).toEqual(["day", "book_id", "days_out"]);
    expect(map.facts[0]?.unused.map((one) => one.name)).toEqual(["note"]);
    expect(map.facts[0]?.used.map((one) => one.joins)).toEqual([false, true, false]);
  });

  it("a measure reads its column, and one that counts rows reads the table", () => {
    expect(new Set(map.measures.map((one) => one.reads))).toEqual(
      new Set([[{ table: "loans", column: "days_out" }], [{ table: "loans", column: null }]]),
    );
  });

  it("says a column that no longer arrives, and a table that cannot be used", () => {
    const poorer = new Map(DATASETS);
    poorer.set(id(1), {
      ...LOANS,
      columns: LOANS.columns.filter((one) => one.name !== "days_out"),
    });
    poorer.delete(id(3));
    const broken = modelMap(MODEL, poorer, [], ORDER);
    expect(broken.facts[0]?.used.filter((one) => one.missing).map((one) => one.name)).toEqual([
      "days_out",
    ]);
    expect(broken.lookups[1]).toMatchObject({ name: "shelves", title: "shelves", dataset: null });
  });

  it("offers a join without counting it as made", () => {
    const { book: _book, ...relations } = MODEL.relations;
    const offered = modelMap({ ...MODEL, relations }, DATASETS, [], ORDER);
    const key = offeredKey({
      from: "loans",
      to: "books",
      on: [{ from: "book_id", to: "book_id" }],
    });
    expect(offered.joins.find((one) => one.key === key)?.offered).toMatchObject({
      from: "loans",
      to: "books",
      cardinality: "many_to_one",
    });
    // It stays where it will be once it is accepted.
    expect(names(offered.facts)).toEqual(["loans"]);
  });

  it("with tables that lead to each other in a circle, none is lost", () => {
    const { shelf } = MODEL.relations;
    if (shelf === undefined) throw new Error("no relation");
    const round = modelMap(
      {
        ...MODEL,
        relations: { ...MODEL.relations, back: { ...shelf, from: "shelves", to: "loans" } },
      },
      DATASETS,
      [],
      ORDER,
    );
    expect(names([...round.facts, ...round.lookups]).sort()).toEqual(["books", "loans", "shelves"]);
  });

  it("an empty model is an empty map", () => {
    expect(modelMap(emptyDataModel(), DATASETS, [], ORDER)).toEqual({
      lookups: [],
      facts: [],
      joins: [],
      measures: [],
      sets: [],
      pages: [],
    });
  });
});

describe("what lights up", () => {
  const has = (lit: ReadonlySet<string>, ...keys: string[]) => keys.map((key) => lit.has(key));

  it("a set, with whose values they are and the measure they have to have (ADR 0430)", () => {
    const sets = { lively: { label: "Lively rooms", dimension: "room", has: "out" } };
    const lively = modelMap({ ...MODEL, sets }, DATASETS, PAGES, ORDER);
    const room = { table: "shelves", column: "room" };
    expect(lively.sets).toEqual([{ name: "lively", title: "Lively rooms", of: room, has: "out" }]);
    const lit = litBy(lively, { kind: "set", name: "lively" });
    const days = { table: "loans", column: "days_out" };
    expect(has(lit, endKey(room), measureKey("out"), endKey(days))).toEqual([true, true, true]);
    expect(has(lit, measureKey("loans"), pageKey(0))).toEqual([false, false]);
    expect(stillThere(lively, { kind: "set", name: "lively" })).toBe(true);
    expect(stillThere(map, { kind: "set", name: "lively" })).toBe(false);
  });

  it("a measure, with what it reads and the pages that ask for it", () => {
    const lit = litBy(map, { kind: "measure", name: "out" });
    expect(
      has(
        lit,
        measureKey("out"),
        endKey({ table: "loans", column: "days_out" }),
        endKey({ table: "loans", column: null }),
        pageKey(0),
      ),
    ).toEqual([true, true, true, true]);
    expect(
      has(lit, measureKey("loans"), pageKey(1), endKey({ table: "books", column: null })),
    ).toEqual([false, false, false]);
  });

  it("a column, with its joins and only the measures that read it", () => {
    const lit = litBy(map, { kind: "column", table: "loans", column: "book_id" });
    expect(
      has(lit, joinKey("book"), endKey({ table: "books", column: "book_id" }), measureKey("out")),
    ).toEqual([true, true, false]);
  });

  it("a page, with everything its measures come from", () => {
    const lit = litBy(map, { kind: "page", at: 1 });
    expect(has(lit, measureKey("loans"), measureKey("out"), pageKey(0))).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("what a page reads on its own, without a measure in between", () => {
    const room = { table: "shelves", column: "room" };
    const note = { table: "loans", column: "note" };
    const gone = { table: "nowhere", column: "note" };
    const own = modelMap(
      MODEL,
      DATASETS,
      [{ id: "p1", name: "By room", measures: ["out"], reads: [room, note, gone] }, ...PAGES],
      ORDER,
      { offers: [] },
    );
    // What a page asks for is used, though the model declares nothing with it.
    expect(used(own.facts[0])).toContain("note");
    const byPage = litBy(own, { kind: "page", at: 0 });
    expect(has(byPage, directKey(0, room), endKey(room), measureKey("out"))).toEqual([
      true,
      true,
      true,
    ]);
    const byColumn = litBy(own, { kind: "column", ...room });
    expect(has(byColumn, directKey(0, room), pageKey(0), pageKey(1), measureKey("out"))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("the rows of a table, with whoever counts them", () => {
    const lit = litBy(map, { kind: "table", name: "loans" });
    expect(has(lit, measureKey("loans"), pageKey(1), measureKey("out"), pageKey(0))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("what was chosen may not be there after a change", () => {
    const { out: _out, ...measures } = MODEL.measures;
    const later = modelMap({ ...MODEL, measures }, DATASETS, PAGES, ORDER);
    expect(stillThere(map, { kind: "measure", name: "out" })).toBe(true);
    expect(stillThere(later, { kind: "measure", name: "out" })).toBe(false);
    // A column nobody uses is still a column of its table.
    expect(stillThere(later, { kind: "column", table: "loans", column: "days_out" })).toBe(true);
  });
});
