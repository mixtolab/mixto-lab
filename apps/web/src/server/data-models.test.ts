/**
 * Saved data models (task 3 of F5a, ADR 0239): draft, versions that do not change, publishing and
 * going back, verified marks that fall by themselves, and who can do what.
 *
 * The real routes are called, with a test database. The session, the configuration, the database
 * and the connectors are replaced. The data is from a made-up hardware store.
 */

import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnectorRegistry } from "@mixto/connectors";
import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import {
  type Actor,
  type AppConfig,
  type DatasetDefinition,
  loadConfig,
  OWNER_ROLE,
  plainColumn,
  uuidv7,
} from "@mixto/core";
import { parseFormula, printFormula } from "@mixto/core/formula";
import {
  auditLog,
  connection,
  type Database,
  dataModel,
  dataModelDraft,
  dataModelVerification,
  dataModelVersion,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { dataModelDatasetUsages } from "./data-models";
import {
  createDataset,
  type DatasetDeps,
  deleteDataset,
  openDraft,
  saveDraft,
  saveVersion,
} from "./datasets";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

const connector = createMemorySqlConnector([createSampleSource()]);
const registry = createConnectorRegistry();
registry.register(connector);

const state = vi.hoisted(
  (): { userId: string | null; db: Database | null; config: AppConfig | null } => ({
    userId: null,
    db: null,
    config: null,
  }),
);

vi.mock("@/server/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/config")>()),
  getConfig: () => {
    if (!state.config) throw new Error("La configuración de la prueba todavía no está");
    return state.config;
  },
  servedOverHttps: () => false,
}));
vi.mock("@/server/db", () => ({
  getDb: () => {
    if (!state.db) throw new Error("La base de la prueba todavía no está");
    return state.db;
  },
}));
vi.mock("@/server/connectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/connectors")>()),
  getConnectorRegistry: () => registry,
}));
vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  getSession: async () =>
    state.userId === null
      ? null
      : {
          user: { id: state.userId, email: "", name: "", locale: null, image: null },
          session: { id: uuidv7(), expiresAt: new Date(8.64e15) },
        },
}));

const modelsRoute = await import("@/app/api/w/[slug]/models/route");
const modelRoute = await import("@/app/api/w/[slug]/models/[modelId]/route");
const draftRoute = await import("@/app/api/w/[slug]/models/[modelId]/draft/route");
const versionsRoute = await import("@/app/api/w/[slug]/models/[modelId]/versions/route");
const versionRoute = await import("@/app/api/w/[slug]/models/[modelId]/versions/[versionId]/route");
const publishRoute = await import(
  "@/app/api/w/[slug]/models/[modelId]/versions/[versionId]/publish/route"
);
const restoreRoute = await import(
  "@/app/api/w/[slug]/models/[modelId]/versions/[versionId]/restore/route"
);
const measuresRoute = await import("@/app/api/w/[slug]/models/[modelId]/measures/route");
const historyRoute = await import(
  "@/app/api/w/[slug]/models/[modelId]/measures/[measure]/history/route"
);
const verificationRoute = await import(
  "@/app/api/w/[slug]/models/[modelId]/measures/[measure]/verification/route"
);

let t: TestDatabase;
let db: Database;
let slug: string;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let salesId: string;
let storesId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  state.db = db;
  state.config = loadConfig({
    DATABASE_URL: t.url,
    APP_URL: "http://mixto.test",
    AUTH_SECRET: randomBytes(32).toString("base64url"),
    TICK_SECRET: randomBytes(32).toString("base64url"),
    MASTER_KEY: `prueba-${uuidv7().slice(-8)}:${randomBytes(32).toString("base64")}`,
    FILES_DIR: join(tmpdir(), "mixto-modelos-sin-archivos"),
    LOG_LEVEL: "error",
  });
});
afterAll(async () => {
  state.db = null;
  await t?.drop();
});

const datasetDeps = (): DatasetDeps => ({ db, registry, usageProviders: [dataModelDatasetUsages] });

async function person(space: string, role: string): Promise<Actor> {
  const user = await insertUser(db, `${role}-${uuidv7()}@ejemplo.test`, role);
  return addMember(db, space, user.id, role);
}

async function newConnection(): Promise<string> {
  const [c] = await db
    .insert(connection)
    .values({
      workspaceId,
      name: `Fuente ${uuidv7()}`,
      connectorId: connector.manifest.id,
      settingsVersion: 1,
      config: {},
    })
    .returning();
  if (!c) throw new Error("no connection");
  return c.id;
}

