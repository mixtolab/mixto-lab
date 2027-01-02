import {
  type DataModel,
  dataModelOrderOf,
  emptyDataModel,
  serializeDataModel,
  validateDataModel,
} from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import type { EditorDataset } from "@/lib/page-editor/model";
import {
  areJoined,
  changed,
  cutsOfColumn,
  type ModelStart,
  measuresOfColumn,
  offers,
  redone,
  startEditing,
  undone,
  usesLeftBy,
  withCut,
  withOrder,
  withoutCuts,
  withoutTable,
  withRelation,
  withSummary,
  withTable,
  withTwoTables,
} from "./changes";
import { modelMap } from "./graph";
import { joinableWith, joinedTables, joinOf } from "./joinable";

type Columns = Readonly<Record<string, Partial<EditorDataset["columns"][number]>>>;
const id = (at: number) => `00000000-0000-4000-8000-00000000000${at}`;
const dataset = (at: number, name: string, columns: Columns): EditorDataset => ({
  id: id(at),
  name,
  parameters: [],
  columns: Object.entries(columns).map(([column, part]) => ({
    name: column,
    type: "text",
    label: null,
    ...part,
  })),
});
const READINGS = dataset(1, "Readings", {
  day: { type: "date" },
  station: { type: "integer" },
  rain: { type: "decimal", label: "Rain" },
  year: { type: "integer", role: "dimension" },
  sky: {},
  watcher: { hidden: true },
});
const STATIONS = dataset(2, "Stations", {
  station: { type: "integer" },
  code: { type: "integer" },
  place: { label: "Place" },
  opened: { type: "date" },
  closed: { type: "date" },
});
const DATASETS = new Map([READINGS, STATIONS].map((one) => [one.id, one]));
const START: ModelStart = { timezone: "UTC", weekStart: 1, dateLabel: "Date" };
const ORDER = new Intl.Collator("en");
const mapOf = (model: DataModel) => modelMap(model, DATASETS, [], ORDER);

const one = withTable(emptyDataModel(), READINGS, new Set(), START);
const two = withTable(one.model, STATIONS, new Set(), START);

describe("bringing a table", () => {
  it("takes its only date, and separates by what can be read", () => {
    expect(one.model.tables[one.table]).toMatchObject({
      label: "Readings",
      kind: "rows",
      date: { column: "day", grain: "day" },
    });
    expect(one.model.time).toMatchObject({ label: "Date", zone: "UTC" });
    // Neither what is protected, nor a number, nor the date of the table.
    expect(Object.values(one.model.dimensions).map((cut) => cut.column)).toEqual(["sky"]);
  });

  it("with several dates it does not choose one, and says the join without making it", () => {
    expect(two.model.tables[two.table]).not.toHaveProperty("date");
    expect(two.model.relations).toEqual({});
    expect(mapOf(two.model).joins.map((join) => join.offered)).toEqual([
      expect.objectContaining({ on: [{ from: "station", to: "station" }] }),
    ]);
  });

  it("twice the same one is two tables", () => {
    const again = withTable(one.model, READINGS, new Set(), START);
    expect(again.table).not.toBe(one.table);
    expect(Object.keys(again.model.tables)).toHaveLength(2);
  });
});

describe("by what a cut goes", () => {
  it("is said of every cut of the column, is a use of the other one, and is taken back", () => {
    const sky = { name: "sky", label: null, type: "text" } as const;
    const twice = withCut(one.model, one.table, sky);
    const ordered = withOrder(twice, one.table, "sky", "year");
    expect(dataModelOrderOf(ordered, one.table, "sky")).toBe("year");
    expect(Object.values(ordered.dimensions).map((cut) => cut.orderBy)).toEqual(["year", "year"]);
    const usedIn = (model: DataModel) =>
      [...mapOf(model).lookups, ...mapOf(model).facts].flatMap((table) =>
        table.used.map((column) => column.name),
      );
    expect(usedIn(twice)).not.toContain("year");
    expect(usedIn(ordered)).toContain("year");
    expect(withOrder(ordered, one.table, "sky", null)).toEqual(twice);
    expect(dataModelOrderOf(twice, one.table, "sky")).toBeUndefined();
  });
});

