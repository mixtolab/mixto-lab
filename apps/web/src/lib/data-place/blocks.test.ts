import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import { type PlaceBlock, type PlaceFilter, placeBlocks, placeMaps } from "./blocks";
import type { Place, PlaceModel, PlaceSource, PlaceTable } from "./place";
import { ageOf, foldersOf, placeProblems } from "./state";

const id = (at: number) => `00000000-0000-4000-8000-00000000000${at}`;
const order = new Intl.Collator("es", { numeric: true });
const ALL: PlaceFilter = {
  search: "",
  source: null,
  folder: null,
  problems: false,
  inQuery: new Set(),
};

const table = (
  at: number,
  name: string,
  columns: readonly string[],
  more: Partial<PlaceTable> = {},
): PlaceTable => ({
  id: id(at),
  name,
  description: null,
  folder: null,
  published: true,
  sources: ["db"],
  source: null,
  columns: columns.map((one) => ({ name: one, type: "text", label: null })),
  lost: [],
  saved: false,
  readAt: null,
  state: "ok",
  rows: null,
  ...more,
});

const LOANS = table(1, "Préstamos", ["day", "book_id", "reader_id"]);
const BOOKS = table(2, "Libros", ["book_id", "title", "shelf_id"], { sources: ["file"] });
const SHELVES = table(3, "Estantes", ["shelf_id", "room"], { folder: "Salas" });
const READERS = table(4, "Lectores", ["reader_id", "district"]);
const TREES = table(5, "Árboles", ["species", "height"], { folder: "Parque" });

const joinOf = (from: string, to: string, column: string) => ({
  from,
  to,
  on: [{ from: column, to: column }],
  cardinality: "many_to_one" as const,
  default: true,
});
const LIBRARY: DataModel = {
  ...emptyDataModel(),
  tables: {
    loans: { datasetId: id(1), kind: "rows" },
    books: { datasetId: id(2), kind: "rows", key: ["book_id"] },
    shelves: { datasetId: id(3), kind: "rows" },
    readers: { datasetId: id(4), kind: "rows" },
  },
  relations: {
    a: joinOf("loans", "books", "book_id"),
    b: joinOf("books", "shelves", "shelf_id"),
    c: joinOf("loans", "readers", "reader_id"),
  },
  measures: Object.fromEntries(
    ["one", "two", "three", "four", "five"].map((name) => [
      name,
      { table: "loans", value: { kind: "aggregate", agg: "count_rows" } } as const,
    ]),
  ),
};
const model = (document: DataModel | null, more: Partial<PlaceModel> = {}): PlaceModel => ({
  id: "m",
  name: "Biblioteca",
  published: true,
  document,
  pages: { seen: [], total: 0 },
  asked: {},
  ...more,
});
/** A source that did not answer the last time. */
const silent = (id: string): PlaceSource => ({
  id,
  name: id,
  kind: "PostgreSQL",
  family: "sql",
  icon: null,
  installed: true,
  test: { at: "2026-03-05T10:00:00Z", ok: false },
});
const place = (models: readonly PlaceModel[], more: Partial<Place> = {}): Place => ({
  sources: [],
  tables: [LOANS, BOOKS, SHELVES, READERS, TREES],
  models,
  ...more,
});
const blocksOf = (all: Place, filter: PlaceFilter = ALL) =>
  placeBlocks(all, placeMaps(all, order), filter, order);
const problemsOf = (all: Place) => placeProblems(all, placeMaps(all, order));
const seen = (blocks: readonly PlaceBlock[]) =>
  blocks.map((block) => [
    block.model?.name ?? null,
    ...block.rows.map((row) => `${"· ".repeat(row.lines.length)}${row.title}`),
  ]);

