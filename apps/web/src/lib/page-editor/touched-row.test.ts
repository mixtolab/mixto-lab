/**
 * What touching a row filters (ADR 0451), with the types the app brings and data of several subjects,
 * loose or of a model: every page it leaves is one the server accepts.
 */
import type { DatasetColumnType } from "@mixto/core";
import { validatePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { editorWidgetTypes } from "@/server/page-editor";
import { buildWidgetRegistry } from "@/server/widgets";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { emptyPageDocument } from "./document";
import { removeField, setTitle, widgetIn } from "./edit-widget";
import { addWidget } from "./insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorWidgetType,
} from "./model";
import { type Datum, placeFor, putField, startWith } from "./place-field";
import { removeWidget } from "./structure";
import {
  filterByTouched,
  followTouchedRow,
  movedFilters,
  moveFilter,
  touchedFields,
  touchedTargets,
} from "./touched-row";

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const TYPES = editorWidgetTypes(registry);
const typeOf = (name: string): EditorWidgetType => {
  const found = TYPES.find((one) => one.type === name);
  if (!found) throw new Error(`no type ${name}`);
  return found;
};

const dataset = (
  id: string,
  name: string,
  columns: readonly (readonly [string, DatasetColumnType, string?])[],
): EditorDataset => ({
  id: `0190f0c4-0000-7000-8000-00000000000${id}`,
  name,
  columns: columns.map(([column, type, label = null]) => ({ name: column, type, label })),
  parameters: [],
});
const READINGS = dataset("1", "Readings", [
  ["taken_on", "date"],
  ["station", "text", "Station"],
  ["zone", "text"],
  ["year", "integer"],
  ["rain", "decimal"],
  ["wind", "decimal"],
]);
const STATIONS = dataset("2", "Stations", [
  ["station", "text", "Station"],
  ["height", "decimal"],
]);
const HARVESTS = dataset("3", "Harvests", [
  ["plot", "text"],
  ["picked_on", "date"],
  ["kilos", "decimal"],
]);

const of = (datasetId: string, column: string) => [{ datasetId, column }];
const field = (
  name: string,
  role: "measure" | "dimension",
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
  ...patch,
});
const CUTS = { plot: of(HARVESTS.id, "plot"), date: of(HARVESTS.id, "picked_on") };
const MODEL: EditorModel = {
  id: "0190f0c4-0000-7000-8000-000000000009",
  name: "Orchard",
  tables: [
    {
      name: "harvests",
      label: null,
      description: null,
      datasetId: HARVESTS.id,
      columns: HARVESTS.columns,
    },
  ],
  fields: [
    field("harvest", "measure", {
      tables: ["harvests"],
      cuts: CUTS,
    }),
    field("trees", "measure", { tables: ["harvests"], cuts: CUTS }),
    field("plot", "dimension", {
      label: "Plot",
      columns: [{ table: "harvests", column: "plot" }],
    }),
    field("date", "dimension", {
      type: "date",
      levelRequired: true,
      levels: [{ name: "month", label: null, type: "date" }],
    }),
  ],
  currencies: [],
};
const catalog = { types: TYPES, datasets: [READINGS, STATIONS, HARVESTS], models: [MODEL] };

const problems = (document: DocumentObject) => {
  const checked = validatePageWidgets(document, registry);
  return checked.ok ? [] : checked.problems;
};
const column = (given: EditorDataset, name: string): Datum => {
  const found = given.columns.find((one) => one.name === name);
  if (!found) throw new Error(`no column ${name}`);
  return { kind: "column", dataset: given, column: found };
};
const measured = (name: string): Datum => {
  const found = MODEL.fields.find((one) => one.name === name);
  if (!found) throw new Error(`no field ${name}`);
  return { kind: "model", model: MODEL, field: found };
};
/** A page with a widget more of that type, which shows those pieces of data. */
const withOne = (
  document: DocumentObject,
  type: string,
  title: string,
  [first, ...rest]: readonly Datum[],
): readonly [DocumentObject, string] => {
  if (first === undefined) throw new Error("no data");
  const started = startWith(document, typeOf(type), first, title, TYPES, undefined);
  if (!started) throw new Error(`${type} does not start`);
  let next = setTitle(started.document, started.id, title);
  for (const one of rest) {
    const place = placeFor(typeOf(type), widgetIn(next, started.id), one);
    next = (place && putField(next, started.id, typeOf(type), one, place)) ?? next;
  }
  return [next, started.id];
};
const filtersOf = (document: DocumentObject, id: string) => {
  const widget = widgetIn(document, id) as Record<string, Record<string, unknown>> | null;
  const shape = widget?.data?.shape as Record<string, unknown> | undefined;
  return widget?.modelData?.filters ?? shape?.filters;
};
const reading = (name: string, from: string) => [
  { field: from, op: "eq", value: { kind: "variable", name } },
];

