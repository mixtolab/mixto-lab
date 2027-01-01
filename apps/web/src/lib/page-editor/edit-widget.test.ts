/** What the panel changes of a widget (ADR 0329): that one thing, and nothing it does not say. */
import type { PanelValueControl } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import {
  canMoveSeries,
  comparedPeriod,
  comparisonOf,
  convert,
  fieldsOf,
  firstPlace,
  heightOf,
  modelChoiceOf,
  moveSeries,
  nextField,
  placeItem,
  placeValue,
  removeField,
  setComparison,
  setField,
  setHeight,
  setModelField,
  setOption,
  setPlaceItem,
  setPlaceValue,
  setTitle,
  widgetIn,
  worthOf,
} from "./edit-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorPanel,
  EditorSeries,
  EditorSlot,
  EditorWidgetType,
} from "./model";

const name = { es: "Uno", en: "One" };
const AXIS: EditorSlot = {
  name: "axis",
  label: name,
  min: 1,
  max: 1,
  roles: ["dimension"],
  types: ["date", "text"],
};
const VALUES: EditorSlot = {
  name: "values",
  label: name,
  min: 1,
  max: 6,
  roles: ["measure"],
  types: ["integer", "decimal"],
  alongside: {
    slots: ["projection"],
    options: [
      { option: "names", empty: "" },
      { option: "colors", empty: "auto" },
    ],
    places: ["notes.*.series"],
  },
};
const TYPE = {
  type: "lines",
  category: "series",
  data: { slots: [AXIS, VALUES], compare: true },
} as unknown as EditorWidgetType;

const period = {
  name: "period",
  type: "date_range",
  itemType: null,
  needsValue: false,
  hasDefault: false,
  label: null,
  choices: [],
} as const;
const DATASET: EditorDataset = {
  id: "d",
  name: "Readings",
  columns: [
    { name: "day", type: "date", label: "Day" },
    { name: "station", type: "text", label: null },
    { name: "temperature", type: "decimal", label: null },
    { name: "humidity", type: "decimal", label: null },
  ],
  parameters: [period],
};

const names = { label: name, valueLabels: {}, when: [], gray: null, empty: null };
const text: PanelValueControl = { kind: "text", required: false, maximum: 60, fallback: "" };
const color: PanelValueControl = {
  kind: "choice",
  required: false,
  values: ["auto", "chart1", "chart2"],
  nullable: false,
  fallback: "auto",
};
const values = (option: string, item: PanelValueControl) => ({
  option,
  control: { kind: "values" as const, maximum: 6, item },
  ...names,
  add: null,
  fields: [],
});
const SERIES: EditorSeries = {
  slot: "values",
  name,
  add: name,
  remove: name,
  options: [values("names", text), values("colors", color)],
  paired: ["projection"],
  places: ["notes.*.series"],
  before: [],
};

const measures = [
  { name: "min_temperature", agg: "min", field: "temperature" },
  { name: "max_temperature", agg: "max", field: "temperature" },
];
/** Two lines by day, the second one with its name, and a second widget nobody touches. */
const page = (patch: Record<string, unknown> = {}): DocumentObject => ({
  title: "Station",
  variables: {},
  widgets: [
    {
      id: "chart",
      type: "lines",
      typeVersion: 5,
      title: "Temperature",
      data: {
        dataset: "readings",
        params: {},
        shape: { groupBy: ["day"], measures },
        slots: { axis: ["day"], values: ["min_temperature", "max_temperature"] },
      },
      options: { names: ["", "Highest"] },
      ...patch,
    },
    { id: "other", type: "text", options: { body: "Hello" } },
  ],
});
const chart = (document: DocumentObject) => widgetIn(document, "chart") ?? {};
const dataOf = (document: DocumentObject) =>
  chart(document).data as {
    shape: Record<string, unknown>;
    slots: Record<string, unknown>;
    params: unknown;
    compare?: unknown;
  };

