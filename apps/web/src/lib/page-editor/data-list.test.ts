/** What the list of data shows (ADR 0388): everything a table brings, and why something is not used. */
import type { DatasetColumnType } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  type DataGroup,
  datasetGroup,
  modelGroups,
  openAtStart,
  searchGroups,
  separatedFrom,
  slotsUsing,
  usedFields,
} from "./data-list";
import type { EditorDataset, EditorModel, EditorModelField, EditorWidgetType } from "./model";

type Given = readonly [name: string, type: DatasetColumnType, patch?: object];
const dataset = (id: string, name: string, columns: readonly Given[]): EditorDataset => ({
  id,
  name,
  columns: columns.map(([column, type, patch]) => ({ name: column, type, label: null, ...patch })),
  parameters: [],
});
const LOANS = dataset("loans", "Loans", [
  ["lent_on", "date", { label: "Lent on" }],
  ["book_id", "integer"],
  ["days", "integer", { label: "Días afuera", unit: "days" }],
  ["fine", "decimal"],
  ["note", "text", { hidden: true }],
]);
const BOOKS = dataset("books", "Books", [
  ["id", "integer"],
  ["title", "text"],
  ["theme", "text"],
]);
const VISITS = dataset("visits", "Visits", [
  ["day", "date"],
  ["people", "integer"],
]);
const DATASETS = new Map([LOANS, BOOKS, VISITS].map((one) => [one.id, one]));

const field = (
  name: string,
  role: "measure" | "dimension",
  columns: readonly (readonly [string, string])[],
  patch: Partial<EditorModelField> = {},
): EditorModelField => ({
  name,
  label: name,
  description: null,
  role,
  type: role === "measure" ? "decimal" : "text",
  levels: [],
  levelRequired: false,
  money: false,
  columns: columns.map(([table, column]) => ({ table, column })),
  ...patch,
});
const cut = { datasetId: "x", column: "x" };
const MODEL: EditorModel = {
  id: "library",
  name: "Library",
  fields: [
    field("lent", "measure", [["loans", "days"]], { cuts: { date: [cut], title: [cut] } }),
    field("visitors", "measure", [["visits", "people"]], { cuts: { date: [cut] } }),
    field(
      "date",
      "dimension",
      [
        ["loans", "lent_on"],
        ["visits", "day"],
      ],
      { type: "date", label: "Date" },
    ),
    field("title", "dimension", [["books", "title"]], { label: "Title" }),
  ],
  currencies: [],
  tables: [
    { name: "loans", label: null, description: null, datasetId: "loans" },
    { name: "books", label: "Catálogo", description: "One row for each book", datasetId: "books" },
    { name: "visits", label: null, description: null, datasetId: "visits" },
  ],
  joins: [
    { table: "loans", column: "book_id" },
    { table: "books", column: "id" },
  ],
};

const groups = modelGroups(MODEL, DATASETS);
const find = (key: string, from: readonly DataGroup[] = groups) => {
  const found = from.find((group) => group.key === key);
  if (!found) throw new Error(`no group ${key}`);
  return found;
};
const rowsOf = (group: DataGroup) => group.rows.map((row) => [row.label, row.note]);

const TYPE = {
  type: "lines",
  data: { slots: [{ name: "axis" }, { name: "values" }] },
} as unknown as EditorWidgetType;
const widget = (axis: string[], values: string[]) => ({
  modelData: { model: "library", slots: { axis, values } },
});

describe("what the list of a model shows", () => {
  it("the measures first, and each table with all its columns", () => {
    expect(groups.map((group) => group.label)).toEqual([null, "Loans", "Catálogo", "Visits"]);
    expect(rowsOf(find("measures"))).toEqual([
      ["lent", null],
      ["visitors", null],
    ]);
    expect(rowsOf(find("t:loans"))).toEqual([
      ["Date", null],
      ["book_id", "joins"],
      ["Días afuera", null],
      ["fine", null],
      ["note", "hidden"],
    ]);
    expect(rowsOf(find("t:books"))).toEqual([
      ["id", "joins"],
      ["Title", null],
      ["theme", null],
    ]);
  });

  it("a column the model already adds up says in which measures, and is given all the same", () => {
    const row = find("t:loans").rows.find((one) => one.column === "days");
    expect(row?.measures?.map((one) => one.label)).toEqual(["lent"]);
    expect(row?.datum).toMatchObject({ kind: "loose", column: { name: "days" } });
  });

  it("every column is given to put, except what is kept from everyone", () => {
    const kept = groups.flatMap((group) => group.rows.filter((row) => row.datum === null));
    expect(kept.map((row) => row.label)).toEqual(["note"]);
  });

  it("how many rows a table has is one more, for whoever draws with it", () => {
    const counted = modelGroups(MODEL, DATASETS, { counts: true });
    const [first] = find("t:books", counted).rows;
    expect(first).toMatchObject({ label: "Catálogo", column: null, counts: true });
    expect(find("t:books").rows.some((row) => row.counts)).toBe(false);
  });

  it("a table the person does not see stays, without columns", () => {
    const [, loans] = modelGroups(MODEL, new Map());
    expect(loans).toMatchObject({ label: "loans", datasetId: null, rows: [] });
  });
});

