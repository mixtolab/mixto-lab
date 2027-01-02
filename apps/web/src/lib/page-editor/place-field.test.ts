/**
 * What happens on touching a piece of data (ADR 0388), with the types the app brings and data of
 * several subjects: every page it leaves is one the server accepts.
 */
import type { DatasetColumnType } from "@mixto/core";
import { validatePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { editorWidgetTypes } from "@/server/page-editor";
import { buildWidgetRegistry } from "@/server/widgets";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { emptyPageDocument } from "./document";
import { fieldsOf, removeField, widgetIn } from "./edit-widget";
import { initialPicks, pendingParameters } from "./insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorParameter,
  EditorWidgetType,
} from "./model";
import {
  changeType,
  type DataSource,
  type Datum,
  placeFor,
  placesOf,
  putField,
  removalBlock,
  roleOf,
  roomIn,
  sourceOf,
  startWith,
  typesFor,
} from "./place-field";

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const TYPES = editorWidgetTypes(registry);
const typeOf = (name: string): EditorWidgetType => {
  const found = TYPES.find((one) => one.type === name);
  if (!found) throw new Error(`no type ${name}`);
  return found;
};

type Given = readonly [name: string, type: DatasetColumnType, patch?: object];
const dataset = (id: string, name: string, columns: readonly Given[]): EditorDataset => ({
  id: `0190f0c4-0000-7000-8000-00000000000${id}`,
  name,
  columns: columns.map(([column, type, patch]) => ({ name: column, type, label: null, ...patch })),
  parameters: [],
});
const READINGS = dataset("1", "Readings", [
  ["taken_on", "date"],
  ["station", "text"],
  ["zone", "text"],
  ["temperature", "decimal", { unit: "°C" }],
  ["rain", "decimal", { unit: "mm" }],
  ["wind", "decimal"],
]);
const LOANS = dataset("2", "Loans", [
  ["title", "text"],
  ["year", "integer", { format: "plain" }],
  ["days", "integer", { unit: "days" }],
  ["late", "decimal"],
]);
const REQUESTS = dataset("3", "Requests", [
  ["area", "text"],
  ["opened_at", "datetime"],
  ["solved", "boolean"],
  ["hours", "float"],
]);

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
const MODEL: EditorModel = {
  id: "0190f0c4-0000-7000-8000-000000000009",
  name: "Orchard",
  fields: [
    field("harvest", "measure"),
    field("trees", "measure", { type: "integer" }),
    field("date", "dimension", {
      type: "date",
      levelRequired: true,
      levels: [
        { name: "day", label: null, type: "date" },
        { name: "month", label: null, type: "date" },
      ],
    }),
    field("plot", "dimension"),
    field("variety", "dimension"),
  ],
  currencies: [],
};

const datumsOf = (given: EditorDataset): Datum[] =>
  given.columns.map((column) => ({ kind: "column", dataset: given, column }));
const SUBJECTS: readonly (readonly [string, DataSource, readonly Datum[]])[] = [
  ...[READINGS, LOANS, REQUESTS].map(
    (one) => [one.name, { kind: "dataset", dataset: one }, datumsOf(one)] as const,
  ),
  [
    MODEL.name,
    { kind: "model", model: MODEL },
    MODEL.fields.map((one) => ({ kind: "model", model: MODEL, field: one }) as const),
  ],
];

const page = () => emptyPageDocument("Any subject");
/** What the server says of a page, to read it whole when it fails. */
const problems = (document: DocumentObject) => {
  const checked = validatePageWidgets(document, registry);
  return checked.ok ? [] : checked.problems;
};
const start = (type: EditorWidgetType, datum: Datum, document = page()) => {
  const started = startWith(document, type, datum, "A chart", TYPES, undefined);
  if (!started) throw new Error(`${type.type} does not start`);
  return started;
};
const datum = (given: EditorDataset, name: string): Datum => {
  const column = given.columns.find((one) => one.name === name);
  if (!column) throw new Error(`no column ${name}`);
  return { kind: "column", dataset: given, column };
};
const measured = (name: string): Datum => {
  const found = MODEL.fields.find((one) => one.name === name);
  if (!found) throw new Error(`no field ${name}`);
  return { kind: "model", model: MODEL, field: found };
};
const namesIn = (document: DocumentObject, id: string, slot: string) =>
  fieldsOf(widgetIn(document, id), slot).map((one) =>
    one.kind === "column" ? one.column : one.name,
  );