async function publishedDataset(
  columns: DatasetDefinition["columns"],
  query = "select 1",
  connectionId?: string,
): Promise<string> {
  const created = await createDataset(datasetDeps(), owner, {
    workspaceId,
    connectionId: connectionId ?? (await newConnection()),
    name: `Datos ${uuidv7().slice(-8)}`,
    query,
    definition: { parameters: [], columns, references: [], summaryOf: null },
  });
  await saveVersion(datasetDeps(), owner, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

async function republish(datasetId: string, query: string): Promise<void> {
  const target = { workspaceId, datasetId };
  const draft = await openDraft({ db }, owner, target);
  await saveDraft({ db }, owner, {
    ...target,
    query,
    definition: draft.definition,
    expectedRevision: draft.revision,
  });
  await saveVersion(datasetDeps(), owner, { ...target, publish: true });
}

const salesColumns = () => [
  plainColumn("dia", "date"),
  plainColumn("tienda", "text"),
  plainColumn("venta", "decimal"),
  plainColumn("unidades", "integer"),
];
const storeColumns = () => [plainColumn("tienda", "text"), plainColumn("zona", "text")];

beforeEach(async () => {
  slug = `ws-${uuidv7().slice(-10)}`;
  workspaceId = await insertWorkspace(db, slug, "XTS");
  owner = await person(workspaceId, OWNER_ROLE);
  editor = await person(workspaceId, "editor");
  viewer = await person(workspaceId, "viewer");
  salesId = await publishedDataset(salesColumns());
  storesId = await publishedDataset(storeColumns());
});

type Handler = (
  request: Request,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

async function call(
  actor: Actor,
  handler: unknown,
  method: string,
  params: Record<string, string> = {},
  body?: unknown,
) {
  state.userId = actor.userId;
  const request = new Request("http://mixto.test/api", {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
  const response = await (handler as Handler)(request, {
    params: Promise.resolve({ slug, ...params }),
  });
  const text = await response.text();
  return { status: response.status, json: text === "" ? null : JSON.parse(text) };
}

const amount = (column: string, description?: string) => ({
  table: "ventas",
  ...(description === undefined ? {} : { description }),
  value: { kind: "aggregate", agg: "sum", column },
});

function model(
  changes: { measures?: Record<string, unknown>; openTables?: unknown[] } = {},
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    tables: {
      ventas: {
        datasetId: salesId,
        kind: "rows",
        date: { column: "dia", kind: "local", grain: "day" },
      },
      tiendas: { datasetId: storesId, kind: "rows", key: ["tienda"] },
    },
    relations: {
      de_tienda: {
        from: "ventas",
        to: "tiendas",
        on: [{ from: "tienda", to: "tienda" }],
        cardinality: "many_to_one",
        default: true,
      },
    },
    dimensions: { zona: { table: "tiendas", column: "zona" } },
    hierarchies: {},
    measures: changes.measures ?? { venta: amount("venta", "Lo vendido") },
    openTables: changes.openTables ?? [],
  };
}

const formula = (text: string, description?: string) => {
  const parsed = parseFormula(text, { kind: "model" });
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return {
    ...(description === undefined ? {} : { description }),
    value: { kind: "formula", formula: parsed.formula },
  };
};
/** The usual model in version 2, with more measures. */
const withFormulas = (more: Record<string, unknown>) => ({
  ...model({ measures: { venta: amount("venta", "Lo vendido"), ...more } }),
  schemaVersion: 2,
});

async function newModel(actor: Actor = editor, name = "Comercial"): Promise<string> {
  const created = await call(actor, modelsRoute.POST, "POST", {}, { name });
  expect(created.status).toBe(201);
  return created.json.id;
}

/** Saves the document to the person's draft and returns its response. */
async function writeDraft(actor: Actor, modelId: string, document: unknown) {
  const open = await call(actor, draftRoute.GET, "GET", { modelId });
  expect(open.status).toBe(200);
  return call(
    actor,
    draftRoute.PUT,
    "PUT",
    { modelId },
    {
      document,
      expectedRevision: open.json.revision,
    },
  );
}

/** Saves the document and publishes it. Returns the version id. */
async function publish(actor: Actor, modelId: string, document: unknown): Promise<string> {
  const saved = await writeDraft(actor, modelId, document);
  expect(saved.json).not.toHaveProperty("error");
  const result = await call(actor, versionsRoute.POST, "POST", { modelId }, { publish: true });
  expect(result.status).toBeLessThan(300);
  expect(result.json.published).toBe(true);
  return result.json.version.id;
}

const measures = async (modelId: string) =>
  (await call(editor, measuresRoute.GET, "GET", { modelId })).json as {
    versionId: string | null;
    measures: {
      name: string;
      datasetVersions: Record<string, string | null>;
      workspaceSettings: { timezone: string; weekStart: number; currency?: string };
      verification: { status: string; versionNumber: number } | null;
    }[];
  };

const statusOf = async (modelId: string, name: string) =>
  (await measures(modelId)).measures.find((one) => one.name === name)?.verification?.status ?? null;

/** What the screen showed of the measure: the versions of its datasets and the settings. */
const seenOf = async (modelId: string, measure: string) => {
  const found = (await measures(modelId)).measures.find((one) => one.name === measure);
  return {
    datasetVersions: found?.datasetVersions ?? {},
    workspaceSettings: found?.workspaceSettings ?? { timezone: "Etc/UTC", weekStart: 1 },
  };
};

const verify = async (actor: Actor, modelId: string, measure: string, versionId: string) => {
  const seen = await seenOf(modelId, measure);
  return call(actor, verificationRoute.PUT, "PUT", { modelId, measure }, { versionId, ...seen });
};

/** Changes something in the workspace settings. */
async function configure(changes: Partial<typeof workspace.$inferInsert>): Promise<void> {
  await db.update(workspace).set(changes).where(eq(workspace.id, workspaceId));
}

const actionsOf = async (modelId: string) =>
  (
    await db
      .select({ action: auditLog.action, after: auditLog.after })
      .from(auditLog)
      .where(eq(auditLog.entityId, modelId))
      .orderBy(asc(auditLog.at), asc(auditLog.id))
  ).map((row) => row);

describe("guardar y publicar un modelo", () => {
  it("no entra al borrador un dataset que no es de este espacio", async () => {
    const modelId = await newModel();
    const document = model();
    (document.tables as Record<string, { datasetId: string }>).tiendas = {
      ...(document.tables as Record<string, { datasetId: string }>).tiendas,
      datasetId: uuidv7(),
    };
    const refused = await writeDraft(editor, modelId, document);
    expect(refused.status).toBe(400);
    expect(refused.json.error.details.problems).toEqual([
      expect.objectContaining({ reason: "unknown_dataset" }),
    ]);
  });

  it("crea, guarda el borrador, publica y deja la auditoría", async () => {
    const modelId = await newModel();
    const empty = await call(editor, draftRoute.GET, "GET", { modelId });
    expect(empty.json).toMatchObject({ baseVersionId: null, dirty: true, revision: 1 });
    expect(empty.json.document.measures).toEqual({});

    const versionId = await publish(editor, modelId, model());
    const found = await call(editor, modelRoute.GET, "GET", { modelId });
    expect(found.json.published).toMatchObject({ versionId, number: 1 });
    const detail = await call(editor, versionRoute.GET, "GET", { modelId, versionId });
    expect(detail.json.document).toMatchObject({
      measures: { venta: amount("venta", "Lo vendido") },
    });
    const after = await call(editor, draftRoute.GET, "GET", { modelId });
    expect(after.json).toMatchObject({ baseVersionId: versionId, dirty: false, problems: [] });
    expect((await actionsOf(modelId)).map((row) => row.action)).toEqual([
      "data_model.created",
      "data_model.version_saved",
      "data_model.published",
    ]);
  });

  it("una versión guardada no cambia ni se borra", async () => {
    const modelId = await newModel();
    const versionId = await publish(editor, modelId, model());
    await expect(
      db.update(dataModelVersion).set({ note: "otra" }).where(eq(dataModelVersion.id, versionId)),
    ).rejects.toThrow();
    await expect(
      db.delete(dataModelVersion).where(eq(dataModelVersion.id, versionId)),
    ).rejects.toThrow();
  });

  it("guardar sin cambios no crea otra versión", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, model());
    const again = await call(editor, versionsRoute.POST, "POST", { modelId }, {});
    expect(again.status).toBe(200);
    expect(again.json.created).toBe(false);
    expect((await call(editor, versionsRoute.GET, "GET", { modelId })).json).toHaveLength(1);
  });

  it("no guarda un borrador mal armado ni encima de otro cambio", async () => {
    const modelId = await newModel();
    const broken = model({
      measures: {
        venta: { table: "no_esta", value: { kind: "aggregate", agg: "sum", column: "venta" } },
      },
    });
    const rejected = await writeDraft(editor, modelId, broken);
    expect(rejected.status).toBe(400);
    expect(rejected.json.error.details.reason).toBe("invalid_model");

    const stale = await call(
      editor,
      draftRoute.PUT,
      "PUT",
      { modelId },
      {
        document: model(),
        expectedRevision: 9,
      },
    );
    expect(stale.status).toBe(409);
  });

  it("una columna que el dataset no entrega se avisa y no deja guardar la versión", async () => {
    const modelId = await newModel();
    const saved = await writeDraft(editor, modelId, model({ measures: { venta: amount("nada") } }));
    expect(saved.status).toBe(200);
    expect(saved.json.problems.map((p: { reason: string }) => p.reason)).toContain(
      "unknown_column",
    );
    const version = await call(editor, versionsRoute.POST, "POST", { modelId }, {});
    expect(version.status).toBe(400);
    expect(version.json.error.details.reason).toBe("invalid_model");
  });

  it("no acepta un dataset que filtra por quien pregunta", async () => {
    salesId = await publishedDataset(salesColumns(), "select {{user.email}} as tienda");
    const modelId = await newModel();
    await writeDraft(editor, modelId, model());
    const version = await call(editor, versionsRoute.POST, "POST", { modelId }, {});
    expect(version.status).toBe(400);
    expect(version.json.error.details).toMatchObject({
      reason: "dataset_uses_person_variables",
      tables: ["ventas"],
    });
  });

  it("dos modelos no comparten nombre y borrar se lleva sus versiones", async () => {
    const modelId = await newModel();
    const twin = await call(editor, modelsRoute.POST, "POST", {}, { name: "comercial" });
    expect(twin.status).toBe(409);
    await publish(editor, modelId, model());
    const renamed = await call(
      editor,
      modelRoute.PATCH,
      "PATCH",
      { modelId },
      { name: "Ventas y tiendas" },
    );
    expect(renamed.json.name).toBe("Ventas y tiendas");
    expect((await call(editor, modelRoute.DELETE, "DELETE", { modelId })).status).toBe(204);
    expect((await actionsOf(modelId)).map((row) => row.action).slice(-2)).toEqual([
      "data_model.updated",
      "data_model.deleted",
    ]);
    expect((await call(editor, modelsRoute.GET, "GET")).json).toEqual([]);
    expect(await db.select().from(dataModelVersion)).not.toContainEqual(
      expect.objectContaining({ modelId }),
    );
  });

  it("un dataset en uso no se borra sin confirmar", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, model());
    await expect(
      deleteDataset(datasetDeps(), owner, { workspaceId, datasetId: salesId }),
    ).rejects.toMatchObject({
      details: {
        reason: "in_use",
        usages: [{ kind: "data_model", id: modelId, name: "Comercial" }],
      },
    });
  });
});

