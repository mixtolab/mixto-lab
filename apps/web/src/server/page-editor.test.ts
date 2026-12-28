/**
 * El editor de páginas (tarea 21 de F2, ADR 0236): cada widget instalado que la galería agrega
 * queda listo para publicar, y la vista previa de un borrador respeta los permisos.
 */

import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import { type Actor, DATASET_COLUMN_TYPES, OWNER_ROLE, plainColumn, uuidv7 } from "@mixto/core";
import { dataModelDocument, emptyDataModel } from "@mixto/core/data-model";
import { connection, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { emptyPageDocument, parseDocument, writeDocument } from "@/lib/page-editor/document";
import {
  addWidget,
  aggregationsFor,
  columnsFor,
  type FieldPick,
  missingSlots,
  type WidgetChoice,
} from "@/lib/page-editor/insert-widget";
import type { DocumentObject, EditorDataset, EditorWidgetType } from "@/lib/page-editor/model";
import {
  hasMeasure,
  initialModelChoice,
  type ModelChoice,
  missingModelSlots,
} from "@/lib/page-editor/model-widget";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import {
  createDataModel,
  openDataModelDraft,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { createDataset, type DatasetDeps, saveVersion } from "./datasets";
import {
  editorDatasets,
  editorModels,
  editorWidgetTypes,
  modelFields,
  pageJsonSchema,
} from "./page-editor";
import { loadDraftPage, openDraftData } from "./page-viewer";
import { createPage, type PageDeps, pageDatasetUsages, validatePageDraft } from "./pages";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { buildWidgetRegistry } from "./widgets";

// Las formas corren en un hilo: aquí arranca ya compilado (ADR 0263).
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

/** Un dataset publicado con una columna de cada tipo y un parámetro obligatorio de rango. */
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

/** Lo que una persona elegiría en la galería: lo mínimo que cada ranura obligatoria pide. */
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
        type: "date_range",
        itemType: null,
        needsValue: true,
        hasDefault: false,
        label: null,
        choices: [],
      },
    ]);
    // Quien no edita consultas no ve ningún dataset.
    expect(await editorDatasets(datasetDeps(), viewer, workspaceId)).toEqual([]);
    expect(pageJsonSchema()).toMatchObject({ properties: { widgets: {} } });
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
    // Las dos capacidades las declara algún tipo instalado: si no, esta prueba no miraría nada.
    expect(able.some((type) => type.data?.compare === true)).toBe(true);
    expect(able.some((type) => type.data?.trend != null)).toBe(true);
    for (const type of able) {
      const document = addWidget(emptyPageDocument("Página"), type, {
        ...choose(type, dataset),
        compare: { against: "previous_year", rangeParam: "periodo" },
        trend: "col_date",
      });
      const [widget] = document.widgets as { data: { compare?: unknown; extra?: unknown } }[];
      // Solo con alguna medida hay qué comparar: la tabla de `choose` muestra filas tal cual.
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
      // Cada una con un valor distinto del inicial: así se escribe de verdad.
      const other = (o: (typeof all)[number]) =>
        o.kind === "boolean" ? !o.fallback : (o.values.find((v) => v !== o.fallback) ?? o.fallback);
      const main = type.data?.slots[0]?.name ?? "";
      const given = Object.fromEntries(all.map((o) => [o.path, other(o)]));
      const usual = choose(type, dataset);
      // Las de una lista van en un campo de la primera ranura, que ha de ser una medida.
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
    // Algún tipo instalado pregunta algo: si no, esta prueba no miraría nada.
    expect(asking).toBeGreaterThan(0);
  });

  it("con grupos y medidas, lo que admite total lo trae y queda listo para publicar", async () => {
    const { types, dataset } = await editorContext();
    const able = types.filter((type) => type.data?.totals != null);
    expect(able.length).toBeGreaterThan(0);
    for (const type of able) {
      const source = type.data?.totals?.source ?? "";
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
      expect(Object.keys(widget?.data.extra ?? {}), type.type).toEqual([type.data?.totals?.extra]);
      const check = await validate(document);
      expect(check.problems, type.type).toEqual([]);
      expect(check.publishable, type.type).toBe(true);
    }
  });

  it("todos juntos en una página no se pisan ni repiten nombres", async () => {
    const { types, dataset } = await editorContext();
    let document = emptyPageDocument("Página");
    // Dos vueltas: los nombres y los lugares se repiten.
    for (const type of [...types, ...types]) {
      document = addWidget(document, type, choose(type, dataset));
    }
    const check = await validate(document);
    expect(check.problems).toEqual([]);
    expect(Object.keys(document.datasets as object)).toHaveLength(1);
    expect(parseDocument(writeDocument(document))).toEqual(document);
  });
});

/** Un modelo publicado sobre el dataset: dos métricas, la fecha común y dos cortes. */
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

  it("no ofrece una métrica que pide comparar, que un widget todavía no hace", () => {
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
    expect(fields.map((f) => f.name)).toEqual(["sin_monto"]);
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