describe("how tall a widget is", () => {
  type Box = readonly [x: number, y: number, w: number, h: number];
  const boxOf = ([x, y, w, h]: Box) => ({ x, y, w, h });
  /** A page with these boxes, the same on every screen; `inside`, those that go in a container. */
  const placed = (boxes: Record<string, Box>, inside: readonly string[] = []): DocumentObject => ({
    title: "Station",
    widgets: Object.entries(boxes).map(([id, box]) => ({
      id,
      type: "lines",
      layout: {
        ...Object.fromEntries(["phone", "tablet", "desktop"].map((one) => [one, boxOf(box)])),
        ...(inside.includes(id) && { parent: { widget: "tabs", area: "one" } }),
      },
    })),
  });
  const boxesOf = (document: DocumentObject, screen = "desktop") =>
    Object.fromEntries(
      (document.widgets as { id: string; layout: Record<string, unknown> }[]).map((one) => {
        const { x, y, w, h } = one.layout[screen] as { x: number; y: number; w: number; h: number };
        return [one.id, [x, y, w, h]];
      }),
    );
  const rows = { a: [0, 0, 6, 4], b: [6, 0, 6, 4], c: [0, 4, 12, 3], d: [0, 8, 12, 3] } as const;

  it("changes with its row, and what is under it moves by as much on every screen", () => {
    const before = placed(rows);
    const taller = setHeight(before, "a", 6);
    for (const screen of ["phone", "tablet", "desktop"]) {
      expect(boxesOf(taller, screen)).toEqual({
        a: [0, 0, 6, 6],
        b: [6, 0, 6, 6],
        c: [0, 6, 12, 3],
        // The gap someone left stays.
        d: [0, 10, 12, 3],
      });
    }
    expect(setHeight(taller, "b", 4)).toEqual(before);
    expect(heightOf(widgetIn(taller, "a") ?? {})).toBe(6);
  });

  it("never puts one over another that is at its side and reaches lower", () => {
    const before = placed({ a: [0, 0, 6, 4], tall: [6, 0, 6, 5], c: [0, 5, 12, 3] });
    expect(boxesOf(setHeight(before, "a", 3))).toEqual({
      a: [0, 0, 6, 3],
      tall: [6, 0, 6, 5],
      c: [0, 5, 12, 3],
    });
  });

  it("only moves those of its own grid, and leaves alone one without a layout", () => {
    const inside = placed({ tabs: [0, 0, 12, 6], a: [0, 0, 12, 4], c: [0, 4, 12, 3] }, ["a", "c"]);
    expect(boxesOf(setHeight(inside, "a", 5))).toEqual({
      tabs: [0, 0, 12, 6],
      a: [0, 0, 12, 5],
      c: [0, 5, 12, 3],
    });
    expect(setHeight(page(), "chart", 5)).toEqual(page());
    expect(heightOf(chart(page()))).toBeNull();
  });
});

describe("the title and the options", () => {
  it("change that widget and leave the document they receive as it was", () => {
    const before = page();
    const next = setTitle(before, "chart", "By day");
    expect(chart(next).title).toBe("By day");
    expect(before).toEqual(page());
    expect(widgetIn(next, "other")).toEqual(widgetIn(before, "other"));
    expect(chart(setTitle(before, "chart", "  "))).not.toHaveProperty("title");
    expect(setTitle(before, "missing", "By day")).toEqual(before);
  });

  it("what is left as it comes is not written", () => {
    const filled = setOption(page(), "chart", "area", "filled", "none");
    expect(chart(filled).options).toEqual({ names: ["", "Highest"], area: "filled" });
    expect(setOption(filled, "chart", "area", "none", "none")).toEqual(page());
  });

  it("a list by place fills what is before it, and ends in the last one chosen", () => {
    const third = setPlaceValue(page(), "chart", "colors", 2, "chart2", color);
    expect(chart(third).options).toMatchObject({ colors: ["auto", "auto", "chart2"] });
    expect(placeValue(chart(third), "colors", 1, color)).toBe("auto");
    expect(placeValue(chart(third), "colors", 9, color)).toBe("auto");
    expect(setPlaceValue(third, "chart", "colors", 2, "auto", color)).toEqual(page());
    // Without the name of the second one, there is no name to write.
    const nameless = setPlaceValue(page(), "chart", "names", 1, "", text);
    expect(chart(nameless).options).toEqual({});
  });

  it("a widget of an earlier version takes its parts of today, and loses what it no longer has", () => {
    const next = convert(page({ typeVersion: 3, interactions: [{ on: "select" }] }), "chart", {
      typeVersion: 5,
      options: { area: "filled" },
      data: { dataset: "readings" },
    });
    expect(chart(next)).toEqual({
      id: "chart",
      type: "lines",
      title: "Temperature",
      typeVersion: 5,
      options: { area: "filled" },
      data: { dataset: "readings" },
    });
  });
});