describe("volver a una versión anterior", () => {
  const two = { venta: amount("venta", "Lo vendido"), piezas: amount("unidades") };

  it("publicar una versión más vieja la deja respondiendo y queda anotado", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    await publish(editor, modelId, model({ measures: two }));
    const back = await call(editor, publishRoute.POST, "POST", { modelId, versionId: first });
    expect(back.status).toBe(200);
    expect((await measures(modelId)).measures.map((one) => one.name)).toEqual(["venta"]);
    const last = (await actionsOf(modelId)).at(-1);
    expect(last).toMatchObject({ action: "data_model.published", after: { rollback: true } });
  });

  it("una versión entera no pisa cambios sin guardar si no se fuerza", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    await writeDraft(editor, modelId, model({ measures: two }));
    const refused = await call(
      editor,
      restoreRoute.POST,
      "POST",
      { modelId, versionId: first },
      {},
    );
    expect(refused.status).toBe(409);
    const forced = await call(
      editor,
      restoreRoute.POST,
      "POST",
      { modelId, versionId: first },
      {
        force: true,
      },
    );
    expect(forced.json).toMatchObject({ baseVersionId: first, dirty: false });
  });

  it("tampoco pisa lo escrito en un borrador que no partió de ninguna versión", async () => {
    const modelId = await newModel();
    await writeDraft(owner, modelId, model({ measures: two }));
    const first = await publish(editor, modelId, model());
    const params = { modelId, versionId: first };
    expect((await call(owner, restoreRoute.POST, "POST", params, {})).status).toBe(409);
  });

  it("devuelve una sola medida y deja lo demás del borrador", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    await publish(editor, modelId, model({ measures: { ...two, venta: amount("unidades") } }));
    const restored = await call(
      editor,
      restoreRoute.POST,
      "POST",
      { modelId, versionId: first },
      {
        measure: "venta",
      },
    );
    expect(restored.status).toBe(200);
    expect(restored.json.document.measures).toEqual({
      venta: amount("venta", "Lo vendido"),
      piezas: amount("unidades"),
    });
    const missing = await call(
      editor,
      restoreRoute.POST,
      "POST",
      { modelId, versionId: first },
      {
        measure: "piezas",
      },
    );
    expect(missing.status).toBe(404);
  });

  it("el historial de una medida trae solo las versiones en que cambió", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, model());
    await publish(editor, modelId, model({ measures: two }));
    await publish(editor, modelId, model({ measures: { venta: amount("unidades") } }));
    const history = await call(editor, historyRoute.GET, "GET", { modelId, measure: "venta" });
    expect(history.json.map((one: { number: number }) => one.number)).toEqual([3, 1]);
    const gone = await call(editor, historyRoute.GET, "GET", { modelId, measure: "piezas" });
    expect(
      gone.json.map((one: { number: number; measure: unknown }) => [one.number, one.measure]),
    ).toEqual([
      [3, null],
      [2, amount("unidades")],
    ]);
  });
});

