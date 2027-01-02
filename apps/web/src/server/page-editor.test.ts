/**
 * The page editor (task 21 of F2, ADR 0236): each installed widget the gallery adds is left ready
 * to publish, and the preview of a draft respects permissions.
 */

import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import { type Actor, DATASET_COLUMN_TYPES, OWNER_ROLE, plainColumn, uuidv7 } from "@mixto/core";
import { type DataModel, dataModelDocument, emptyDataModel } from "@mixto/core/data-model";
import { connection, type Database, datasetColumnClass } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import type { PanelControl, PanelValueControl } from "@mixto/widgets";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { emptyPageDocument, parseDocument, writeDocument } from "@/lib/page-editor/document";
import { setOption, setPlaceItem } from "@/lib/page-editor/edit-widget";
import {
  addWidget,
  aggregationsFor,
  columnsFor,
  type FieldPick,
  missingSlots,
  type WidgetChoice,
} from "@/lib/page-editor/insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorPanelOption,
  EditorWidgetType,
} from "@/lib/page-editor/model";
import { modelFields, modelJoins, modelTables } from "@/lib/page-editor/model-fields";
import {
  hasMeasure,
  initialModelChoice,
  type ModelChoice,
  missingModelSlots,
} from "@/lib/page-editor/model-widget";
import { withAsked } from "@/lib/page-editor/option-shapes";
import { canBring } from "@/lib/page-editor/widget-options";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import {
  createDataModel,
  openDataModelDraft,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { createDataset, type DatasetDeps, saveVersion } from "./datasets";
import { editorDatasets, editorModels, editorWidgetTypes, pageJsonSchema } from "./page-editor";
import { loadDraftPage, loadWrittenPage, openDraftData, openWrittenData } from "./page-viewer";
import {
  createPage,
  listPageVersions,
  type PageDeps,
  pageDatasetUsages,
  validatePageDraft,
} from "./pages";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { buildWidgetRegistry } from "./widgets";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const reviewer = new ShapeRunner({
  size: 1,
  memoryMb: 512,
  rowsMb: 256,
  workerOptions: COMPILED,
});

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let owner: Actor;
let viewer: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await reviewer.close();
  await t?.drop();
});

const datasetDeps = (): DatasetDeps => ({ db, usageProviders: [pageDatasetUsages] });
const pageDeps = (): PageDeps => ({ db, widgets: registry, reviewer });