describe("a table on its own", () => {
  it("offers every column that is not kept", () => {
    const group = datasetGroup(LOANS);
    expect(group.rows.map((row) => [row.label, row.role, row.datum !== null])).toEqual([
      ["Lent on", "dimension", true],
      ["book_id", "measure", true],
      ["Días afuera", "measure", true],
      ["fine", "measure", true],
      ["note", "dimension", false],
    ]);
  });
});

describe("what is in use", () => {
  const source = { kind: "model", model: MODEL } as const;

  it("the common date is marked only in the tables of what is measured", () => {
    const used = usedFields(TYPE, widget(["date"], ["lent"]));
    const marked = groups.flatMap((group) =>
      group.rows
        .filter((row) => slotsUsing(group, row, used, source).length > 0)
        .map((row) => [group.key, row.label, slotsUsing(group, row, used, source)]),
    );
    expect(marked).toEqual([
      ["measures", "lent", ["values"]],
      ["t:loans", "Date", ["axis"]],
    ]);
  });

  it("nothing is marked for a widget that reads something else", () => {
    const used = usedFields(TYPE, widget(["date"], ["lent"]));
    const [first] = find("t:loans").rows;
    if (!first) throw new Error("no row");
    const other = { kind: "dataset", dataset: LOANS } as const;
    expect(slotsUsing(find("t:loans"), first, used, other)).toEqual([]);
    expect(slotsUsing(find("t:loans"), first, used, null)).toEqual([]);
  });

  it("says what does not go together, from both sides", () => {
    const [lent, visitors, date, title] = MODEL.fields;
    if (!lent || !visitors || !date || !title) throw new Error("no fields");
    const shown = usedFields(TYPE, widget(["date"], ["visitors"]));
    expect(separatedFrom(title, MODEL, shown)).toBe(visitors);
    expect(separatedFrom(date, MODEL, shown)).toBeNull();
    const byTitle = usedFields(TYPE, widget(["title"], ["lent"]));
    expect(separatedFrom(visitors, MODEL, byTitle)).toBe(title);
    expect(separatedFrom(lent, MODEL, byTitle)).toBeNull();
  });
});

describe("finding something", () => {
  it("does not mind accents or capitals, and finds by column and by table", () => {
    const found = (text: string) =>
      searchGroups(groups, text).map((group) => [group.key, group.rows.length]);
    expect(found("dias")).toEqual([["t:loans", 1]]);
    expect(found("BOOK_ID")).toEqual([["t:loans", 1]]);
    expect(found("catalogo")).toEqual([["t:books", 3]]);
    expect(found("nothing like it")).toEqual([]);
    expect(searchGroups(groups, "  ")).toBe(groups);
  });
});

describe("what starts open", () => {
  it("everything if it fits; if not, what is in use or the first table", () => {
    const none = usedFields(null, null);
    expect([...openAtStart(groups, none, null)]).toEqual([
      "measures",
      "t:loans",
      "t:books",
      "t:visits",
    ]);
    const wide = Array.from({ length: 30 }, (_, i): Given => [`extra_${i}`, "text"]);
    const large = [LOANS, BOOKS, VISITS].map((one) => ({
      ...one,
      columns: [...one.columns, ...dataset("x", "x", wide).columns],
    }));
    const many = modelGroups(MODEL, new Map(large.map((one) => [one.id, one])));
    expect([...openAtStart(many, none, null)]).toEqual(["measures", "t:loans"]);
    const used = usedFields(TYPE, widget(["title"], []));
    const source = { kind: "model", model: MODEL } as const;
    expect([...openAtStart(many, used, source)]).toEqual(["measures", "t:books"]);
  });
});

describe("a column that is calculated", () => {
  const books = {
    ...BOOKS,
    columns: BOOKS.columns.map((one) =>
      one.name === "title" ? { ...one, calculated: true } : one,
    ),
  };
  const marked = (groups: readonly DataGroup[]) =>
    groups.flatMap(({ rows }) => rows.flatMap((one) => (one.calculated === true ? [one.key] : [])));

  it("is told apart from those its query brings, in its table and in a model", () => {
    expect(marked([datasetGroup(books)])).toEqual(["d:books:title"]);
    expect(marked([datasetGroup(BOOKS)])).toEqual([]);
    const own = new Map(DATASETS).set("books", books);
    expect(marked(modelGroups(MODEL, own))).toEqual(["t:books:title:title"]);
  });
});
