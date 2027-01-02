/**
 * Any column of a model in a chart, also those the model does not declare (ADR 0368): with data of
 * several subjects, every page that is left is one the server accepts.
 */
import { pageDocument } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { modelGroups, separatedFrom, slotsUsing, usedFields } from "./data-list";
import { emptyPageDocument } from "./document";
import { fieldsOf, removeField, widgetIn } from "./edit-widget";
import { connect, filterControls, filterTargets } from "./filters";
import { addWidget } from "./insert-widget";
import type { DocumentObject } from "./model";
import { startsWith } from "./model-slots";
import { initialModelChoice, nextModelField } from "./model-widget";
import {
  changeType,
  type Datum,
  placeFor,
  placesOf,
  putField,
  sourceOf,
  startWith,
  typesFor,
  usesIn,
} from "./place-field";
import {
  catalogOf,
  dataset,
  LIBRARY,
  problems,
  STOCK,
  SUBJECTS,
  type Subject,
  subject,
  TYPES,
  typeOf,
  WEATHER,
} from "./testing/subjects";

const groupsOf = ({ seen, datasets }: Subject) =>
  modelGroups(seen, new Map(datasets.map((one) => [one.id, one])), { counts: true });
const datumsOf = (given: Subject): readonly Datum[] =>
  groupsOf(given).flatMap((group) => group.rows.flatMap((row) => row.datum ?? []));
/** The column of a table, or how many rows it has. */
const loose = (given: Subject, table: string, column: string | null): Datum => {
  const row = groupsOf(given)
    .find((group) => group.table === table)
    ?.rows.find((one) => one.column === column);
  if (!row?.datum) throw new Error(`${table}.${column} is not given`);
  return row.datum;
};
const dataOf = (document: DocumentObject, id: string) =>
  widgetIn(document, id)?.modelData as Record<string, unknown>;

const start = (given: Subject, type: string, datum: Datum, document = emptyPageDocument("Any")) => {
  const made = startWith(document, typeOf(type), datum, "A chart", TYPES, catalogOf(given));
  if (!made) throw new Error(`${type} does not start`);
  return made;
};
const sourceIn = (given: Subject, document: DocumentObject, id: string) => {
  const source = sourceOf(document, widgetIn(document, id), catalogOf(given));
  if (source?.kind !== "model") throw new Error("no model");
  return source;
};
const put = (
  document: DocumentObject,
  id: string,
  type: string,
  datum: Datum,
  slot: string,
  index = 0,
  use?: Parameters<typeof putField>[5],
) => {
  const next = putField(document, id, typeOf(type), datum, { slot, index }, use);
  if (!next) throw new Error(`${slot} does not take it`);
  return next;
};