/** A published dataset with a column of each type and a mandatory range parameter. */
async function publishedDataset(): Promise<string> {
  const [c] = await db
    .insert(connection)
    .values({
      workspaceId,
      name: `Fuente ${uuidv7()}`,
      connectorId: createMemorySqlConnector([createSampleSource()]).manifest.id,
      settingsVersion: 1,
      config: {},
    })
    .returning();
  if (!c) throw new Error("no connection");
  const created = await createDataset(datasetDeps(), owner, {
    workspaceId,
    connectionId: c.id,
    name: "Movimientos de prueba",
    query: "select 1",
    definition: {
      parameters: [
        {
          type: "date_range",
          name: "periodo",
          label: null,
          required: true,
          default: null,
          validation: { maxDays: null },
          column: "col_date",
        },
      ],
      columns: DATASET_COLUMN_TYPES.map((type) => plainColumn(`col_${type}`, type)),
      references: [],
      summaryOf: null,
    },
  });
  await saveVersion(datasetDeps(), owner, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

async function person(role: string): Promise<Actor> {
  const user = await insertUser(db, `${role}-${uuidv7()}@ejemplo.test`, role);
  return addMember(db, workspaceId, user.id, role);
}

beforeEach(async () => {
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "XTS");
  owner = await person(OWNER_ROLE);
  viewer = await person("viewer");
  await publishedDataset();
});

/** What a person would choose in the gallery: the minimum each mandatory slot asks for. */
function choose(type: EditorWidgetType, dataset: EditorDataset): WidgetChoice {
  const fields: Record<string, FieldPick[]> = {};
  const used = new Set<string>();
  for (const slot of type.data?.slots ?? []) {
    if (slot.min === 0) continue;
    const columns = columnsFor(slot, dataset).filter((c) => !used.has(c.name));
    fields[slot.name] = columns.slice(0, slot.min).map((column) => {
      used.add(column.name);
      return { column: column.name, agg: aggregationsFor(slot, column.type)[0] ?? null };
    });
  }
  return { title: "Prueba", typeName: type.name.es, dataset: type.data ? dataset : null, fields };
}

async function editorContext() {
  const types = editorWidgetTypes(registry);
  const datasets = await editorDatasets(datasetDeps(), owner, workspaceId);
  const [dataset] = datasets;
  if (!dataset) throw new Error("no dataset");
  return { types, dataset };
}

const validate = (document: DocumentObject) =>
  validatePageDraft(pageDeps(), owner, { workspaceId, document });

describe("la galería", () => {
  it("trae todos los tipos instalados y los datasets publicados que se pueden leer", async () => {
    const { types, dataset } = await editorContext();
    expect(types.map((type) => type.type)).toEqual(registry.list().map((m) => m.type));
    expect(dataset.columns).toHaveLength(DATASET_COLUMN_TYPES.length);
    expect(dataset.parameters).toEqual([
      {
        name: "periodo",
        column: "col_date",
        type: "date_range",
        itemType: null,
        needsValue: true,
        hasDefault: false,
        label: null,
        choices: [],
      },
    ]);
    // Whoever does not edit queries sees no dataset.
    expect(await editorDatasets(datasetDeps(), viewer, workspaceId)).toEqual([]);
    expect(dataset.columns.some((column) => column.hidden)).toBe(false);
    expect(pageJsonSchema()).toMatchObject({ properties: { widgets: {} } });
  });

  it("names a column kept from everyone and offers it in no place of a chart", async () => {
    const { types, dataset } = await editorContext();
    await db
      .insert(datasetColumnClass)
      .values({ workspaceId, datasetId: dataset.id, columnName: "col_text", class: "hidden" });
    await db
      .insert(datasetColumnClass)
      .values({ workspaceId, datasetId: dataset.id, columnName: "col_date", class: "sensitive" });
    const [now] = await editorDatasets(datasetDeps(), owner, workspaceId);
    if (!now) throw new Error("no dataset");
    // The sensitive one does arrive, empty or not according to who looks.
    expect(now.columns.filter((column) => column.hidden).map(({ name }) => name)).toEqual([
      "col_text",
    ]);
    for (const slot of types.flatMap((type) => type.data?.slots ?? [])) {
      expect(columnsFor(slot, now).map(({ name }) => name)).not.toContain("col_text");
    }
  });

  it("offers whether a line is straight or curved in every type that draws one", () => {
    const types = editorWidgetTypes(registry).filter(({ optionSchema }) =>
      Object.hasOwn((optionSchema as { properties?: object }).properties ?? {}, "smooth"),
    );
    expect(types.map(({ type }) => type).sort()).toEqual([
      "combo-chart",
      "kpi-card",
      "kpi-row",
      "line-chart",
      "table",
    ]);
    for (const { type, panel } of types) {
      const offered = (panel?.sections ?? []).flatMap(({ options }) => options);
      expect([type, offered.find(({ option }) => option === "smooth")?.control]).toEqual([
        type,
        { kind: "boolean", required: false, fallback: true },
      ]);
    }
    // What no control can change is said by its name, to go and change it in the code.
    const code = (name: string) => types.find(({ type }) => type === name)?.panel?.code;
    expect(code("kpi-card")).toEqual([]);
    // Each figure of a row is set one by one; only what needs data of its own is left there.
    expect(code("kpi-row")?.map(({ en }) => en)).toEqual([
      "how many reach their goal",
      "how many times the goal was reached",
    ]);
  });

  // It goes over everything a column can be: its own deadline, for a loaded runner (ADR 0042, point 2).
  it("publishes whatever is set of a column of the table, and everything else of it", {
    timeout: 60_000,
  }, async () => {
    const { types, dataset } = await editorContext();
    const type = types.find((one) => one.type === "table");
    if (type?.panel == null) throw new Error("no panel of the table");
    const { panel } = type;
    // Nothing of the table is left to be written in the code (ADR 0399).
    expect(panel.code).toEqual([]);
    const options = [...panel.sections.flatMap((section) => section.options), ...panel.compare];
    const [columns] = panel.series;
    expect([...(columns?.options ?? []), ...options].map(({ option }) => option).sort()).toEqual(
      Object.keys((type.optionSchema as { properties: object }).properties).sort(),
    );
    const added = addWidget(emptyPageDocument("Página"), type, {
      ...choose(type, dataset),
      fields: {
        columns: [
          { column: "col_text", agg: null },
          { column: "col_integer", agg: "sum" },
        ],
        against: [{ column: "col_integer", agg: "avg" }],
      },
    });
    const id = (added.widgets as { id: string }[])[0]?.id ?? "";
    // The total of what it is compared with is asked for too: without it a change has no total.
    const [table] = added.widgets as { data: { extra?: { totals?: { slots: object } } } }[];
    expect(Object.keys(table?.data.extra?.totals?.slots ?? {}).sort()).toEqual([
      "against",
      "values",
    ]);
    const published = async (document: DocumentObject, about: string) =>
      expect((await validate(document)).problems, about).toEqual([]);
    // One that names a field does it by its place, and there is one in each list.
    const worth = (one: PanelValueControl, named: boolean): unknown[] =>
      one.kind === "boolean"
        ? [true, false]
        : one.kind === "choice"
          ? [...one.values]
          : one.kind === "number"
            ? named
              ? [0]
              : [
                  one.minimum ?? (one.above === undefined ? -1e15 : one.above + 1e-9),
                  one.maximum ?? 1e15,
                  ...(one.nullable ? [null] : []),
                ]
            : [one.required ? "a" : "", "x".repeat(one.maximum ?? 1)];
    /** An item with only what has to be said of it, and one with each value of its own. */
    const itemsOf = (option: EditorPanelOption): Record<string, unknown>[] => {
      const base = Object.fromEntries(
        option.fields.flatMap(({ key, control }) =>
          control.required ? [[key, control.kind === "number" ? 1 : "a"]] : [],
        ),
      );
      return [
        base,
        ...option.fields.flatMap(({ key, control, names }) =>
          worth(control, names != null).map((value) => ({ ...base, [key]: value })),
        ),
      ];
    };
    for (const option of options) {
      const { control, names } = option;
      if (control.kind === "values" || control.kind === "set") throw new Error(option.option);
      const tried =
        control.kind === "items" ? itemsOf(option).map((item) => [item]) : worth(control, !!names);
      for (const value of tried) {
        const next = setOption(added, id, option.option, value, control.fallback);
        await published(next, `${option.option} ${JSON.stringify(value)}`);
      }
    }
    const [column] = columns?.options ?? [];
    if (column === undefined) throw new Error("no columns");
    expect(column.lists?.map(({ option }) => option)).toEqual(["rules", "marks", "names"]);
    for (const index of [0, 1]) {
      for (const item of itemsOf(column)) {
        for (const [key, value] of Object.entries(item)) {
          const next = setPlaceItem(added, id, column.option, index, key, value, undefined);
          await published(next, `${index} ${key} ${JSON.stringify(value)}`);
        }
      }
      for (const list of column.lists ?? []) {
        for (const item of itemsOf(list)) {
          const next = setPlaceItem(added, id, column.option, index, list.option, [item], []);
          await published(next, `${index} ${list.option} ${JSON.stringify(item)}`);
        }
      }
    }
  });

  it("gives the panel ready to draw, with what was declared in one word or in a list", () => {
    const line = editorWidgetTypes(registry).find(({ type }) => type === "line-chart");
    const options = [
      ...(line?.panel?.series ?? []).flatMap((series) => series.options),
      ...(line?.panel?.compare ?? []),
      ...(line?.panel?.sections ?? []).flatMap((section) => section.options),
    ];
    const of = (name: string) => options.filter(({ option }) => option === name);
    // Each option once, and that of a comparison beside it.
    expect(options).toHaveLength(new Set(options.map(({ option }) => option)).size);
    expect(line?.panel?.compare.map(({ option }) => option)).toContain("comparedColor");
    expect(of("comparedColor")).toMatchObject([{ gray: "always", when: [{ is: [true] }] }]);
    expect(of("colors")).toMatchObject([
      { gray: { option: "styles", is: ["target"] }, when: [{ is: ["solid", "target"] }] },
    ]);
    // A written minimum rules over a zero, and a stack always has its own.
    expect(of("axisStart")).toMatchObject([
      { when: [{ is: ["auto", "none", "filled"] }, { option: "axisMin", is: [null] }] },
    ]);
    expect(of("categoryTitle")).toMatchObject([{ empty: { es: "Sin título" }, gray: null }]);
    expect(of("comparedName")).toMatchObject([{ empty: null }]);
  });

  it("gives the condition that is enough when the first one does not hold", () => {
    const bar = editorWidgetTypes(registry).find(({ type }) => type === "bar-chart");
    const options = (bar?.panel?.sections ?? []).flatMap((section) => section.options);
    expect(options.find(({ option }) => option === "showLegend")?.when).toEqual([
      { option: "figures", is: ["axis"], or: { option: "horizontal", is: [false] } },
    ]);
  });

  it("offers over a model what its source gives without anybody writing it", () => {
    const types = editorWidgetTypes(registry);
    const table = types.find(({ type }) => type === "table");
    if (!table) throw new Error("no table");
    const [model, dataset] = [{ modelData: { slots: {} } }, { data: { slots: {} } }];
    // The total of a model arrives by itself: whoever builds can take it off, name it and move it.
    expect(canBring(model, table, "totals")).toBe(true);
    expect(canBring(dataset, table, "totals")).toBe(true);
    // Its history over time and its groups do not.
    expect(canBring(model, table, "trend")).toBe(false);
    expect(canBring(model, table, "groups")).toBe(false);
    // What a widget draws when nobody touched anything has its control, over a model too.
    const drawn = types.flatMap((type) =>
      (type.data?.model === true ? (type.panel?.sections ?? []) : []).flatMap(({ options }) =>
        options.flatMap(({ option, control, needs }) =>
          needs?.true !== undefined &&
          type.data?.wholes?.includes(needs.true) === true &&
          "fallback" in control &&
          control.fallback === true
            ? [[`${type.type} ${option}`, canBring(model, type, needs.true)]]
            : [],
        ),
      ),
    );
    expect(drawn).toContainEqual(["table showTotals", true]);
    expect(drawn.filter(([, offered]) => !offered)).toEqual([]);
  });

  it("says with which slots filled an option does something, in itself or in its condition", () => {
    const bars = editorWidgetTypes(registry).find(({ type }) => type === "percent-bars");
    const options = (bars?.panel?.sections ?? []).flatMap((section) => section.options);
    const of = (option: string) => options.find((one) => one.option === option);
    const several = [[{ slot: "series", from: 1 }], [{ slot: "values", from: 2 }]];
    expect(of("barsOrder")?.filled).toEqual(several);
    expect(of("thickness")?.filled).toBeNull();
    expect(of("totalLabel")?.when).toMatchObject([{ option: "showTotal", orFilled: several }]);
  });

  it("has a panel for every installed widget, and a control of the page is set without the code", () => {
    const types = editorWidgetTypes(registry);
    // The text is still written in the code (issue 133), and a chart in Vega-Lite is code.
    expect(types.filter(({ panel }) => panel === null).map(({ type }) => type)).toEqual([
      "declarative-chart",
      "text",
    ]);
    for (const type of types.filter(({ category }) => category === "controls")) {
      const schema = registry.require(type.type).versions[type.version]?.options;
      const options = (type.panel?.sections ?? []).flatMap((section) => section.options);
      expect(type.panel?.code, type.type).toEqual([]);
      for (const { option, control } of options) {
        if (control.kind === "values" || control.kind === "items") throw new Error(option);
        // Each one alone, and all of them: what the boxes can write.
        const tried =
          control.kind === "set"
            ? [control.values, ...control.values.map((value) => [value])]
            : control.kind === "boolean"
              ? [true, false]
              : control.kind === "choice"
                ? control.values
                : [control.fallback];
        for (const value of tried) {
          const read = schema?.safeParse({ [option]: value });
          expect(read?.success, `${type.type} ${option} ${String(value)}`).toBe(true);
        }
      }
    }
  });

  /** Every control of some widgets that leave nothing to be written in the code. */
  const publishesEach = async (names: readonly string[]) => {
    const { types, dataset } = await editorContext();
    for (const name of names) {
      const type = types.find((one) => one.type === name);
      if (type === undefined) throw new Error(`no ${name}`);
      const options = [
        ...(type.panel?.sections ?? []).flatMap((section) => section.options),
        ...(type.panel?.compare ?? []),
      ];
      // Nothing of these types is left to be written in the code.
      expect(type.panel?.code, name).toEqual([]);
      expect(options.map(({ option }) => option).sort(), name).toEqual(
        Object.keys((type.optionSchema as { properties: object }).properties).sort(),
      );
      const { properties } = type.optionSchema as {
        properties: Record<string, { items?: { required?: string[] } }>;
      };
      const worth = (one: PanelValueControl): unknown[] =>
        one.kind === "boolean"
          ? [true, false]
          : one.kind === "choice"
            ? [...one.values]
            : one.kind === "number"
              ? [one.minimum ?? -1e15, one.maximum ?? 1e15, ...(one.nullable ? [null] : [])]
              : ["", "x".repeat(one.maximum ?? 1)];
      // Of a list: none, one just added, as many as fit, and one with each value of its own. One that
      // is about a name is not there until somebody writes it.
      const triedItems = (list: Extract<PanelControl, { kind: "items" }>, option: string) => {
        const needs = properties[option]?.items?.required ?? [];
        const one = Object.fromEntries(needs.map((key) => [key, "x"]));
        return [
          [],
          [one],
          Array.from({ length: list.maximum ?? 1 }, () => one),
          ...Object.entries(list.fields).flatMap(([key, field]) =>
            worth(field)
              .filter((value) => value !== "" || !needs.includes(key))
              .map((value) => [{ ...one, [key]: value }]),
          ),
        ];
      };
      const added = addWidget(emptyPageDocument("Página"), type, choose(type, dataset));
      const [widget] = added.widgets as { id: string }[];
      for (const { option, control } of options) {
        if (control.kind === "values" || control.kind === "set") throw new Error(option);
        const tried = control.kind !== "items" ? worth(control) : triedItems(control, option);
        for (const value of tried) {
          const document = setOption(added, widget?.id ?? "", option, value, control.fallback);
          const check = await validate(document);
          expect(check.problems, `${name} ${option} ${String(value)}`).toEqual([]);
        }
      }
    }
  };

  // It goes over every control of five widgets: its own deadline, for a loaded runner (ADR 0042, point 2).
  it("publishes whatever each control of the donut, the 100 % bars, the maps and the scatter writes", {
    timeout: 30_000,
  }, async () => {
    await publishesEach(["donut", "percent-bars", "heatmap", "treemap", "scatter"]);
  });

  // And every control of the bridge (ADR 0443).
  it("publishes whatever each control of the bridge writes", { timeout: 30_000 }, async () => {
    await publishesEach(["bridge"]);
  });

  // It goes over every control of what happened: its own deadline too (ADR 0411).
  it("publishes whatever each control of the findings writes", { timeout: 30_000 }, async () => {
    await publishesEach(["findings"]);
  });

  it("publishes whatever the panels of the highlighted number and the findings write", async () => {
    const { types, dataset } = await editorContext();
    const typeOf = (name: string) => {
      const type = types.find((one) => one.type === name);
      if (type?.panel == null) throw new Error(`no panel of ${name}`);
      return type;
    };
    const optionsOf = (name: string) =>
      (typeOf(name).panel?.sections ?? []).flatMap((section) => section.options);
    for (const name of ["highlight-number", "findings"]) {
      expect(typeOf(name).panel?.code, name).toEqual([]);
      expect(
        optionsOf(name)
          .map(({ option }) => option)
          .sort(),
        name,
      ).toEqual(
        Object.keys((typeOf(name).optionSchema as { properties: object }).properties).sort(),
      );
    }
    // Only the text under the figure has several lines.
    expect(
      optionsOf("highlight-number")
        .filter(({ multiline }) => multiline)
        .map(({ option }) => option),
    ).toEqual(["text"]);
    const text = optionsOf("highlight-number").find(({ option }) => option === "text");
    if (text?.control.kind !== "text") throw new Error("no text");
    const number = typeOf("highlight-number");
    const added = addWidget(emptyPageDocument("Página"), number, choose(number, dataset));
    const [widget] = added.widgets as { id: string }[];
    const longest = "a\n".repeat((text.control.maximum ?? 0) / 2);
    for (const value of ["", "\n", "Line one\nLine two", longest]) {
      const document = setOption(added, widget?.id ?? "", "text", value, text.control.fallback);
      expect((await validate(document)).problems, JSON.stringify(value)).toEqual([]);
      const [written] = document.widgets as { options?: Record<string, unknown> }[];
      // Left empty it is not written: that of the factory.
      expect(written?.options?.text).toBe(value === "" ? undefined : value);
    }
    // A name with only what cannot be left out, which is what the panel stores first.
    const names = optionsOf("findings").find(({ option }) => option === "names");
    if (names?.control.kind !== "items") throw new Error("no names");
    expect(names.fields.filter(({ control }) => control.required).map(({ key }) => key)).toEqual([
      "value",
    ]);
  });

  // It goes over every control of a widget: its own deadline, for a loaded runner (ADR 0042, point 2).
  it("publishes whatever each control of the gauge writes", {
    timeout: 30_000,
  }, async () => {
    const { types, dataset } = await editorContext();
    for (const name of ["goal-gauge"]) {
      const type = types.find((one) => one.type === name);
      if (type === undefined) throw new Error(`no ${name}`);
      const options = (type.panel?.sections ?? []).flatMap((section) => section.options);
      expect(type.panel?.code, name).toEqual([]);
      expect(options.map(({ option }) => option).sort(), name).toEqual(
        Object.keys((type.optionSchema as { properties: object }).properties).sort(),
      );
      const added = addWidget(emptyPageDocument("Página"), type, choose(type, dataset));
      const [widget] = added.widgets as { id: string }[];
      for (const { option, control } of options) {
        if (control.kind === "values" || control.kind === "items") throw new Error(option);
        // A number without limits of its own takes any: below zero, zero and very large.
        const tried: unknown[] =
          control.kind === "boolean"
            ? [true, false]
            : control.kind === "choice"
              ? [...control.values]
              : control.kind === "number"
                ? [
                    control.minimum ?? -1e15,
                    control.maximum ?? 1e15,
                    ...(control.minimum === null ? [0] : []),
                    ...(control.nullable ? [null] : []),
                  ]
                : ["", "x".repeat(control.maximum ?? 1)];
        for (const value of tried) {
          const document = setOption(added, widget?.id ?? "", option, value, control.fallback);
          const check = await validate(document);
          expect(check.problems, `${name} ${option} ${String(value)}`).toEqual([]);
        }
      }
    }
  });

  it("cada tipo instalado se agrega y queda listo para publicar", async () => {
    const { types, dataset } = await editorContext();
    for (const type of types) {
      const choice = choose(type, dataset);
      expect(missingSlots(type, choice), type.type).toEqual([]);
      const document = addWidget(emptyPageDocument("Página"), type, choice);
      const check = await validate(document);
      expect(check.problems, type.type).toEqual([]);
      expect(check.publishable, type.type).toBe(true);
    }
  });

  it("con comparación y minitendencia, lo que las admite queda listo para publicar", async () => {
    const { types, dataset } = await editorContext();
    const able = types.filter((type) => type.data?.compare === true || type.data?.trend != null);
    // Some installed type declares both capabilities: if not, this test would look at nothing.
    expect(able.some((type) => type.data?.compare === true)).toBe(true);
    expect(able.some((type) => type.data?.trend != null)).toBe(true);
    for (const type of able) {
      const document = addWidget(emptyPageDocument("Página"), type, {
        ...choose(type, dataset),
        compare: { against: "previous_year", rangeParam: "periodo" },
        trend: "col_date",
      });
      const [widget] = document.widgets as { data: { compare?: unknown; extra?: unknown } }[];
      // Only with some measure is there something to compare: the table of `choose` shows rows as
      // is.
      const measured = JSON.stringify(widget?.data).includes('"agg"');
      expect(widget?.data.compare !== undefined, type.type).toBe(
        measured && type.data?.compare === true,
      );
      expect(widget?.data.extra !== undefined, type.type).toBe(type.data?.trend != null);
      const check = await validate(document);
      expect(check.problems, type.type).toEqual([]);
      expect(check.publishable, type.type).toBe(true);
    }
  });

  it("todo lo que un tipo pide preguntar se ofrece, y cambiado queda listo para publicar", async () => {
    const { types, dataset } = await editorContext();
    let asking = 0;
    for (const type of types) {
      const declared = registry.require(type.type).versions[type.version]?.askOnAdd;
      const asked = type.data?.asked ?? { compare: [], trend: [] };
      expect(
        asked.compare.map((o) => o.path),
        type.type,
      ).toEqual(declared?.compare ?? []);
      expect(
        asked.trend.map((o) => o.path),
        type.type,
      ).toEqual(declared?.trend ?? []);
      const all = [...asked.compare, ...asked.trend];
      if (all.length === 0) continue;
      asking += 1;
      // Each with a value different from the initial one: that way it really is written.
      const other = (o: (typeof all)[number]) =>
        o.kind === "boolean" ? !o.fallback : (o.values.find((v) => v !== o.fallback) ?? o.fallback);
      const main = type.data?.slots[0]?.name ?? "";
      const given = Object.fromEntries(all.map((o) => [o.path, other(o)]));
      const usual = choose(type, dataset);
      // Those of a list go in a field of the first slot, which must be a measure.
      const fields = all.some((o) => o.path.includes(".*."))
        ? { [main]: [{ column: "col_integer", agg: "sum" as const, options: given }] }
        : usual.fields;
      const document = addWidget(emptyPageDocument("Página"), type, {
        ...usual,
        fields,
        compare: { against: "previous_year", rangeParam: "periodo" },
        trend: "col_date",
        asked: given,
      });
      const [widget] = document.widgets as { options: Record<string, unknown> }[];
      for (const option of all) {
        const [head = "", , key] = option.path.split(".");
        const written =
          key === undefined
            ? widget?.options[head]
            : (widget?.options[head] as Record<string, unknown>[] | undefined)?.[0]?.[key];
        expect(written, `${type.type}: ${option.path}`).toBe(other(option));
      }
      const check = await validate(document);
      expect(check.problems, type.type).toEqual([]);
      expect(check.publishable, type.type).toBe(true);
    }
    // Some installed type asks something: if not, this test would look at nothing.
    expect(asking).toBeGreaterThan(0);
  });

  it("con grupos y medidas, lo que admite total lo trae y queda listo para publicar", async () => {
    const { types, dataset } = await editorContext();
    // The total of its figures comes by itself, or because an option of the panel asks for it.
    const totalOf = (type: EditorWidgetType) => {
      if (type.data?.totals != null) return type.data.totals;
      const ask = type.panel?.asks?.find(({ from }) => Object.keys(from ?? {}).length > 0);
      return ask && { extra: ask.extra, source: Object.values(ask.from ?? {})[0] ?? "" };
    };
    const able = types.filter((type) => totalOf(type) !== undefined);
    expect(able.map(({ type }) => type)).toContain("table");
    for (const type of able) {
      const source = totalOf(type)?.source ?? "";
      const document = addWidget(emptyPageDocument("Página"), type, {
        ...choose(type, dataset),
        fields: {
          [source]: [
            { column: "col_text", agg: null },
            { column: "col_integer", agg: "sum" },
          ],
        },
      });
      const [widget] = document.widgets as { data: { extra?: Record<string, unknown> } }[];
      expect(Object.keys(widget?.data.extra ?? {}), type.type).toEqual([totalOf(type)?.extra]);
      const check = await validate(document);
      expect(check.problems, type.type).toEqual([]);
      expect(check.publishable, type.type).toBe(true);
    }
  });

  it("asks for the average of each row and column of a map, and it can be published", async () => {
    const { types, dataset } = await editorContext();
    const type = types.find((one) => one.type === "heatmap");
    if (type === undefined) throw new Error("no heatmap");
    const asks = registry.require("heatmap").versions[type.version]?.panel?.asks ?? {};
    expect(type.panel?.asks?.map(({ extra }) => extra).sort()).toEqual(Object.keys(asks).sort());
    const added = (agg: "avg" | "sum" | "count_distinct") =>
      addWidget(emptyPageDocument("Página"), type, {
        ...choose(type, dataset),
        fields: {
          x: [{ column: "col_date", agg: null }],
          y: [{ column: "col_text", agg: null }],
          value: [{ column: "col_integer", agg }],
        },
      });
    const asked = (document: DocumentObject) => {
      const [widget] = document.widgets as { data: { extra?: Record<string, unknown> } }[];
      return Object.keys(widget?.data.extra ?? {}).sort();
    };
    // What the widget can add up is not asked for again.
    expect(asked(added("sum"))).toEqual([]);
    for (const agg of ["avg", "count_distinct"] as const) {
      const document = added(agg);
      expect(asked(document), agg).toEqual(Object.keys(asks).sort());
      const check = await validate(document);
      expect(check.problems, agg).toEqual([]);
      expect(check.publishable, agg).toBe(true);
    }
    // What is said above is a list: taking the average away stops asking for it.
    const facts = type.panel?.sections
      .flatMap(({ options }) => options)
      .find(({ option }) => option === "facts");
    if (facts?.control.kind !== "items") throw new Error("no facts");
    expect(facts.ordered).toBe(true);
    const before = added("avg");
    const [map] = before.widgets as { id: string }[];
    const without = (...options: [string, unknown][]) =>
      asked(
        withAsked(
          before,
          options.reduce((one, [key, to]) => setOption(one, map?.id ?? "", key, to, null), before),
          types,
        ),
      );
    const left = facts.control.fallback.filter(({ says }) => says !== "whole");
    expect(without(["sums", "none"])).toEqual(["whole"]);
    expect(without(["sums", "none"], ["facts", left])).toEqual([]);
  });

  it("moving one of an earlier version changes its place and nothing else", async () => {
    const { types, dataset } = await editorContext();
    const asking = types.filter((type) => type.panel?.asks?.length);
    expect(asking).not.toEqual([]);
    for (const type of asking) {
      // Each place with a name, a figure or both, whatever it takes; averages are never added up.
      const names = [{ column: "col_date" }, { column: "col_text" }].map((one) => ({
        ...one,
        agg: null,
      }));
      const fields = Object.fromEntries(
        (type.data?.slots ?? [])
          .filter(({ min }) => min > 0)
          .map(({ name, roles }) => [
            name,
            [
              ...(roles.includes("dimension") ? names.splice(0, 1) : []),
              ...(roles.includes("measure")
                ? [{ column: "col_integer", agg: "avg" as const }]
                : []),
            ],
          ]),
      );
      const added = addWidget(emptyPageDocument("Página"), type, {
        ...choose(type, dataset),
        fields,
      });
      const [widget] = added.widgets as { data: Record<string, unknown> }[];
      const { extra, ...data } = widget?.data ?? {};
      expect(extra, type.type).toBeDefined();
      for (let typeVersion = 1; typeVersion < type.version; typeVersion += 1) {
        const wide = (w: number): DocumentObject => {
          const box = { x: 0, y: 0, w, h: 4 };
          const layout = { phone: { ...box, w: 12 }, tablet: box, desktop: box };
          return { ...added, widgets: [{ ...widget, typeVersion, options: {}, layout, data }] };
        };
        const moved = withAsked(wide(12), wide(6), types);
        const what = `${type.type} ${typeVersion}`;
        expect((await validate(moved)).problems, what).toEqual([]);
        expect(moved, what).toEqual(wide(6));
      }
    }
  });

  // It adds every widget type twice: its own deadline, for a loaded runner (ADR 0042, point 2).
  it("todos juntos en una página no se pisan ni repiten nombres", { timeout: 30_000 }, async () => {
    const { types, dataset } = await editorContext();
    let document = emptyPageDocument("Página");
    // Two turns: names and places repeat.
    for (const type of [...types, ...types]) {
      document = addWidget(document, type, choose(type, dataset));
    }
    const check = await validate(document);
    expect(check.problems).toEqual([]);
    expect(Object.keys(document.datasets as object)).toHaveLength(1);
    expect(parseDocument(writeDocument(document))).toEqual(document);
  });
});

/** A published model over the dataset: two metrics, the common date and two cuts. */
async function publishedModel(datasetId: string): Promise<string> {
  const deps = { db, dialectOf: () => createMemorySqlConnector([]).manifest.dialect };
  const created = await createDataModel(deps, owner, { workspaceId, name: "Modelo de prueba" });
  const target = { workspaceId, modelId: created.id };
  const draft = await openDataModelDraft(deps, owner, target);
  const document = {
    schemaVersion: dataModelDocument.currentVersion,
    tables: {
      movimientos: {
        datasetId,
        kind: "rows",
        params: { periodo: ["2026-01-01", "2026-01-31"] },
        date: { column: "col_date", grain: "day", kind: "local" },
      },
    },
    relations: {},
    dimensions: {
      texto: { table: "movimientos", column: "col_text", label: "Texto inventado" },
      dia: { table: "movimientos", column: "col_date", date: "local" },
    },
    hierarchies: {},
    measures: {
      monto: {
        table: "movimientos",
        value: { kind: "aggregate", agg: "sum", column: "col_decimal" },
        format: {
          kind: "currency",
          currency: { kind: "column", columns: [{ table: "movimientos", column: "col_text" }] },
        },
      },
      filas: { table: "movimientos", value: { kind: "aggregate", agg: "count_rows" } },
    },
    openTables: [],
    time: { dimension: "fecha", zone: "UTC", weekStart: 1, yearStartMonth: 1 },
  };
  await saveDataModelDraft(deps, owner, { ...target, document, expectedRevision: draft.revision });
  await saveDataModelVersion(deps, owner, { ...target, publish: true });
  return created.id;
}

describe("la galería con un modelo de datos", () => {
  async function modelContext() {
    const { types, dataset } = await editorContext();
    await publishedModel(dataset.id);
    const [model] = await editorModels(datasetDeps(), owner, workspaceId);
    if (!model) throw new Error("no model");
    return { types, model };
  }

  const addAsked = (document: DocumentObject, type: EditorWidgetType, asked: ModelChoice) =>
    addWidget(document, type, {
      title: "",
      typeName: type.name.es,
      dataset: null,
      fields: {},
      model: asked,
    });

  it("trae las métricas y los cortes, y solo a quien puede leer sus datos", async () => {
    const { model } = await modelContext();
    expect(model.fields.map((f) => [f.name, f.role, f.type])).toEqual([
      ["filas", "measure", "decimal"],
      ["monto", "measure", "decimal"],
      ["fecha", "dimension", "date"],
      ["dia", "dimension", "date"],
      ["texto", "dimension", "text"],
    ]);
    expect(model.fields.find((f) => f.name === "texto")?.label).toBe("Texto inventado");
    expect(model.fields.find((f) => f.name === "monto")?.money).toBe(true);
    expect(model.currencies).toEqual([]);
    expect(await editorModels(datasetDeps(), viewer, workspaceId)).toEqual([]);
  });

  it("says of each field which column, formula and source it comes from", async () => {
    const { model } = await modelContext();
    const [dataset] = await editorDatasets(datasetDeps(), owner, workspaceId);
    const from = (name: string) => {
      const field = model.fields.find((one) => one.name === name);
      return { calculation: field?.calculation, columns: field?.columns };
    };
    const at = (column: string) => ({ table: "movimientos", column });
    expect(from("monto")).toEqual({
      calculation: { kind: "aggregate", agg: "sum", ...at("col_decimal") },
      columns: [at("col_decimal")],
    });
    expect(from("filas")).toEqual({
      calculation: { kind: "aggregate", agg: "count_rows", table: "movimientos", column: null },
      columns: [],
    });
    expect(from("texto")).toEqual({ calculation: undefined, columns: [at("col_text")] });
    // The common date is, in each table, the column that table says is its date.
    expect(from("fecha").columns).toEqual([at("col_date")]);
    expect(model.tables).toEqual([
      {
        name: "movimientos",
        label: null,
        description: null,
        datasetId: dataset?.id,
        reaches: [],
        date: "col_date",
      },
    ]);
    expect(dataset?.source?.name).toMatch(/^Fuente /);
    // What comes from a column kept from everyone is still named, and fits in no place.
    await db.insert(datasetColumnClass).values({
      workspaceId,
      datasetId: dataset?.id ?? "",
      columnName: "col_text",
      class: "hidden",
    });
    const [now] = await editorModels(datasetDeps(), owner, workspaceId);
    expect(now?.fields.filter((one) => one.hidden).map((one) => one.name)).toEqual(["texto"]);
  });

  it("cada tipo que acepta un modelo se agrega y queda listo para publicar", async () => {
    const { types, model } = await modelContext();
    const capable = types.filter((type) => type.data?.model);
    expect(capable.length).toBeGreaterThan(5);
    let all = emptyPageDocument("Página");
    for (const type of capable) {
      const asked = initialModelChoice(type, model);
      expect(missingModelSlots(type, asked), type.type).toEqual([]);
      expect(hasMeasure(asked), type.type).toBe(true);
      const check = await validate(addAsked(emptyPageDocument("Página"), type, asked));
      expect(check.problems, type.type).toEqual([]);
      expect(check.publishable, type.type).toBe(true);
      all = addAsked(all, type, asked);
    }
    const check = await validate(all);
    expect(check.problems).toEqual([]);
    expect(Object.keys(all.models as object)).toHaveLength(1);
    expect(parseDocument(writeDocument(all))).toEqual(all);
  });
});

describe("un filtro sobre una pieza de un modelo", () => {
  it("filtra la dimensión que es la columna elegida, y la fecha común", async () => {
    const { types, dataset } = await editorContext();
    await publishedModel(dataset.id);
    const models = await editorModels(datasetDeps(), owner, workspaceId);
    const [model] = models;
    if (!model) throw new Error("no model");
    const source = { datasetId: dataset.id, column: "col_text" };
    expect(model.fields.find((f) => f.name === "monto")?.cuts).toMatchObject({
      texto: [source],
      fecha: [{ datasetId: dataset.id, column: "col_date" }],
    });
    const of = (name: string) => {
      const found = types.find((type) => type.type === name);
      if (!found) throw new Error(name);
      return found;
    };
    const catalog = { datasets: [dataset], models };
    const add = (document: DocumentObject, name: string, choice: Partial<WidgetChoice>) =>
      addWidget(
        document,
        of(name),
        { title: "", typeName: name, dataset: null, fields: {}, ...choice },
        types,
        catalog,
      );
    const asked = initialModelChoice(of("kpi-card"), model);
    let document = add(emptyPageDocument("Página"), "kpi-card", { model: asked });
    document = add(document, "control-select", {
      dataset,
      fields: { value: [{ column: "col_text", agg: null }] },
    });
    document = add(document, "control-date-range", {
      filters: { dataset, column: "col_date" },
    });
    document = add(document, "kpi-card", { model: asked });
    const [first, , , later] = document.widgets as { modelData?: { filters?: unknown } }[];
    const rules = [
      { field: "texto", op: "eq", value: { kind: "variable", name: "control_select" } },
      // The page already has its period (the parameter of the dataset): the control writes that one.
      { field: "fecha", op: "between", value: { kind: "variable", name: "periodo" } },
    ];
    expect(first?.modelData?.filters).toEqual(rules);
    expect(later?.modelData?.filters).toEqual(rules);
    const check = await validate(document);
    expect(check.problems).toEqual([]);
    expect(check.publishable).toBe(true);
  });
});

describe("what a metric is made of", () => {
  it("a formula comes as it is kept, with every column behind it, once", () => {
    const table = (label?: string) => ({
      datasetId: uuidv7(),
      kind: "rows" as const,
      ...(label === undefined ? {} : { label }),
    });
    const column = (name: string) => ({ kind: "column" as const, table: "loans", name });
    const sum = (name: string) => ({ kind: "call" as const, fn: "sum", args: [column(name)] });
    const late = {
      kind: "formula" as const,
      formula: {
        kind: "call" as const,
        fn: "divide",
        args: [sum("late_days"), { kind: "measure" as const, name: "days" }],
      },
    };
    const model: DataModel = {
      ...emptyDataModel(),
      tables: { loans: table("Loans of the month"), readers: table() },
      relations: {
        reader: {
          from: "loans",
          to: "readers",
          on: [{ from: "reader_id", to: "id" }],
          cardinality: "many_to_one",
          default: true,
        },
      },
      measures: {
        days: { table: "loans", value: { kind: "aggregate", agg: "sum", column: "days" } },
        readers: {
          table: "loans",
          value: {
            kind: "aggregate",
            agg: "count_distinct",
            column: "id",
            columnTable: "readers",
          },
        },
        late: { value: late },
      },
    };
    const fields = modelFields(model, new Map(), new Intl.Collator("en"));
    const of = (name: string) => fields.find((one) => one.name === name);
    // Whoever shows it writes it with the names people read.
    expect(of("late")?.calculation).toEqual(late);
    expect(of("late")?.columns).toEqual([
      { table: "loans", column: "late_days" },
      { table: "loans", column: "days" },
    ]);
    expect(of("readers")?.columns).toEqual([{ table: "readers", column: "id" }]);
    expect(modelTables(model).map(({ name, label }) => [name, label])).toEqual([
      ["loans", "Loans of the month"],
      ["readers", null],
    ]);
    expect(modelJoins(model)).toEqual([
      { table: "loans", column: "reader_id" },
      { table: "readers", column: "id" },
    ]);
  });
});

describe("qué métricas ofrecen elegir moneda", () => {
  const formula = (currency?: "row") => ({
    value: {
      kind: "formula" as const,
      formula: { kind: "measure" as const, name: "base" },
      ...(currency === undefined
        ? {}
        : {
            currency: {
              kind: "column" as const,
              columns: [{ table: "ventas", column: "moneda" }],
            },
          }),
    },
  });

  it("una fórmula con la moneda por fila, también sin formato propio", () => {
    const fields = modelFields(
      { ...emptyDataModel(), measures: { por_fila: formula("row"), sin_monto: formula() } },
      new Map(),
      new Intl.Collator("es"),
    );
    expect(fields.map((f) => [f.name, f.money])).toEqual([
      ["por_fila", true],
      ["sin_monto", false],
    ]);
  });

  it("offers the common date only if some table says which one is its date", () => {
    const names = (table: Record<string, unknown>) =>
      modelFields(
        {
          ...emptyDataModel(),
          // The calendar stays when the date is removed from the only table that had one.
          time: { dimension: "when", zone: "Etc/UTC", weekStart: 1, yearStartMonth: 1 },
          tables: { readings: { datasetId: uuidv7(), kind: "rows", ...table } },
        },
        new Map(),
        new Intl.Collator("es"),
      ).map((f) => f.name);
    expect(names({})).toEqual([]);
    expect(names({ date: { column: "day", kind: "local", grain: "day" } })).toEqual(["when"]);
  });

  it("says which metric only has a figure in a chart that compares (ADR 0431)", () => {
    const change = {
      value: {
        kind: "formula" as const,
        formula: {
          kind: "call" as const,
          fn: "change",
          args: [{ kind: "measure" as const, name: "base" }],
        },
      },
    };
    const fields = modelFields(
      { ...emptyDataModel(), measures: { sin_monto: formula(), variacion: change } },
      new Map(),
      new Intl.Collator("es"),
    );
    expect(fields.map((f) => [f.name, f.compares])).toEqual([
      ["sin_monto", undefined],
      ["variacion", true],
    ]);
  });
});

describe("la vista previa de un borrador", () => {
  async function draft() {
    const { types, dataset } = await editorContext();
    const table = types.find((type) => type.category === "tables");
    if (!table) throw new Error("no table widget");
    const document = addWidget(emptyPageDocument("Borrador"), table, choose(table, dataset));
    const created = await createPage(pageDeps(), owner, {
      workspaceId,
      name: "Borrador",
      slug: "borrador",
      document,
    });
    return {
      target: { workspaceId, pageId: created.page.id, versionId: created.version.id },
      widgets: (document.widgets as { id: string }[]).map((w) => w.id),
    };
  }

  it("la abre quien edita, sin publicar nada", async () => {
    const { target, widgets } = await draft();
    const loaded = await loadDraftPage(pageDeps(), owner, target);
    expect(loaded.kind).toBe("published");
    const open = await openDraftData(pageDeps(), owner, target, {
      versionId: target.versionId,
      widgets,
      variables: {},
      strict: true,
    });
    expect(open.widgets.map((w) => w.id)).toEqual(widgets);
  });

  it("no la abre quien solo ve páginas, ni con otra versión en el cuerpo", async () => {
    const { target, widgets } = await draft();
    const ask = { versionId: target.versionId, widgets, variables: {}, strict: true };
    await expect(openDraftData(pageDeps(), viewer, target, ask)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      openDraftData(pageDeps(), owner, target, { ...ask, versionId: uuidv7() }),
    ).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("what is written and not saved (ADR 0329)", () => {
  type Widget = Record<string, unknown> & { id: string; layout: unknown };

  async function written() {
    const { types, dataset } = await editorContext();
    const line = types.find((type) => type.type === "line-chart");
    if (!line) throw new Error("no line chart");
    const document = addWidget(emptyPageDocument("Written"), line, choose(line, dataset));
    const [widget] = document.widgets as Widget[];
    if (!widget) throw new Error("no widget");
    const { page } = await createPage(pageDeps(), owner, {
      workspaceId,
      name: "Saved",
      slug: "saved",
      document: emptyPageDocument("Saved"),
    });
    const target = { workspaceId, pageId: page.id };
    const change = (patch: Record<string, unknown>) => ({
      ...document,
      widgets: [{ ...widget, ...patch }],
    });
    const draw = async (one: unknown) => {
      const drawn = await loadWrittenPage(pageDeps(), owner, { ...target, document: one });
      if (drawn.kind !== "published") throw new Error(drawn.kind);
      return drawn.view;
    };
    return { target, document, widget, change, draw };
  }

  it("is drawn and gives its data without saving anything", async () => {
    const { target, document, widget, draw } = await written();
    const view = await draw(document);
    expect(view.title).toBe("Written");
    expect(view.widgets).toMatchObject([{ id: widget.id, status: "ready", hasData: true }]);
    const open = await openWrittenData(
      pageDeps(),
      owner,
      { ...target, document },
      { widgets: [widget.id], variables: {}, strict: true },
    );
    expect(open.widgets.map((w) => w.id)).toEqual([widget.id]);
    const versions = await listPageVersions(pageDeps(), owner, target);
    expect(versions.map((v) => v.number)).toEqual([1]);
  });

  it("asks for its data again only when what it asks for changes", async () => {
    const { widget, document, change, draw } = await written();
    const asks = async (one: unknown) => (await draw(one)).widgets[0]?.asks;
    const before = await asks(document);
    expect(before).toEqual(expect.any(String));
    expect(await asks(change({ title: "Another", options: { axisStart: "zero" } }))).toBe(before);
    const data = widget.data as Record<string, unknown>;
    // Another calculation is another question to the source.
    const shape = data.shape as { measures: { name: string }[] };
    const measures = shape.measures.map((m) => ({ ...m, agg: "count" }));
    expect(await asks(change({ data: { ...data, shape: { ...shape, measures } } }))).not.toBe(
      before,
    );
  });

  it("brings today's parts of a widget written with an earlier version of its type", async () => {
    const { widget, document, change, draw } = await written();
    expect((await draw(document)).widgets[0]).not.toHaveProperty("converted");
    // Version 3 of the line chart filled under its lines: it keeps doing so on being converted.
    const old = (await draw(change({ typeVersion: 3, options: {} }))).widgets[0];
    expect(old?.converted).toMatchObject({
      typeVersion: widget.typeVersion,
      options: { area: "filled" },
      data: widget.data,
    });
  });

  it("asks for the same as saving it", async () => {
    const { target, document, change } = await written();
    const draw = (actor: Actor, one: unknown) =>
      loadWrittenPage(pageDeps(), actor, { ...target, document: one });
    await expect(draw(viewer, document)).rejects.toMatchObject({ code: "forbidden" });
    await expect(draw(owner, change({ id: "Not a name" }))).rejects.toMatchObject({
      code: "validation_failed",
      details: { reason: "invalid_page" },
    });
    await expect(
      loadWrittenPage(pageDeps(), owner, { ...target, pageId: uuidv7(), document }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