describe("un modelo guardado en la versión 1 del documento", () => {
  /** The rows as the previous app left them: the document, a draft and a mark. */
  async function storedInVersion1() {
    const document = model();
    const [row] = await db
      .insert(dataModel)
      .values({ workspaceId, name: "De antes", createdBy: owner.userId })
      .returning();
    if (!row) throw new Error("no model");
    const [version] = await db
      .insert(dataModelVersion)
      .values({
        workspaceId,
        modelId: row.id,
        number: 1,
        schemaVersion: 1,
        document,
        datasetIds: [salesId, storesId],
        authorId: owner.userId,
      })
      .returning();
    if (!version) throw new Error("no version");
    await db
      .update(dataModel)
      .set({ publishedVersionId: version.id })
      .where(eq(dataModel.id, row.id));
    await db.insert(dataModelDraft).values({
      workspaceId,
      modelId: row.id,
      userId: editor.userId,
      baseVersionId: version.id,
      schemaVersion: 1,
      document,
      revision: 1,
    });
    await db.insert(dataModelVerification).values({
      workspaceId,
      modelId: row.id,
      measure: "venta",
      versionId: version.id,
      ...(await seenOf(row.id, "venta")),
      verifiedBy: owner.userId,
    });
    const { schemaVersion: _, ...content } = document;
    return { modelId: row.id, versionId: version.id, document, content };
  }
  const storedVersions = (modelId: string) =>
    db
      .select()
      .from(dataModelVersion)
      .where(eq(dataModelVersion.modelId, modelId))
      .orderBy(asc(dataModelVersion.number));

  it("se abre igual, sin cambios pendientes, y su marca de verificada sigue", async () => {
    const { modelId, versionId, content } = await storedInVersion1();
    for (const actor of [editor, owner]) {
      // The editor had a draft from before; for the owner one is built.
      const draft = await call(actor, draftRoute.GET, "GET", { modelId });
      expect(draft.json).toMatchObject({ dirty: false, problems: [], baseVersionId: versionId });
      expect(draft.json.document).toEqual(content);
    }
    const version = await call(editor, versionRoute.GET, "GET", { modelId, versionId });
    expect(version.json.document).toEqual(content);
    expect(await statusOf(modelId, "venta")).toBe("verified");
    // Saving without touching anything does not create a version just because the document shape
    // changed.
    const again = await call(editor, versionsRoute.POST, "POST", { modelId }, { publish: true });
    expect(again.json).toMatchObject({ created: false, version: { id: versionId } });
  });

  it("se edita y se publica igual, y lo guardado antes queda como estaba", async () => {
    const { modelId, versionId, document } = await storedInVersion1();
    const changed = model({
      measures: { venta: amount("venta", "Lo vendido"), piezas: amount("unidades") },
    });
    // A screen opened earlier still sends the version 1 document.
    const second = await publish(editor, modelId, changed);
    const [before, after] = await storedVersions(modelId);
    expect(before).toMatchObject({ id: versionId, schemaVersion: 1, document });
    expect(after).toMatchObject({
      id: second,
      schemaVersion: 2,
      document: { ...changed, schemaVersion: 2 },
    });
    expect(await statusOf(modelId, "venta")).toBe("verified");

    const back = await call(editor, publishRoute.POST, "POST", { modelId, versionId });
    expect(back.status).toBe(200);
    expect((await measures(modelId)).measures.map((one) => one.name)).toEqual(["venta"]);
    expect(await statusOf(modelId, "venta")).toBe("verified");
  });

  it("acepta una medida por fórmula sobre las que ya tenía", async () => {
    const { modelId } = await storedInVersion1();
    await publish(editor, modelId, withFormulas({ doble: formula("[venta] * 2") }));
    expect((await measures(modelId)).measures.map((one) => one.name)).toEqual(["doble", "venta"]);
    expect(await statusOf(modelId, "venta")).toBe("verified");
  });
});

