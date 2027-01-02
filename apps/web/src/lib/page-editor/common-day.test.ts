import { describe, expect, it } from "vitest";
import { emptyPageDocument } from "./document";
import { connect, filterControls, filterTargets } from "./filters";
import { addWidget, type WidgetChoice } from "./insert-widget";
import type { DocumentObject } from "./model";
import { modelTables } from "./model-fields";
import { dataset, subject, TYPES, typeOf } from "./testing/subjects";

const TRIPS = dataset(1, "Trips", [
  ["left_on", "date"],
  ["due_on", "date"],
  ["ferry", "text"],
]);
const CREWS = dataset(2, "Crews", [
  ["works_on", "date"],
  ["hours", "decimal"],
]);
const DAYS = dataset(3, "Days", [
  ["day", "date"],
  ["opened", "date"],
  ["holiday", "text"],
]);

const FUEL = dataset(4, "Fuel", [
  ["seen_on", "date"],
  ["ferry", "text"],
  ["litres", "decimal"],
]);

const rows = (one: { id: string }, date: string) => ({
  kind: "rows",
  datasetId: one.id,
  date: { kind: "local", column: date, grain: "day" },
});
const toDays = (from: string, column: string) => ({
  from,
  to: "days",
  on: [{ from: column, to: "day" }],
  cardinality: "many_to_one",
  default: false,
});
/** Ferries: two tables with a date of their own, both joined to a calendar, and one that is not. */
const FERRIES = subject("Ferries", [TRIPS, CREWS, DAYS, FUEL], {
  time: { dimension: "date", label: "Date", zone: "UTC", weekStart: 1, yearStartMonth: 1 },
  tables: {
    trips: rows(TRIPS, "left_on"),
    crews: rows(CREWS, "works_on"),
    days: { kind: "rows", datasetId: DAYS.id },
    fuel: { ...rows(FUEL, "seen_on"), kind: "snapshot", key: ["ferry"], gaps: "none" },
  },
  relations: { trips_days: toDays("trips", "left_on"), crews_days: toDays("crews", "works_on") },
  measures: {
    trips: { table: "trips", value: { kind: "aggregate", agg: "count_rows" }, label: "Trips" },
    hours: {
      table: "crews",
      value: { kind: "aggregate", agg: "sum", column: "hours" },
      label: "Hours",
    },
    litres: {
      table: "fuel",
      value: { kind: "aggregate", agg: "sum", column: "litres" },
      overTime: "last",
      label: "Litres",
    },
  },
});
const CATALOG = { datasets: FERRIES.datasets, models: [FERRIES.seen] };

const add = (document: DocumentObject, type: string, choice: Partial<WidgetChoice> = {}) =>
  addWidget(
    document,
    typeOf(type),
    { title: "", typeName: type, dataset: null, fields: {}, ...choice },
    TYPES,
    CATALOG,
  );
const figures = (document: DocumentObject, values: readonly string[] = ["trips", "hours"]) =>
  add(document, "kpi-row", {
    model: { model: FERRIES.seen, picks: { values: [...values] }, levels: {}, currency: "" },
  });
const askedOf = (document: DocumentObject) =>
  (document.widgets as Record<string, Record<string, unknown>>[]).find((w) => w.modelData)
    ?.modelData;
const byDate = [
  { field: "date", op: "between", value: { kind: "variable", name: "control_date_range" } },
];
const period = (filters?: WidgetChoice["filters"]) =>
  add(emptyPageDocument("Ferries"), "control-date-range", filters ? { filters } : {});

describe("a period over a model (ADR 0435)", () => {
  it("knows which day of a calendar is the date of each table", () => {
    const tables = modelTables(FERRIES.model);
    expect(tables.map(({ name, sameDate }) => [name, sameDate])).toEqual([
      ["trips", [{ table: "days", column: "day" }]],
      ["crews", [{ table: "days", column: "day" }]],
      ["days", undefined],
      ["fuel", undefined],
    ]);
  });

  it("filters by the common date, chosen in a calendar or in no table", () => {
    const calendar = { dataset: DAYS, column: "day" };
    for (const document of [period(calendar), period()]) {
      const asked = askedOf(figures(document));
      expect(asked?.filters).toEqual(byDate);
      expect(asked?.columns).toBeUndefined();
    }
  });

  it("the day of a calendar is also the date of a table that nobody joined to it", () => {
    const calendar = { dataset: DAYS, column: "day" };
    // On its own, beside others that are joined, and the first of them or the last.
    for (const values of [["litres"], ["litres", "trips"], ["hours", "litres"]]) {
      expect(askedOf(figures(period(calendar), values))?.filters, String(values)).toEqual(byDate);
    }
    // Another date of the calendar is not the one its rows have.
    const opened = askedOf(figures(period({ dataset: DAYS, column: "opened" }), ["litres"]));
    expect(opened?.filters).toBeUndefined();
  });

  it("filters by another date of the calendar when that is the one it was given", () => {
    const asked = askedOf(figures(period({ dataset: DAYS, column: "opened" })));
    expect(asked?.filters).toEqual([{ ...byDate[0], field: "_opened" }]);
  });

  it("goes back to the common date from its panel", () => {
    // As the editor left it until now: with the day of the calendar on its own.
    const document = figures(period({ dataset: DAYS, column: "opened" }));
    const [control] = filterControls(document);
    if (!control) throw new Error("no control");
    const [target] = filterTargets(document, control, CATALOG);
    expect(target?.choices).toContainEqual({ value: "date", label: "Date" });
    const back = connect(document, control.id, String(target?.id), true, CATALOG, "date");
    expect(askedOf(back ?? {})?.filters).toEqual(byDate);
    expect(askedOf(back ?? {})?.columns).toBeUndefined();
  });
});