describe("any piece of data, with any type of chart", () => {
  it.each(SUBJECTS)(
    "%s: what starts, what is added and what is taken out is valid",
    (_, source, all) => {
      let seen = 0;
      for (const first of all) {
        for (const type of typesFor(TYPES, first)) {
          const { document, id } = start(type, first);
          expect(problems(document), type.type).toEqual([]);
          for (const other of all) {
            const place = placeFor(type, widgetIn(document, id), other);
            if (place === null || placesOf(type, widgetIn(document, id), other).length > 0)
              continue;
            const next = putField(document, id, type, other, place);
            if (next === null) throw new Error(`${type.type} does not take it`);
            expect(problems(next), type.type).toEqual([]);
            expect(placesOf(type, widgetIn(next, id), other)).toHaveLength(1);
            for (const slot of type.data?.slots ?? []) {
              fieldsOf(widgetIn(next, id), slot.name).forEach((_field, index) => {
                const at = { slot: slot.name, index };
                if (removalBlock(type, widgetIn(next, id), source, at) !== null) return;
                expect(problems(removeField(next, id, type, slot.name, index)), type.type).toEqual(
                  [],
                );
                seen += 1;
              });
            }
          }
        }
      }
      expect(seen).toBeGreaterThan(20);
    },
  );

  it.each(SUBJECTS)(
    "%s: one chart becomes any other without losing its place",
    (_, source, all) => {
      let seen = 0;
      const charts = TYPES.filter((type) => type.writes.length === 0);
      for (const first of all) {
        for (const from of typesFor(charts, first)) {
          const { document, id } = start(from, first);
          for (const to of typesFor(charts, first)) {
            const next = changeType(document, id, from, to, source, "A chart");
            if (next === null) continue;
            seen += 1;
            expect(problems(next), `${from.type} → ${to.type}`).toEqual([]);
            expect(widgetIn(next, id)).toMatchObject({
              id,
              type: to.type,
              typeVersion: to.version,
            });
          }
        }
      }
      expect(seen).toBeGreaterThan(50);
    },
  );
});