describe("the fields of a dataset", () => {
  it("say from which column each one comes and what is not chosen here", () => {
    const document = page({
      data: {
        shape: {
          groupBy: ["day"],
          measures: [...measures, { name: "rows", agg: "count_rows" }],
          calculated: [{ name: "range", op: "ratio" }],
        },
        slots: { axis: ["day"], values: ["min_temperature", "rows", "range", { name: "metric" }] },
      },
    });
    expect(fieldsOf(chart(document), "axis")).toEqual([
      { kind: "column", column: "day", agg: null },
    ]);
    expect(fieldsOf(chart(document), "values")).toEqual([
      { kind: "column", column: "temperature", agg: "min" },
      { kind: "fixed", name: "rows" },
      { kind: "fixed", name: "range" },
      { kind: "fixed", name: "metric" },
    ]);
  });

  it("another calculation takes the place of the one before, which is not asked for anymore", () => {
    const next = setField(page(), "chart", TYPE, "values", 1, {
      column: "temperature",
      agg: "avg",
    });
    expect(dataOf(next).slots.values).toEqual(["min_temperature", "avg_temperature"]);
    expect(dataOf(next).shape.measures).toEqual([
      measures[0],
      { name: "avg_temperature", agg: "avg", field: "temperature" },
    ]);
  });

  it("what is used elsewhere is left where it was", () => {
    const calculated = [
      { name: "ratio", op: "ratio", numerator: "min_temperature", denominator: "max_temperature" },
    ];
    const document = page({
      data: {
        shape: { groupBy: ["day"], measures, calculated },
        slots: { axis: ["day"], values: ["min_temperature", "max_temperature", "ratio"] },
      },
    });
    const next = setField(document, "chart", TYPE, "values", 1, { column: "humidity", agg: "max" });
    expect(dataOf(next).shape.measures).toHaveLength(3);
    expect(dataOf(next).shape.calculated).toEqual(calculated);
  });

  it("another axis groups by it, and orders and points with it where it did with the other", () => {
    const document = page({
      data: {
        shape: {
          groupBy: ["day"],
          measures,
          sort: [
            { field: "day", direction: "asc" },
            { field: "min_temperature", direction: "desc" },
          ],
        },
        slots: { axis: ["day"], values: ["min_temperature"] },
      },
      interactions: [
        {
          on: "select",
          action: "set_variable",
          variable: "v",
          from: { kind: "field", field: "day" },
        },
      ],
    });
    const next = setField(document, "chart", TYPE, "axis", 0, { column: "station", agg: null });
    expect(dataOf(next).shape).toMatchObject({
      groupBy: ["station"],
      sort: [
        { field: "station", direction: "asc" },
        { field: "min_temperature", direction: "desc" },
      ],
    });
    expect(chart(next).interactions).toMatchObject([{ from: { field: "station" } }]);
  });

  it("proposes a column that is not there and, if all are, another calculation", () => {
    const fields = fieldsOf(chart(page()), "values");
    expect(nextField(VALUES, DATASET, fields, true)).toEqual({ column: "humidity", agg: "sum" });
    const both = [...fields, { kind: "column", column: "humidity", agg: "sum" } as const];
    expect(nextField(VALUES, DATASET, both, true)).toEqual({ column: "temperature", agg: "sum" });
    expect(nextField({ ...VALUES, max: 2 }, DATASET, fields, true)).toBeNull();
    const added = setField(page(), "chart", TYPE, "values", 2, { column: "humidity", agg: "sum" });
    expect(dataOf(added).slots.values).toEqual(["min_temperature", "max_temperature", "humidity"]);
    expect(dataOf(added).shape.measures).toHaveLength(3);
  });

  it("rows that come as they are only change column", () => {
    const document = page({
      data: { slots: { axis: ["day"], values: ["temperature"] } },
      options: {},
    });
    const next = setField(document, "chart", TYPE, "values", 0, { column: "humidity", agg: null });
    expect(chart(next).data).toEqual({ slots: { axis: ["day"], values: ["humidity"] } });
    const fields = fieldsOf(chart(document), "values");
    expect(nextField(VALUES, DATASET, fields, false)).toEqual({ column: "humidity", agg: null });
  });
});