/** A table of stations, one of the same data, one of other data and a figure. */
function readings() {
  const [one, table] = withOne(emptyPageDocument("Rain"), "table", "By station", [
    column(READINGS, "station"),
    column(READINGS, "rain"),
  ]);
  const [two, bars] = withOne(one, "bar-chart", "By zone", [
    column(READINGS, "zone"),
    column(READINGS, "wind"),
  ]);
  const [three, heights] = withOne(two, "bar-chart", "Heights", [
    column(STATIONS, "station"),
    column(STATIONS, "height"),
  ]);
  const [document, kilos] = withOne(three, "bar-chart", "Kilos", [column(HARVESTS, "plot")]);
  return { document, table, bars, heights, kilos };
}
function orchard() {
  const [one, table] = withOne(emptyPageDocument("Orchard"), "table", "By plot", [
    measured("plot"),
    measured("harvest"),
  ]);
  const [two, lines] = withOne(one, "line-chart", "By month", [
    measured("date"),
    measured("trees"),
  ]);
  const [document, loose] = withOne(two, "bar-chart", "Loose", [column(HARVESTS, "plot")]);
  return { document, table, lines, loose };
}
const connect = (document: DocumentObject, id: string, by: string, to: string, on = true) => {
  const next = filterByTouched(document, id, by, to, on, catalog);
  if (!next) throw new Error("The page does not take it");
  expect(problems(next)).toEqual([]);
  return next;
};

describe("what touching a row filters", () => {
  it("offers what separates the rows, and the widgets that have it", () => {
    const { document, table, bars, heights } = readings();
    expect(touchedFields(document, table, catalog)).toEqual([
      { field: "station", label: "Station", variable: null },
    ]);
    const targets = touchedTargets(document, table, "station", catalog);
    expect(targets.map(({ title, on, match, column: by }) => [title, on, match, by])).toEqual([
      ["By zone", false, true, "station"],
      // Other data that calls a column the same: whoever builds says if it is the same.
      ["Heights", false, false, "station"],
      ["Kilos", false, false, null],
    ]);
    expect(targets.map(({ id }) => id).slice(0, 2)).toEqual([bars, heights]);
  });

  it("filters another widget, and leaves the page as it was when it stops", () => {
    const { document, table, bars, heights } = readings();
    const one = connect(document, table, "station", bars);
    const { variable } = touchedFields(one, table, catalog)[0] ?? {};
    expect(one.variables).toEqual({
      station: { type: "text", label: "Station", default: null },
    });
    expect(variable).toBe("station");
    expect(widgetIn(one, table)?.interactions).toEqual([
      {
        on: "select",
        action: "set_variable",
        variable: "station",
        from: { kind: "point", field: "station" },
      },
    ]);
    expect(filtersOf(one, bars)).toEqual(reading("station", "station"));
    // It is not filtered by what is touched in it: it would be left with that row alone.
    expect(filtersOf(one, table)).toBeUndefined();
    const two = connect(one, table, "station", heights);
    expect(filtersOf(two, heights)).toEqual(reading("station", "station"));
    expect(widgetIn(two, table)?.interactions).toHaveLength(1);

    const left = connect(two, table, "station", bars, false);
    expect(filtersOf(left, bars)).toBeUndefined();
    expect(touchedFields(left, table, catalog)[0]?.variable).toBe("station");
    const none = connect(left, table, "station", heights, false);
    expect(none.variables).toEqual({});
    expect(widgetIn(none, table)).not.toHaveProperty("interactions");
  });

  it("filters what is asked to a model by the same cut, and a loose table by its column", () => {
    const { document, table, lines, loose } = orchard();
    expect(touchedFields(document, table, catalog)).toEqual([
      { field: "plot", label: "Plot", variable: null },
    ]);
    const targets = touchedTargets(document, table, "plot", catalog);
    expect(targets.map(({ title, match, column: by }) => [title, match, by])).toEqual([
      ["By month", true, "plot"],
      ["Loose", true, "plot"],
    ]);
    const both = connect(connect(document, table, "plot", lines), table, "plot", loose);
    expect(filtersOf(both, lines)).toEqual(reading("plot", "plot"));
    expect(filtersOf(both, loose)).toEqual(reading("plot", "plot"));
  });

  it("does not offer a month, which is many days, nor an amount", () => {
    const { document, lines } = orchard();
    expect(touchedFields(document, lines, catalog)).toEqual([]);
    const [rows, table] = withOne(emptyPageDocument("Rain"), "table", "Rows", [
      column(READINGS, "year"),
    ]);
    const asTheyCome = structuredClone(rows);
    const widget = widgetIn(asTheyCome, table);
    if (!widget) throw new Error("no widget");
    widget.data = {
      dataset: (widget.data as Record<string, unknown>).dataset,
      params: {},
      slots: { columns: ["taken_on", "zone", "rain"] },
    };
    expect(touchedFields(asTheyCome, table, catalog).map((one) => one.field)).toEqual([
      "taken_on",
      "zone",
    ]);
  });
});