describe("medidas por fórmula", () => {
  const ticket = formula("[venta] / [piezas]", "Venta por pieza");
  const parts = { piezas: amount("unidades"), ticket };

  it("se verifica, y la marca cae cuando cambia una medida que usa", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, withFormulas(parts));
    expect(Object.keys((await seenOf(modelId, "ticket")).datasetVersions).sort()).toEqual(
      [salesId, storesId].sort(),
    );
    expect((await verify(owner, modelId, "ticket", first)).status).toBe(204);
    expect(await statusOf(modelId, "ticket")).toBe("verified");

    await publish(editor, modelId, withFormulas({ ...parts, piezas: amount("venta") }));
    expect(await statusOf(modelId, "ticket")).toBe("needs_review");
    const history = await call(editor, historyRoute.GET, "GET", { modelId, measure: "ticket" });
    expect(history.json.map((one: { number: number }) => one.number)).toEqual([2, 1]);

    await call(editor, publishRoute.POST, "POST", { modelId, versionId: first });
    expect(await statusOf(modelId, "ticket")).toBe("verified");
  });

  it("no se devuelve sola si usa una medida que el borrador ya no tiene", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, withFormulas(parts));
    await publish(editor, modelId, model());
    const restore = (measure: string) =>
      call(editor, restoreRoute.POST, "POST", { modelId, versionId: first }, { measure });
    const refused = await restore("ticket");
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.json)).toContain("unknown_name");
    expect((await restore("piezas")).status).toBe(200);
    const restored = await restore("ticket");
    expect(restored.json.document.measures).toMatchObject({ ticket });
  });

  it("un monto que no dice su moneda está en la del espacio", async () => {
    salesId = await publishedDataset([
      ...salesColumns(),
      { ...plainColumn("costo", "decimal"), format: "currency" },
      { ...plainColumn("flete", "decimal"), format: "currency", currency: "XTS" },
      { ...plainColumn("aduana", "decimal"), format: "currency", currency: "XXX" },
    ]);
    const modelId = await newModel();
    const problemsWith = async (column: string) => {
      const text = `SUM([ventas].[costo]) + SUM([ventas].[${column}])`;
      const saved = await writeDraft(editor, modelId, withFormulas({ gasto: formula(text) }));
      return saved.json.problems.map((one: { reason: string }) => one.reason);
    };
    expect(await problemsWith("flete")).toEqual([]);
    expect(await problemsWith("aduana")).toEqual(["mixed_units"]);
  });
});