describe("taking out a line", () => {
  it("takes with it everything that was only its own", () => {
    const document = page({
      data: {
        shape: {
          groupBy: ["day"],
          measures: [...measures, { name: "next", agg: "avg", field: "humidity" }],
          sort: [{ field: "min_temperature", direction: "asc" }],
        },
        slots: {
          axis: ["day"],
          values: ["min_temperature", "max_temperature"],
          projection: ["next"],
        },
      },
      options: {
        names: ["Lowest", "Highest"],
        colors: ["chart2"],
        notes: [{ at: "1" }, { at: "2", series: 1 }],
      },
    });
    const next = removeField(document, "chart", TYPE, "values", 0);
    expect(dataOf(next)).toEqual({
      shape: { groupBy: ["day"], measures: [measures[1]] },
      slots: { axis: ["day"], values: ["max_temperature"] },
    });
    expect(chart(next).options).toEqual({ names: ["Highest"], notes: [{ at: "2", series: 0 }] });
  });

  it("the last one leaves the others as they were", () => {
    const next = removeField(page(), "chart", TYPE, "values", 1);
    expect(dataOf(next).slots).toEqual({ axis: ["day"], values: ["min_temperature"] });
    expect(dataOf(next).shape.measures).toEqual([measures[0]]);
    expect(chart(next).options).toEqual({});
  });
});

/** A slot like that of the figures, without what goes with it; and a type with these slots. */
const slot = (name: string, patch: Partial<EditorSlot> = {}): EditorSlot => {
  const { alongside: _, ...plain } = VALUES;
  return { ...plain, name, ...patch };
};
const typeOf = (slots: EditorSlot[], patch: object = {}) =>
  ({ ...TYPE, data: { ...TYPE.data, slots, ...patch } }) as unknown as EditorWidgetType;

describe("what goes with a field that leaves", () => {
  const of = (name: string) => ({ name, agg: "sum", field: name });

  it("counts the places over the slots that share them, and drops only what named it", () => {
    const places = ["notes.*.series"];
    const combined = typeOf([
      slot("bars", {
        alongside: { slots: [], options: [{ option: "barNames", empty: "" }], places },
      }),
      slot("lines", { alongside: { slots: [], options: [], places } }),
    ]);
    const document = page({
      data: {
        shape: { groupBy: ["day"], measures: ["a", "b", "c", "d"].map(of) },
        slots: { bars: ["a", "b"], lines: ["c", "d"] },
      },
      options: { barNames: ["A"], notes: [1, 2, 3].map((series) => ({ series })) },
    });
    const next = removeField(document, "chart", combined, "lines", 0);
    expect(dataOf(next).slots).toEqual({ bars: ["a", "b"], lines: ["d"] });
    expect(chart(next).options).toEqual({ barNames: ["A"], notes: [{ series: 1 }, { series: 2 }] });
  });

  it("a column that others looked at leaves them, without taking them with it", () => {
    const alongside = { slots: [], options: [{ option: "columns", empty: {} }] };
    const table = typeOf([
      slot("columns", {
        alongside: { ...alongside, places: ["columns.*.toneBy", "views.*.column"] },
      }),
      slot("against", { alongside: { slots: [], options: [], places: ["columns.*.against"] } }),
    ]);
    const document = page({
      data: {
        shape: { groupBy: ["day"], measures: ["a", "b", "c"].map(of) },
        slots: { columns: ["day", "a", "b"], against: ["c"] },
      },
      options: {
        columns: [{}, { label: "First", toneBy: 2 }, { toneBy: null, against: 0 }],
        views: [{ column: 2 }, { column: 1 }],
      },
    });
    const next = removeField(document, "chart", table, "columns", 2);
    expect(chart(next).options).toEqual({
      columns: [{}, { label: "First" }],
      views: [{ column: 1 }],
    });
    const alone = removeField(document, "chart", table, "against", 0);
    expect(chart(alone).options).toMatchObject({ columns: [{}, { toneBy: 2 }, { toneBy: null }] });
    expect(JSON.stringify(chart(alone).options)).not.toContain("against");
  });

  it("the sparkline and the total row follow the figure that changes", () => {
    const row = typeOf([slot("values")], {
      trend: { extra: "trend", axis: "axis", values: "values", source: "values", max: 6 },
      totals: { extra: "totals", values: "values", source: "values", max: 6 },
    });
    const [low, high] = measures;
    const document = page({
      data: {
        shape: { measures },
        slots: { values: ["min_temperature", "max_temperature"] },
        extra: {
          trend: {
            shape: { groupBy: ["day"], measures },
            slots: { axis: ["day"], values: ["min_temperature", "max_temperature"] },
          },
          totals: { shape: { measures: [high] }, slots: { values: ["max_temperature"] } },
        },
      },
      options: {},
    });
    const extraOf = (next: DocumentObject) => (dataOf(next) as { extra?: unknown }).extra;
    const other = setField(document, "chart", row, "values", 1, { column: "humidity", agg: "avg" });
    const humidity = { name: "avg_humidity", agg: "avg", field: "humidity" };
    expect(extraOf(other)).toEqual({
      trend: {
        shape: { groupBy: ["day"], measures: [low, humidity] },
        slots: { axis: ["day"], values: ["min_temperature", "avg_humidity"] },
      },
      totals: { shape: { measures: [humidity] }, slots: { values: ["avg_humidity"] } },
    });
    const one = removeField(document, "chart", row, "values", 0);
    expect(extraOf(one)).toMatchObject({
      trend: { shape: { measures: [high] }, slots: { values: ["max_temperature"] } },
      totals: { slots: { values: ["max_temperature"] } },
    });
    expect(extraOf(removeField(one, "chart", row, "values", 0))).toBeUndefined();
  });

  it("one more says what each one has to say, like the one before", () => {
    const alongside = { slots: [], options: [{ option: "layers" }], places: [] };
    const written = typeOf([AXIS, slot("values", { alongside })]);
    const document = page({ options: { layers: [{ kind: "line" }, { kind: "bar" }] } });
    const next = setField(document, "chart", written, "values", 2, {
      column: "humidity",
      agg: "sum",
    });
    expect(chart(next).options).toEqual({
      layers: [{ kind: "line" }, { kind: "bar" }, { kind: "bar" }],
    });
  });

  it("without figures there is nothing left to compare", () => {
    const document = page({
      data: {
        shape: { groupBy: ["day"], measures: [measures[0]] },
        slots: { values: ["day", "min_temperature"] },
        compare: { against: { kind: "previous_period" } },
      },
      options: {},
    });
    const next = removeField(document, "chart", TYPE, "values", 1);
    expect(dataOf(next).compare).toBeUndefined();
    expect(dataOf(next).shape).toEqual({ groupBy: ["day"] });
  });
});