describe("where a piece of data goes", () => {
  it("what is measured joins the others, and a goal is never taken for one more", () => {
    const bullet = typeOf("bullet-chart");
    const { document, id } = start(bullet, datum(READINGS, "temperature"));
    expect(placeFor(bullet, widgetIn(document, id), datum(READINGS, "rain"))).toEqual({
      slot: "value",
      index: 0,
      taken: true,
    });
    const lines = typeOf("line-chart");
    const two = start(lines, datum(READINGS, "temperature"));
    expect(placeFor(lines, widgetIn(two.document, two.id), datum(READINGS, "rain"))).toEqual({
      slot: "values",
      index: 1,
      taken: false,
    });
  });

  it("what separates takes the place that is free, and if there is none, the first one", () => {
    const parts = typeOf("percent-bars");
    const { document, id } = start(parts, datum(READINGS, "station"));
    const place = placeFor(parts, widgetIn(document, id), datum(READINGS, "zone"));
    expect(place).toEqual({ slot: "series", index: 0, taken: false });
    const lines = typeOf("line-chart");
    const other = start(lines, datum(READINGS, "temperature"));
    expect(namesIn(other.document, other.id, "axis")).toEqual(["taken_on"]);
    const zone = placeFor(lines, widgetIn(other.document, other.id), datum(READINGS, "zone"));
    expect(zone).toEqual({ slot: "axis", index: 0, taken: true });
  });

  it("a year is not added up, and a card has nowhere to draw a name", () => {
    expect(roleOf(datum(LOANS, "year"))).toBe("dimension");
    expect(roleOf(datum(LOANS, "days"))).toBe("measure");
    expect(placeFor(typeOf("kpi-card"), null, datum(LOANS, "title"))).toBeNull();
  });

  it("a type that cannot be without a goal is not offered: nobody guesses which figure it is", () => {
    const offered = (types: readonly EditorWidgetType[]) =>
      typesFor(types, datum(READINGS, "temperature")).map((one) => one.type);
    expect(offered(TYPES)).toEqual(
      expect.arrayContaining(["line-chart", "bar-chart", "kpi-card", "table", "findings"]),
    );
    const { data, ...findings } = typeOf("findings");
    if (data === null) throw new Error("It has data");
    const slots = data.slots.map((one) => (one.goalOf ? { ...one, min: 1 } : one));
    expect(offered([{ ...findings, data: { ...data, slots } }])).toEqual([]);
  });

  it("one that may go without its dates starts with them, and without any it still starts", () => {
    const findings = typeOf("findings");
    const { document, id } = start(findings, datum(READINGS, "temperature"));
    expect(namesIn(document, id, "member")).toEqual(["station"]);
    expect(namesIn(document, id, "axis")).toEqual(["taken_on"]);
    expect(namesIn(document, id, "goal")).toEqual([]);
    expect(initialPicks(findings, READINGS).axis).toEqual([{ column: "taken_on", agg: null }]);
    const undated: EditorDataset = {
      ...READINGS,
      columns: READINGS.columns.filter(({ name }) => name !== "taken_on"),
    };
    const other = start(findings, datum(undated, "temperature"));
    expect(namesIn(other.document, other.id, "axis")).toEqual([]);
    expect(initialPicks(findings, undated)).not.toHaveProperty("axis");
  });

  it("one that becomes another brings the dates it starts with", () => {
    const from = typeOf("ranking-list");
    const { document, id } = start(from, datum(READINGS, "temperature"));
    const next = changeType(
      document,
      id,
      from,
      typeOf("findings"),
      { kind: "dataset", dataset: READINGS },
      "What happened",
    );
    expect(next && namesIn(next, id, "axis")).toEqual(["taken_on"]);
  });

  it("starts what is told apart by its name with a name, and only without any with a date", () => {
    const cutBy = (type: string, from: Datum) => {
      const { document, id } = start(typeOf(type), from);
      const { data } = widgetIn(document, id) as { data: { shape: { groupBy: unknown } } };
      return data.shape.groupBy;
    };
    const figure = datum(READINGS, "temperature");
    for (const type of ["ranking-list", "donut", "treemap", "bar-chart"]) {
      expect(cutBy(type, figure), type).toEqual(["station"]);
    }
    expect(JSON.stringify(cutBy("line-chart", figure))).toContain("taken_on");
    const dates: EditorDataset = {
      ...READINGS,
      columns: READINGS.columns.filter(({ name }) => ["taken_on", "temperature"].includes(name)),
    };
    expect(JSON.stringify(cutBy("ranking-list", datum(dates, "temperature")))).toContain(
      "taken_on",
    );
  });

  it("offers first the types that answer what one asks of a date, of a name and of a figure", () => {
    const offered = (one: Datum) => typesFor(TYPES, one).map(({ type }) => type);
    expect(offered(datum(READINGS, "taken_on"))[0]).toBe("line-chart");
    expect(offered(datum(LOANS, "title")).slice(0, 2)).toEqual(["bar-chart", "donut"]);
    expect(offered(datum(LOANS, "days")).slice(0, 3)).toEqual([
      "line-chart",
      "bar-chart",
      "kpi-card",
    ]);
  });
});

describe("what a chart reads", () => {
  const catalog = { datasets: [READINGS, LOANS], models: [MODEL] };
  const read = (type: string, from: Datum, given = catalog) => {
    const { document, id } = start(typeOf(type), from);
    return sourceOf(document, widgetIn(document, id), given);
  };

  it("is found by what the page declares, a table or a model", () => {
    expect(read("bar-chart", datum(LOANS, "days"))).toEqual({ kind: "dataset", dataset: LOANS });
    expect(read("bar-chart", measured("harvest"))).toEqual({ kind: "model", model: MODEL });
  });

  it("is nothing for whoever cannot see it, and for what reads nothing", () => {
    expect(read("bar-chart", datum(REQUESTS, "hours"))).toBeNull();
    expect(read("bar-chart", measured("harvest"), { ...catalog, models: [] })).toBeNull();
    expect(sourceOf(page(), { id: "t", type: "text" }, catalog)).toBeNull();
    expect(sourceOf(null, null, catalog)).toBeNull();
  });
});