describe("the measures of a page left in its model (ADR 0390)", () => {
  const mine = (text: string, label: string) => {
    const parsed = parseFormula(text, { kind: "model" });
    if (!parsed.ok) throw new Error(`Not a formula: ${text}`);
    return { kind: "formula", label, formula: parsed.formula };
  };
  const add = (actor: Actor, modelId: string, brought: Record<string, unknown>, note?: string) =>
    call(actor, measuresRoute.POST, "POST", { modelId }, { measures: brought, note });
  const publishedOf = async (modelId: string) => {
    const { json } = await call(editor, modelRoute.GET, "GET", { modelId });
    const { versionId, number } = json.published;
    const detail = await call(editor, versionRoute.GET, "GET", { modelId, versionId });
    return { versionId, number, measures: detail.json.document.measures };
  };
  const draftOf = async (modelId: string, actor = editor) =>
    (await call(actor, draftRoute.GET, "GET", { modelId })).json;
  const textOf = (measure: { value: { formula: Parameters<typeof printFormula>[0] } }) =>
    printFormula(measure.value.formula);

  it("publishes them with the names of the model, and each one names the other by its own", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, model());
    const added = await add(
      editor,
      modelId,
      {
        _a: mine("[venta] / [_b]", "Per shop"),
        _b: mine("COUNTUNIQUE([ventas].[tienda])", "Venta"),
      },
      "From a page",
    );
    expect(added.status).toBe(201);
    // The label of the second is that of a name already taken.
    expect(added.json.names).toEqual({ _a: "per_shop", _b: "venta_2" });
    expect(added.json.version).toMatchObject({ number: 2, note: "From a page", published: true });
    const now = await publishedOf(modelId);
    expect(now.number).toBe(2);
    expect(Object.keys(now.measures).sort()).toEqual(["per_shop", "venta", "venta_2"]);
    expect(textOf(now.measures.per_shop)).toBe("[venta] / [venta_2]");
    // The draft without changes follows what is published.
    expect(await draftOf(modelId)).toMatchObject({ baseVersionId: now.versionId, dirty: false });
    expect((await actionsOf(modelId)).map((row) => row.action)).toEqual([
      "data_model.created",
      "data_model.version_saved",
      "data_model.published",
      "data_model.version_saved",
      "data_model.published",
    ]);
  });

  it("publishes nothing of what the draft had half done, and leaves them in it", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, model());
    const half = { venta: amount("venta", "Lo vendido"), per_unit: amount("unidades") };
    await writeDraft(editor, modelId, model({ measures: half }));
    const added = await add(editor, modelId, { _a: mine("[venta] * 2", "Per unit") });
    // Neither does it take a name the draft already uses.
    expect(added.json.names).toEqual({ _a: "per_unit_2" });
    const now = await publishedOf(modelId);
    expect(Object.keys(now.measures).sort()).toEqual(["per_unit_2", "venta"]);
    const draft = await draftOf(modelId);
    expect(Object.keys(draft.document.measures).sort()).toEqual([
      "per_unit",
      "per_unit_2",
      "venta",
    ]);
    expect(draft).toMatchObject({ baseVersionId: now.versionId, dirty: true, problems: [] });
    // Publishing the draft later takes nothing away.
    await call(editor, versionsRoute.POST, "POST", { modelId }, { publish: true });
    expect(Object.keys((await publishedOf(modelId)).measures)).toContain("per_unit_2");
  });

  it("does not lose a version that was saved and not published", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, model());
    const ahead = { venta: amount("venta", "Lo vendido"), units: amount("unidades") };
    await writeDraft(editor, modelId, model({ measures: ahead }));
    const saved = await call(editor, versionsRoute.POST, "POST", { modelId }, {});
    await add(editor, modelId, { _a: mine("[venta] * 2", "Twice") });
    const draft = await draftOf(modelId);
    expect(draft).toMatchObject({ baseVersionId: saved.json.version.id, dirty: true });
    expect(Object.keys(draft.document.measures).sort()).toEqual(["twice", "units", "venta"]);
    expect(Object.keys((await publishedOf(modelId)).measures).sort()).toEqual(["twice", "venta"]);
  });

  it("leaves alone a draft that no longer has what the measure reads", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, withFormulas({ units: amount("unidades") }));
    await writeDraft(editor, modelId, model());
    const before = await draftOf(modelId);
    const added = await add(editor, modelId, { _a: mine("[units] * 2", "Twice") });
    expect(added.status).toBe(201);
    expect(await draftOf(modelId)).toEqual(before);
  });

  it("publishes nothing if it cannot be calculated, and says which one", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, model());
    for (const text of ["[nobody] * 2", "[_other] * 2", "SUM([ventas].[peso])"]) {
      const added = await add(editor, modelId, { _a: mine(text, "Mine") });
      expect(added.status, text).toBe(400);
      expect(added.json.error.details, text).toMatchObject({
        reason: "invalid_model",
        problems: [{ path: expect.stringMatching(/^\/measures\/mine\//) }],
      });
    }
    expect((await add(editor, modelId, {})).status).toBe(400);
    expect((await publishedOf(modelId)).number).toBe(1);
  });

  it("two at the same time do not lose either, nor share a name", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, model());
    const one = { _a: mine("[venta] * 2", "Mine") };
    const answers = await Promise.all([add(editor, modelId, one), add(owner, modelId, one)]);
    expect(answers.map((answer) => answer.status)).toEqual([201, 201]);
    const now = await publishedOf(modelId);
    expect(now.number).toBe(3);
    expect(Object.keys(now.measures).sort()).toEqual(["mine", "mine_2", "venta"]);
  });

  it("asks for the same as publishing the model", async () => {
    const modelId = await newModel();
    await publish(editor, modelId, model());
    const one = { _a: mine("[venta] * 2", "Mine") };
    expect((await add(viewer, modelId, one)).status).toBe(403);
    await setDatasetAccess({ db }, owner, {
      workspaceId,
      datasetId: salesId,
      rows: [],
      columns: [{ column: "venta", class: "sensitive" }],
    });
    expect((await add(editor, modelId, one)).status).toBe(403);
    expect((await publishedOf(modelId)).number).toBe(1);
  });
});