describe("moving a line", () => {
  const notes = [{ series: 0 }, { series: 1 }, { series: 2 }];
  const three = (slots: object = {}) =>
    page({
      data: {
        ...dataOf(page()),
        slots: { axis: ["day"], values: ["low", "high", "goal"], ...slots },
      },
      options: { names: ["", "Highest"], colors: ["chart2"], notes },
    });

  it("takes with it all that is its own, and what named it goes on naming it", () => {
    const next = moveSeries(three(), "chart", SERIES, 0, 2);
    expect(dataOf(next).slots).toEqual({ axis: ["day"], values: ["high", "goal", "low"] });
    expect(chart(next).options).toEqual({
      names: ["Highest"],
      colors: ["auto", "auto", "chart2"],
      notes: [{ series: 2 }, { series: 0 }, { series: 1 }],
    });
    expect(moveSeries(next, "chart", SERIES, 2, 0)).toEqual(three());
  });

  it("takes the projection that goes with it, if each one has its own", () => {
    const paired = three({ projection: ["a", "b", "c"] });
    const next = moveSeries(paired, "chart", SERIES, 1, 0);
    expect(dataOf(next).slots).toMatchObject({
      values: ["high", "low", "goal"],
      projection: ["b", "a", "c"],
    });
    // With one missing, moving would give the projection of a line to another.
    const short = three({ projection: ["a"] });
    expect(moveSeries(short, "chart", SERIES, 1, 0)).toEqual(short);
    expect(canMoveSeries(chart(short), SERIES)).toBe(false);
    expect(canMoveSeries(chart(paired), SERIES)).toBe(true);
  });

  it("does nothing out of the list", () => {
    for (const [from, to] of [
      [0, 3],
      [0, -1],
      [3, 0],
      [1, 1],
    ] as const) {
      expect(moveSeries(three(), "chart", SERIES, from, to)).toEqual(three());
    }
  });
});