describe("touching a row with a filter of the same on the page (ADR 0473)", () => {
  const control = (
    document: DocumentObject,
    type: string,
    title: string,
    filters?: { readonly dataset: EditorDataset; readonly column: string },
  ) =>
    addWidget(
      document,
      typeOf(type),
      { title, typeName: type, dataset: null, fields: {}, ...(filters ? { filters } : {}) },
      TYPES,
      catalog,
    );
  const select = (document: DocumentObject, given: EditorDataset, name: string) =>
    control(document, "control-select", name, { dataset: given, column: name });
  const touched = (variable: string, name: string) => [
    { on: "select", action: "set_variable", variable, from: { kind: "point", field: name } },
  ];
  const move = (document: DocumentObject, id: string, by: string, to: string, on = true) => {
    const next = moveFilter(document, id, by, to, on, catalog);
    if (!next) throw new Error("The page does not take it");
    expect(problems(next)).toEqual([]);
    return next;
  };

  it("offers the filters that choose the same, and not those of something else", () => {
    const { document, table } = readings();
    const both = select(select(document, READINGS, "zone"), READINGS, "station");
    expect(movedFilters(both, table, "station", catalog)).toEqual([
      { id: "control_select_2", title: "station", widgetType: "control-select", on: false },
    ]);
    expect(movedFilters(document, table, "station", catalog)).toEqual([]);
  });

  it("chooses it there: there is one value, and the table keeps all its rows", () => {
    const { document, table, bars } = readings();
    const page = select(document, READINGS, "station");
    expect(filtersOf(page, table)).toEqual(reading("control_select", "station"));
    const moved = move(page, table, "station", "control_select");
    expect(Object.keys(moved.variables as object)).toEqual(["control_select"]);
    expect(widgetIn(moved, table)?.interactions).toEqual(touched("control_select", "station"));
    expect(filtersOf(moved, table)).toBeUndefined();
    expect(filtersOf(moved, bars)).toEqual(reading("control_select", "station"));
    expect(movedFilters(moved, table, "station", catalog)[0]?.on).toBe(true);
    // Once it is off, the page is as it was.
    expect(move(moved, table, "station", "control_select", false)).toEqual(page);
  });

  it("takes the place of a filter of its own, with all that one filtered", () => {
    const { document, table, bars, heights } = readings();
    const filtered = select(document, READINGS, "station");
    const own = connect(filtered, table, "station", bars);
    const page = connect(own, table, "station", heights);
    expect(Object.keys(page.variables as object)).toEqual(["control_select", "station"]);
    const moved = move(page, table, "station", "control_select");
    expect(Object.keys(moved.variables as object)).toEqual(["control_select"]);
    expect(widgetIn(moved, table)?.interactions).toEqual(touched("control_select", "station"));
    expect(filtersOf(moved, bars)).toEqual(reading("control_select", "station"));
    // Of other data, by the column that whoever builds the page already said.
    expect(filtersOf(moved, heights)).toEqual(reading("control_select", "station"));
  });

  it("moves also one that takes several, and not one that keeps another kind of value", () => {
    const { document, table } = readings();
    const page = select(document, READINGS, "station");
    const keeping = (variable: object) => {
      const next = structuredClone(page);
      next.variables = { control_select: { label: "Station", default: null, ...variable } };
      return next;
    };
    for (const kind of [{ type: "list", itemType: "text" }, { type: "choice" }]) {
      const of = keeping(kind);
      expect(movedFilters(of, table, "station", catalog), kind.type).toHaveLength(1);
    }
    const choice = move(keeping({ type: "choice" }), table, "station", "control_select");
    expect(filtersOf(choice, table)).toBeUndefined();
    for (const kind of [{ type: "list", itemType: "number" }, { type: "number" }]) {
      expect(movedFilters(keeping(kind), table, "station", catalog), kind.type).toEqual([]);
    }
  });

  it("is already that one if the filter is added afterwards", () => {
    const { document, table, bars } = readings();
    const page = select(connect(document, table, "station", bars), READINGS, "station");
    expect(problems(page)).toEqual([]);
    expect(Object.keys(page.variables as object)).toEqual(["station"]);
    expect(movedFilters(page, table, "station", catalog).map(({ on }) => on)).toEqual([true]);
  });

  it("holds the same over a model", () => {
    const { document, table, lines } = orchard();
    const page = select(document, HARVESTS, "plot");
    const moved = move(page, table, "plot", "control_select");
    expect(filtersOf(moved, table)).toBeUndefined();
    expect(filtersOf(moved, lines)).toEqual(reading("control_select", "plot"));
  });

  it("does not write in the filter what it does not have any more, and is filtered as the others", () => {
    const { document, table, bars } = readings();
    const page = select(document, READINGS, "station");
    const moved = move(page, table, "station", "control_select");
    const without = removeField(moved, table, typeOf("table"), "columns", 0);
    const out = followTouchedRow(moved, without, catalog);
    expect(problems(out)).toEqual([]);
    expect(widgetIn(out, table)).not.toHaveProperty("interactions");
    expect(filtersOf(out, table)).toEqual(reading("control_select", "station"));
    expect(filtersOf(out, bars)).toEqual(reading("control_select", "station"));
  });

  it("is returned with the filters of the page also if it is in none of them", () => {
    const { document, table, bars } = readings();
    const page = control(select(document, READINGS, "zone"), "control-active-filters", "");
    const returned = (of: DocumentObject) => {
      const { interactions } = widgetIn(of, "control_active_filters") ?? {};
      return (interactions as { readonly variables: string[] }[] | undefined)?.[0]?.variables;
    };
    expect(returned(page)).toEqual(["control_select"]);
    const next = connect(page, table, "station", bars);
    expect(returned(next)).toEqual(["station", "control_select"]);
    expect(returned(connect(next, table, "station", bars, false))).toEqual(["control_select"]);
  });
});