describe("medidas verificadas", () => {
  it("la marca cae cuando cambia lo que calcula y vuelve al volver atrás", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    expect(await statusOf(modelId, "venta")).toBeNull();
    expect((await verify(owner, modelId, "venta", first)).status).toBe(204);
    expect(await statusOf(modelId, "venta")).toBe("verified");

    // Another measure does not touch it.
    await publish(
      editor,
      modelId,
      model({ measures: { venta: amount("venta", "Lo vendido"), piezas: amount("unidades") } }),
    );
    expect(await statusOf(modelId, "venta")).toBe("verified");

    await publish(
      editor,
      modelId,
      model({ measures: { venta: amount("unidades", "Lo vendido") } }),
    );
    expect(await statusOf(modelId, "venta")).toBe("needs_review");

    await call(editor, publishRoute.POST, "POST", { modelId, versionId: first });
    expect(await statusOf(modelId, "venta")).toBe("verified");
  });

  it("la marca cae cuando cambia una relación que la medida alcanza", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    await verify(owner, modelId, "venta", first);
    const changed = model();
    const relations = changed.relations as Record<string, { default: boolean }>;
    const only = relations.de_tienda;
    if (!only) throw new Error("no relation");
    only.default = false;
    await publish(editor, modelId, changed);
    expect(await statusOf(modelId, "venta")).toBe("needs_review");
  });

  it("la marca cae cuando se publica otra consulta del dataset", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    await verify(owner, modelId, "venta", first);
    await republish(storesId, "select 2");
    expect(await statusOf(modelId, "venta")).toBe("needs_review");
  });

  it("no marca si un dataset se publicó de nuevo después de mirarlo", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    const seen = await seenOf(modelId, "venta");
    await republish(storesId, "select 2");
    const late = await call(
      owner,
      verificationRoute.PUT,
      "PUT",
      { modelId, measure: "venta" },
      { versionId: first, ...seen },
    );
    expect(late.status).toBe(409);
    expect(late.json.error.details.reason).toBe("stale_version");
    expect(await statusOf(modelId, "venta")).toBeNull();
  });

  it.each([
    ["la moneda", { currency: "XQB" }, { currency: "XTS" }],
    ["la zona horaria", { timezone: "Asia/Kolkata" }, { timezone: "Etc/UTC" }],
    ["el primer día de la semana", { weekStart: 7 }, { weekStart: 1 }],
  ])("la marca cae al cambiar %s del espacio y vuelve al volver atrás", async (_, now, back) => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    await verify(owner, modelId, "venta", first);
    await configure(now);
    expect(await statusOf(modelId, "venta")).toBe("needs_review");
    await configure(back);
    expect(await statusOf(modelId, "venta")).toBe("verified");
  });

  it("el idioma y el formato del espacio no la botan, y la moneda no toca un conteo", async () => {
    const counted = {
      table: "ventas",
      description: "Cuántas ventas",
      value: { kind: "aggregate", agg: "count_rows" },
    };
    const modelId = await newModel();
    const first = await publish(
      editor,
      modelId,
      model({ measures: { venta: amount("venta", "Lo vendido"), filas: counted } }),
    );
    await verify(owner, modelId, "venta", first);
    await verify(owner, modelId, "filas", first);
    await configure({ locale: "en", formatLocale: "en-GB", name: "Otro nombre" });
    expect(await statusOf(modelId, "venta")).toBe("verified");
    await configure({ currency: "XQB" });
    expect(await statusOf(modelId, "venta")).toBe("needs_review");
    expect(await statusOf(modelId, "filas")).toBe("verified");
  });

  it("no marca si los ajustes del espacio cambiaron después de mirar la cifra", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    const seen = await seenOf(modelId, "venta");
    await configure({ timezone: "Asia/Kolkata" });
    const late = await call(
      owner,
      verificationRoute.PUT,
      "PUT",
      { modelId, measure: "venta" },
      { versionId: first, ...seen },
    );
    expect(late.status).toBe(409);
    expect(late.json.error.details.reason).toBe("stale_version");
    expect(await statusOf(modelId, "venta")).toBeNull();
  });

  it("una marca sin los ajustes anotados queda por revisar", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    await verify(owner, modelId, "venta", first);
    // This is how the marks set before migration 0044 are left.
    await db
      .update(dataModelVerification)
      .set({ workspaceSettings: null })
      .where(eq(dataModelVerification.modelId, modelId));
    expect(await statusOf(modelId, "venta")).toBe("needs_review");
  });

  it("la marca de un monto que toma la moneda de su columna cae al cambiar las tasas", async () => {
    salesId = await publishedDataset([
      plainColumn("dia", "date"),
      plainColumn("tienda", "text"),
      { ...plainColumn("venta", "decimal"), format: "currency" },
    ]);
    const ratesId = await publishedDataset([
      plainColumn("fecha", "date"),
      plainColumn("moneda", "text"),
      plainColumn("valor", "decimal"),
    ]);
    const withRates = (maxAgeDays: number) => {
      const base = model();
      return {
        ...base,
        tables: { ...(base.tables as object), tasas: { datasetId: ratesId, kind: "rows" } },
        rates: {
          table: "tasas",
          dateColumn: "fecha",
          dateKind: "local",
          currencyColumn: "moneda",
          valueColumn: "valor",
          baseCurrency: "XTS",
          maxAgeDays,
        },
      };
    };
    const modelId = await newModel();
    const first = await publish(editor, modelId, withRates(7));
    expect((await verify(owner, modelId, "venta", first)).status).toBe(204);
    await publish(editor, modelId, withRates(0));
    expect(await statusOf(modelId, "venta")).toBe("needs_review");

    await call(editor, publishRoute.POST, "POST", { modelId, versionId: first });
    expect(await statusOf(modelId, "venta")).toBe("verified");
    await republish(ratesId, "select 2");
    expect(await statusOf(modelId, "venta")).toBe("needs_review");
  });

  it("verifica solo quien puede, sobre lo publicado y con descripción", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model({ measures: { venta: amount("venta") } }));
    expect((await verify(editor, modelId, "venta", first)).status).toBe(403);
    expect((await verify(owner, modelId, "venta", first)).status).toBe(400);
    const second = await publish(editor, modelId, model());
    expect((await verify(owner, modelId, "venta", first)).status).toBe(409);
    expect((await verify(owner, modelId, "otra", second)).status).toBe(404);
    expect((await verify(owner, modelId, "venta", second)).status).toBe(204);

    const params = { modelId, measure: "venta" };
    expect((await call(editor, verificationRoute.DELETE, "DELETE", params)).status).toBe(403);
    expect((await call(owner, verificationRoute.DELETE, "DELETE", params)).status).toBe(204);
    expect(await statusOf(modelId, "venta")).toBeNull();
    expect((await actionsOf(modelId)).map((row) => row.action).slice(-2)).toEqual([
      "data_model.measure_verified",
      "data_model.measure_unverified",
    ]);
  });
});