describe("how the place for data is laid out", () => {
  it("puts each table under the one that leads to it, and apart those of no model", () => {
    expect(seen(blocksOf(place([model(LIBRARY)]), ALL))).toEqual([
      ["Biblioteca", "Préstamos", "· Libros", "· · Estantes", "· Lectores"],
      [null, "Árboles"],
    ]);
  });

  it("knows where the line of each one goes on, and what one row of it is", () => {
    const [block] = blocksOf(place([model(LIBRARY)]), ALL);
    expect(block?.rows.map((row) => [row.title, row.under, row.lines, row.rowOf])).toEqual([
      ["Préstamos", null, [], []],
      ["Libros", "Préstamos", [true], ["book_id"]],
      ["Estantes", "Libros", [true, false], []],
      ["Lectores", "Préstamos", [false], []],
    ]);
  });

  it("draws once a table two others lead to, and says it in the other one", () => {
    const shared: DataModel = {
      ...LIBRARY,
      relations: { ...LIBRARY.relations, d: joinOf("readers", "shelves", "shelf_id") },
    };
    const [block] = blocksOf(place([model(shared)]), ALL);
    expect(block?.rows.filter((row) => row.title === "Estantes")).toHaveLength(1);
    expect(block?.rows.find((row) => row.title === "Lectores")?.also).toEqual(["Estantes"]);
  });

  it("ends with tables that lead to each other in a circle", () => {
    const circle: DataModel = {
      ...emptyDataModel(),
      tables: { a: { datasetId: id(1), kind: "rows" }, b: { datasetId: id(2), kind: "rows" } },
      relations: { one: joinOf("a", "b", "book_id"), two: joinOf("b", "a", "book_id") },
    };
    const [block] = blocksOf(place([model(circle)]), ALL);
    expect(block?.rows).toHaveLength(2);
  });

  it("says which table of a model nothing joins", () => {
    const { a, b } = LIBRARY.relations;
    const apart: DataModel = { ...LIBRARY, relations: { ...(a && b ? { a, b } : {}) } };
    const [block] = blocksOf(
      place([model(apart)], { tables: [LOANS, BOOKS, SHELVES, { ...READERS, columns: [] }] }),
      ALL,
    );
    expect(block?.rows.filter((row) => row.alone).map((row) => row.title)).toEqual(["Lectores"]);
  });

  it("shows few figures, those that more pages ask for first", () => {
    const [block] = blocksOf(place([model(LIBRARY, { asked: { two: 3, one: 1 } })]), ALL);
    expect(block?.measures.map((one) => one.name)).toEqual(["two", "one", "five", "four"]);
  });

  it("says a model has no measures only if it has none, whatever is left out", () => {
    const without = (document: DataModel | null, filter: Partial<PlaceFilter> = {}) =>
      blocksOf(place([model(document)]), { ...ALL, ...filter })[0]?.without;
    expect(without(LIBRARY)).toBeNull();
    expect(without(LIBRARY, { source: "db" })).toBeNull();
    expect(without({ ...LIBRARY, measures: {} })).toBe("measures");
    expect(without(emptyDataModel())).toBe("tables");
    expect(without(null)).toBe("tables");
  });

  it("puts first the models that more pages use", () => {
    const blocks = blocksOf(
      place([
        model(null, { id: "x", name: "Ayuda" }),
        model(null, { id: "y", name: "Clima", pages: { seen: [], total: 2 } }),
      ]),
      ALL,
    );
    expect(blocks.map((one) => one.model?.name ?? null)).toEqual(["Clima", "Ayuda", null]);
  });
});

describe("what is searched", () => {
  const search = (text: string) => blocksOf(place([model(LIBRARY)]), { ...ALL, search: text });

  it("finds a table without its accents or capitals, and does not draw it joined to nothing", () => {
    expect(seen(search("arbol"))).toEqual([[null, "Árboles"]]);
    expect(seen(search(" LIBRO "))).toEqual([["Biblioteca", "Libros"]]);
  });

  it("finds a column and puts it before the others", () => {
    const [block] = search("title");
    expect(block?.rows.map((row) => row.title)).toEqual(["Libros"]);
    expect(block?.rows[0]?.columns.map((one) => one.name)).toEqual([
      "title",
      "book_id",
      "shelf_id",
    ]);
  });

  it("finds a measure without its tables, and with the name of the model all of it", () => {
    const [block] = search("three");
    expect([block?.measures.map((one) => one.name), block?.rows]).toEqual([["three"], []]);
    expect(search("biblio")[0]?.rows).toHaveLength(4);
  });

  it("finds a table by its description or its query, and says so", () => {
    const all = place([model(LIBRARY)], {
      tables: [LOANS, BOOKS, SHELVES, READERS, { ...TREES, description: "Censo del municipio" }],
    });
    const by = (filter: Partial<PlaceFilter>) =>
      blocksOf(all, { ...ALL, ...filter }).flatMap((block) =>
        block.rows.map((row) => [row.title, row.by]),
      );
    expect(by({ search: "censo" })).toEqual([["Árboles", "description"]]);
    expect(by({ search: "group by", inQuery: new Set([id(4)]) })).toEqual([["Lectores", "query"]]);
    expect(by({ search: "lector", inQuery: new Set([id(4)]) })).toEqual([["Lectores", null]]);
  });

  it("finds nothing that is not there", () => {
    expect(search("zzz")).toEqual([]);
  });

  it("leaves only what comes from a source or is in a folder, without figures", () => {
    const blocks = blocksOf(place([model(LIBRARY)]), { ...ALL, source: "file" });
    expect(seen(blocks)).toEqual([["Biblioteca", "Libros"]]);
    expect(blocks[0]?.measures).toEqual([]);
    const folder = blocksOf(place([model(LIBRARY)]), { ...ALL, folder: "Parque" });
    expect(seen(folder)).toEqual([[null, "Árboles"]]);
  });
});