describe("joining two tables", () => {
  const asked = {
    own: { dataset: READINGS, column: "station" },
    other: { dataset: STATIONS, column: "code" },
  };
  const joinedIn = (model: DataModel, side: "own" | "other") => {
    const next = withTwoTables(model, { ...asked, one: side }, START);
    if (next === null) throw new Error("They were not joined");
    return next;
  };

  it("puts in the two, and looks up the one where each value is once", () => {
    const model = joinedIn(emptyDataModel(), "other");
    expect(Object.values(model.relations)).toEqual([
      {
        from: one.table,
        to: two.table,
        on: [{ from: "station", to: "code" }],
        cardinality: "many_to_one",
        default: false,
      },
    ]);
    expect(validateDataModel(serializeDataModel(model))).toMatchObject({ ok: true });
    const turned = Object.values(joinedIn(emptyDataModel(), "own").relations);
    expect(turned).toMatchObject([
      { from: two.table, to: one.table, on: [{ from: "code", to: "station" }] },
    ]);
  });

  it("the code that joins them does not separate", () => {
    const byWords = dataset(3, "Skies", { sky: {}, place: {} });
    const model = withTwoTables(
      emptyDataModel(),
      {
        own: { dataset: READINGS, column: "sky" },
        other: { dataset: byWords, column: "sky" },
        one: "other",
      },
      START,
    );
    expect(Object.values(model?.dimensions ?? {}).map((cut) => cut.column)).toEqual(["place"]);
  });

  it("leaves what was there as it was, and takes no name that is kept", () => {
    const before = withCut(one.model, one.table, { name: "station", label: null, type: "integer" });
    const kept = new Set([two.table]);
    const next = withTwoTables(before, { ...asked, one: "other" }, START, kept);
    expect(next?.tables[one.table]).toBe(before.tables[one.table]);
    expect(next?.dimensions).toMatchObject(before.dimensions);
    expect(Object.keys(next?.tables ?? {})).not.toContain(two.table);
  });

  it("does not join what can already be reached, not even through another table", () => {
    const model = joinedIn(emptyDataModel(), "other");
    expect(withTwoTables(model, { ...asked, one: "other" }, START)).toBeNull();
    const third = withTwoTables(
      model,
      {
        own: { dataset: dataset(3, "Visits", { at: { type: "integer" } }), column: "at" },
        other: { dataset: STATIONS, column: "code" },
        one: "other",
      },
      START,
    );
    if (third === null) throw new Error("They were not joined");
    const [visits = ""] = Object.keys(third.tables).filter((name) => !(name in model.tables));
    expect(areJoined(third, visits, one.table)).toBe(true);
    expect(areJoined(two.model, one.table, two.table)).toBe(false);
  });
});

describe("what a column is for", () => {
  it("stops separating, and starts again", () => {
    const without = withoutCuts(one.model, one.table, "sky");
    expect(cutsOfColumn(without, one.table, "sky")).toEqual([]);
    const back = withCut(without, one.table, { name: "sky", label: null, type: "text" });
    expect(cutsOfColumn(back, one.table, "sky")).toHaveLength(1);
  });

  it("is measured, with a name that is not taken", () => {
    const ask = { table: one.table, column: { name: "rain" }, agg: "sum" as const, label: "Rain" };
    const first = withSummary(one.model, ask);
    const second = withSummary(first.model, ask);
    expect(second.name).not.toBe(first.name);
    expect(measuresOfColumn(second.model, one.table, "rain")).toEqual([first.name, second.name]);
    expect(measuresOfColumn(second.model, one.table, null)).toEqual([]);
    expect(validateDataModel(serializeDataModel(second.model))).toMatchObject({ ok: true });
  });
});

describe("the first measures", () => {
  const labelOf = (agg: string, name: string) => `${agg} ${name}`;
  it("are how many rows there are and what each number adds up to", () => {
    const offered = offers(one.model, mapOf(one.model), labelOf);
    expect(offered.offers.map((offer) => offer.label)).toEqual([
      "count_rows Readings",
      "sum Rain",
      "avg Rain",
      "sum station",
      "avg station",
    ]);
    expect(Object.keys(offered.model.measures)).toEqual(offered.offers.map((offer) => offer.name));
  });

  it("leave for the end what is a code, and give a turn to each table", () => {
    const code = { type: "integer" } as const;
    const amount = { type: "decimal" } as const;
    const many = Object.fromEntries(["a", "b", "c", "d", "e", "f"].map((name) => [name, amount]));
    const wards = dataset(3, "Wards", { day: { type: "date" }, item: code, beds: code, ...many });
    const stock = dataset(4, "Stock", { day: { type: "date" }, item: code, left: code });
    const both = withTable(
      withTable(emptyDataModel(), wards, new Set(), START).model,
      stock,
      new Set(),
      START,
    ).model;
    const datasets = new Map([wards, stock].map((each) => [each.id, each]));
    const labels = offers(both, modelMap(both, datasets, [], ORDER), labelOf).offers.map(
      (offer) => offer.label,
    );
    // The one with a single amount has its place, and the code of the item comes after it.
    expect(labels.slice(0, 6)).toEqual([
      "count_rows Stock",
      "count_rows Wards",
      "sum left",
      "avg left",
      "sum a",
      "avg a",
    ]);
    expect(labels.indexOf("sum item")).toBeGreaterThan(labels.indexOf("sum left"));
    expect(labels).toHaveLength(12);
  });

  it("do not add up what joins two tables", () => {
    const offered = offers(two.model, mapOf(two.model), labelOf);
    expect(offered.offers.map((offer) => offer.column?.name)).not.toContain("station");
  });
});