describe("a model", () => {
  const field = (id: string, role: "measure" | "dimension") => ({
    name: id,
    label: id,
    description: null,
    role,
    type: role === "measure" ? ("decimal" as const) : ("date" as const),
    levels:
      role === "measure"
        ? []
        : (["day", "month"] as const).map((level) => ({
            name: level,
            label: null,
            type: "date" as const,
          })),
    levelRequired: role === "dimension",
    money: false,
  });
  const MODEL: EditorModel = {
    id: "m",
    name: "Climate",
    fields: [field("heat", "measure"), field("rain", "measure"), field("date", "dimension")],
    currencies: [],
  };
  const asking = (patch: Record<string, unknown> = {}) => {
    const { data: _data, ...rest } = chart(page()) as Record<string, unknown>;
    return {
      widgets: [
        {
          ...rest,
          options: {},
          modelData: {
            model: "climate",
            measures: ["heat"],
            by: [{ dimension: "date", level: "day" }],
            filters: [{ field: "date", op: "not_null" }],
            sort: [{ field: "heat", direction: "desc" }],
            slots: { axis: ["date"], values: ["heat"] },
            ...patch,
          },
        },
      ],
    } as DocumentObject;
  };

  it("changes the metric and how often, and keeps its filters and its order", () => {
    const document = asking();
    const choice = modelChoiceOf(chart(document), MODEL);
    if (choice === null) throw new Error("no choice");
    const rain = setModelField(document, "chart", TYPE, choice, "values", 0, "rain");
    expect(chart(rain).modelData).toEqual({
      model: "climate",
      measures: ["rain"],
      by: [{ dimension: "date", level: "day" }],
      filters: [{ field: "date", op: "not_null" }],
      sort: [{ field: "rain", direction: "desc" }],
      slots: { axis: ["date"], values: ["rain"] },
    });
    const monthly = setModelField(document, "chart", TYPE, choice, "axis", 0, "date", "month");
    expect(chart(monthly).modelData).toMatchObject({
      by: [{ dimension: "date", level: "month" }],
      measures: ["heat"],
    });
    const two = setModelField(document, "chart", TYPE, choice, "values", 1, "rain");
    expect(chart(two).modelData).toMatchObject({
      measures: ["heat", "rain"],
      slots: { values: ["heat", "rain"] },
    });
    const one = removeField(two, "chart", TYPE, "values", 0);
    expect(chart(one).modelData).toEqual({
      model: "climate",
      measures: ["rain"],
      by: [{ dimension: "date", level: "day" }],
      filters: [{ field: "date", op: "not_null" }],
      slots: { axis: ["date"], values: ["rain"] },
    });
  });

  it("is not written again if it asks for something that is not offered", () => {
    const hidden = asking({ measures: ["secret"], slots: { axis: ["date"], values: ["secret"] } });
    expect(modelChoiceOf(chart(hidden), MODEL)).toBeNull();
    expect(modelChoiceOf(chart(asking()), null)).toBeNull();
  });
});

describe("comparing", () => {
  it("takes a period of the page, and stopping leaves the figures as they were", () => {
    const before = page();
    expect(comparedPeriod(TYPE, chart(before), DATASET)).toBe("period");
    expect(comparisonOf(chart(before))).toBeNull();
    const next = setComparison(before, "chart", DATASET, "previous_year", "period");
    expect(comparisonOf(chart(next))).toBe("previous_year");
    expect(dataOf(next).compare).toEqual({ against: { kind: "previous_year" } });
    expect(dataOf(next).params).toEqual({ period: { kind: "variable", name: "period" } });
    expect(next.variables).toMatchObject({ period: { type: "date_range" } });
    const off = setComparison(next, "chart", DATASET, null, "period");
    expect(dataOf(off)).not.toHaveProperty("compare");
  });

  it("with two periods says which, and does not touch a value that is already given", () => {
    const dataset = { ...DATASET, parameters: [period, { ...period, name: "other" }] };
    const given = { other: { kind: "value", value: null } };
    const document = page({ data: { ...dataOf(page()), params: given } });
    const next = setComparison(document, "chart", dataset, "previous_period", "other");
    expect(dataOf(next).compare).toEqual({
      against: { kind: "previous_period" },
      rangeParam: "other",
    });
    expect(dataOf(next).params).toEqual(given);
    expect(comparedPeriod(TYPE, chart(next), dataset)).toBe("other");
  });

  it("is not offered without a period, without figures or if the type does not show it", () => {
    const none = { ...DATASET, parameters: [] };
    expect(comparedPeriod(TYPE, chart(page()), none)).toBeNull();
    expect(comparedPeriod(TYPE, chart(page({ data: { shape: {} } })), DATASET)).toBeNull();
    const plain = { ...TYPE, data: { ...TYPE.data, compare: false } } as EditorWidgetType;
    expect(comparedPeriod(plain, chart(page()), DATASET)).toBeNull();
    const code = page({ data: { ...dataOf(page()), compare: { against: { kind: "variable" } } } });
    expect(comparisonOf(chart(code))).toBe("other");
  });
});