describe("how it stands", () => {
  it("says nothing is wrong only if nothing known is", () => {
    expect(problemsOf(place([model(LIBRARY)]))).toEqual([]);
  });

  it("says first the source that does not answer, and then what each table lost", () => {
    const problems = problemsOf(
      place([model(LIBRARY)], {
        sources: [silent("db")],
        tables: [
          LOANS,
          BOOKS,
          { ...TREES, lost: [{ name: "height", label: "Altura" }], state: "late" },
          { ...READERS, state: "failed" },
        ],
      }),
    );
    expect(problems.map((one) => one.kind)).toEqual(["source", "gone", "lost", "failed", "late"]);
    expect(problems[0]).toMatchObject({ tables: 3 });
  });

  it("says which model uses a column that no longer comes, and does not count it as there", () => {
    const bare = {
      ...BOOKS,
      columns: (BOOKS.columns ?? []).filter((one) => one.name !== "shelf_id"),
    };
    const all = place([model(LIBRARY)], { tables: [LOANS, bare, SHELVES, READERS] });
    expect(problemsOf(all)).toEqual([
      { kind: "missing", model: "m", name: "Biblioteca", table: "Libros", column: "shelf_id" },
    ]);
    expect(blocksOf(all)[0]?.rows.find((row) => row.title === "Libros")?.lost).toEqual([
      "shelf_id",
    ]);
  });

  it("leaves only what has something wrong", () => {
    const all = place([model(LIBRARY)], {
      tables: [LOANS, BOOKS, { ...SHELVES, state: "late" }, READERS, TREES],
    });
    expect(seen(blocksOf(all, { ...ALL, problems: true }))).toEqual([["Biblioteca", "Estantes"]]);
    expect(blocksOf(place([model(LIBRARY)]), { ...ALL, problems: true })).toEqual([]);
  });

  it("leaves what is read live from a source that is down, and not what is saved from it", () => {
    const all = place([], {
      sources: [silent("db")],
      tables: [
        { ...LOANS, sources: ["db"] },
        { ...BOOKS, sources: ["db"], saved: true },
        { ...TREES, sources: ["another"] },
      ],
    });
    expect(seen(blocksOf(all, { ...ALL, problems: true }))).toEqual([[null, "Préstamos"]]);
  });

  it("says first a source with tables, and last one nothing depends on", () => {
    const all = place([], {
      sources: [silent("idle"), silent("db")],
      tables: [{ ...LOANS, state: "failed" }],
    });
    expect(
      problemsOf(all).map((one) => (one.kind === "source" ? one.source.name : one.kind)),
    ).toEqual(["db", "failed", "idle"]);
  });

  it("says a lost column by its title, and no longer among the others", () => {
    const [block] = blocksOf(
      place([], { tables: [{ ...TREES, lost: [{ name: "height", label: "Altura" }] }] }),
    );
    expect(block?.rows.map((row) => [row.lost, row.columns.map((one) => one.name)])).toEqual([
      [["Altura"], ["species"]],
    ]);
  });

  it("says nothing of a table whose columns are not known", () => {
    const all = place([model(LIBRARY)], {
      tables: [LOANS, { ...BOOKS, columns: null, published: false }, SHELVES, READERS],
    });
    expect(problemsOf(all)).toEqual([]);
    expect(blocksOf(all)[0]?.rows.flatMap((row) => row.lost)).toEqual([]);
  });

  it("takes the age of the oldest copy, and does not give one to what is read live", () => {
    const copy = (readAt: string | null) => ({ saved: true, readAt });
    expect(ageOf([])).toEqual({ kind: "none" });
    expect(ageOf([{ ...LOANS, readAt: "2026-02-01" }])).toEqual({ kind: "live" });
    expect(ageOf([copy(null)])).toEqual({ kind: "unread" });
    expect(ageOf([copy("2026-03-05"), LOANS, copy("2026-03-01")])).toEqual({
      kind: "read",
      at: "2026-03-01",
    });
  });

  it("counts the tables of each folder", () => {
    expect(foldersOf([SHELVES, TREES, LOANS, { ...BOOKS, folder: "Parque" }], order)).toEqual([
      { name: "Parque", tables: 2 },
      { name: "Salas", tables: 1 },
    ]);
  });
});