describe("any column of a model, with any type of chart", () => {
  it.each(SUBJECTS)(
    "%s: what starts and what is added is something the engine answers",
    (_, given) => {
      let seen = 0;
      const all = datumsOf(given);
      for (const first of all) {
        for (const type of typesFor(TYPES, first)) {
          const { document, id } = start(given, type.type, first);
          expect(problems(given, document), type.type).toEqual([]);
          for (const other of all) {
            const widget = widgetIn(document, id);
            const place = placeFor(type, widget, other);
            if (place === null || placesOf(type, widget, other).length > 0) continue;
            const next = putField(document, id, type, other, place);
            expect(next === null ? "not taken" : problems(given, next), type.type).toEqual([]);
            if (next === null) continue;
            expect(placesOf(type, widgetIn(next, id), other)).toHaveLength(1);
            const gone = removeField(next, id, type, place.slot, place.index);
            const { columns = {} } = dataOf(gone, id) as { columns?: object };
            // Nothing the chart stopped showing is still asked for.
            const text = JSON.stringify({ ...dataOf(gone, id), columns: undefined });
            for (const name of Object.keys(columns)) expect(text).toContain(`"${name}"`);
            seen += 1;
          }
        }
      }
      expect(seen).toBeGreaterThan(20);
    },
  );

  it.each(SUBJECTS)("%s: one chart becomes any other", (_, given) => {
    let seen = 0;
    const charts = TYPES.filter((type) => type.writes.length === 0);
    for (const first of datumsOf(given)) {
      for (const from of typesFor(charts, first)) {
        const { document, id } = start(given, from.type, first);
        const source = sourceIn(given, document, id);
        for (const to of typesFor(charts, first)) {
          const next = changeType(document, id, from, to, source, "A chart");
          if (next === null) continue;
          seen += 1;
          expect(problems(given, next), `${from.type} → ${to.type}`).toEqual([]);
        }
      }
    }
    expect(seen).toBeGreaterThan(50);
  });

  it.each(SUBJECTS)("%s: the gallery starts with something in each place", (_, given) => {
    for (const type of TYPES.filter((one) => one.data?.model && one.writes.length === 0)) {
      const { model, picks } = initialModelChoice(type, given.seen);
      const names = new Set(model.fields.map((one) => one.name));
      const asked = Object.values(picks).flat();
      expect(asked.every((name) => names.has(name))).toBe(true);
      for (const slot of type.data?.slots ?? []) {
        if (startsWith(slot) === 0 || slot.goalOf !== undefined) continue;
        expect(picks[slot.name]?.length ?? 0, `${type.type} ${slot.name}`).toBeGreaterThan(0);
      }
    }
  });

  it.each(SUBJECTS)(
    "%s: nothing is taken on its own for what another is set against",
    (_, given) => {
      for (const type of TYPES.filter((one) => one.data?.model)) {
        const choice = initialModelChoice(type, given.seen);
        for (const slot of type.data?.slots ?? []) {
          if (slot.goalOf === undefined) continue;
          for (const min of [slot.min, 0, 1]) {
            expect(choice.picks[slot.name] ?? [], `${type.type} ${slot.name}`).toEqual([]);
            expect(
              nextModelField({ ...slot, min }, choice),
              `${type.type} ${slot.name}`,
            ).toBeNull();
          }
        }
      }
    },
  );
});

describe("how a column the model does not declare is used", () => {
  it("a measure starts added up, and a chart by a cut without measures counts its rows", () => {
    const lines = start(WEATHER, "line-chart", loose(WEATHER, "readings", "rain"));
    expect(dataOf(lines.document, lines.id)).toMatchObject({
      columns: {
        _sum_rain: { kind: "measure", table: "readings", column: "rain", agg: "sum" },
        _taken_on: { kind: "dimension", table: "readings", column: "taken_on", date: true },
      },
      by: [{ dimension: "_taken_on", level: "month" }],
      slots: { axis: ["_taken_on"], values: ["_sum_rain"] },
    });
    const bars = start(LIBRARY, "bar-chart", loose(LIBRARY, "books", "year"));
    expect(dataOf(bars.document, bars.id)).toMatchObject({ by: [{ dimension: "_year" }] });
    const zones = start(WEATHER, "bar-chart", loose(WEATHER, "stations", "zone"));
    expect(dataOf(zones.document, zones.id).columns).toMatchObject({
      _zone: { kind: "dimension", table: "stations", column: "zone" },
    });
  });

  it("what is so much for each is averaged, and not added up", () => {
    const { document, id } = start(WEATHER, "kpi-card", loose(WEATHER, "readings", "temperature"));
    expect(dataOf(document, id).measures).toEqual(["_avg_temperature"]);
  });

  it("starts with the calculation the model already gives that column", () => {
    const { document, id } = start(LIBRARY, "kpi-card", loose(LIBRARY, "loans", "days"));
    expect(dataOf(document, id).columns).toEqual({
      _avg_days: { kind: "measure", table: "loans", column: "days", agg: "avg" },
    });
  });

  it("its calculation is changed, and the one it had is not asked for anymore", () => {
    const rain = loose(WEATHER, "readings", "rain");
    const { document, id } = start(WEATHER, "line-chart", rain);
    const next = put(document, id, "line-chart", rain, "values", 0, "max");
    expect(Object.keys(dataOf(next, id).columns as object).sort()).toEqual([
      "_max_rain",
      "_taken_on",
    ]);
    expect(dataOf(next, id).measures).toEqual(["_max_rain"]);
    // The same column twice, each one calculated its way.
    const both = put(next, id, "line-chart", rain, "values", 1, "avg");
    expect(dataOf(both, id).measures).toEqual(["_max_rain", "_avg_rain"]);
    expect(problems(WEATHER, both)).toEqual([]);
  });

  it("what is not a number is counted where only a figure fits", () => {
    const values = typeOf("line-chart").data?.slots.find((one) => one.name === "values");
    if (!values) throw new Error("no slot");
    const zone = loose(WEATHER, "stations", "zone");
    if (zone.kind === "column") throw new Error("not of a model");
    expect(usesIn(values, zone)).toEqual(["count_distinct", "count"]);
    // Also one the model declares to separate by it.
    const theme = loose(LIBRARY, "books", "theme");
    const { document, id } = start(LIBRARY, "line-chart", loose(LIBRARY, "loans", "days"));
    const next = put(document, id, "line-chart", theme, "values", 1);
    expect(dataOf(next, id).columns).toMatchObject({
      _count_distinct_theme: { table: "books", column: "theme", agg: "count_distinct" },
    });
  });

  it("the rows of a table are counted with its name", () => {
    const { document, id } = start(WEATHER, "kpi-card", loose(WEATHER, "stations", null));
    expect(dataOf(document, id).columns).toEqual({
      _stations: { kind: "rows", label: "Stations", table: "stations" },
    });
  });

  it("a table that repeats its rows on each date shows its last picture", () => {
    const { document, id } = start(STOCK, "kpi-card", loose(STOCK, "jars", "grams"));
    expect(dataOf(document, id).columns).toEqual({
      _sum_grams: { kind: "measure", table: "jars", column: "grams", agg: "sum", overTime: "last" },
    });
  });

  it("what only joins two tables separates, and what is kept from everyone is not given", () => {
    const readings = groupsOf(WEATHER).find((one) => one.table === "readings");
    const row = (column: string) => readings?.rows.find((one) => one.column === column);
    expect(row("station_id")).toMatchObject({ note: "joins", role: "dimension" });
    expect(row("station_id")?.datum).not.toBeNull();
    expect(row("secret")).toMatchObject({ note: "hidden", datum: null });
  });

  it("a page of before that brings one becomes one of today", () => {
    const rain = loose(WEATHER, "readings", "rain");
    const { document, id } = start(WEATHER, "kpi-card", rain);
    const old = structuredClone(document);
    old.schemaVersion = 7;
    delete dataOf(old, id).columns;
    const next = put(old, id, "kpi-card", rain, "value");
    expect(next.schemaVersion).toBe(pageDocument.currentVersion);
    expect(problems(WEATHER, next)).toEqual([]);
  });
});