describe("joining", () => {
  const map = mapOf(two.model);
  const station = [...map.facts, ...map.lookups]
    .find((table) => table.name === one.table)
    ?.used.find((column) => column.name === "station");

  it("offers what holds the same kind of thing, first what is called the same", () => {
    if (station === undefined) throw new Error("no column");
    const [other, ...rest] = joinableWith(two.model, map, { table: one.table, column: station });
    expect(rest).toEqual([]);
    expect(other?.table).toBe(two.table);
    expect(other?.columns.map((column) => column.name)).toEqual(["station", "code"]);
    const joined = withRelation(
      two.model,
      joinOf(map, { table: one.table, column: "station" }, { table: two.table, column: "station" }),
    );
    expect(joinedTables(joined.model, one.table)).toEqual(new Set([two.table]));
    expect(
      joinableWith(joined.model, mapOf(joined.model), { table: one.table, column: station }),
    ).toEqual([]);
  });

  it("looks up in the table whose rows are told apart by the column", () => {
    const stations = two.model.tables[two.table];
    if (stations?.kind !== "rows") throw new Error("no table");
    const keyed = {
      ...two.model,
      tables: { ...two.model.tables, [two.table]: { ...stations, key: ["code"] } },
    };
    // Said from the side of the stations, it goes from the readings to them all the same.
    expect(
      joinOf(
        mapOf(keyed),
        { table: two.table, column: "code" },
        { table: one.table, column: "station" },
      ),
    ).toMatchObject({ from: one.table, to: two.table, on: [{ from: "station", to: "code" }] });
  });
});

describe("taking a table out", () => {
  const joined = withRelation(two.model, {
    from: one.table,
    to: two.table,
    on: [{ from: "station", to: "station" }],
    cardinality: "many_to_one",
    default: false,
  });

  it("takes its joins and what separates by it", () => {
    expect(usesLeftBy(joined.model, two.table)).toEqual([]);
    const without = withoutTable(joined.model, two.table);
    expect(Object.keys(without.tables)).toEqual([one.table]);
    expect(without.relations).toEqual({});
    expect(Object.values(without.dimensions).map((cut) => cut.table)).toEqual([one.table]);
    expect(validateDataModel(serializeDataModel(without))).toMatchObject({ ok: true });
  });

  it("says what is measured in it, which is not taken along", () => {
    const { model, name } = withSummary(joined.model, {
      table: two.table,
      column: null,
      agg: "count_rows",
      label: "Stations",
    });
    expect(usesLeftBy(model, two.table)).toEqual([{ kind: "measure", name }]);
  });
});

describe("undoing", () => {
  const next = (model: DataModel, label: string): DataModel => ({
    ...model,
    tables: { [one.table]: { datasetId: id(1), kind: "rows", label } },
  });

  it("goes back and forward, and something new forgets what was ahead", () => {
    const [a, b] = [next(one.model, "A"), next(one.model, "B")];
    const edited = changed(changed(startEditing(one.model), a, null, 0), b, null, 1);
    expect(undone(edited).now).toBe(a);
    expect(undone(undone(edited)).now).toBe(one.model);
    expect(redone(undone(edited)).now).toBe(b);
    expect(changed(undone(edited), one.model, null, 2).after).toEqual([]);
    expect(undone(startEditing(one.model)).now).toBe(one.model);
  });

  it("undoes at once what was typed in a row in the same place", () => {
    const typed = ["R", "Ra", "Rain"].reduce(
      (edited, label, at) => changed(edited, next(one.model, label), "label", at * 100),
      startEditing(one.model),
    );
    expect(undone(typed).now).toBe(one.model);
  });
});