describe("how many more fit in a place", () => {
  it("as many as it declares, less those it has", () => {
    const lines = typeOf("line-chart");
    const axis = lines.data?.slots.find((slot) => slot.name === "axis");
    const { document, id } = start(lines, datum(READINGS, "temperature"));
    if (axis === undefined) throw new Error("a line chart has an axis");
    expect(roomIn(lines, null, axis)).toBe(axis.max);
    expect(roomIn(lines, widgetIn(document, id), axis)).toBe(axis.max - 1);
  });

  it("one that goes with another, as many as that one shows", () => {
    const row = typeOf("kpi-row");
    const goal = row.data?.slots.find((slot) => slot.name === "goal");
    if (goal === undefined) throw new Error("a row of figures has goals");
    const { document, id } = start(row, datum(READINGS, "temperature"));
    expect(roomIn(row, widgetIn(document, id), goal)).toBe(1);
    const two = putField(document, id, row, datum(READINGS, "rain"), { slot: "values", index: 1 });
    expect(roomIn(row, widgetIn(two, id), goal)).toBe(2);
    const met = putField(document, id, row, datum(READINGS, "rain"), { slot: "goal", index: 0 });
    expect(roomIn(row, widgetIn(met, id), goal)).toBe(0);
  });
});

describe("a table that cannot be read without a value", () => {
  it("starts with the one that was written", () => {
    const branch: EditorParameter = {
      name: "branch",
      type: "text",
      itemType: null,
      needsValue: true,
      hasDefault: false,
      label: null,
      choices: [],
    };
    const asks: EditorDataset = { ...LOANS, parameters: [branch] };
    const from = datum(asks, "days");
    const without = start(typeOf("bar-chart"), from).document;
    expect(pendingParameters(without.variables, asks).map((one) => one.name)).toEqual(["branch"]);
    const made = startWith(page(), typeOf("bar-chart"), from, "A chart", TYPES, undefined, {
      branch: "north",
    });
    expect(pendingParameters(made?.document.variables, asks)).toEqual([]);
    expect(JSON.stringify(made?.document.variables)).toContain('"north"');
  });
});

describe("one more column of a table", () => {
  const table = typeOf("table");
  const add = (document: DocumentObject, id: string, given: Datum) => {
    const place = placeFor(table, widgetIn(document, id), given);
    const next = place && putField(document, id, table, given, place);
    if (!next) throw new Error("It has no place");
    expect(problems(next)).toEqual([]);
    return next;
  };

  it.each([
    ["a table", datum(READINGS, "temperature"), datum(READINGS, "zone"), datum(READINGS, "rain")],
    ["a model", measured("harvest"), measured("plot"), measured("trees")],
  ] as const)(
    "is read before the figures if it separates the rows of %s",
    (_, one, cut, figure) => {
      const { document, id } = start(table, one);
      const [separates, first] = namesIn(document, id, "columns");
      const two = add(document, id, figure);
      const [, , second] = namesIn(two, id, "columns");
      // What was said of each column, and what names one by its place, goes with it.
      const widget = widgetIn(two, id);
      if (!widget) throw new Error("no widget");
      widget.options = {
        columns: [{ label: "A" }, { label: "B" }, { label: "C" }],
        sortBy: 2,
        views: [{ label: "All", column: 0, value: 1 }],
      };
      const three = add(two, id, cut);
      const names = namesIn(three, id, "columns");
      expect(names).toEqual([separates, names[1], first, second]);
      expect(placesOf(table, widgetIn(three, id), cut)).toEqual([
        { slot: "columns", index: 1, taken: true },
      ]);
      const options = widgetIn(three, id)?.options as Record<string, unknown>;
      expect(options.sortBy).toBe(3);
      expect(options.views).toEqual([{ label: "All", column: 0, value: 1 }]);
      expect(options.columns).toEqual([{ label: "A" }, {}, { label: "B" }, { label: "C" }]);
    },
  );

  it("goes where it is said if it takes the place of another, and a figure always goes last", () => {
    const { document, id } = start(table, measured("harvest"));
    const more = add(document, id, measured("trees"));
    expect(namesIn(more, id, "columns")).toEqual(["date", "harvest", "trees"]);
    const taking = { slot: "columns", index: 1 };
    const put = putField(more, id, table, measured("plot"), taking);
    expect(namesIn(put ?? page(), id, "columns")).toEqual(["date", "plot", "trees"]);
  });
});