describe("while the table changes", () => {
  const connected = () => {
    const page = readings();
    const one = connect(page.document, page.table, "station", page.bars);
    return { ...page, document: connect(one, page.table, "station", page.heights) };
  };
  const follow = (before: DocumentObject, next: DocumentObject | null) => {
    if (!next) throw new Error("It was not written");
    const out = followTouchedRow(before, next, catalog);
    expect(problems(out)).toEqual([]);
    return out;
  };

  it("does nothing if what it filters by is still there", () => {
    const { document, table } = connected();
    const next = setTitle(document, table, "Another title");
    expect(followTouchedRow(document, next, catalog)).toBe(next);
  });

  it("filters by what took its place, and only those that have it", () => {
    const { document, table, bars, heights } = connected();
    const place = { slot: "columns", index: 0 };
    const next = putField(document, table, typeOf("table"), column(READINGS, "year"), place);
    const out = follow(document, next);
    expect(touchedFields(out, table, catalog)).toEqual([
      { field: "year", label: "year", variable: "station" },
    ]);
    expect(out.variables).toEqual({ station: { type: "number", label: "year", default: null } });
    expect(filtersOf(out, bars)).toEqual(reading("station", "year"));
    expect(filtersOf(out, heights)).toBeUndefined();
  });

  it("stops filtering if what it filters by, or the table, is gone", () => {
    const { document, table, bars, heights } = connected();
    const without = removeField(document, table, typeOf("table"), "columns", 0);
    const gone = removeWidget(document, table, TYPES, catalog);
    for (const next of [without, gone]) {
      const out = follow(document, next);
      expect(out.variables).toEqual({});
      for (const id of [bars, heights]) expect(filtersOf(out, id)).toBeUndefined();
      expect(widgetIn(out, table) ?? {}).not.toHaveProperty("interactions");
    }
  });
});
