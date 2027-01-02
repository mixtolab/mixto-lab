import { type DataModel, emptyDataModel, validateDataModel } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import { columnAsked, figures, joinAsked, measureBy, rowCounts, withoutBroken } from "./questions";

const id = (at: number) => `00000000-0000-4000-8000-00000000000${at}`;
const MODEL: DataModel = {
  ...emptyDataModel(),
  tables: {
    readings: { datasetId: id(1), kind: "rows", key: ["day", "station_id"] },
    stations: { datasetId: id(2), kind: "rows", key: ["station_id"] },
    stock: {
      datasetId: id(3),
      kind: "snapshot",
      key: ["part"],
      date: { column: "day", kind: "instant", grain: "day" },
      gaps: "none",
    },
  },
  relations: {
    station: {
      from: "readings",
      to: "stations",
      on: [{ from: "station_id", to: "station_id" }],
      cardinality: "many_to_one",
      default: false,
    },
  },
  time: { dimension: "day", zone: "Etc/UTC", weekStart: 1, yearStartMonth: 1 },
  dimensions: { zone: { table: "stations", column: "zone" } },
  hierarchies: {},
  measures: {
    rain: { table: "readings", value: { kind: "aggregate", agg: "sum", column: "rain" } },
    against: {
      value: {
        kind: "formula",
        formula: { kind: "call", fn: "change", args: [{ kind: "measure", name: "rain" }] },
      },
    },
  },
};
const valid = (document: DataModel) => {
  const checked = validateDataModel({ schemaVersion: 3, ...document });
  return checked.ok ? [] : checked.problems;
};

describe("what the screen of a model asks", () => {
  it("counts the rows of every table with a document that is valid", () => {
    const asked = rowCounts(MODEL);
    expect(Object.keys(asked)).toEqual(["readings", "stations", "stock"]);
    for (const [table, { document, question }] of Object.entries(asked)) {
      expect(valid(document)).toEqual([]);
      // What is wrong with another table does not reach it.
      expect(Object.keys(document.tables)).toEqual([table]);
      expect(question).toEqual({ measures: ["table_rows"] });
    }
    // Of photos, only the last one is counted.
    expect(asked.stock?.document.measures.table_rows).toMatchObject({ overTime: "last" });
  });

  it("does not take the sets of the model along: they name fields and measures that do not go", () => {
    const model: DataModel = {
      ...MODEL,
      sets: { wet: { label: "Wet zones", dimension: "zone", has: "rain" } },
    };
    const { station } = MODEL.relations;
    if (station === undefined) throw new Error("no station");
    expect(valid(model)).toEqual([]);
    const asked = [
      ...Object.values(rowCounts(model)),
      columnAsked(model, "readings", { name: "rain", type: "decimal" }).asked,
      columnAsked(model, "stations", { name: "zone", type: "text" }).asked,
      joinAsked(model, "station", station, ["zone"]).total,
    ];
    expect(asked.flatMap(({ document }) => valid(document))).toEqual([]);
  });

  it("asks fifty measures at a time and leaves out one that needs a period", () => {
    const measures = Object.fromEntries(
      Array.from({ length: 70 }, (_, at) => [`m_${at}`, MODEL.measures.rain] as const),
    ) as DataModel["measures"];
    const asked = figures({ ...MODEL, measures: { ...measures, ...MODEL.measures } });
    expect(asked.map((one) => one.question.measures.length)).toEqual([50, 21]);
    expect(asked.flatMap((one) => one.question.measures)).not.toContain("against");
    expect(figures(emptyDataModel())).toEqual([]);
  });

  it("goes from the last date back, and gathers the names that do not fit", () => {
    expect(measureBy(MODEL, "rain", { dimension: "zone" }).question).toMatchObject({
      sort: [{ field: "rain", direction: "desc" }],
      limit: { count: 8, rest: true },
    });
    expect(measureBy(MODEL, "rain", { dimension: "day", level: "month" }).question).toMatchObject({
      sort: [{ field: "day", direction: "desc" }],
      limit: { count: 12, rest: false },
    });
  });

  it("goes by the column its cut goes by, also for the values of that column", () => {
    const { zone } = MODEL.dimensions;
    if (zone === undefined) throw new Error("no zone");
    const model = {
      ...MODEL,
      dimensions: { ...MODEL.dimensions, zone: { ...zone, orderBy: "name" } },
    };
    // The twelve months of a year fit: none of them is gathered with the others.
    expect(measureBy(model, "rain", { dimension: "zone" }).question).toMatchObject({
      sort: [{ field: "zone", direction: "asc" }],
      limit: { count: 12, rest: true },
    });
    const values = columnAsked(model, zone.table, { name: zone.column, type: "text" }).asked;
    expect(values.document.dimensions.each_value).toMatchObject({ orderBy: "name" });
    expect(values.question.sort).toEqual([{ field: "each_value", direction: "asc" }]);
    expect(valid(values.document)).toEqual([]);
  });

  it("tries a join nobody accepted yet, naming it so that no other path answers", () => {
    const { station } = MODEL.relations;
    if (station === undefined) throw new Error("no relation");
    const asked = joinAsked({ ...MODEL, relations: {} }, null, station, ["name", "zone"]);
    expect(valid(asked.orphans.document)).toEqual([]);
    const [name] = Object.keys(asked.orphans.document.relations);
    expect(asked.orphans.question).toMatchObject({
      relations: [name],
      filters: [{ field: "to_0", op: "is_null" }],
    });
    expect(asked.matches.question.by).toEqual([
      { dimension: "from_0" },
      { dimension: "brings_0" },
      { dimension: "brings_1" },
    ]);
    // Every row counts for the total, also those that find nothing.
    expect(asked.total.question).toEqual({ measures: [asked.rows] });
  });

  it("asks of a column what its type can say", () => {
    const of = (type: Parameters<typeof columnAsked>[2]["type"], table = "readings") =>
      columnAsked(MODEL, table, { name: "it", type });
    expect(of("decimal")).toMatchObject({ kind: "spread" });
    expect(of("json")).toMatchObject({ kind: "count" });
    expect(of("text")).toMatchObject({
      kind: "values",
      asked: { question: { by: [{ dimension: "each_value" }] } },
    });
    expect(of("date").asked.question.by).toEqual([{ dimension: "each_value", level: "month" }]);
    for (const type of ["decimal", "json", "text", "date"] as const) {
      expect(valid(of(type).asked.document)).toEqual([]);
      expect(valid(of(type, "stock").asked.document)).toEqual([]);
    }
  });
});