describe("what cannot be taken out", () => {
  it("is said with its reason", () => {
    const row = typeOf("kpi-row");
    const source: DataSource = { kind: "dataset", dataset: READINGS };
    const { document, id } = start(row, datum(READINGS, "temperature"));
    const at = (next: DocumentObject, slot: string, index: number) =>
      removalBlock(row, widgetIn(next, id), source, { slot, index });
    expect(at(document, "values", 0)).toBe("needed");
    const goals = ["rain", "wind"].reduce<DocumentObject>(
      (now, name, index) =>
        putField(now, id, row, datum(READINGS, name), { slot: "goal", index }) ?? now,
      document,
    );
    expect(at(goals, "goal", 0)).toBe("paired");
    expect(at(goals, "goal", 1)).toBeNull();
  });

  it("a question to a model keeps a figure", () => {
    const table = typeOf("table");
    const { document, id } = start(table, measured("harvest"));
    expect(namesIn(document, id, "columns")).toEqual(["date", "harvest"]);
    const source: DataSource = { kind: "model", model: MODEL };
    const at = (index: number) =>
      removalBlock(table, widgetIn(document, id), source, { slot: "columns", index });
    expect([at(0), at(1)]).toEqual([null, "last_measure"]);
  });
});

describe("a chart that becomes another", () => {
  const source: DataSource = { kind: "dataset", dataset: READINGS };

  it("keeps its data, its title and the settings both understand", () => {
    const lines = typeOf("line-chart");
    const { document, id } = start(lines, datum(READINGS, "temperature"));
    const both = putField(document, id, lines, datum(READINGS, "rain"), {
      slot: "values",
      index: 1,
    });
    const widget = widgetIn(both, id);
    if (!both || !widget) throw new Error("no widget");
    widget.title = "By day";
    widget.options = { names: ["", "Rain"], endValues: false };
    const bars = changeType(both, id, lines, typeOf("bar-chart"), source, "Bars");
    if (!bars) throw new Error("no bars");
    expect(widgetIn(bars, id)).toMatchObject({ title: "By day", options: { names: ["", "Rain"] } });
    expect(widgetIn(bars, id)?.options).not.toHaveProperty("endValues");
    expect(namesIn(bars, id, "values")).toEqual(["temperature", "rain"]);
    expect(namesIn(bars, id, "axis")).toEqual(["taken_on"]);
  });

  it("a card shows the first figure, and what it does not show is not asked for", () => {
    const lines = typeOf("line-chart");
    const { document, id } = start(lines, datum(READINGS, "temperature"));
    const both = putField(document, id, lines, datum(READINGS, "rain"), {
      slot: "values",
      index: 1,
    });
    const card = both && changeType(both, id, lines, typeOf("kpi-card"), source, "Card");
    expect(card && widgetIn(card, id)?.data).toMatchObject({
      shape: { measures: [{ field: "temperature" }] },
    });
    expect(card && namesIn(card, id, "value")).toEqual(["temperature"]);
    expect(JSON.stringify(card)).not.toContain("rain");
  });

  it("rows seen one by one are joined to be drawn", () => {
    const table = typeOf("table");
    const id = "rows";
    const document: DocumentObject = {
      ...page(),
      datasets: { readings: { id: READINGS.id } },
      widgets: [
        {
          id,
          type: "table",
          typeVersion: table.version,
          layout: start(table, datum(READINGS, "zone")).document.widgets
            ? {
                phone: { x: 0, y: 0, w: 12, h: 5 },
                tablet: { x: 0, y: 0, w: 12, h: 5 },
                desktop: { x: 0, y: 0, w: 12, h: 5 },
              }
            : {},
          data: { dataset: "readings", params: {}, slots: { columns: ["zone", "rain", "wind"] } },
          options: {},
        },
      ],
    };
    const bars = changeType(document, id, table, typeOf("bar-chart"), source, "Bars");
    if (!bars) throw new Error("no bars");
    expect(problems(bars)).toEqual([]);
    expect(widgetIn(bars, id)?.data).toMatchObject({
      shape: { groupBy: ["zone"], measures: [{ field: "rain", agg: "sum" }, { field: "wind" }] },
      slots: { axis: ["zone"], values: ["rain", "wind"] },
    });
  });

  it("does not become what the data cannot fill", () => {
    const alone = dataset("4", "Names", [
      ["title", "text"],
      ["theme", "text"],
    ]);
    const table = typeOf("table");
    const { document, id } = start(table, datum(alone, "title"));
    const only: DataSource = { kind: "dataset", dataset: alone };
    expect(changeType(document, id, table, typeOf("kpi-card"), only, "Card")).toBeNull();
  });
});
