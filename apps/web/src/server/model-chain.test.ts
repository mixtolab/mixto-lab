/**
 * A model with datasets that read from others and with saved summaries (F5a task 7, ADR 0289), against
 * a real Postgres, with real copies and the reference data (made up). The yardstick is the same model
 * over the usual datasets: the figures have to be the same.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount, type ReaderAccount } from "@mixto/connector-postgres/testing";
import { createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import {
  type Actor,
  AppError,
  createLogger,
  createSecretBox,
  type DatasetColumn,
  type DatasetSummaryOf,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { dataModelQuestionSchema, serializeDataModel } from "@mixto/core/data-model";
import {
  closeDatabase,
  createDatabase,
  type Database,
  datasetCopy,
  datasetSaved,
  queryRun,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createPostgresMaterializationStore,
  createResultCache,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { loadIntoPostgres } from "@mixto/reference-data";
import { SHORT_CONFIG } from "@mixto/reference-data/testing";
import { mockRegistry } from "@mixto/widgets/testing";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import {
  createDataModel,
  openDataModelDraft,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { createDataset, saveVersion } from "./datasets";
import { listModelDatasets } from "./model-datasets";
import { askDataModel } from "./model-query";
import { createPage, publishPageVersion } from "./pages";
import { fingerprintKey } from "./query-run";
import { savedPlaceOf } from "./saved-copy";
import {
  DEFAULT_SAVED,
  getSavedDataset,
  refreshSavedDataset,
  type SavedDatasetDeps,
  setSavedDataset,
} from "./saved-datasets";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { buildModel, columnsOf, must, random, SOURCES, type Source } from "./testing/model-fixture";

const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: await compiledWorker(SHAPE_WORKER),
});
const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const MB = 1024 * 1024;

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let reader: ReaderAccount;
let dir: string;
let deps: SavedDatasetDeps;
let workspaceId: string;
let role: string;
let ana: Actor;
let beto: Actor;
/** Viewer: asks the model, but does not open datasets. */
let carla: Actor;
const ids = new Map<Source, string>();
/** The sales lines, read from the copy of the lines by a dataset that reads from others. */
let chained: string;
/** The lines summarized by day, store, brand and channel. */
let byDay: string;
/** The same, by month. */
let byMonth: string;
/** The usual model, and the same with the lines of the chained one. */
let plainModel: string;
let chainModel: string;

const column = (name: string, type: DatasetColumn["type"]): DatasetColumn => ({
  name,
  type,
  label: null,
  format: null,
  decimals: null,
  currency: null,
  unit: null,
  role: "dimension",
});

const COUNTS =
  'sum(importe_neto) as "importe", sum(unidades) as "unidades", count(*) as "n", ' +
  'count(importe_neto) as "n_importe", max(importe_neto) as "mayor"';
const COUNT_COLUMNS = [
  column("importe", "decimal"),
  column("unidades", "integer"),
  column("n", "integer"),
  column("n_importe", "integer"),
  column("mayor", "decimal"),
];
const countRules = (): DatasetSummaryOf["columns"] => [
  { kind: "sum", column: "importe", source: "importe_neto" },
  { kind: "sum", column: "unidades", source: "unidades" },
  { kind: "count", column: "n", source: null },
  { kind: "count", column: "n_importe", source: "importe_neto" },
  { kind: "max", column: "mayor", source: "importe_neto" },
];

/** A dataset that reads from others, published. */
async function derived(
  name: string,
  sources: Record<string, string>,
  query: string,
  columns: DatasetColumn[],
  summaryOf: DatasetSummaryOf | null = null,
): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: null,
    name,
    query,
    definition: {
      parameters: [],
      columns,
      references: Object.entries(sources).map(([table, datasetId]) => ({ name: table, datasetId })),
      summaryOf,
    },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

const target = (datasetId: string) => ({ workspaceId, datasetId });
const keep = (datasetId: string) =>
  setSavedDataset(deps, ana, target(datasetId), { ...DEFAULT_SAVED, enabled: true });
const refresh = (datasetId: string) => refreshSavedDataset(deps, ana, target(datasetId));
const lines = () => must(ids.get("venta_lineas"));