describe("what goes together", () => {
  const usedIn = (document: DocumentObject, id: string, type: string) =>
    usedFields(typeOf(type), widgetIn(document, id));

  it("two tables that nothing joins are said apart, in both directions", () => {
    const people = loose(WEATHER, "visits", "people");
    const { document, id } = start(WEATHER, "kpi-card", people);
    const { model } = sourceIn(WEATHER, document, id);
    const used = usedIn(document, id, "kpi-card");
    const field = (table: string, column: string) => {
      const { document: other, id: own } = start(
        WEATHER,
        "bar-chart",
        loose(WEATHER, table, column),
      );
      const found = sourceIn(WEATHER, other, own).model.fields.find(
        (one) => one.own !== undefined && "column" in one.own && one.own.column === column,
      );
      if (!found) throw new Error("not brought");
      return found;
    };
    expect(separatedFrom(field("stations", "zone"), model, used)?.label).toBe("People");
    expect(separatedFrom(field("visits", "day"), model, used)).toBeNull();
  });

  it("a chart is completed with what goes with it, not with the first of the model", () => {
    const { document, id } = start(WEATHER, "bar-chart", loose(WEATHER, "visits", "day"));
    const { columns } = dataOf(document, id) as { columns: Record<string, { table: string }> };
    expect(new Set(Object.values(columns).map((one) => one.table))).toEqual(new Set(["visits"]));
  });

  it("what is told apart by its name starts with what describes the rows, not with their number", () => {
    const tables = (described: boolean) => ({
      tables: {
        visits: { kind: "rows", datasetId: "0190f0c4-0000-7000-8000-000000000001" },
        ...(described && {
          wards: { kind: "rows", datasetId: "0190f0c4-0000-7000-8000-000000000002", key: ["code"] },
        }),
      },
      ...(described && {
        relations: {
          ward: {
            from: "visits",
            to: "wards",
            on: [{ from: "ward", to: "code" }],
            cardinality: "many_to_one",
            default: true,
          },
        },
      }),
    });
    const visits = dataset(1, "Visits", [
      ["day", "date"],
      ["record", "text"],
      ["ward", "integer"],
      ["minutes", "integer"],
    ]);
    const wards = dataset(2, "Wards", [
      ["code", "integer"],
      ["opened", "date"],
      ["floor", "text"],
    ]);
    const described = subject("Hospital", [visits, wards], tables(true));
    const alone = subject("Hospital", [visits], tables(false));
    const cutBy = (given: Subject, type: string) => {
      const { document, id } = start(given, type, loose(given, "visits", "minutes"));
      expect(problems(given, document), type).toEqual([]);
      const { query } = dataOf(document, id) as { query?: unknown };
      return JSON.stringify(query ?? dataOf(document, id));
    };
    for (const type of ["ranking-list", "donut", "treemap", "bar-chart"]) {
      expect(cutBy(described, type), type).toContain("floor");
      // With nothing that describes them, their own name is better than their date.
      expect(cutBy(alone, type), type).toContain("record");
    }
    // The same with everything declared, which a model keeps in alphabetical order.
    const declared = subject("Hospital", [visits, wards], {
      ...tables(true),
      dimensions: {
        day: { label: "Day", table: "visits", column: "day" },
        record: { label: "A record", table: "visits", column: "record" },
        floor: { label: "Floor", table: "wards", column: "floor" },
      },
    });
    for (const type of ["ranking-list", "donut", "treemap", "bar-chart"]) {
      expect(cutBy(declared, type), type).toContain("floor");
    }
    // What goes over time still starts with the date of what is measured.
    expect(cutBy(described, "line-chart")).toContain("day");
    // And a chart with both starts with that date and what describes the rows, not with their number.
    for (const given of [described, declared]) {
      const both = cutBy(given, "heatmap");
      expect(both).toContain("day");
      expect(both).toContain("floor");
      expect(both).not.toContain("record");
    }
  });

  it("a row says where the chart shows it, however it is calculated", () => {
    const rain = loose(WEATHER, "readings", "rain");
    const { document, id } = start(WEATHER, "line-chart", rain);
    const next = put(document, id, "line-chart", rain, "values", 0, "avg");
    const group = groupsOf(WEATHER).find((one) => one.table === "readings");
    const row = group?.rows.find((one) => one.column === "rain");
    if (!group || !row) throw new Error("no row");
    const used = usedIn(next, id, "line-chart");
    expect(slotsUsing(group, row, used, sourceIn(WEATHER, next, id))).toEqual(["values"]);
  });
});

