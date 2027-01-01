/**
 * What each chart reads (ADR 0371), with the types the app brings and data of several subjects.
 */
import type { DatasetColumnType, OwnColumn } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { editorWidgetTypes } from "@/server/page-editor";
import { buildWidgetRegistry } from "@/server/widgets";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { chartsData, looseTable } from "./chart-data";
import { emptyPageDocument } from "./document";
import type { DocumentObject, EditorDataset, EditorModel, EditorModelField } from "./model";

const TYPES = editorWidgetTypes(buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false }));

const dataset = (
  at: number,
  name: string,
  columns: Readonly<Record<string, DatasetColumnType>>,
): EditorDataset => ({
  id: `0190F0C4-0000-7000-8000-00000000000${at}`,
  name,
  columns: Object.entries(columns).map(([column, type]) => ({ name: column, type, label: null })),
  parameters: [],
});
const READINGS = dataset(1, "Readings", {
  taken_on: "date",
  station: "text",
  rain: "decimal",
  wind: "decimal",
});
const LOANS = dataset(2, "Loans", { title: "text", days: "integer" });

const PICKS = dataset(3, "Picks", { picked_on: "date", kilos: "decimal", crates: "integer" });
const PLOTS = dataset(4, "Plots", { name: "text", variety: "text" });

const field = (
  name: string,
  role: "measure" | "dimension",
  patch: Partial<EditorModelField>,
): EditorModelField => ({
  name,
  label: name,
  description: null,
  role,
  type: role === "measure" ? "decimal" : "text",
  levels: [],
  levelRequired: false,
  money: false,
  ...patch,
});
/** What the charts bring of the tables of the model, by the name they ask for it with. */
const OWN: Readonly<Record<string, OwnColumn>> = {
  _crates: { kind: "measure", table: "picks", column: "crates", agg: "sum" },
  _picks: { kind: "rows", table: "picks" },
  _variety: { kind: "dimension", table: "plots", column: "variety" },
};
const bring = (...names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, OWN[name]]));
const ORCHARD: EditorModel = {
  id: "0190f0c4-0000-7000-8000-000000000009",
  name: "Orchard",
  fields: [
    field("harvest", "measure", {
      tables: ["picks"],
      columns: [{ table: "picks", column: "kilos" }],
    }),
    field("date", "dimension", {
      type: "date",
      columns: [
        { table: "picks", column: "picked_on" },
        { table: "sprays", column: "sprayed_on" },
      ],
    }),
    field("plot", "dimension", { columns: [{ table: "plots", column: "name" }] }),
  ],
  currencies: [],
  tables: [PICKS, PLOTS].map((one) => ({
    name: one.name.toLowerCase(),
    label: null,
    description: null,
    datasetId: one.id,
    reaches: [],
    columns: one.columns,
  })),
};
const SOURCES = { datasets: [READINGS, LOANS], models: [ORCHARD] };

const page = (widgets: readonly object[]): DocumentObject => ({
  ...emptyPageDocument("Any subject"),
  datasets: { readings: { id: READINGS.id }, loans: { id: LOANS.id } },
  models: { orchard: { id: ORCHARD.id } },
  widgets,
});
const only = (widget: object) => {
  const [chart] = chartsData(page([widget]), TYPES, SOURCES);
  if (chart === undefined) throw new Error("the chart is not there");
  return chart;
};

describe("what a chart asks of a model", () => {
  it("names the measures the model declares, and reads on its own what it separates and filters by", () => {
    const chart = only({
      id: "a",
      type: "bar-chart",
      modelData: {
        model: "orchard",
        columns: bring("_variety"),
        measures: ["harvest"],
        by: [{ dimension: "plot" }],
        filters: [{ field: "_variety", op: "eq", value: "x" }],
        slots: { category: ["plot"], values: ["harvest"] },
      },
    });
    expect(chart.measures).toEqual(["harvest"]);
    expect(chart.reads).toEqual([
      { table: "plots", column: "name" },
      { table: "plots", column: "variety" },
    ]);
  });

  it("of the date every table shares, only that of what is measured", () => {
    const { reads } = only({
      id: "a",
      type: "line-chart",
      modelData: {
        model: "orchard",
        measures: ["harvest"],
        by: [{ dimension: "date", level: "month" }],
        slots: { x: ["date"], values: ["harvest"] },
      },
    });
    expect(reads).toEqual([{ table: "picks", column: "picked_on" }]);
  });

  it("a column the chart adds up is not a measure of the model, and counting reads the table", () => {
    const chart = only({
      id: "a",
      type: "bar-chart",
      modelData: {
        model: "orchard",
        columns: bring("_crates", "_picks"),
        measures: ["_crates", "_picks"],
        slots: { values: ["_crates", "_picks"] },
      },
    });
    expect(chart.measures).toEqual([]);
    expect(chart.reads).toEqual([
      { table: "picks", column: "crates" },
      { table: "picks", column: null },
    ]);
  });
});

describe("what a chart asks of a table", () => {
  it("the columns it draws, separates by and filters, once each", () => {
    const { measures, reads } = only({
      id: "a",
      type: "bar-chart",
      data: {
        dataset: "readings",
        params: {},
        shape: {
          groupBy: ["station"],
          measures: [{ name: "total", field: "rain", agg: "sum" }],
          filters: [{ field: "wind", op: "gt", value: 3 }],
        },
        slots: { category: ["station"], values: ["total"] },
      },
    });
    const table = looseTable(READINGS.id);
    expect(measures).toEqual([]);
    expect(reads).toEqual([
      { table, column: "station" },
      { table, column: "rain" },
      { table, column: "wind" },
    ]);
  });

  it("one that only counts its rows reads the table", () => {
    const { reads } = only({
      id: "a",
      type: "kpi",
      data: {
        dataset: "loans",
        params: {},
        shape: { measures: [{ name: "how_many", agg: "count" }] },
        slots: { value: ["how_many"] },
      },
    });
    expect(reads).toEqual([{ table: looseTable(LOANS.id), column: null }]);
  });
});

it("what reads nothing the person can use is not there, and the others keep the order of the page", () => {
  const plain = (id: string, alias: string) => ({
    id,
    type: "table",
    data: { dataset: alias, params: {}, slots: { columns: ["title"] } },
  });
  const document = page([
    { id: "words", type: "text" },
    plain("b", "loans"),
    plain("gone", "nobody"),
    plain("a", "readings"),
  ]);
  expect(chartsData(document, TYPES, SOURCES).map((one) => one.id)).toEqual(["b", "a"]);
  expect(chartsData(null, TYPES, SOURCES)).toEqual([]);
});

it("a type that is not installed still says what it reads of a table", () => {
  const chart = only({
    id: "a",
    type: "somebody-elses",
    data: { dataset: "loans", params: {}, slots: { anything: ["title"] } },
  });
  expect(chart.type).toBeNull();
  expect(chart.reads).toEqual([{ table: looseTable(LOANS.id), column: "title" }]);
});