describe("the figures of what is not broken", () => {
  it("takes out a measure and leaves the others", () => {
    const left = withoutBroken(MODEL, [{ path: "/measures/rain/value/column" }]);
    expect(Object.keys(left.measures)).toEqual(["against"]);
  });

  it("takes out a table with everything that hung from it", () => {
    const left = withoutBroken(MODEL, [{ path: "/tables/stations/datasetId" }]);
    expect(Object.keys(left.tables)).toEqual(["readings", "stock"]);
    expect([left.relations, left.dimensions]).toEqual([{}, {}]);
    expect(Object.keys(left.measures)).toEqual(["rain", "against"]);
  });

  it("takes out a set with the measures that looked only at it, and the other way around", () => {
    const only = { ...MODEL.measures.rain, sets: ["wet"] } as DataModel["measures"][string];
    const measured: DataModel = {
      ...MODEL,
      sets: { wet: { dimension: "zone", has: "rain" } },
      measures: { ...MODEL.measures, only },
    };
    expect(valid({ ...measured, schemaVersion: 3 } as DataModel)).toEqual([]);
    const withoutSet = withoutBroken(measured, [{ path: "/sets/wet/dimension" }]);
    expect(withoutSet).not.toHaveProperty("sets");
    expect(Object.keys(withoutSet.measures)).toEqual(["rain", "against"]);
    const withoutIts = withoutBroken(measured, [{ path: "/measures/rain/value/column" }]);
    expect(withoutIts).not.toHaveProperty("sets");
    expect(Object.keys(withoutIts.measures)).toEqual(["against"]);
  });

  it("does nothing with a problem of the whole document", () => {
    expect(withoutBroken(MODEL, [{ path: "" }])).toEqual(MODEL);
  });
});