describe("what an option is worth", () => {
  const control = (fallback: string) =>
    ({ kind: "choice", required: false, values: ["columns", "axis"], fallback }) as const;
  const option = (key: string, fallback: string) => ({
    option: key,
    label: name,
    valueLabels: {},
    when: null,
    control: control(fallback),
    add: null,
    fields: [],
  });
  const panel = {
    series: [],
    sections: [{ label: name, options: [option("figures", "columns")] }],
    compare: [option("periods", "axis")],
  } as unknown as EditorPanel;

  it("is what the page says, and its factory value while it says nothing", () => {
    // An option that only does something with another one was hidden while nobody had touched it.
    expect(worthOf(chart(page()), panel, "figures")).toBe("columns");
    expect(worthOf(chart(page({ options: { figures: "axis" } })), panel, "figures")).toBe("axis");
    expect(worthOf(chart(page()), panel, "periods")).toBe("axis");
  });

  it("of a list is what each one is worth, those of the factory too", () => {
    const facts = {
      ...option("facts", ""),
      control: {
        kind: "items",
        maximum: 8,
        fields: { says: control("columns"), place: control("axis") },
        fallback: [{ says: "axis" }, {}],
      },
    };
    const listed = {
      ...panel,
      sections: [{ label: name, options: [facts] }],
    } as unknown as EditorPanel;
    const worth = (options?: Record<string, unknown>) =>
      worthOf(chart(page(options && { options })), listed, "facts.*.says");
    expect(worth()).toEqual(["axis", "columns"]);
    expect(worth({ facts: [{ says: "columns" }] })).toEqual(["columns"]);
    expect(worth({ facts: [] })).toEqual([]);
    expect(worthOf(chart(page()), listed, "facts.*.place")).toEqual(["axis", "axis"]);
  });

  it("is nothing for one the panel does not have", () => {
    expect(worthOf(chart(page()), panel, "gone")).toBeUndefined();
    expect(worthOf(chart(page()), null, "figures")).toBeUndefined();
  });
});

describe("the second list of a panel", () => {
  // The bars go first: the places of the lines go on from theirs (ADR 0361).
  const BARS: EditorSeries = { ...SERIES, slot: "bars", options: [], paired: [] };
  const LINES: EditorSeries = { ...SERIES, slot: "lines", options: [], before: ["bars"] };
  const notes = (...places: number[]) => places.map((series) => ({ series }));
  const both = page({
    data: {
      ...dataOf(page()),
      slots: { axis: ["day"], bars: ["low", "high"], lines: ["goal", "mean"] },
    },
    options: { notes: notes(0, 1, 2, 3) },
  });
  const left = (next: DocumentObject) => (chart(next).options as Record<string, unknown>).notes;
  const { alongside: _, ...plain } = VALUES;
  const slot = (name: string) => ({
    ...plain,
    name,
    alongside: { slots: [], options: [], places: ["notes.*.series"] },
  });
  const combined = {
    ...TYPE,
    data: { ...TYPE.data, slots: [slot("bars"), slot("lines")] },
  } as unknown as EditorWidgetType;
  const oneMore = (list: string) =>
    setField(both, "chart", combined, list, 2, { column: "rest", agg: "sum" });

  it("counts from the first one: what named a line goes on naming it", () => {
    expect(firstPlace(chart(both), BARS)).toBe(0);
    expect(firstPlace(chart(both), LINES)).toBe(2);
    // One bar more, or one less, moves the lines; one line more moves nothing.
    expect(left(oneMore("bars"))).toEqual(notes(0, 1, 3, 4));
    expect(left(oneMore("lines"))).toEqual(notes(0, 1, 2, 3));
    expect(left(removeField(both, "chart", combined, "bars", 0))).toEqual(notes(0, 1, 2));
    expect(left(removeField(both, "chart", combined, "lines", 0))).toEqual(notes(0, 1, 2));
  });

  it("moves only its own", () => {
    expect(left(moveSeries(both, "chart", LINES, 0, 1))).toEqual(notes(0, 1, 3, 2));
    expect(left(moveSeries(both, "chart", BARS, 1, 0))).toEqual(notes(1, 0, 2, 3));
  });
});