describe("quién puede", () => {
  /** The sales are left with a policy by zone, and the editor sees only one. */
  async function restrict(): Promise<string> {
    const attribute = await createUserAttribute({ db }, owner, {
      workspaceId,
      key: "zona",
      type: "text",
    });
    await setDatasetAccess({ db }, owner, {
      workspaceId,
      datasetId: storesId,
      rows: [{ column: "zona", attributeId: attribute.id }],
      columns: [],
    });
    await setAttributeGrant({ db }, owner, {
      workspaceId,
      attributeId: attribute.id,
      subject: { userId: editor.userId },
      grant: { all: false, values: ["norte"] },
    });
    await setAttributeGrant({ db }, owner, {
      workspaceId,
      attributeId: attribute.id,
      subject: { userId: owner.userId },
      grant: { all: true },
    });
    return attribute.id;
  }

  it("quien solo lee no entra, y otro espacio no lo encuentra", async () => {
    const modelId = await newModel();
    expect((await call(viewer, modelsRoute.GET, "GET")).status).toBe(403);
    expect((await call(viewer, modelRoute.GET, "GET", { modelId })).status).toBe(403);
    expect((await call(viewer, draftRoute.GET, "GET", { modelId })).status).toBe(403);
    slug = `ws-${uuidv7().slice(-10)}`;
    const other = await person(await insertWorkspace(db, slug, "XTS"), OWNER_ROLE);
    expect((await call(other, modelRoute.GET, "GET", { modelId })).status).toBe(404);
  });

  it("publicar y borrar piden ver todo lo que hay detrás", async () => {
    const modelId = await newModel();
    const first = await publish(editor, modelId, model());
    await restrict();
    await writeDraft(editor, modelId, model({ measures: { venta: amount("unidades") } }));
    const refused = await call(editor, versionsRoute.POST, "POST", { modelId }, { publish: true });
    expect(refused.status).toBe(403);
    expect(refused.json.error.details.reason).toBe("data_access_restricted");
    expect((await call(editor, modelRoute.DELETE, "DELETE", { modelId })).status).toBe(403);
    expect((await verify(owner, modelId, "venta", first)).status).toBe(204);
    // Saving the version can indeed: what it cannot is leave it responding.
    expect((await call(editor, versionsRoute.POST, "POST", { modelId }, {})).status).toBe(201);
  });

  it("abrir otra tabla del mismo dataset también pide administrar el acceso", async () => {
    const attributeId = await restrict();
    await setAttributeGrant({ db }, owner, {
      workspaceId,
      attributeId,
      subject: { userId: editor.userId },
      grant: { all: true },
    });
    const modelId = await newModel();
    await publish(owner, modelId, model({ openTables: [{ table: "ventas", attribute: "zona" }] }));
    // The same sales again, without the relationship that limits it by zone.
    const base = model({ openTables: [{ table: "sueltas", attribute: "zona" }] });
    const tables = base.tables as Record<string, unknown>;
    await writeDraft(editor, modelId, { ...base, tables: { ...tables, sueltas: tables.ventas } });
    const moved = await call(editor, versionsRoute.POST, "POST", { modelId }, { publish: true });
    expect(moved.status).toBe(403);
  });

  it("abrir una tabla lo hace solo quien administra el acceso, y queda anotado", async () => {
    const attributeId = await restrict();
    await setAttributeGrant({ db }, owner, {
      workspaceId,
      attributeId,
      subject: { userId: editor.userId },
      grant: { all: true },
    });
    const modelId = await newModel();
    const opened = model({ openTables: [{ table: "ventas", attribute: "zona" }] });
    await writeDraft(editor, modelId, opened);
    const refused = await call(editor, versionsRoute.POST, "POST", { modelId }, { publish: true });
    expect(refused.status).toBe(403);
    // The whole transaction was undone: neither version nor publication.
    expect((await call(editor, versionsRoute.GET, "GET", { modelId })).json).toEqual([]);

    await publish(owner, modelId, opened);
    expect((await actionsOf(modelId)).map((row) => row.action)).toContain(
      "data_model.open_tables_changed",
    );

    // Pointing the same name to another dataset opens something else: it also asks permission.
    salesId = await publishedDataset(salesColumns());
    await writeDraft(
      editor,
      modelId,
      model({ openTables: [{ table: "ventas", attribute: "zona" }] }),
    );
    const moved = await call(editor, versionsRoute.POST, "POST", { modelId }, { publish: true });
    expect(moved.status).toBe(403);
  });
});