describe("the filters of the page", () => {
  it("a control filters a chart by its column, also if the model does not declare it", () => {
    const stations = WEATHER.datasets[1];
    if (!stations) throw new Error("no table");
    const { document, id } = start(WEATHER, "line-chart", loose(WEATHER, "readings", "rain"));
    const catalog = catalogOf(WEATHER);
    const control = TYPES.find(
      (one) => one.category === "controls" && one.data !== null && one.writes.includes("text"),
    );
    if (!control) throw new Error("no control");
    const next = addWidget(
      document,
      control,
      {
        title: "Zone",
        typeName: "List",
        dataset: stations,
        fields: { [control.data?.slots[0]?.name ?? ""]: [{ column: "zone", agg: null }] },
      },
      TYPES,
      catalog,
    );
    const [found] = filterControls(next);
    if (!found) throw new Error("no filter");
    const target = filterTargets(next, found, catalog).find((one) => one.id === id);
    expect(target).toMatchObject({ on: true, column: "_zone" });
    expect(dataOf(next, id)).toMatchObject({
      columns: { _zone: { kind: "dimension", table: "stations", column: "zone" } },
      filters: [{ field: "_zone" }],
    });
    expect(problems(WEATHER, next)).toEqual([]);
    // Changing what the chart shows keeps what filters it.
    const changed = put(
      next,
      id,
      "line-chart",
      loose(WEATHER, "readings", "temperature"),
      "values",
    );
    expect(Object.keys(dataOf(changed, id).columns as object)).toContain("_zone");
    const off = connect(changed, found.id, id, false, catalog);
    if (!off) throw new Error("not disconnected");
    expect(Object.keys(dataOf(off, id).columns as object)).not.toContain("_zone");
    expect(fieldsOf(widgetIn(off, id), "values")).toHaveLength(1);
  });
});