describe("a list with everything that is set of each field", () => {
  const TABLE: EditorSeries = {
    ...SERIES,
    places: [],
    paired: [],
    options: [
      {
        ...values("columns", text),
        control: { kind: "items", maximum: 12, fields: {}, fallback: [] },
      },
    ],
    named: [
      { path: "columns.*.toneBy", own: true },
      { path: "views.*.column", own: false },
      { path: "sortBy", own: false },
    ],
  };
  const WHOLE = typeOf([
    AXIS,
    slot("values", {
      alongside: {
        slots: [],
        options: [{ option: "columns", empty: {} }],
        places: ["columns.*.toneBy", "views.*.column", "sortBy"],
      },
    }),
  ]);
  const table = page({
    data: { ...dataOf(page()), slots: { axis: ["day"], values: ["low", "high", "mean"] } },
    options: {
      columns: [{ label: "Lowest", toneBy: 2 }, {}, { label: "Mean" }],
      views: [{ column: 0 }, { column: 2 }],
      sortBy: 2,
    },
  });
  const optionsIn = (document: DocumentObject) =>
    (chart(document) as { options?: Record<string, unknown> }).options;

  it("writes one value of one field, and not that of the factory", () => {
    const bare = page({ options: {} });
    const named = setPlaceItem(bare, "chart", "columns", 1, "label", "High", "");
    expect(optionsIn(named)).toEqual({ columns: [{}, { label: "High" }] });
    expect(placeItem(chart(named), "columns", 1)).toEqual({ label: "High" });
    expect(placeItem(chart(named), "columns", 7)).toEqual({});
    const both = setPlaceItem(named, "chart", "columns", 1, "align", "end", "auto");
    expect(optionsIn(both)).toEqual({ columns: [{}, { label: "High", align: "end" }] });
    // Left as it comes, nothing is written of it, nor the empty ones at the end.
    const back = setPlaceItem(named, "chart", "columns", 1, "label", "", "");
    expect(optionsIn(back)?.columns).toBeUndefined();
  });

  it("moves with its field, and what named one goes on naming it", () => {
    const moved = moveSeries(table, "chart", TABLE, 2, 1);
    expect(dataOf(moved).slots).toMatchObject({ values: ["low", "mean", "high"] });
    expect(optionsIn(moved)).toEqual({
      columns: [{ label: "Lowest", toneBy: 1 }, { label: "Mean" }],
      views: [{ column: 0 }, { column: 1 }],
      sortBy: 1,
    });
  });

  it("is still named by the others when one goes from one side of it to the other", () => {
    const moved = moveSeries(table, "chart", TABLE, 0, 2);
    expect(dataOf(moved).slots).toMatchObject({ values: ["high", "mean", "low"] });
    expect(optionsIn(moved)).toEqual({
      columns: [{}, { label: "Mean" }, { label: "Lowest", toneBy: 1 }],
      views: [{ column: 2 }, { column: 1 }],
      sortBy: 1,
    });
    expect(moveSeries(moved, "chart", TABLE, 2, 0)).toEqual(table);
  });

  it("keeps the place it says of another slot, which did not move", () => {
    const compared = page({
      data: {
        ...dataOf(page()),
        slots: { axis: ["day"], values: ["low", "high", "mean"], against: ["before", "goal"] },
      },
      options: { columns: [{ against: 1 }, {}, { against: 0 }], sortBy: 0 },
    });
    const moved = moveSeries(compared, "chart", TABLE, 0, 2);
    expect(dataOf(moved).slots).toMatchObject({ against: ["before", "goal"] });
    expect(optionsIn(moved)).toEqual({ columns: [{}, { against: 0 }, { against: 1 }], sortBy: 2 });
  });

  it("goes with its field, and with it what was only about it", () => {
    const without = removeField(table, "chart", WHOLE, "values", 2);
    // What may name none stays without it; a view of a column that is not there is not one.
    expect(optionsIn(without)).toEqual({ columns: [{ label: "Lowest" }], views: [{ column: 0 }] });
    const first = removeField(table, "chart", WHOLE, "values", 0);
    expect(optionsIn(first)).toEqual({
      columns: [{}, { label: "Mean" }],
      views: [{ column: 1 }],
      sortBy: 1,
    });
  });
});