async function publish(name: string, lineas: string): Promise<string> {
  const modelDeps = { db, dialectOf: () => POSTGRES_MANIFEST.dialect };
  const document = buildModel(
    { zone: "Europe/Madrid", weekStart: 1, yearStartMonth: 4, currency: "XAA" },
    () => {},
    (source) => (source === "venta_lineas" ? lineas : must(ids.get(source))),
  );
  const created = await createDataModel(modelDeps, ana, { workspaceId, name });
  const at = { workspaceId, modelId: created.id };
  const draft = await openDataModelDraft(modelDeps, ana, at);
  await saveDataModelDraft(modelDeps, ana, {
    ...at,
    document: serializeDataModel(document),
    expectedRevision: draft.revision,
  });
  await saveDataModelVersion(modelDeps, ana, { ...at, publish: true });
  return created.id;
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  reader = await createReaderAccount(t.url);
  dir = await mkdtemp(join(tmpdir(), "mixto-modelo-encadenado-"));
  await loadIntoPostgres(SHORT_CONFIG, { connectionString: t.url, schema: "ref" });
  store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
  const registry = createConnectorRegistry();
  registry.register(createPostgresConnector());
  const cache = createPostgresCache(db);
  const maxAgeMs = 24 * 3600_000;
  deps = {
    db,
    box,
    registry,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    logger: createLogger({ level: "error", sink: () => undefined }),
    store,
    limits: {
      maxRows: 200_000,
      timeoutMs: 60_000,
      maxResultBytes: 64 * MB,
      maxBytesRead: 10 ** 10,
    },
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({
        cache,
        files: createDiskFileStore(dir),
        inlineMaxBytes: 256 * 1024,
        maxAgeMs,
        now: () => new Date(),
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs,
      now: () => new Date(),
    },
    ceilings: { maxRows: 500_000, maxBytes: 400 * MB, workspaceBytes: 2000 * MB },
    refreshTimeoutMs: 60_000,
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XAA");
  const person = async (name: string, roleName: string) =>
    addMember(
      db,
      workspaceId,
      (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id,
      roleName,
    );
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  carla = await person("carla", "viewer");
  role = (await store.placeOf(savedPlaceOf(workspaceId))).role;
  const url = new URL(t.url);
  const connectionId = (
    await createConnection(roomy(deps), ana, {
      workspaceId,
      name: "Base",
      connectorId: POSTGRES_MANIFEST.id,
      config: {
        host: url.hostname,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        user: reader.user,
        password: reader.password,
        sslMode: "disable",
      },
    })
  ).id;
  for (const source of SOURCES) {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId,
      name: source,
      query: `select * from ref.${source} -- todas`,
      definition: { parameters: [], columns: columnsOf(source), references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
    ids.set(source, created.id);
    await keep(created.id);
    await refresh(created.id);
  }
  chained = await derived(
    "Líneas encadenadas",
    { lineas: lines() },
    'select * from "lineas"',
    columnsOf("venta_lineas"),
  );
  await keep(chained);
  await refresh(chained);
  byDay = await derived(
    "Líneas por día",
    { lineas: lines() },
    `select fecha_negocio, tienda_id, marca_id, canal_id, ${COUNTS} from "lineas" group by 1, 2, 3, 4`,
    [
      column("fecha_negocio", "date"),
      column("tienda_id", "integer"),
      column("marca_id", "integer"),
      column("canal_id", "integer"),
      ...COUNT_COLUMNS,
    ],
    {
      datasetId: lines(),
      columns: [
        { kind: "group", column: "fecha_negocio", source: "fecha_negocio", cut: null },
        { kind: "group", column: "tienda_id", source: "tienda_id", cut: null },
        { kind: "group", column: "marca_id", source: "marca_id", cut: null },
        { kind: "group", column: "canal_id", source: "canal_id", cut: null },
        ...countRules(),
      ],
    },
  );
  byMonth = await derived(
    "Líneas por mes",
    { lineas: lines() },
    `select date_trunc('month', fecha_negocio)::date as "mes", marca_id, ${COUNTS} from "lineas" group by 1, 2`,
    [column("mes", "date"), column("marca_id", "integer"), ...COUNT_COLUMNS],
    {
      datasetId: lines(),
      columns: [
        {
          kind: "group",
          column: "mes",
          source: "fecha_negocio",
          cut: { grain: "month", zone: null },
        },
        { kind: "group", column: "marca_id", source: "marca_id", cut: null },
        ...countRules(),
      ],
    },
  );
  for (const id of [byDay, byMonth]) {
    await keep(id);
    await refresh(id);
  }
  plainModel = await publish("De siempre", lines());
  chainModel = await publish("Con encadenado", chained);
}, 300_000);

afterAll(async () => {
  await runner.close();
  await store?.close();
  await t?.drop();
  await reader?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.delete(queryRun);
});

type Question = Record<string, unknown>;

const ask = (actor: Actor, modelId: string, question: Question) => {
  const { model: _model, ...asked } = dataModelQuestionSchema.parse({
    model: modelId,
    ...question,
  });
  return askDataModel(deps, actor, workspaceId, { modelId, question: asked, origin: "editor" });
};

const reasonOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return String(error.details?.reason ?? error.code);
    throw error;
  }
  return "no falló";
};

/** Each question gives the same on the usual model and on the chained one. */
async function sameIn(question: Question) {
  const plain = await ask(ana, plainModel, question);
  const viaChain = await ask(ana, chainModel, question);
  expect(viaChain.answer, JSON.stringify(question)).toEqual(plain.answer);
  // The lines of the chained one have no summaries: one is never used.
  expect(viaChain.summaries).toEqual([]);
  return { plain, viaChain };
}

const BY_BRAND: Question = { measures: ["venta", "lineas"], by: [{ dimension: "marca" }] };
const BY_MONTH: Question = {
  measures: ["venta", "unidades", "promedio"],
  by: [{ dimension: "fecha", level: "month" }, { dimension: "marca" }],
};

describe("un dataset que lee de otros, como tabla de un modelo", () => {
  it("se ofrece para el modelo y se publica en él", async () => {
    const offered = (
      await listModelDatasets({ db, dialectOf: () => POSTGRES_MANIFEST.dialect }, ana, workspaceId)
    ).map((one) => one.id);
    expect(offered).toEqual(expect.arrayContaining([chained, byDay, byMonth, lines()]));
  });

  it("se lee de su copia y da lo mismo que el detalle", { timeout: 300_000 }, async () => {
    const dice = random(3);
    for (let i = 0; i < 12; i += 1) {
      const by = dice.some(["region", "tienda", "marca", "cadena", "canal", "fecha", "evento"], 2);
      await sameIn({
        measures: [dice.pick(["venta", "unidades", "promedio", "mayor", "boletas", "lineas"])],
        by: by.map((dimension) =>
          dimension === "fecha"
            ? { dimension, level: dice.pick(["day", "month", "year"]) }
            : { dimension },
        ),
        filters: dice.some(
          [
            { field: "canal", op: "eq", value: 1 },
            { field: "fecha", op: "gte", value: "2026-09-01" },
          ],
          1,
        ),
      });
    }
    const { viaChain } = await sameIn(BY_BRAND);
    expect(viaChain.saved).toMatchObject({ late: false });
  });

  it("sin una copia que valga, pide guardarlo y lo nombra", async () => {
    await setSavedDataset(deps, ana, target(chained), { ...DEFAULT_SAVED, enabled: false });
    try {
      expect(await reasonOf(ask(ana, chainModel, BY_BRAND))).toBe("needs_saved_copy");
    } finally {
      await keep(chained);
      await refresh(chained);
    }
    await sameIn(BY_BRAND);
  });
});

describe("un resumen al día", () => {
  it("responde solo, da lo mismo que el detalle y la respuesta dice cuál usó", async () => {
    const { plain } = await sameIn(BY_BRAND);
    expect(plain.summaries).toEqual([{ id: byMonth, name: "Líneas por mes", tables: ["lineas"] }]);
    const monthly = await sameIn(BY_MONTH);
    expect(monthly.plain.summaries.map((one) => one.id)).toEqual([byMonth]);
    // By day, the monthly one is not enough: the daily answers.
    const daily = await sameIn({ measures: ["venta"], by: [{ dimension: "fecha", level: "day" }] });
    expect(daily.plain.summaries.map((one) => one.id)).toEqual([byDay]);
    // What does not add up comes from the detail.
    const distinct = await sameIn({ measures: ["boletas"], by: [{ dimension: "marca" }] });
    expect(distinct.plain.summaries).toEqual([]);
    // And the history says what each statement read: the summary, not the detail.
    expect(plain.saved).toMatchObject({ late: false });
  });

  it("si el detalle se refresca, queda atrás y no se usa hasta que se refresque él", async () => {
    await refresh(lines());
    const behind = await sameIn(BY_BRAND);
    expect(behind.plain.summaries).toEqual([]);
    await refresh(byMonth);
    const again = await sameIn(BY_BRAND);
    expect(again.plain.summaries.map((one) => one.id)).toEqual([byMonth]);
    await refresh(byDay);
  });

  it("uno que declara mal su suma no se guarda, y el modelo sigue con el detalle", async () => {
    // It declares a sum and brings the largest: with fewer rows than the others, it would be chosen.
    const wrong = await derived(
      "Líneas por marca",
      { lineas: lines() },
      'select marca_id, max(importe_neto) as "importe", count(*) as "n" from "lineas" group by 1',
      [column("marca_id", "integer"), column("importe", "decimal"), column("n", "integer")],
      {
        datasetId: lines(),
        columns: [
          { kind: "group", column: "marca_id", source: "marca_id", cut: null },
          { kind: "sum", column: "importe", source: "importe_neto" },
          { kind: "count", column: "n", source: null },
        ],
      },
    );
    await keep(wrong);
    const reason = await reasonOf(refresh(wrong));
    const answered = await sameIn(BY_BRAND);
    expect(answered.plain.summaries.map((one) => one.id)).toEqual([byMonth]);
    expect(reason).toBe("summary_mismatch");
    expect((await getSavedDataset(deps, ana, target(wrong))).copy).toBeNull();
  });

  it("una suma que deja filas fuera se descubre el día que llega una: queda la copia de antes", async () => {
    // It leaves out the large lines. While there is none, it gives the same as the detail.
    const partial = await derived(
      "Líneas por canal",
      { lineas: lines() },
      'select canal_id, sum(importe_neto) as "importe", count(*) as "n" from "lineas" where importe_neto < 100000000 group by 1',
      [column("canal_id", "integer"), column("importe", "decimal"), column("n", "integer")],
      {
        datasetId: lines(),
        columns: [
          { kind: "group", column: "canal_id", source: "canal_id", cut: null },
          { kind: "sum", column: "importe", source: "importe_neto" },
          { kind: "count", column: "n", source: null },
        ],
      },
    );
    const byChannel: Question = { measures: ["venta", "lineas"], by: [{ dimension: "canal" }] };
    await keep(partial);
    await refresh(partial);
    const well = await sameIn(byChannel);
    expect(well.plain.summaries.map((one) => one.id)).toEqual([partial]);
    const copyOf = async () =>
      (
        await db
          .select({ id: datasetSaved.copyId })
          .from(datasetSaved)
          .where(eq(datasetSaved.datasetId, partial))
      )[0]?.id;
    const before = await copyOf();
    try {
      await db.execute(
        sql`create table ref.apartada as select ctid as fila, importe_neto from ref.venta_lineas where importe_neto > 0 limit 1`,
      );
      await db.execute(
        sql`update ref.venta_lineas set importe_neto = 100000000.01 where ctid = (select fila from ref.apartada) returning 1`,
      );
      await refresh(lines());
      await refresh(chained);
      expect(await reasonOf(refresh(partial))).toBe("summary_mismatch");
      expect(await copyOf()).toBe(before);
      const state = await getSavedDataset(deps, ana, target(partial));
      expect(state.copy).toMatchObject({ outdated: null, behindSources: true });
      expect(state.failure).toMatchObject({ reason: "summary_mismatch" });
      const answered = await sameIn(byChannel);
      expect(answered.plain.summaries).toEqual([]);
    } finally {
      await db.execute(
        sql`update ref.venta_lineas set importe_neto = (select importe_neto from ref.apartada) where importe_neto = 100000000.01`,
      );
      await db.execute(sql`drop table ref.apartada`);
      for (const id of [lines(), chained, byDay, byMonth, partial]) await refresh(id);
    }
    // With the data as before, it gives the same again and it is used again.
    const again = await sameIn(byChannel);
    expect(again.plain.summaries.map((one) => one.id)).toEqual([partial]);
    await setSavedDataset(deps, ana, target(partial), { ...DEFAULT_SAVED, enabled: false });
  });

  it("una copia de antes de que se comparara no se usa hasta que se refresque", async () => {
    const mine = eq(datasetCopy.datasetId, byMonth);
    const [copy] = await db
      .select({ inputs: datasetCopy.inputs })
      .from(datasetCopy)
      .where(and(mine, isNull(datasetCopy.retiredAt)));
    const { summaryChecked, ...inputs } = must(copy).inputs as Record<string, unknown>;
    expect(summaryChecked).toBe(true);
    // As the previous version of the app left it.
    await db
      .update(datasetCopy)
      .set({ inputs: { ...inputs, schemaVersion: 1 } })
      .where(mine);
    const old = await sameIn(BY_BRAND);
    // The daily one was compared: it answers in its place.
    expect(old.plain.summaries.map((one) => one.id)).toEqual([byDay]);
    await refresh(byMonth);
    const again = await sameIn(BY_BRAND);
    expect(again.plain.summaries.map((one) => one.id)).toEqual([byMonth]);
  });

  it("quien no puede abrir el resumen recibe la cifra, sin su nombre", async () => {
    // Carla arrives through a published page that declares the model: does not open its datasets.
    const pages = { db, widgets: mockRegistry(), reviewer: runner };
    const place = { x: 0, y: 0, w: 4, h: 3 };
    const made = await createPage(pages, ana, {
      workspaceId,
      name: "Por marca",
      slug: "por-marca",
      folder: null,
      document: {
        schemaVersion: 2,
        title: "Por marca",
        datasets: {},
        models: { ventas: { id: plainModel } },
        variables: {},
        widgets: [
          {
            id: "cifra",
            type: "table",
            typeVersion: 1,
            layout: { phone: place, tablet: place, desktop: place },
            modelData: {
              model: "ventas",
              ...BY_BRAND,
              slots: { rows: ["marca"], values: ["venta"] },
            },
            options: {},
          },
        ],
      },
    });
    await publishPageVersion(pages, ana, {
      workspaceId,
      pageId: made.page.id,
      versionId: made.version.id,
    });
    const { model: _model, ...question } = dataModelQuestionSchema.parse({
      model: plainModel,
      ...BY_BRAND,
    });
    const asked = await askDataModel(deps, carla, workspaceId, {
      modelId: plainModel,
      page: { pageId: made.page.id },
      question,
      origin: "page",
    });
    expect(asked.summaries).toEqual([{ id: "", name: "", tables: ["lineas"] }]);
    expect(asked.answer).toEqual((await ask(ana, plainModel, BY_BRAND)).answer);
  });
});

describe("quien no ve entero el detalle", () => {
  it("no recibe el resumen ni filas del encadenado", async () => {
    const attribute = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "canal",
      type: "number",
    });
    const grant = (actor: Actor, value: { all: true } | { all: false; values: string[] }) =>
      setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: attribute.id,
        subject: { userId: actor.userId },
        grant: value,
      });
    await grant(ana, { all: true });
    await grant(beto, { all: false, values: ["1"] });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: lines(),
      rows: [{ column: "canal_id", attributeId: attribute.id }],
      columns: [],
    });
    // Ana sees it whole: the summary is followed.
    const whole = await ask(ana, plainModel, BY_BRAND);
    expect(whole.summaries.map((one) => one.id)).toEqual([byMonth]);
    // Beto sees one channel: their figure comes from the detail, with their filter, and is that of
    // channel 1.
    const own = await ask(beto, plainModel, BY_BRAND);
    expect(own.summaries).toEqual([]);
    const canal = await ask(ana, plainModel, {
      ...BY_BRAND,
      filters: [{ field: "canal", op: "eq", value: 1 }],
    });
    expect(own.answer.rows).toEqual(canal.answer.rows);
    // From the chained one they receive no row, and the response says why.
    const viaChain = await ask(beto, chainModel, BY_BRAND);
    expect(viaChain.answer.rows).toEqual([]);
    expect(viaChain.answer.notices).toEqual(
      expect.arrayContaining([
        { code: "restricted", measure: "venta" },
        { code: "restricted", measure: "lineas" },
      ]),
    );
    expect(viaChain.summaries).toEqual([]);
    // Ana, who does see it whole, receives from the chained one the same as from the detail.
    expect((await ask(ana, chainModel, BY_BRAND)).answer).toEqual(whole.answer);
  });
});
