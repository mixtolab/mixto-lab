/**
 * Asking a published model (F5a task 6, ADR 0246), against a real Postgres and with the reference
 * data (made up). Here what the service adds is tested: what was published, who can ask, what each
 * person sees and where each statement runs. The engine counts are tested in
 * `model-engine.test.ts`.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount, type ReaderAccount } from "@mixto/connector-postgres/testing";
import { type AnyConnector, createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import {
  type Actor,
  type AppConfig,
  AppError,
  type CachePolicy,
  createLogger,
  createSecretBox,
  type DatasetColumn,
  type DatasetDefinition,
  loadConfig,
  OWNER_ROLE,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  type DataModel,
  type DataModelAnswer,
  dataModelQuestionSchema,
  emptyDataModel,
  serializeDataModel,
} from "@mixto/core/data-model";
import { parseFormula } from "@mixto/core/formula";
import { type Database, dataset, queryRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, createPostgresCache, createResultCache } from "@mixto/platform";
import { loadIntoPostgres, TABLES, type TableName } from "@mixto/reference-data";
import { SHORT_CONFIG } from "@mixto/reference-data/testing";
import type { WidgetResult } from "@mixto/widgets";
import { mockRegistry } from "@mixto/widgets/testing";
import { and, eq, gte } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WidgetDataPart } from "@/lib/viewer/protocol";
import { setConnectionCachePolicy, setDatasetCachePolicy } from "./cache-settings";
import { createComparisonRule } from "./comparison-rules";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import {
  createDataModel,
  deleteDataModel,
  openDataModelDraft,
  publishedDataModel,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import { askDataModel } from "./model-query";
import { modelColumn, modelResult, pageDataProvider } from "./page-data";
import { pagesByModel, pagesOfModel } from "./page-models";
import { servePageData } from "./page-viewer";
import { createPage, deletePage, publishPageVersion, restorePage } from "./pages";
import { invalidateQueryCache } from "./query-cache";
import { fingerprintKey, pagePublishesModel, type QueryRunDeps } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const route = vi.hoisted(
  (): {
    userId: string | null;
    db: Database | null;
    config: AppConfig | null;
    deps: (() => QueryRunDeps) | null;
  } => ({ userId: null, db: null, config: null, deps: null }),
);

vi.mock("@/server/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/config")>()),
  getConfig: () => {
    if (!route.config) throw new Error("La configuración de la prueba todavía no está");
    return route.config;
  },
  servedOverHttps: () => false,
}));
vi.mock("@/server/db", () => ({
  getDb: () => {
    if (!route.db) throw new Error("La base de la prueba todavía no está");
    return route.db;
  },
}));
vi.mock("@/server/query-run-deps", () => ({
  getQueryRunDeps: () => {
    if (!route.deps) throw new Error("El motor de la prueba todavía no está");
    return route.deps();
  },
}));
vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  getSession: async () =>
    route.userId === null
      ? null
      : {
          user: { id: route.userId, email: "", name: "", locale: null, image: null },
          session: { id: uuidv7(), expiresAt: new Date(8.64e15) },
        },
}));

const queryRoute = await import("@/app/api/w/[slug]/models/[modelId]/query/route");
const previewRoute = await import("@/app/api/w/[slug]/models/[modelId]/preview/route");
const pagesRoute = await import("@/app/api/w/[slug]/models/[modelId]/pages/route");

const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
/**
 * The account the connector queries with: the one that administers the server does not serve (ADR
 * 0234).
 */
let reader: ReaderAccount;
let db: Database;
let dir: string;
let workspaceId: string;
let slug: string;
let connectionId: string;
let modelId: string;
let governedModelId: string;
let stores: string;
/** Sees all regions. */
let ana: Actor;
/** Sees a single region. */
let beto: Actor;
/** Can edit queries, without any granted region. */
let carla: Actor;
/** Only sees pages. */
let dario: Actor;
/** Uses the data without changing it (ADR 0393), and sees the same region as Beto. */
let elena: Actor;
let region: string;

/** `opening`: what is done each time the source is about to be asked. */
function makeDeps(opening: () => Promise<void> = async () => undefined): QueryRunDeps {
  const registry = createConnectorRegistry();
  const connector: AnyConnector = createPostgresConnector();
  registry.register({
    ...connector,
    open: async (config, context) => {
      await opening();
      return connector.open(config, context);
    },
  });
  const cache = createPostgresCache(db);
  return {
    db,
    box,
    registry,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    logger: createLogger({ level: "error", sink: () => undefined }),
    limits: {
      maxRows: 100_000,
      timeoutMs: 30_000,
      maxResultBytes: 64 * 1024 * 1024,
      maxBytesRead: 10 ** 10,
    },
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({
        cache,
        files: createDiskFileStore(dir),
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 24 * 3600_000,
        now: () => new Date(),
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 24 * 3600_000,
      now: () => new Date(),
    },
  };
}

function columnsOf(table: TableName): DatasetColumn[] {
  return TABLES[table].columns.map((column) => ({
    name: column.name,
    type: column.type === "numeric" ? "decimal" : column.type,
    label: null,
    format: null,
    decimals: null,
    currency: null,
    unit: null,
    role: "dimension",
  }));
}

async function publishedDataset(
  name: string,
  query: string,
  definition: DatasetDefinition,
): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name,
    query,
    definition,
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

async function publishedModelOf(name: string, document: unknown): Promise<string> {
  const deps = { db, dialectOf: () => POSTGRES_MANIFEST.dialect };
  const created = await createDataModel(deps, ana, { workspaceId, name });
  const target = { workspaceId, modelId: created.id };
  const draft = await openDataModelDraft(deps, ana, target);
  await saveDataModelDraft(deps, ana, { ...target, document, expectedRevision: draft.revision });
  await saveDataModelVersion(deps, ana, { ...target, publish: true });
  return created.id;
}

const oracle = async (text: string): Promise<unknown[][]> =>
  (await db.$client.query({ text, rowMode: "array" })).rows;

const ask = (
  actor: Actor,
  question: Record<string, unknown>,
  id = modelId,
  { origin = "editor", ...change }: Partial<QueryRunDeps> & { origin?: "editor" | "agent" } = {},
) => {
  const { model: _model, ...asked } = dataModelQuestionSchema.parse({ model: id, ...question });
  return askDataModel({ ...makeDeps(), ...change }, actor, workspaceId, {
    modelId: id,
    question: asked,
    origin,
  }).then(({ answer }) => answer);
};

/** The rows as `[cut, figure, …]`, with the figures as numbers, to compare them. */
const figures = (answer: DataModelAnswer) =>
  answer.rows.map((row) =>
    row.map((value, i) =>
      answer.columns[i]?.role === "measure" && value !== null ? Number(value) : value,
    ),
  );

const byName = (a: unknown[], b: unknown[]) => String(a[0]).localeCompare(String(b[0]));

const failure = async (promise: Promise<unknown>): Promise<AppError> => {
  const found = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(found instanceof AppError)) throw new Error("Tenía que fallar con un error de la app");
  return found;
};

beforeAll(async () => {
  t = await createTestDatabase();
  reader = await createReaderAccount(t.url);
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-pregunta-"));
  await loadIntoPostgres(SHORT_CONFIG, { connectionString: t.url, schema: "ref" });
  await db.$client.query(
    "create schema prueba; create view prueba.tiendas as select * from ref.tiendas",
  );

  slug = `ws-${uuidv7().slice(-8)}`;
  workspaceId = await insertWorkspace(db, slug, "XAA");
  route.db = db;
  route.deps = makeDeps;
  route.config = loadConfig({
    DATABASE_URL: t.url,
    APP_URL: "http://mixto.test",
    AUTH_SECRET: randomBytes(32).toString("base64url"),
    TICK_SECRET: randomBytes(32).toString("base64url"),
    MASTER_KEY: `prueba-${uuidv7().slice(-8)}:${randomBytes(32).toString("base64")}`,
    FILES_DIR: dir,
    LOG_LEVEL: "error",
  });
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  carla = await person("carla", "editor");
  dario = await person("dario", "viewer");
  elena = await person("elena", "page_editor");

  const url = new URL(t.url);
  connectionId = (
    await createConnection(roomy(makeDeps()), ana, {
      workspaceId,
      name: "Fuente",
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

  const plain = (table: TableName) => ({
    parameters: [],
    columns: columnsOf(table),
    references: [],
    summaryOf: null,
  });
  const lines = await publishedDataset(
    "Líneas",
    "select * from ref.venta_lineas",
    plain("venta_lineas"),
  );
  stores = await publishedDataset("Tiendas", "select * from ref.tiendas", plain("tiendas"));
  const from = await publishedDataset(
    "Líneas desde",
    "select * from ref.venta_lineas where linea >= {{minimo}}",
    {
      parameters: [
        {
          name: "minimo",
          label: null,
          type: "number",
          required: true,
          default: null,
          validation: { min: null, max: null, integer: true },
        },
      ],
      columns: columnsOf("venta_lineas"),
      references: [],
      summaryOf: null,
    },
  );
  const view = await publishedDataset("Vista", "select * from prueba.tiendas", plain("tiendas"));

  const counted = (table: string) => ({
    table,
    value: { kind: "aggregate", agg: "count_rows" },
  });
  modelId = await publishedModelOf("Ventas", {
    schemaVersion: 1,
    tables: {
      lineas: { kind: "rows", datasetId: lines, key: ["venta_id", "linea"] },
      tiendas: { kind: "rows", datasetId: stores, key: ["tienda_id"] },
      // Two tables over the same dataset, each with its parameter value.
      primeras: { kind: "rows", datasetId: from, params: { minimo: 1 } },
      segundas: { kind: "rows", datasetId: from, params: { minimo: 2 } },
    },
    relations: {
      linea_tienda: {
        from: "lineas",
        to: "tiendas",
        on: [{ from: "tienda_id", to: "tienda_id" }],
        cardinality: "many_to_one",
        default: true,
      },
    },
    dimensions: { region: { table: "tiendas", column: "region" } },
    hierarchies: {},
    measures: {
      venta: {
        table: "lineas",
        value: { kind: "aggregate", agg: "sum", column: "importe_neto" },
        format: { kind: "currency", currency: { kind: "fixed", currency: "XAA" } },
      },
      primeras: counted("primeras"),
      segundas: counted("segundas"),
    },
    openTables: [],
  });
  governedModelId = await publishedModelOf("Vista", {
    schemaVersion: 1,
    tables: { tiendas: { kind: "rows", datasetId: view, key: ["tienda_id"] } },
    relations: {},
    dimensions: {},
    hierarchies: {},
    measures: { tiendas: counted("tiendas") },
    openTables: [],
  });

  // The policy goes after publishing: each one sees the regions granted to them.
  const attribute = await createUserAttribute({ db }, ana, {
    workspaceId,
    key: "region",
    type: "text",
  });
  region = String(
    (await oracle("select region from ref.tiendas group by 1 order by count(*) desc, 1"))[0]?.[0],
  );
  const grant = (actor: Actor, value: { all: true } | { all: false; values: string[] }) =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: attribute.id,
      subject: { userId: actor.userId },
      grant: value,
    });
  await grant(ana, { all: true });
  await grant(beto, { all: false, values: [region] });
  await grant(elena, { all: false, values: [region] });
  for (const datasetId of [stores, view]) {
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId,
      rows: [{ column: "region", attributeId: attribute.id }],
      columns: [],
    });
  }
}, 180_000);

afterAll(async () => {
  route.db = null;
  route.deps = null;
  await runner.close();
  await t?.drop();
  await reader?.drop();
  await rm(dir, { recursive: true, force: true });
});

describe("preguntarle a un modelo publicado", () => {
  const BY_REGION = `select s.region, sum(l.importe_neto) from ref.venta_lineas l
    left join ref.tiendas s on s.tienda_id = l.tienda_id group by 1`;

  it("da las cifras de la fuente, con la moneda de la medida", async () => {
    const answer = await ask(ana, { measures: ["venta"], by: [{ dimension: "region" }] });
    const expected = (await oracle(BY_REGION)).map(([name, total]) => [name, Number(total)]);
    expect(figures(answer).sort(byName)).toEqual(expected.sort(byName));
    expect(answer.columns.map((column) => [column.name, column.currency])).toEqual([
      ["region", undefined],
      ["venta", "XAA"],
    ]);
  });

  it("da a cada quien solo lo que su política le deja ver", async () => {
    const [only] = await oracle(
      `select sum(l.importe_neto) from ref.venta_lineas l
       join ref.tiendas s on s.tienda_id = l.tienda_id where s.region = '${region}'`,
    );
    const one = await ask(beto, { measures: ["venta"], by: [{ dimension: "region" }] });
    expect(figures(one)).toEqual([[region, Number(only?.[0])]]);
    const total = await ask(beto, { measures: ["venta"] });
    expect(figures(total)).toEqual([[Number(only?.[0])]]);

    // Without any granted region no figure arrives.
    const none = await ask(carla, { measures: ["venta"], by: [{ dimension: "region" }] });
    expect(figures(none)).toEqual([]);
  });

  it("answers whoever uses the data and does not change it, with their same limits", async () => {
    const asked = { measures: ["venta"], by: [{ dimension: "region" }] };
    const answer = await ask(elena, asked);
    expect(figures(answer)).toEqual(figures(await ask(beto, asked)));
    expect(figures(answer)).toHaveLength(1);
    expect(figures(answer)[0]?.[0]).toBe(region);
  });

  it("da a cada tabla su propio valor del parámetro del dataset", async () => {
    const [first] = await oracle("select count(*) from ref.venta_lineas where linea >= 1");
    const [second] = await oracle("select count(*) from ref.venta_lineas where linea >= 2");
    expect(Number(first?.[0])).toBeGreaterThan(Number(second?.[0]));
    const answer = await ask(ana, { measures: ["primeras", "segundas"] });
    expect(figures(answer)).toEqual([[Number(first?.[0]), Number(second?.[0])]]);
  });

  it("deja cada sentencia en el historial de la conexión, a nombre de quien preguntó", async () => {
    await db.delete(queryRun).where(eq(queryRun.workspaceId, workspaceId));
    await ask(beto, { measures: ["venta"] });
    const rows = await db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toMatchObject({
        userId: beto.userId,
        connectionId,
        datasetId: null,
        origin: "editor",
        status: "succeeded",
      });
    }
  });

  it("no responde a quien no puede editar consultas", async () => {
    const error = await failure(ask(dario, { measures: ["venta"] }));
    expect(error.code).toBe("forbidden");
  });

  it("no responde de un modelo sin versión publicada", async () => {
    const created = await createDataModel({ db }, ana, { workspaceId, name: "Vacío" });
    const error = await failure(ask(ana, { measures: ["venta"] }, created.id));
    expect(error.details.reason).toBe("model_not_published");
  });

  it("no entrega el mensaje de la fuente a quien no ve toda la conexión", async () => {
    await db.$client.query("drop view prueba.tiendas");
    const hidden = await failure(ask(beto, { measures: ["tiendas"] }, governedModelId));
    expect(hidden.details.sourceError).toBeUndefined();
    expect(hidden.cause).toBeUndefined();
    const shown = await failure(ask(ana, { measures: ["tiendas"] }, governedModelId));
    expect(shown.details.sourceError).toBeDefined();
  });
});

describe("keeping what a model answers (ADR 0476)", () => {
  const settings = () => ({ db, installation: { kind: "none" } as const });
  const HOUR = { kind: "duration", seconds: 3600 } as const;
  const policyOf = (datasetId: string, policy: CachePolicy | null) =>
    setDatasetCachePolicy(settings(), ana, { workspaceId, datasetId }, policy);
  /** What asking reads: how many of its statements went to the source, and how many were kept. */
  const reading = async (actor: Actor, question: Record<string, unknown>, id = modelId) => {
    const since = new Date();
    const answer = await ask(actor, question, id);
    const runs = await db
      .select({ kept: queryRun.fromCache })
      .from(queryRun)
      .where(and(eq(queryRun.userId, actor.userId), gte(queryRun.createdAt, since)));
    const kept = runs.filter((run) => run.kept).length;
    return { answer, kept, asked: runs.length - kept };
  };
  const BY_REGION = { by: [{ dimension: "region" }], measures: ["venta"] };

  afterEach(async () => {
    await setConnectionCachePolicy(settings(), ana, { workspaceId, connectionId }, null);
    await policyOf(stores, null);
  });

  it("asks the source each time if nobody chose to keep it", async () => {
    await reading(ana, BY_REGION);
    expect(await reading(ana, BY_REGION)).toMatchObject({ kept: 0 });
  });

  it("asks once with what its connection says, and the figures are the same", async () => {
    await setConnectionCachePolicy(settings(), ana, { workspaceId, connectionId }, HOUR);
    const first = await reading(ana, BY_REGION);
    expect(first).toMatchObject({ kept: 0 });
    const again = await reading(ana, BY_REGION);
    expect(again).toMatchObject({ asked: 0, kept: first.asked });
    expect(again.answer.rows).toEqual(first.answer.rows);
    // Another question is another statement.
    expect((await reading(ana, { measures: ["venta"] })).asked).toBeGreaterThan(0);
  });

  it("tells apart two questions that only differ in a value", async () => {
    await setConnectionCachePolicy(settings(), ana, { workspaceId, connectionId }, HOUR);
    const [row] = await oracle(
      `select count(*) filter (where linea >= 1)::int, count(*) filter (where linea >= 2)::int
       from ref.venta_lineas`,
    );
    const counted = async (measure: string) =>
      figures((await reading(ana, { measures: [measure] })).answer)[0]?.[0];
    for (const _ of [1, 2]) {
      expect([await counted("primeras"), await counted("segundas")]).toEqual(row);
    }
    const sold = async (name: unknown) => {
      const filters = [{ field: "region", op: "eq", value: name }];
      return (await ask(ana, { ...BY_REGION, filters })).rows;
    };
    const regions = (await oracle("select distinct region from ref.tiendas order by 1")).flat();
    for (const _ of [1, 2]) {
      for (const name of regions) expect((await sold(name)).map(([one]) => one)).toEqual([name]);
    }
  });

  it("never gives one person what another one sees, and shares it among those who see the same", async () => {
    await setConnectionCachePolicy(settings(), ana, { workspaceId, connectionId }, HOUR);
    const all = await reading(ana, BY_REGION);
    const own = await reading(beto, BY_REGION);
    expect(own.answer.rows.length).toBeLessThan(all.answer.rows.length);
    expect(own.asked).toBeGreaterThan(0);
    expect(own.answer.rows).toEqual((await ask(beto, BY_REGION)).rows);
    expect(await reading(elena, BY_REGION)).toMatchObject({ asked: 0 });
  });

  it("reads it again as soon as one of its tables is asked to", async () => {
    await setConnectionCachePolicy(settings(), ana, { workspaceId, connectionId }, HOUR);
    await reading(ana, BY_REGION);
    expect(await reading(ana, BY_REGION)).toMatchObject({ asked: 0 });
    const { cache } = makeDeps().queryCache ?? {};
    if (cache === undefined) throw new Error("There is no cache");
    await invalidateQueryCache({ cache, maxAgeMs: 3_600_000 }, workspaceId, {
      kind: "dataset",
      datasetId: stores,
    });
    expect(await reading(ana, BY_REGION)).toMatchObject({ kept: 0 });
    await invalidateQueryCache({ cache, maxAgeMs: 3_600_000 }, workspaceId, {
      kind: "connection",
      connectionId,
    });
    expect(await reading(ana, BY_REGION)).toMatchObject({ kept: 0 });
  });

  it("holds for as long as the table that holds the least", async () => {
    await setConnectionCachePolicy(settings(), ana, { workspaceId, connectionId }, HOUR);
    await policyOf(stores, { kind: "none" });
    await reading(ana, BY_REGION);
    // The stores are always asked live: what joins them is too, and what does not go through them is not.
    expect((await reading(ana, BY_REGION)).asked).toBeGreaterThan(0);
    await reading(ana, { measures: ["venta"] });
    expect(await reading(ana, { measures: ["venta"] })).toMatchObject({ asked: 0 });

    await policyOf(stores, { kind: "duration", seconds: 1 });
    await reading(ana, BY_REGION);
    await new Promise((done) => setTimeout(done, 1200));
    expect((await reading(ana, BY_REGION)).asked).toBeGreaterThan(0);
  });
});

describe("asking the document that is being edited (ADR 0360)", () => {
  /** What is published, changed as an editor would have it on screen. */
  const edited = async (change: (model: DataModel) => Partial<DataModel>) => {
    const published = await publishedDataModel(db, { workspaceId, modelId });
    if (published === null) throw new Error("The test model is not published");
    return serializeDataModel({ ...published.model, ...change(published.model) });
  };
  it("is only for whoever changes the model: the one who uses it has what is published", async () => {
    const error = await failure(preview(elena, await edited(() => ({})), { measures: ["venta"] }));
    expect(error.code).toBe("forbidden");
  });

  const preview = (
    actor: Actor,
    document: unknown,
    question: Record<string, unknown>,
    { unasked, ...change }: Partial<QueryRunDeps> & { unasked?: boolean } = {},
  ) => {
    const { model: _model, ...asked } = dataModelQuestionSchema.parse({
      model: modelId,
      ...question,
    });
    return askDataModel({ ...makeDeps(), ...change }, actor, workspaceId, {
      modelId,
      document,
      question: asked,
      origin: "editor",
      unasked,
    }).then(({ answer }) => answer);
  };
  const withLines = (model: DataModel): Partial<DataModel> => ({
    measures: {
      ...model.measures,
      cuantas: { table: "lineas", value: { kind: "aggregate", agg: "count_rows" } },
    },
  });

  it("answers with a measure nobody published, and what is published stays the same", async () => {
    const [lines] = await oracle("select count(*) from ref.venta_lineas");
    const document = await edited(withLines);
    expect(figures(await preview(ana, document, { measures: ["cuantas"] }))).toEqual([
      [Number(lines?.[0])],
    ]);
    const error = await failure(ask(ana, { measures: ["cuantas"] }));
    expect(error.details.reason).toBe("unknown_name");
  });

  it("says what is wrong with the document instead of answering", async () => {
    const document = await edited(() => ({
      measures: {
        rota: { table: "lineas", value: { kind: "aggregate", agg: "sum", column: "no_existe" } },
      },
    }));
    const error = await failure(preview(ana, document, { measures: ["rota"] }));
    expect(error.details.reason).toBe("invalid_model");
    expect(error.details.problems).toMatchObject([{ path: "/measures/rota/value/column" }]);
    expect((await failure(preview(ana, null, { measures: ["venta"] }))).details.reason).toBe(
      "invalid_model",
    );
  });

  it("gives each person only the rows their policy lets them see", async () => {
    const document = await edited(withLines);
    const [own] = await oracle(
      `select count(*) from ref.venta_lineas l
       join ref.tiendas s on s.tienda_id = l.tienda_id where s.region = '${region}'`,
    );
    expect(figures(await preview(beto, document, { measures: ["cuantas"] }))).toEqual([
      [Number(own?.[0])],
    ]);
    expect((await failure(preview(dario, document, { measures: ["cuantas"] }))).code).toBe(
      "forbidden",
    );
  });

  it("keeps a protected column, also from a measure that is only in the document", async () => {
    const [lines] = await db
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), eq(dataset.name, "Líneas")));
    const datasetId = String(lines?.id);
    const document = await edited((model) => ({
      measures: {
        ...model.measures,
        mayor: {
          table: "lineas",
          value: { kind: "aggregate", agg: "max", column: "importe_neto" },
        },
      },
    }));
    const access = (columns: { column: string; class: "sensitive" }[]) =>
      setDatasetAccess({ db }, ana, { workspaceId, datasetId, rows: [], columns });
    await access([{ column: "importe_neto", class: "sensitive" }]);
    try {
      const whole = await preview(ana, document, { measures: ["mayor"] });
      expect(Number(whole.rows[0]?.[0])).toBeGreaterThan(0);
      const limited = await preview(beto, document, { measures: ["mayor"] });
      expect(limited.rows.flat().filter((value) => value !== null)).toEqual([]);
      expect(limited.notices.map((notice) => notice.code)).toContain("restricted");
    } finally {
      await access([]);
    }
  });

  it("opens no table: writing it in the document is not deciding it", async () => {
    const opened = [{ table: "primeras", attribute: "region" }];
    const document = await edited(() => ({ openTables: opened }));
    const before = await ask(beto, { measures: ["primeras"] });
    const asked = await preview(beto, document, { measures: ["primeras"] });
    expect(figures(asked)).toEqual(figures(before));
    expect(asked.notices).toEqual(before.notices);
  });

  it("does not read a source that bills when nobody asked for the figures", async () => {
    const billed = createPostgresConnector();
    const registry = createConnectorRegistry();
    registry.register({
      ...billed,
      manifest: {
        ...billed.manifest,
        capabilities: [...billed.manifest.capabilities, "async_jobs"],
      },
    });
    const document = await edited(withLines);
    const question = { measures: ["cuantas"] };
    const error = await failure(preview(ana, document, question, { registry, unasked: true }));
    expect(error.details.reason).toBe("nothing_kept");
    // Where reading does not cost, it answers although nobody asked.
    expect((await preview(ana, document, question, { unasked: true })).rows).toHaveLength(1);
  });

  it("goes through its route with the session of whoever edits", async () => {
    route.userId = ana.userId;
    const send = async (body: Record<string, unknown>) => {
      const response = await previewRoute.POST(
        new Request("http://mixto.test/api", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ slug, modelId }) },
      );
      return { status: response.status, json: await response.json() };
    };
    const document = await edited(withLines);
    const { status, json } = await send({ document, measures: ["cuantas"], unasked: true });
    expect(status).toBe(200);
    expect(json).toMatchObject({ columns: [{ name: "cuantas" }], saved: null });
    // Without a document it does not answer with what is published.
    expect((await send({ measures: ["venta"] })).status).toBe(400);
  });
});

describe("una columna protegida", () => {
  it("no llega a quien no puede ver datos sensibles, y sí a quien puede", async () => {
    const lines = await db
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), eq(dataset.name, "Líneas")));
    const datasetId = String(lines[0]?.id);
    const access = (columns: { column: string; class: "sensitive" }[]) =>
      setDatasetAccess({ db }, ana, { workspaceId, datasetId, rows: [], columns });
    await access([{ column: "importe_neto", class: "sensitive" }]);
    try {
      const whole = await ask(ana, { measures: ["venta"] });
      expect(Number(whole.rows[0]?.[0])).toBeGreaterThan(0);
      const limited = await ask(beto, { measures: ["venta"] });
      expect(limited.rows.flat().filter((value) => value !== null)).toEqual([]);
      expect(limited.notices.map((notice) => notice.code)).toContain("restricted");
      // The agent of whoever can does not receive it either (ADR 0271).
      const agent = { origin: "agent", agentOutput: "rows" } as const;
      const received = await ask(ana, { measures: ["venta"] }, modelId, agent);
      expect(received.rows.flat().filter((value) => value !== null)).toEqual([]);
      expect(received.notices.map((notice) => notice.code)).toContain("restricted");
    } finally {
      await access([]);
    }
  });
});

describe("un agente", () => {
  it("recibe la respuesta de un modelo solo si la conexión le da filas (ADR 0271)", async () => {
    const question = { measures: ["venta"] };
    const person = await ask(ana, question);
    const as = (agentOutput?: "structure" | "aggregates" | "rows") =>
      ask(ana, question, modelId, { origin: "agent", ...(agentOutput ? { agentOutput } : {}) });
    expect((await as("rows")).rows).toEqual(person.rows);
    // Its figures do not go through the rule of one-row groups: they count as rows.
    for (const level of ["aggregates", "structure", undefined] as const) {
      expect((await failure(as(level))).details.reason).toBe("agent_output_restricted");
    }
  });
});

describe("el calendario no muestra una fecha que no se puede ver", () => {
  /** The same question a screen would ask: through the route, with the person's session. */
  async function post(actor: Actor, id: string, question: Record<string, unknown>) {
    route.userId = actor.userId;
    const response = await queryRoute.POST(
      new Request("http://mixto.test/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(question),
      }),
      { params: Promise.resolve({ slug, modelId: id }) },
    );
    return { status: response.status, json: await response.json() };
  }

  it("ni al cortar ni al filtrar por una columna del calendario, por la ruta", async () => {
    const found = await db
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), eq(dataset.name, "Líneas")));
    const lines = String(found[0]?.id);
    const calendar = await publishedDataset("Calendario", "select * from ref.calendario", {
      parameters: [],
      columns: columnsOf("calendario"),
      references: [],
      summaryOf: null,
    });
    const dated = await publishedModelOf("Ventas por día", {
      schemaVersion: 2,
      tables: {
        lineas: {
          kind: "rows",
          datasetId: lines,
          key: ["venta_id", "linea"],
          date: { column: "fecha_negocio", kind: "local", grain: "day" },
        },
        calendario: { kind: "rows", datasetId: calendar, key: ["fecha"] },
      },
      relations: {},
      dimensions: { dia: { table: "calendario", column: "fecha" } },
      hierarchies: {},
      time: {
        dimension: "fecha",
        zone: "Etc/UTC",
        weekStart: 1,
        yearStartMonth: 1,
        calendar: { table: "calendario", dayColumn: "fecha", levels: [] },
      },
      measures: {
        venta: {
          table: "lineas",
          value: { kind: "aggregate", agg: "sum", column: "importe_neto" },
          format: { kind: "currency", currency: { kind: "fixed", currency: "XAA" } },
        },
      },
      openTables: [],
    });
    const byDay = { measures: ["venta"], by: [{ dimension: "dia" }] };
    const oneDay = {
      measures: ["venta"],
      filters: [{ field: "dia", op: "eq", value: "2026-08-01" }],
    };
    const days = async (actor: Actor) => {
      const answer = await post(actor, dated, byDay);
      expect(answer.status).toBe(200);
      return answer.json.rows.map((row: unknown[]) => row[0]);
    };
    // Without a policy, a non-owner sees the days.
    expect((await days(beto)).length).toBeGreaterThan(1);

    const close = (kind: "sensitive" | "hidden" | null) =>
      setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: lines,
        rows: [],
        columns: kind === null ? [] : [{ column: "fecha_negocio", class: kind }],
      });
    try {
      await close("sensitive");
      expect(await days(beto)).toEqual([null]);
      expect((await days(ana)).length).toBeGreaterThan(1);
      const filtered = await post(beto, dated, oneDay);
      expect(filtered.status).toBe(400);
      expect(filtered.json.error.details.problem).toBe("field_masked");

      await close("hidden");
      for (const question of [byDay, oneDay]) {
        const refused = await post(beto, dated, question);
        expect(refused.status).toBe(400);
        expect(refused.json.error.details.reason).toBe("unknown_name");
      }
    } finally {
      await close(null);
    }
  });

  it("compara con una regla guardada del espacio, sea de desplazar o de calendario", async () => {
    const found = await db
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), eq(dataset.name, "Líneas")));
    const column = (name: string): DatasetColumn => ({
      name,
      type: "date",
      label: null,
      format: null,
      decimals: null,
      currency: null,
      unit: null,
      role: "dimension",
    });
    // A calendar that says the same as going seven days back.
    const calendar = await publishedDataset(
      "Semana contra semana",
      `select d::date as fecha, (d - interval '7 days')::date as comparada
         from generate_series(date '2026-08-01', date '2026-08-31', interval '1 day') as g(d)`,
      {
        parameters: [],
        columns: [column("fecha"), column("comparada")],
        references: [],
        summaryOf: null,
      },
    );
    const dated = await publishedModelOf("Ventas comparadas", {
      schemaVersion: 2,
      tables: {
        lineas: {
          kind: "rows",
          datasetId: String(found[0]?.id),
          key: ["venta_id", "linea"],
          date: { column: "fecha_negocio", kind: "local", grain: "day" },
        },
      },
      relations: {},
      dimensions: {},
      hierarchies: {},
      time: { dimension: "fecha", zone: "Etc/UTC", weekStart: 1, yearStartMonth: 1 },
      measures: {
        venta: {
          table: "lineas",
          value: { kind: "aggregate", agg: "sum", column: "importe_neto" },
          format: { kind: "currency", currency: { kind: "fixed", currency: "XAA" } },
        },
      },
      openTables: [],
    });
    await createComparisonRule({ db }, ana, {
      workspaceId,
      name: "semana_atras",
      alignment: { kind: "shift", amount: 7, unit: "day" },
    });
    await createComparisonRule({ db }, ana, {
      workspaceId,
      name: "segun_calendario",
      alignment: {
        kind: "calendar",
        datasetId: calendar,
        dateColumn: "fecha",
        compareColumn: "comparada",
      },
    });
    const compared = (compare: Record<string, unknown>) => ({
      measures: ["venta"],
      filters: [{ field: "fecha", op: "between", value: ["2026-08-08", "2026-08-14"] }],
      compare,
    });

    const plain = await ask(ana, compared({ kind: "shift", amount: 7, unit: "day" }), dated);
    for (const name of ["semana_atras", "segun_calendario"]) {
      const answer = await ask(ana, compared({ kind: "rule", name }), dated);
      expect(figures(answer)).toEqual(figures(plain));
    }

    const unknown = await post(ana, dated, compared({ kind: "rule", name: "no_existe" }));
    expect(unknown.status).toBe(400);
    expect(unknown.json.error.details.reason).toBe("rule_not_found");

    // Whoever does not see part of the calendar does not compare with it, and is told it is because
    // of permission.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: calendar,
      rows: [],
      columns: [{ column: "comparada", class: "hidden" }],
    });
    const refused = await post(beto, dated, compared({ kind: "rule", name: "segun_calendario" }));
    expect(refused.status).toBe(403);
    expect(refused.json.error.details.problems?.[0]?.reason).toBe("calendar_forbidden");
  });
});

describe("un widget de una página que pregunta al modelo", () => {
  const pages = () => ({ db, widgets: mockRegistry(), reviewer: runner });
  const box = (y: number) => ({ x: 0, y, w: 12, h: 4 });
  const table = (id: string, y: number, modelData: Record<string, unknown>) => ({
    id,
    type: "table",
    typeVersion: 1,
    layout: { phone: box(y), tablet: box(y), desktop: box(y) },
    modelData: { model: "ventas", ...modelData },
    options: {},
  });
  const byRegion = {
    measures: ["venta"],
    by: [{ dimension: "region" }],
    slots: { rows: ["region"], values: ["venta"] },
  };
  const documentOf = (widgets: Record<string, unknown>[], id = modelId) => ({
    schemaVersion: 2,
    title: "Cifras",
    datasets: {},
    models: { ventas: { id } },
    variables: { zona: { type: "text", default: null } },
    widgets,
  });
  const newPage = (document: unknown) =>
    createPage(pages(), ana, {
      workspaceId,
      name: `Cifras ${uuidv7()}`,
      slug: `cifras-${uuidv7().slice(-12)}`,
      folder: null,
      document,
    });

  /** Publishes a page with these widgets and returns whoever asks for its data. */
  async function published(
    widgets: Record<string, unknown>[],
    { deps = makeDeps(), parallel = 4, model = modelId } = {},
  ) {
    const made = await newPage(documentOf(widgets, model));
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    return async (actor: Actor, variables: Record<string, unknown> = {}) => {
      const parts = await servePageData(
        pages(),
        actor,
        target,
        {
          versionId: made.version.id,
          widgets: widgets.map((widget) => String(widget.id)),
          variables,
          strict: true,
        },
        pageDataProvider(deps, actor, workspaceId, {
          parallel,
          registerDenied: () => undefined,
          runner,
        }),
      );
      const found = new Map<string, unknown>();
      for await (const part of parts) {
        found.set(
          part.widget,
          part.status === "ok"
            ? part.data.main.rows.map((row) => [row[0], Number(row[1])])
            : part.status === "error"
              ? part.code
              : part.status,
        );
      }
      return found;
    };
  }

  const expected = async (where = "true") =>
    (
      await oracle(
        `select s.region, sum(l.importe_neto) from ref.venta_lineas l
         left join ref.tiendas s on s.tienda_id = l.tienda_id where ${where} group by 1`,
      )
    )
      .map(([name, total]) => [name, Number(total)])
      .sort(byName);
  const sorted = (rows: unknown) => [...(rows as unknown[][])].sort(byName);

  it("da la misma cifra que preguntar al modelo, con los permisos de quien mira", async () => {
    const data = await published([
      table("w1", 0, byRegion),
      table("w2", 4, byRegion),
      table("w3", 8, {
        ...byRegion,
        filters: [{ field: "region", op: "eq", value: { kind: "variable", name: "zona" } }],
      }),
    ]);
    const whole = await data(ana);
    expect(sorted(whole.get("w1"))).toEqual(await expected());
    expect(whole.get("w2")).toEqual(whole.get("w1"));
    // With nothing chosen in the variable, the filter does not apply.
    expect(sorted(whole.get("w3"))).toEqual(await expected());
    const chosen = await data(ana, { zona: region });
    expect(chosen.get("w3")).toEqual(await expected(`s.region = '${region}'`));

    // Whoever only sees pages cannot ask the model, but can see the published one, and only with
    // what their policy leaves them: without a granted region no row reaches them.
    expect((await failure(ask(dario, { measures: ["venta"] }))).code).toBe("forbidden");
    expect((await data(dario)).get("w1")).toEqual([]);
    expect((await data(beto)).get("w1")).toEqual(await expected(`s.region = '${region}'`));
  });

  it("a page never asks for more at once than it may, whatever its questions ask for (ADR 0437)", async () => {
    // The source gives two turns and nobody waits: with one more, a widget would be left without its data.
    const deps = { ...makeDeps(), concurrency: { maxConcurrent: 2, maxWaiting: 0, maxWaitMs: 50 } };
    // The same rows under three names: the measure of each one is a statement of its own.
    const own = (await publishedDataModel(db, { workspaceId, modelId }))?.model ?? emptyDataModel();
    const { lineas } = own.tables;
    const { linea_tienda } = own.relations;
    const { venta } = own.measures;
    const names = ["una", "dos", "tres"];
    const each = (give: (name: string) => object) =>
      Object.fromEntries(names.map((name) => [name, give(name)]));
    const three = await publishedModelOf("Three times", {
      ...serializeDataModel(own),
      tables: { ...own.tables, ...each(() => ({ ...lineas })) },
      relations: { ...own.relations, ...each((name) => ({ ...linea_tienda, from: name })) },
      measures: { ...own.measures, ...each((name) => ({ ...venta, table: name })) },
    });
    const widgets = names.map((name, at) => {
      const measures = [name, ...names.filter((other) => other !== name).slice(at % 2)];
      return table(`w${at}`, at * 4, {
        ...byRegion,
        measures,
        slots: { rows: ["region"], values: measures },
      });
    });
    const data = await (await published(widgets, { deps, parallel: 2, model: three }))(ana);
    expect([...data.keys()].sort()).toEqual(["w0", "w1", "w2"]);
    for (const [widget, rows] of data) expect(Array.isArray(rows), `${widget}: ${rows}`).toBe(true);
  });

  it("says which pages ask for each measure, and does not name one that cannot be seen", async () => {
    const model = await publishedModelOf("Used by pages", {
      ...serializeDataModel(
        (await publishedDataModel(db, { workspaceId, modelId }))?.model ?? emptyDataModel(),
      ),
    });
    const target = { workspaceId, modelId: model };
    const counted = { ...byRegion, measures: ["venta", "primeras"] };
    expect((await pagesOfModel({ db }, ana, target)).pages).toEqual([]);

    const draft = await newPage(documentOf([table("w1", 0, byRegion)], model));
    const seen = await newPage(
      documentOf([table("w1", 0, byRegion), table("w2", 4, counted)], model),
    );
    await publishPageVersion(pages(), ana, {
      workspaceId,
      pageId: seen.page.id,
      versionId: seen.version.id,
    });
    const own = await pagesOfModel({ db }, ana, target);
    expect(own.complete).toBe(true);
    expect(own.pages.toSorted((a, b) => a.measures.length - b.measures.length)).toEqual([
      { id: draft.page.id, name: draft.page.name, measures: ["venta"] },
      { id: seen.page.id, name: seen.page.name, measures: ["venta", "primeras"] },
    ]);
    // Whoever only sees what is published learns that something else uses it, not what.
    const others = (await pagesOfModel({ db }, dario, target)).pages;
    expect(others.map((one) => one.name).sort()).toEqual(["", seen.page.name]);

    const answered = async (actor: Actor) => {
      route.userId = actor.userId;
      const response = await pagesRoute.GET(new Request("http://mixto.test/api"), {
        params: Promise.resolve({ slug, modelId: model }),
      });
      return { status: response.status, json: await response.json() };
    };
    expect(await answered(ana)).toEqual({ status: 200, json: own });
    // Whoever cannot work with the model is not told which pages use it.
    expect((await answered(dario)).status).toBe(403);

    await deletePage(pages(), ana, { workspaceId, pageId: draft.page.id });
    expect((await pagesOfModel({ db }, ana, target)).pages).toHaveLength(1);
  });

  describe("a column that a published page draws, and no longer arrives", () => {
    const columns = (...names: string[]): DatasetDefinition => ({
      parameters: [],
      columns: names.map((name) => plainColumn(name, name === "place" ? "text" : "integer")),
      references: [],
      summaryOf: null,
    });

    /** Three tables: a metric of the model over `degrees`, one without it, and the dataset itself. */
    async function board() {
      const readings = await publishedDataset(
        `Readings ${uuidv7()}`,
        "select * from (values (1, 'North', 7), (2, 'South', 9)) as r (id, place, degrees)",
        columns("id", "place", "degrees"),
      );
      const model = await publishedModelOf(`Readings ${uuidv7()}`, {
        schemaVersion: 1,
        tables: { readings: { kind: "rows", datasetId: readings, key: ["id"] } },
        relations: {},
        dimensions: { place: { table: "readings", column: "place" } },
        hierarchies: {},
        measures: {
          count: { table: "readings", value: { kind: "aggregate", agg: "count_rows" } },
          warmest: {
            table: "readings",
            value: { kind: "aggregate", agg: "max", column: "degrees" },
            label: "Warmest day",
          },
        },
        openTables: [],
      });
      const asked = (measure: string) => ({
        measures: [measure],
        by: [{ dimension: "place" }],
        slots: { rows: ["place"], values: [measure] },
      });
      const { modelData: _none, ...plain } = table("direct", 8, {});
      const direct = {
        ...plain,
        data: {
          dataset: "readings",
          params: {},
          shape: {
            groupBy: ["place"],
            measures: [{ name: "top", agg: "max", field: "degrees" }],
          },
          slots: { rows: ["place"], values: ["top"] },
        },
      };
      const made = await newPage({
        ...documentOf(
          [table("gone", 0, asked("warmest")), table("kept", 4, asked("count"))],
          model,
        ),
        widgets: [table("gone", 0, asked("warmest")), table("kept", 4, asked("count")), direct],
        datasets: { readings: { id: readings } },
      });
      const target = { workspaceId, pageId: made.page.id };
      await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });

      /** What each table says: that it is fine, or why not and, if it is named, what is missing. */
      const read = async (actor: Actor, naming: boolean) => {
        const provider = pageDataProvider(makeDeps(), actor, workspaceId, {
          parallel: 4,
          registerDenied: () => undefined,
          runner,
          naming,
        });
        const ask = {
          versionId: made.version.id,
          widgets: ["gone", "kept", "direct"],
          variables: {},
          strict: true,
        };
        const found: Record<string, unknown> = {};
        for await (const part of await servePageData(pages(), actor, target, ask, provider)) {
          const notices = part.status === "ok" ? (part.notices ?? []) : [];
          found[part.widget] =
            part.status === "error"
              ? [part.cause ?? part.code, part.field ?? null]
              : [part.status, ...notices].join(": ");
        }
        return found;
      };
      return { readings, read };
    }

    const FINE = { gone: "ok", kept: "ok", direct: "ok" };
    const UNNAMED = {
      gone: ["missing_field", null],
      kept: "ok",
      direct: ["missing_field", null],
    };
    /** By the name the page already asks for it with: the column behind a metric is not said. */
    const NAMED = {
      gone: ["missing_field", "Warmest day"],
      kept: "ok",
      direct: ["missing_field", "degrees"],
    };

    it("says so only where it was used, and names it only to whoever edits the page", async () => {
      const { readings, read } = await board();
      expect(await read(ana, true)).toEqual(FINE);

      const target = { workspaceId, datasetId: readings };
      const draft = await openDraft({ db }, ana, target);
      await saveDraft({ db }, ana, {
        ...target,
        query: "select * from (values (1, 'North'), (2, 'South')) as r (id, place)",
        definition: columns("id", "place"),
        expectedRevision: draft.revision,
      });
      await saveVersion({ db }, ana, { ...target, publish: true });
      expect(await read(ana, false)).toEqual(UNNAMED);
      expect(await read(ana, true)).toEqual(NAMED);
    });

    it("says no more to whoever edits the page and is not allowed to see it", async () => {
      const { readings, read } = await board();
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: readings,
        rows: [],
        columns: [{ column: "degrees", class: "hidden" }],
      });
      // The metric comes out empty, as always with a restriction, and says nothing of the column.
      const hidden = { gone: "ok: restricted", kept: "ok" };
      expect(await read(beto, false)).toEqual({ ...hidden, direct: UNNAMED.direct });
      // The name is the one written in the page Beto edits, the same as if the column had left.
      expect(await read(beto, true)).toEqual({ ...hidden, direct: NAMED.direct });
    });
  });

  /**
   * Made-up movements by category. One category is the empty text and another one is missing: they
   * are not the same.
   */
  describe("with an empty-text category and a missing one", () => {
    let categories: string;

    beforeAll(async () => {
      const movements = await publishedDataset(
        "Movements by category",
        `select * from (values (1, '', 10), (2, 'A', 20), (3, 'B', 30), (4, 'C', 40),
           (5, null, 50)) as m (id, category, amount)`,
        {
          parameters: [],
          columns: (
            [
              ["id", "integer"],
              ["category", "text"],
              ["amount", "integer"],
            ] as const
          ).map(([name, type]) => ({
            name,
            type,
            label: null,
            format: null,
            decimals: null,
            currency: null,
            unit: null,
            role: "dimension" as const,
          })),
          references: [],
          summaryOf: null,
        },
      );
      categories = await publishedModelOf("Categories", {
        schemaVersion: 1,
        tables: { movements: { kind: "rows", datasetId: movements, key: ["id"] } },
        relations: {},
        dimensions: {
          category: { table: "movements", column: "category" },
          code: { table: "movements", column: "id" },
        },
        hierarchies: {},
        measures: {
          total: { table: "movements", value: { kind: "aggregate", agg: "sum", column: "amount" } },
        },
        openTables: [],
      });
    });

    /** Publishes a page with these widgets and returns their parts for some variables. */
    async function parts(widgets: Record<string, unknown>[]) {
      const made = await newPage(documentOf(widgets, categories));
      const target = { workspaceId, pageId: made.page.id };
      await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
      return async (variables: Record<string, unknown> = {}) => {
        const served = await servePageData(
          pages(),
          ana,
          target,
          {
            versionId: made.version.id,
            widgets: widgets.map((widget) => String(widget.id)),
            variables,
            strict: true,
          },
          pageDataProvider(makeDeps(), ana, workspaceId, {
            parallel: 4,
            registerDenied: () => undefined,
            runner,
          }),
        );
        const found = new Map<string, WidgetDataPart>();
        for await (const part of served) {
          found.set(part.widget, part);
        }
        return found;
      };
    }

    /** The results, when every widget has one. */
    async function results(widgets: Record<string, unknown>[]) {
      const read = await parts(widgets);
      return async (variables?: Record<string, unknown>) =>
        new Map(
          [...(await read(variables))].map(([id, part]) => {
            if (part.status !== "ok") throw new Error(`${id}: ${JSON.stringify(part)}`);
            return [id, part.data.main] as const;
          }),
        );
    }

    const total = {
      measures: ["total"],
      by: [{ dimension: "category" }],
      slots: { rows: ["category"], values: ["total"] },
    };
    const filtered = (op: string, value?: unknown) => ({
      ...total,
      filters: [{ field: "category", op, ...(value === undefined ? {} : { value }) }],
    });
    const literal = (value: unknown) => ({ kind: "value", value });
    /** What the categories a widget received add up to, or `null` if it received none. */
    const sum = (result: WidgetResult | undefined) =>
      result === undefined || result.rows.length === 0
        ? null
        : result.rows.reduce((all, row) => all + Number(row[1]), 0);

    it("applies a written empty text in the comparisons of a text", async () => {
      const cases: [string, unknown, number][] = [
        ["eq", "", 10],
        ["ne", "", 90],
        ["in", [""], 10],
        ["not_in", [""], 90],
      ];
      const data = await results(
        cases.map(([op, value], i) => table(`w${i}`, i * 4, filtered(op, literal(value)))),
      );
      const found = await data();
      expect(cases.map(([op], i) => [op, sum(found.get(`w${i}`))])).toEqual(
        cases.map(([op, , expected]) => [op, expected]),
      );
    });

    it("refuses what a model cannot compare instead of leaving the filter out", async () => {
      const onCode = (op: string, value: unknown) => ({
        ...total,
        filters: [{ field: "code", op, value: literal(value) }],
      });
      const cases = [
        // A model has no order of texts, whatever the value.
        ...["gt", "gte", "lt", "lte"].map((op) => filtered(op, literal(""))),
        filtered("between", literal(["", ""])),
        // The empty text is not a number.
        ...["eq", "ne", "gt", "gte", "lt", "lte"].map((op) => onCode(op, "")),
      ];
      const read = await parts(cases.map((data, i) => table(`w${i}`, i * 4, data)));
      const found = await read();
      expect(cases.map((_, i) => found.get(`w${i}`))).toMatchObject(
        cases.map(() => ({ status: "error", code: "validation_failed" })),
      );
    });

    it("tells a written empty text from a variable with nothing chosen and from null", async () => {
      // All in one page: none of them may be answered with the question of another.
      const data = await results([
        table("written", 0, filtered("eq", literal(""))),
        table("variable", 4, filtered("eq", { kind: "variable", name: "zona" })),
        table("missing", 8, filtered("is_null")),
        table("none", 12, total),
      ]);
      const read = async (variables?: Record<string, unknown>) => {
        const found = await data(variables);
        return ["written", "variable", "missing", "none"].map((id) => sum(found.get(id)));
      };
      expect(await read()).toEqual([10, 150, 50, 150]);
      expect(await read({ zona: null })).toEqual([10, 150, 50, 150]);
      // An empty text control is nothing chosen.
      expect(await read({ zona: "" })).toEqual([10, 150, 50, 150]);
      expect(await read({ zona: "A" })).toEqual([10, 20, 50, 150]);
    });

    it("says how many groups there were before the limit", async () => {
      const top = (count: number, rest: boolean) => ({
        ...total,
        sort: [{ field: "total", direction: "desc" }],
        limit: { count, rest },
      });
      const data = await results([
        table("cut", 0, top(1, false)),
        table("rest", 4, top(1, true)),
        table("exact", 8, top(5, true)),
        table("wide", 12, top(100, false)),
        table("nothing", 16, { ...top(1, true), ...filtered("eq", literal("Z")) }),
        table("single", 20, { ...top(1, true), ...filtered("eq", literal("")) }),
      ]);
      const found = await data();
      const shape = (id: string) => {
        const result = found.get(id);
        return [result?.rows.length, result?.restRow, result?.rowsBeforeLimit, result?.truncated];
      };
      expect(shape("cut")).toEqual([1, null, 5, false]);
      expect(shape("rest")).toEqual([2, 1, 5, false]);
      expect(shape("exact")).toEqual([5, null, 5, false]);
      expect(shape("wide")).toEqual([5, null, 5, false]);
      expect(shape("nothing")).toEqual([0, null, 0, false]);
      expect(shape("single")).toEqual([1, null, 1, false]);
    });
  });

  it("dice qué cifras salen de una división, para escribirlas cortas", () => {
    const measure = (agg: "sum" | "avg") => ({
      table: "lineas",
      value: { kind: "aggregate" as const, agg, column: "importe_neto" },
    });
    const model: DataModel = {
      ...emptyDataModel(),
      measures: { venta: measure("sum"), ticket: measure("avg") },
    };
    const names = ["venta", "ticket"];
    const result = modelResult(
      model,
      {
        // The engine knows it: a measure may name others, and a column may be calculated.
        columns: names.map((name) => ({
          name,
          role: "measure",
          type: "decimal",
          format: "plain",
          decimals: 1,
          ...(name === "ticket" ? { divided: true as const } : {}),
        })),
        rows: [],
        restRow: null,
        rowsBeforeLimit: 0,
        comparison: null,
        notices: [],
      },
      { values: names },
    );
    expect(result.columns.map((column) => column.divided ?? false)).toEqual([false, true]);
    // The shape the response brings is the one the widget uses.
    expect(result.columns.map(({ format, decimals }) => [format, decimals])).toEqual([
      ["plain", 1],
      ["plain", 1],
    ]);
  });

  it("says whether all that the other period had is in some row (ADR 0471)", () => {
    const model: DataModel = {
      ...emptyDataModel(),
      measures: {
        venta: {
          table: "lineas",
          value: { kind: "aggregate", agg: "sum", column: "importe_neto" },
        },
      },
    };
    const complete = (
      level: string | null,
      left: readonly string[],
      more: Partial<Parameters<typeof modelResult>[1]> = {},
    ) => {
      const sale = { name: "venta", role: "measure", type: "decimal" } as const;
      const result = modelResult(
        model,
        {
          columns: [
            level === null
              ? { name: "marca", role: "dimension", type: "text" }
              : { name: "fecha", role: "dimension", type: "date", level },
            sale,
            { ...sale, part: "comparison" },
          ],
          rows: [["2026-02-01", "1", "2"]],
          restRow: null,
          rowsBeforeLimit: 1,
          comparison: {
            against: "shift",
            shift: { amount: 1, unit: "month" },
            current: { from: "2026-02-01", to: "2026-02-28" },
            compared: { from: "2026-01-01", to: "2026-01-31" },
            inProgress: false,
            unpaired: { current: [], compared: left },
          },
          notices: [],
          ...more,
        },
        { value: ["venta"] },
      );
      const { comparison } = result;
      return comparison && !("failed" in comparison) ? comparison.complete : "failed";
    };
    const left = ["2026-01-29", "2026-01-30", "2026-01-31"];
    // Three days of January are in no day of February, and they are in the month and in each brand.
    expect(complete("day", left)).toBe(false);
    expect(complete("week", left)).toBe(false);
    expect(complete("month", left)).toBe(true);
    expect(complete(null, left)).toBe(true);
    expect(complete("day", [])).toBe(true);
    // With rows left out nobody knows what they had; with the one that gathers them, it is there.
    expect(complete(null, [], { rowsBeforeLimit: 9 })).toBeUndefined();
    expect(complete(null, [], { rowsBeforeLimit: 9, restRow: 0 })).toBe(true);
  });

  describe("compared with another period, and only with a set (ADR 0430 and 0431)", () => {
    const SEPTEMBER = ["2026-09-01", "2026-09-30"] as const;
    const AUGUST = ["2026-08-01", "2026-08-31"] as const;
    const oneMonth = { kind: "shift", amount: 1, unit: "month" };
    let dated: string;
    /** A store that opened in September: it has nothing in August. */
    let newStore: string;

    beforeAll(async () => {
      newStore = String((await oracle("select min(tienda_id) from ref.venta_lineas"))[0]?.[0]);
      const lines = await publishedDataset(
        "Lines with a new store",
        `select * from ref.venta_lineas
         where not (tienda_id = '${newStore}' and fecha_negocio < '2026-09-01')`,
        {
          parameters: [],
          columns: columnsOf("venta_lineas"),
          references: [],
          summaryOf: null,
        },
      );
      const sum = (column: string, more: Record<string, unknown> = {}) => ({
        table: "lineas",
        value: { kind: "aggregate", agg: "sum", column },
        ...more,
      });
      dated = await publishedModelOf("Compared on a page", {
        schemaVersion: 3,
        tables: {
          lineas: {
            kind: "rows",
            datasetId: lines,
            key: ["venta_id", "linea"],
            date: { column: "fecha_negocio", kind: "local", grain: "day" },
          },
          tiendas: { kind: "rows", datasetId: stores, key: ["tienda_id"] },
        },
        relations: {
          linea_tienda: {
            from: "lineas",
            to: "tiendas",
            on: [{ from: "tienda_id", to: "tienda_id" }],
            cardinality: "many_to_one",
            default: true,
          },
        },
        dimensions: {
          region: { table: "tiendas", column: "region" },
          tienda: { table: "lineas", column: "tienda_id" },
        },
        hierarchies: {},
        time: { dimension: "fecha", zone: "Etc/UTC", weekStart: 1, yearStartMonth: 1 },
        sets: { comparables: { dimension: "tienda", has: "lineas" } },
        measures: {
          venta: sum("importe_neto"),
          unidades: sum("unidades"),
          lineas: { table: "lineas", value: { kind: "aggregate", agg: "count_rows" } },
          ventas: {
            table: "lineas",
            value: { kind: "aggregate", agg: "count_distinct", column: "venta_id" },
          },
          sube: {
            value: {
              kind: "formula",
              formula: { kind: "call", fn: "change", args: [{ kind: "measure", name: "venta" }] },
            },
          },
        },
        openTables: [],
      });
    });

    const asked = (more: Record<string, unknown>) => ({
      measures: ["venta"],
      by: [{ dimension: "region" }],
      filters: [{ field: "fecha", op: "between", value: { kind: "value", value: [...SEPTEMBER] } }],
      slots: { rows: ["region"], values: ["venta"] },
      ...more,
    });
    const publish = async (modelData: Record<string, unknown>) => {
      const made = await createPage(pages(), ana, {
        workspaceId,
        name: `Compared ${uuidv7()}`,
        slug: `compared-${uuidv7().slice(-12)}`,
        folder: null,
        document: {
          ...documentOf([table("w1", 0, modelData)], dated),
          schemaVersion: 9,
          measures: {},
          variables: {
            contra: { type: "comparison", default: null },
            universo: { type: "choice", default: null },
            dias: { type: "date_range", default: null },
            cifra: {
              type: "field",
              default: "venta",
              choices: [
                { field: "venta" },
                { field: "unidades", label: "Pieces" },
                { field: "sube" },
              ],
            },
            tres: {
              type: "field",
              default: "venta",
              choices: [{ field: "venta" }, { field: "unidades" }, { field: "ventas" }],
            },
          },
        },
      });
      const target = { workspaceId, pageId: made.page.id };
      await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
      return { target, versionId: made.version.id };
    };
    const open = async (
      { target, versionId }: Awaited<ReturnType<typeof publish>>,
      variables: Record<string, unknown> = {},
      actor: Actor = ana,
      widgets = pages().widgets,
    ) => {
      const parts = await servePageData(
        { ...pages(), widgets },
        actor,
        target,
        { versionId, widgets: ["w1"], variables, strict: true },
        pageDataProvider(makeDeps(), actor, workspaceId, {
          parallel: 4,
          registerDenied: () => undefined,
          runner,
        }),
      );
      for await (const part of parts) {
        if (part.status === "ok") return part.data;
        throw new Error(JSON.stringify(part));
      }
      throw new Error("The widget has no data");
    };
    const sums = async ([from, to]: readonly [string, string], where = "true") =>
      new Map(
        (
          await oracle(
            `select s.region, sum(l.importe_neto) from ref.venta_lineas l
             left join ref.tiendas s on s.tienda_id = l.tienda_id
             where not (l.tienda_id = '${newStore}' and l.fecha_negocio < '2026-09-01')
               and l.fecha_negocio between '${from}' and '${to}' and ${where} group by 1`,
          )
        ).map(([name, total]) => [name, Number(total)] as const),
      );
    const read = (data: Awaited<ReturnType<typeof open>>) => {
      const { comparison } = data.main;
      if (comparison === undefined || "failed" in comparison)
        throw new Error("It was not compared");
      const now = new Map(data.main.rows.map(([name, value]) => [name, Number(value)]));
      const before = new Map(
        data.main.rows.map(([name], at) => [name, Number(comparison.values[at]?.[0])]),
      );
      return { comparison, now, before };
    };

    it("brings the figure of the other period beside each row, and no column of its own", async () => {
      const data = await open(await publish(asked({ compare: { against: oneMonth } })));
      const { comparison, now, before } = read(data);
      expect(data.main.columns.map((one) => one.name)).toEqual(["region", "venta"]);
      expect(data.main.rows.every((row) => row.length === 2)).toBe(true);
      expect(now).toEqual(await sums(SEPTEMBER));
      // The sales without a store are all of September: in August they add up to zero.
      expect(before).toEqual(new Map([[null, 0], ...(await sums(AUGUST))]));
      expect(comparison).toMatchObject({
        against: { kind: "shift" },
        measures: ["venta"],
        periods: {
          current: { from: SEPTEMBER[0], to: SEPTEMBER[1] },
          comparison: { from: AUGUST[0], to: AUGUST[1] },
          inProgress: false,
        },
      });
    });

    it("gives each person the two periods of the rows they see", async () => {
      const page = await publish(asked({ compare: { against: oneMonth } }));
      for (const actor of [beto, elena]) {
        const { now, before } = read(await open(page, {}, actor));
        expect(now).toEqual(await sums(SEPTEMBER, `s.region = '${region}'`));
        expect(before).toEqual(await sums(AUGUST, `s.region = '${region}'`));
      }
      expect((await open(page, {}, dario)).main.rows).toEqual([]);
    });

    it("a control says against what and with which set, and with nothing chosen neither goes", async () => {
      const page = await publish(
        asked({
          compare: { against: { kind: "variable", name: "contra" } },
          sets: [{ kind: "variable", name: "universo" }],
        }),
      );
      const plain = await open(page);
      expect(plain.main).not.toHaveProperty("comparison");
      expect(new Map(plain.main.rows.map(([name, value]) => [name, Number(value)]))).toEqual(
        await sums(SEPTEMBER),
      );
      const { now, before } = read(await open(page, { contra: oneMonth, universo: "comparables" }));
      const old = `l.tienda_id <> '${newStore}'`;
      const both = `${old} and l.tienda_id in (
        select tienda_id from ref.venta_lineas where fecha_negocio between '${SEPTEMBER[0]}' and '${SEPTEMBER[1]}'
        intersect
        select tienda_id from ref.venta_lineas where fecha_negocio between '${AUGUST[0]}' and '${AUGUST[1]}')`;
      expect(now).toEqual(await sums(SEPTEMBER, both));
      expect(before).toEqual(await sums(AUGUST, both));
      expect(now).not.toEqual(await sums(SEPTEMBER));
    });

    it("the whole that is asked for is compared with the same as its parts (ADR 0463)", async () => {
      // How many different tickets there were: whoever gets the rows cannot add them up.
      const tickets = async ([from, to]: readonly [string, string]) =>
        Number(
          (
            await oracle(
              `select count(distinct venta_id) from ref.venta_lineas
               where not (tienda_id = '${newStore}' and fecha_negocio < '2026-09-01')
                 and fecha_negocio between '${from}' and '${to}'`,
            )
          )[0]?.[0],
        );
      const counted = { measures: ["ventas"], slots: { rows: ["region"], values: ["ventas"] } };
      const withParts = mockRegistry({ table: { all: {} } });
      const page = await publish(asked({ ...counted, compare: { against: oneMonth } }));
      const { wholes, main } = await open(page, {}, ana, withParts);
      expect(Number(wholes?.all?.rows[0]?.[0])).toBe(await tickets(SEPTEMBER));
      expect(wholes?.all?.comparison).toMatchObject({
        against: { kind: "shift" },
        measures: ["ventas"],
        periods: { comparison: { from: AUGUST[0], to: AUGUST[1] } },
      });
      const before = wholes?.all?.comparison;
      if (before === undefined || "failed" in before) throw new Error("It was not compared");
      expect(Number(before.values[0]?.[0])).toBe(await tickets(AUGUST));
      expect(main).toHaveProperty("comparison");

      // Against another of its measures too, and with nothing to compare with, it is only the figure.
      const other = await open(
        await publish(
          asked({
            measures: ["ventas", "unidades"],
            slots: { rows: ["region"], values: ["ventas", "unidades"] },
            compare: { against: { kind: "measure", field: "unidades" } },
          }),
        ),
        {},
        ana,
        withParts,
      );
      expect(other.wholes?.all?.comparison).toMatchObject({
        against: { kind: "measure", field: "unidades" },
        measures: ["ventas"],
        values: [[other.wholes?.all?.rows[0]?.[1]]],
      });
      const plain = await open(await publish(asked(counted)), {}, ana, withParts);
      expect(plain.wholes?.all).not.toHaveProperty("comparison");
    });

    it("one that is not compared shows the same stores as the one next to it (ADR 0467)", async () => {
      const sets = [{ kind: "value", value: "comparables" }];
      const contra = { kind: "variable", name: "contra" };
      const chosen = { contra: oneMonth };
      const beside = await publish(asked({ compare: { against: contra }, sets }));
      const { now } = read(await open(beside, chosen));
      const alone = await open(
        await publish(asked({ sets, setsPeriod: { against: contra } })),
        chosen,
      );
      expect(alone.main).not.toHaveProperty("comparison");
      const figures = new Map(alone.main.rows.map(([name, value]) => [name, Number(value)]));
      expect(figures).toEqual(now);
      expect(figures).not.toEqual(await sums(SEPTEMBER));
    });

    it("one that shows all its history is of the stores of the days chosen above (ADR 0467)", async () => {
      const sets = [{ kind: "value", value: "comparables" }];
      const setsPeriod = {
        during: { kind: "variable", name: "dias" },
        against: { kind: "variable", name: "contra" },
      };
      const { filters: _days, ...history } = asked({ sets, setsPeriod }) as Record<string, unknown>;
      const page = await publish(history as never);
      const figures = async (variables: Record<string, unknown>) =>
        new Map((await open(page, variables)).main.rows.map(([name, n]) => [name, Number(n)]));
      const dias = { kind: "fixed", from: SEPTEMBER[0], to: SEPTEMBER[1] };
      const always = ["2000-01-01", "2100-01-01"] as const;
      const chosen = await figures({ contra: oneMonth, dias });
      const both = `l.tienda_id <> '${newStore}' and l.tienda_id in (
        select tienda_id from ref.venta_lineas where fecha_negocio between '${SEPTEMBER[0]}' and '${SEPTEMBER[1]}'
        intersect
        select tienda_id from ref.venta_lineas where fecha_negocio between '${AUGUST[0]}' and '${AUGUST[1]}')`;
      expect(chosen).toEqual(await sums(always, both));
      // With nothing chosen in either, whoever ever sold is in.
      expect(await figures({})).toEqual(await sums(always, "l.tienda_id is not null"));
      expect(await figures({})).not.toEqual(chosen);
    });

    it("a saved rule of its sets has to exist, and one that is compared too", async () => {
      const against = { kind: "rule", name: "nobody_saved_it" };
      for (const key of ["compare", "setsPeriod"]) {
        const details = (await failure(publish(asked({ [key]: { against } })))).details;
        expect(details.problems).toEqual([
          expect.objectContaining({
            path: `/widgets/0/modelData/${key}/against/name`,
            reason: "unknown_comparison_rule",
          }),
        ]);
      }
    });

    it("against another of its measures, without another period", async () => {
      const data = await open(
        await publish(
          asked({
            measures: ["venta", "unidades"],
            slots: { rows: ["region"], values: ["venta", "unidades"] },
            compare: { against: { kind: "measure", field: "unidades" } },
          }),
        ),
      );
      expect(data.main.comparison).toEqual({
        against: { kind: "measure", field: "unidades" },
        periods: null,
        measures: ["venta"],
        values: data.main.rows.map((row) => [row[2]]),
      });
    });

    it("if the other period cannot be read, the figures arrive and only the comparison fails", async () => {
      const calendar = await publishedDataset(
        "Calendar of a page",
        `select d::date as day, (d - interval '28 days')::date as before
         from generate_series(date '2026-09-01', date '2026-09-30', interval '1 day') as g(d)`,
        {
          parameters: [],
          columns: [plainColumn("day", "date"), plainColumn("before", "date")],
          references: [],
          summaryOf: null,
        },
      );
      await createComparisonRule({ db }, ana, {
        workspaceId,
        name: "four_weeks",
        alignment: {
          kind: "calendar",
          datasetId: calendar,
          dateColumn: "day",
          compareColumn: "before",
        },
      });
      const page = await publish(
        asked({ compare: { against: { kind: "rule", name: "four_weeks" } } }),
      );
      const { comparison, before } = read(await open(page));
      expect(comparison.against).toEqual({ kind: "calendar" });
      expect(before).toEqual(await sums(["2026-08-04", "2026-09-02"]));
      const counted = await publish(
        asked({
          measures: ["ventas"],
          slots: { rows: ["region"], values: ["ventas"] },
          compare: { against: { kind: "rule", name: "four_weeks" } },
        }),
      );

      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: calendar,
        rows: [],
        columns: [{ column: "before", class: "hidden" }],
      });
      const data = await open(page, {}, beto);
      expect(data.main.comparison).toEqual({ failed: true, cause: "no_access" });
      expect(new Map(data.main.rows.map(([name, value]) => [name, Number(value)]))).toEqual(
        await sums(SEPTEMBER, `s.region = '${region}'`),
      );
      // Its whole was asked for along with it, supposing it was going to be compared (ADR 0481).
      const withParts = mockRegistry({ table: { all: {} } });
      const { main, wholes } = await open(counted, {}, beto, withParts);
      expect(main.comparison).toEqual({ failed: true, cause: "no_access" });
      expect(wholes?.all?.rows[0]?.[0]).toBe(main.rows[0]?.[1]);
      expect(wholes?.all).not.toHaveProperty("comparison");
    });

    it("orders by what changed and keeps the ones that grew the most", async () => {
      const sort = [{ field: "venta", direction: "desc", part: "change" }];
      const limited = await open(
        await publish(
          asked({ compare: { against: oneMonth }, sort, limit: { count: 2, rest: false } }),
        ),
      );
      const [now, before] = [await sums(SEPTEMBER), await sums(AUGUST)];
      const grown = [...now]
        .filter(([name]) => before.has(name))
        .map(([name, value]) => [name, value / (before.get(name) ?? 0) - 1] as const)
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);
      expect(limited.main.rows.map(([name]) => name)).toEqual(grown.slice(0, 2));
    });

    it("asks only for the measure a variable chose, and calls it what its choice says (ADR 0438)", async () => {
      const cifra = { kind: "variable", name: "cifra" };
      const page = await publish(
        asked({
          measures: ["venta", "unidades", "sube"],
          slots: { rows: ["region"], values: [cifra] },
          compare: { against: oneMonth },
          sort: [{ field: cifra, direction: "desc" }],
        }),
      );
      const shown = async (variables: Record<string, unknown>) => {
        const { main } = await open(page, variables);
        const { comparison } = main;
        if (comparison === undefined || "failed" in comparison) throw new Error("Not compared");
        expect(main.slots).toEqual({ rows: ["region"], values: [main.columns[1]?.name] });
        // No other measure is asked for: neither now nor in the other period.
        expect(main.columns).toHaveLength(2);
        expect(comparison.measures).toEqual([main.columns[1]?.name]);
        const values = main.rows.map((row) => Number(row[1]));
        expect(values).toEqual(values.toSorted((a, b) => b - a));
        return { column: main.columns[1], values };
      };
      const start = await shown({});
      expect(start.column).toMatchObject({ name: "venta", label: "venta" });
      expect(new Set(start.values)).toEqual(new Set((await sums(SEPTEMBER)).values()));
      const other = await shown({ cifra: "unidades" });
      expect(other.column).toMatchObject({ name: "unidades", label: "Pieces" });
      expect(other.values).not.toEqual(start.values);
    });

    it("goes on asking for what something else of the widget names", async () => {
      const page = await publish(
        asked({
          measures: ["venta", "unidades", "ventas", "lineas"],
          slots: { rows: ["region"], values: [{ kind: "variable", name: "tres" }] },
          compare: { against: { kind: "measure", field: "unidades" } },
          sort: [{ field: "lineas", direction: "asc" }],
        }),
      );
      const names = async (tres: string) =>
        (await open(page, { tres })).main.columns.map((one) => one.name);
      // «unidades» is what it is compared with and «lineas» is its order; of the rest, the chosen one.
      expect(await names("venta")).toEqual(["region", "venta", "unidades", "lineas"]);
      expect(await names("ventas")).toEqual(["region", "unidades", "ventas", "lineas"]);
    });

    it("a measure that looks at the other period can be published once its widget compares", async () => {
      const growth = {
        measures: ["sube"],
        slots: { rows: ["region"], values: ["sube"] },
      };
      const data = await open(await publish(asked({ ...growth, compare: { against: oneMonth } })));
      const [now, before] = [await sums(SEPTEMBER), await sums(AUGUST)];
      for (const [name, value] of data.main.rows) {
        const was = before.get(name);
        // From nothing there is no percentage.
        if (was === undefined) expect(value).toBeNull();
        else expect(Number(value)).toBeCloseTo((now.get(name) ?? 0) / was - 1, 9);
      }
      expect((await failure(publish(asked(growth)))).details.problems).toEqual([
        expect.objectContaining({
          params: { problem: "comparison_required", name: "sube" },
        }),
      ]);
    });

    it("does not publish a set its model does not have", async () => {
      const sets = [{ kind: "value", value: "cerradas" }];
      expect((await failure(publish(asked({ sets })))).details.problems).toEqual([
        expect.objectContaining({
          path: "/widgets/0/modelData",
          reason: "model_question",
          params: { problem: "unknown_name", name: "cerradas" },
        }),
      ]);
    });
  });

  describe("with what its rows are parts of (ADR 0403)", () => {
    const own = (agg: string) => ({
      columns: {
        _figure: { kind: "measure", table: "lineas", column: "importe_neto", agg },
        _people: { kind: "measure", table: "lineas", column: "tienda_id", agg: "count_distinct" },
      },
      by: [{ dimension: "region" }],
    });
    /** What a table over the model is given, and how many questions it took. */
    const read = async (modelData: Record<string, unknown>, actor: Actor = ana, model = modelId) =>
      (await answered(modelData, actor, model)).data;
    const answered = async (
      modelData: Record<string, unknown>,
      actor: Actor = ana,
      model = modelId,
    ) => {
      const [first] = await answeredAll([modelData], actor, model);
      if (first === undefined) throw new Error("The widget has no data");
      return first;
    };
    const answeredAll = async (
      asked: readonly Record<string, unknown>[],
      actor: Actor = ana,
      model = modelId,
      source = makeDeps(),
    ) => {
      const widgets = asked.map((modelData, at) => table(`w${at + 1}`, at * 4, modelData));
      const deps = {
        db,
        widgets: mockRegistry({ table: { all: {}, each: { rows: 1 } } }),
        reviewer: runner,
      };
      const made = await createPage(deps, ana, {
        workspaceId,
        name: `Parts ${uuidv7()}`,
        slug: `parts-${uuidv7().slice(-12)}`,
        folder: null,
        document: {
          ...documentOf(widgets, model),
          schemaVersion: 9,
          measures: {},
        },
      });
      const target = { workspaceId, pageId: made.page.id };
      await publishPageVersion(deps, ana, { ...target, versionId: made.version.id });
      const parts = await servePageData(
        deps,
        actor,
        target,
        {
          versionId: made.version.id,
          widgets: widgets.map(({ id }) => id),
          variables: {},
          strict: true,
        },
        pageDataProvider(source, actor, workspaceId, {
          parallel: 4,
          registerDenied: () => undefined,
          runner,
        }),
      );
      const all: Extract<WidgetDataPart, { status: "ok" }>[] = [];
      for await (const part of parts) {
        if (part.status !== "ok") throw new Error(JSON.stringify(part));
        all.push(part);
      }
      return all.sort((a, b) => a.widget.localeCompare(b.widget));
    };
    const oneOf = async (expression: string, where = "true") =>
      Number(
        (
          await oracle(`select ${expression} from ref.venta_lineas l
            left join ref.tiendas s on s.tienda_id = l.tienda_id where ${where}`)
        )[0]?.[0],
      );
    const slots = (measure: string) => ({
      measures: [measure],
      slots: { rows: ["region"], values: [measure] },
    });

    it("an average is that of every line, and not what the averages add up to", async () => {
      const data = await read({ ...own("avg"), ...slots("_figure") });
      const all = data.wholes?.all;
      expect(Number(all?.rows[0]?.[0])).toBeCloseTo(await oneOf("avg(l.importe_neto)"), 6);
      expect(all?.columns).toMatchObject([{ name: "_figure", agg: "avg" }]);
      const added = data.main.rows.reduce((sum, [, value]) => sum + Number(value), 0);
      expect(added).toBeGreaterThan(Number(all?.rows[0]?.[0]) * 1.5);
      expect(data.wholes).not.toHaveProperty("each");
    });

    it("the whole is asked for at the same time as its parts, and once for all who need it (ADR 0481)", async () => {
      let [times, running, most] = [0, 0, 0];
      const source = makeDeps(async () => {
        times += 1;
        running += 1;
        most = Math.max(most, running);
        await new Promise((done) => setTimeout(done, 60));
        running -= 1;
      });
      const byRegion = { ...own("avg"), ...slots("_figure") };
      const byStore = {
        ...byRegion,
        columns: {
          ...byRegion.columns,
          _store: { kind: "dimension", table: "lineas", column: "tienda_id" },
        },
        by: [{ dimension: "_store" }],
        slots: { rows: ["_store"], values: ["_figure"] },
      };
      const both = await answeredAll([byRegion, byStore], ana, modelId, source);
      // The rows of each one and the whole, which is the same for both: neither waits for another.
      expect([times, most]).toEqual([3, 3]);
      const average = await oneOf("avg(l.importe_neto)");
      for (const { data } of both) {
        expect(Number(data.wholes?.all?.rows[0]?.[0])).toBeCloseTo(average, 6);
      }
    });

    it("the whole is compared like its parts, with what it was for all of them (ADR 0463)", async () => {
      const between = (from: string, to: string) => ({
        filters: [{ field: "fecha", op: "between", value: { kind: "value", value: [from, to] } }],
      });
      const compare = { against: { kind: "shift", amount: 1, unit: "month" } };
      const asked = { ...own("avg"), ...slots("_figure"), ...between("2026-09-01", "2026-09-30") };
      const of = (from: string, to: string) =>
        oneOf("avg(l.importe_neto)", `l.fecha_negocio between '${from}' and '${to}'`);

      const model = (await publishedDataModel(db, { workspaceId, modelId }))?.model;
      const { lineas, ...tables } = model?.tables ?? {};
      const dated = await publishedModelOf("Parts by day", {
        ...serializeDataModel(model ?? emptyDataModel()),
        tables: {
          ...tables,
          lineas: { ...lineas, date: { column: "fecha_negocio", kind: "local", grain: "day" } },
        },
        time: { dimension: "fecha", zone: "Etc/UTC", weekStart: 1, yearStartMonth: 1 },
      });

      const all = (await read({ ...asked, compare }, ana, dated)).wholes?.all;
      expect(Number(all?.rows[0]?.[0])).toBeCloseTo(await of("2026-09-01", "2026-09-30"), 6);
      const { comparison } = all ?? {};
      if (comparison === undefined || "failed" in comparison) throw new Error("Not compared");
      expect(comparison.measures).toEqual(["_figure"]);
      expect(Number(comparison.values[0]?.[0])).toBeCloseTo(
        await of("2026-08-01", "2026-08-31"),
        6,
      );
      expect((await read(asked, ana, dated)).wholes?.all).not.toHaveProperty("comparison");
    });

    it("each person is given the whole of the rows they see", async () => {
      const data = await read({ ...own("avg"), ...slots("_figure") }, beto);
      expect(Number(data.wholes?.all?.rows[0]?.[0])).toBeCloseTo(
        await oneOf("avg(l.importe_neto)", `s.region = '${region}'`),
        6,
      );
    });

    it("a distinct count is asked for too, and a sum the model declares is not", async () => {
      const people = await read({ ...own("avg"), ...slots("_people") });
      expect(Number(people.wholes?.all?.rows[0]?.[0])).toBe(
        await oneOf("count(distinct l.tienda_id)"),
      );
      expect(await read(byRegion)).not.toHaveProperty("wholes");
    });

    it("what a cap of rows gathers is asked of each part (ADR 0404)", async () => {
      const own = (await publishedDataModel(db, { workspaceId, modelId }))?.model;
      const model = own ?? emptyDataModel();
      const stores = await publishedModelOf("Stores", {
        ...serializeDataModel(model),
        dimensions: { ...model.dimensions, store: { table: "tiendas", column: "tienda_id" } },
      });
      const nested = {
        ...byRegion,
        by: [{ dimension: "region" }, { dimension: "store" }],
        sort: [{ field: "venta", direction: "desc" }],
        slots: { rows: ["region", "store"], values: ["venta"] },
      };
      const figures = (rows: readonly (readonly unknown[])[] = []) =>
        new Map(rows.map(([name, value]) => [name, Number(value)]));
      const capped = await read({ ...nested, limit: { count: 2, rest: true } }, ana, stores);
      const alone = await read(byRegion, ana, stores);
      expect(alone.main.rows.length).toBeGreaterThan(1);
      expect(figures(capped.wholes?.each?.rows)).toEqual(figures(alone.main.rows));
      expect(capped.wholes).not.toHaveProperty("all");
      expect(await read(nested, ana, stores)).not.toHaveProperty("wholes");
    });

    it("says how a measure of the model is put together, in its rows and in the whole", async () => {
      const highest = await publishedModelOf("Highest", {
        ...serializeDataModel(
          (await publishedDataModel(db, { workspaceId, modelId }))?.model ?? emptyDataModel(),
        ),
        measures: {
          top: {
            table: "lineas",
            value: { kind: "aggregate", agg: "max", column: "importe_neto" },
          },
        },
      });
      const data = await read({ by: [{ dimension: "region" }], ...slots("top") }, ana, highest);
      expect(data.main.columns.at(-1)).toMatchObject({ name: "top", agg: "max" });
      expect(data.wholes?.all?.columns).toMatchObject([{ name: "top", agg: "max" }]);
    });

    it("says which figures were left empty because a value was missing", async () => {
      const rows = "select * from (values ('a', 1, 2), ('b', 1, null)) as t (place, done, planned)";
      const goals = await publishedDataset("Goals", rows, {
        parameters: [],
        columns: [
          plainColumn("place", "text"),
          plainColumn("done", "integer"),
          plainColumn("planned", "integer"),
        ],
        references: [],
        summaryOf: null,
      });
      const reached = parseFormula("SUM([goals].[done]) / SUM([goals].[planned])", {
        kind: "model",
      });
      if (!reached.ok) throw new Error(JSON.stringify(reached.problem));
      const model = await publishedModelOf("Goals", {
        ...emptyDataModel(),
        schemaVersion: 3,
        tables: { goals: { kind: "rows", datasetId: goals } },
        dimensions: { place: { table: "goals", column: "place" } },
        measures: {
          done: { table: "goals", value: { kind: "aggregate", agg: "sum", column: "done" } },
          reached: {
            label: "Reached",
            value: { kind: "formula", formula: reached.formula },
          },
        },
      });
      const shown = (...values: string[]) =>
        answered(
          { measures: values, by: [{ dimension: "place" }], slots: { rows: ["place"], values } },
          ana,
          model,
        );
      expect(await shown("done", "reached")).toMatchObject({
        notices: ["empty_operands"],
        emptyFigures: ["reached"],
      });
      expect(await shown("done")).not.toHaveProperty("emptyFigures");
    });

    it("says of which day the photo is, unless each date shows its own (ADR 0464)", async () => {
      const photos = await publishedDataset("Photos", "select * from ref.inventario", {
        parameters: [],
        columns: columnsOf("inventario"),
        references: [],
        summaryOf: null,
      });
      const model = await publishedModelOf("Photos", {
        ...emptyDataModel(),
        schemaVersion: 3,
        tables: {
          stock: {
            kind: "snapshot",
            datasetId: photos,
            key: ["tienda_id", "variante_id"],
            date: { column: "fecha", kind: "local", grain: "day" },
            gaps: "none",
          },
        },
        time: { dimension: "day", zone: "Etc/UTC", weekStart: 1, yearStartMonth: 1 },
        dimensions: { store: { table: "stock", column: "tienda_id" } },
        measures: {
          pieces: {
            table: "stock",
            value: { kind: "aggregate", agg: "sum", column: "existencias" },
            overTime: "last",
          },
        },
      });
      const [[last] = []] = await oracle("select max(fecha)::text from ref.inventario");
      const by = (dimension: object, name: string) => ({
        measures: ["pieces"],
        by: [dimension],
        slots: { rows: [name], values: ["pieces"] },
      });
      const stores = await answered(by({ dimension: "store" }, "store"), ana, model);
      expect(stores).toMatchObject({ notices: ["photo_date"], photos: [last] });
      const months = await answered(by({ dimension: "day", level: "month" }, "day"), ana, model);
      expect(months).toMatchObject({ notices: ["photo_date"] });
      expect(months).not.toHaveProperty("photos");
    });

    it("says it of a photo of each date apart: its rows are not added up over the dates", () => {
      const stock = (agg: "sum" | "max") => ({
        table: "stock",
        value: { kind: "aggregate", agg, column: "pieces" },
        overTime: "last",
      });
      const model = { measures: { all: stock("sum"), most: stock("max") }, dimensions: {} };
      const said = (name: string) =>
        modelColumn(model as never, { name, role: "measure", type: "integer" } as never);
      expect(said("all")).toMatchObject({ perDate: "sum" });
      expect(said("most")).toMatchObject({ perDate: "max" });
      expect(said("all")).not.toHaveProperty("agg");
    });
  });

  describe("with a measure of the page (ADR 0390)", () => {
    const written = (text: string, change: Record<string, unknown> = {}) => {
      const parsed = parseFormula(text, { kind: "model" });
      if (!parsed.ok) throw new Error(`Not a formula: ${text}`);
      return { model: "ventas", label: "Mine", formula: parsed.formula, ...change };
    };
    const asking = {
      measures: ["_each"],
      by: [{ dimension: "region" }],
      slots: { rows: ["region"], values: ["_each"] },
    };
    const publish = async (measures: Record<string, unknown>) => {
      const { page, version } = await newPage({
        ...documentOf([table("w1", 0, asking)]),
        schemaVersion: 8,
        measures,
      });
      const target = { workspaceId, pageId: page.id };
      await publishPageVersion(pages(), ana, { ...target, versionId: version.id });
      return { target, versionId: version.id };
    };
    const read = async (made: Awaited<ReturnType<typeof publish>>, actor: Actor) => {
      const parts = await servePageData(
        pages(),
        actor,
        made.target,
        { versionId: made.versionId, widgets: ["w1"], variables: {}, strict: true },
        pageDataProvider(makeDeps(), actor, workspaceId, {
          parallel: 4,
          registerDenied: () => undefined,
          runner,
        }),
      );
      for await (const part of parts) if (part.status === "ok") return part.data.main;
      throw new Error("The widget has no data");
    };
    const each = {
      _each: written("[venta] / [_stores]", { label: "Per store" }),
      _stores: written("COUNTUNIQUE([lineas].[tienda_id])"),
    };

    it("gives each person the figure of their rows, also whoever only sees pages", async () => {
      const made = await publish(each);
      const wanted = async (where: string) =>
        (
          await oracle(`select s.region, sum(l.importe_neto) / count(distinct l.tienda_id)
            from ref.venta_lineas l join ref.tiendas s on s.tienda_id = l.tienda_id
            where ${where} group by 1`)
        )
          .map(([name, one]) => [name, Number(one)])
          .sort(byName);
      const close = (rows: readonly (readonly unknown[])[], other: unknown[][]) => {
        expect(rows.map(([name]) => name)).toEqual(other.map(([name]) => name));
        rows.forEach(([, one], i) => {
          expect(Number(one)).toBeCloseTo(Number(other[i]?.[1]), 4);
        });
      };
      const whole = await read(made, ana);
      expect(whole.rows.length).toBeGreaterThan(1);
      // Those of a store that is in no region come apart, with no name.
      const placed = whole.rows.filter(([name]) => name !== null);
      close([...placed.map((row) => [...row])].sort(byName), await wanted("true"));
      const limited = await read(made, beto);
      close(limited.rows, await wanted(`s.region = '${region}'`));
      // It is known by the name the person gave it, and is written as what it calculates.
      expect(limited.columns[1]).toMatchObject({
        name: "_each",
        label: "Per store",
        format: "currency",
        currency: "XAA",
        divided: true,
      });
      expect((await read(made, dario)).rows).toEqual([]);

      // The measures of the model its formulas use count as used in the page; those of its own, no.
      const listed = (await pagesOfModel({ db }, ana, { workspaceId, modelId })).pages;
      expect(listed.find((one) => one.id === made.target.pageId)?.measures).toEqual(["venta"]);
      const counted = (await pagesByModel({ db }, ana, workspaceId)).get(modelId);
      expect(Object.keys(counted?.measures ?? {})).toContain("venta");
      expect(Object.keys(counted?.measures ?? {}).filter((name) => name.startsWith("_"))).toEqual(
        [],
      );
    });

    it("keeps a protected column, also from a formula that would fill it in", async () => {
      const [lines] = await db
        .select({ id: dataset.id })
        .from(dataset)
        .where(and(eq(dataset.workspaceId, workspaceId), eq(dataset.name, "Líneas")));
      const datasetId = String(lines?.id);
      const access = (columns: { column: string; class: "sensitive" }[]) =>
        setDatasetAccess({ db }, ana, { workspaceId, datasetId, rows: [], columns });
      const made = await publish({
        _each: written("IFEMPTY(SUM([lineas].[importe_neto]), 0)"),
      });
      await access([{ column: "importe_neto", class: "sensitive" }]);
      try {
        expect(Number((await read(made, ana)).rows[0]?.[1])).toBeGreaterThan(0);
        const { rows } = await read(made, beto);
        expect(rows.map((row) => row[1]).filter((value) => value !== null)).toEqual([]);
      } finally {
        await access([]);
      }
    });

    it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
      [
        "a formula that names what the model does not have",
        { _each: written("[nobody] * 2") },
        { reason: "model_question", params: { problem: "broken_formula", name: "Mine" } },
      ],
      [
        "one whose column its table no longer brings",
        { _each: written("SUM([lineas].[peso])") },
        { reason: "model_field_lost", params: { name: "Mine", column: "peso" } },
      ],
      [
        "one that uses another in that state",
        { _each: written("[_other] * 2"), _other: written("SUM([lineas].[peso])") },
        { reason: "model_field_lost", params: { name: "Mine", column: "peso" } },
      ],
      [
        "one that adds up a text",
        { _each: written("SUM([tiendas].[region])") },
        { reason: "model_field_lost", params: { name: "Mine" } },
      ],
    ])("does not publish %s, and says which one", async (_, measures, expected) => {
      const error = await failure(publish(measures));
      expect(error.details.reason).toBe("page_not_publishable");
      expect(error.details.problems).toContainEqual(
        expect.objectContaining({ path: "/widgets/0/modelData", ...expected }),
      );
    });
  });

  describe("with columns the model does not declare (ADR 0368)", () => {
    const own = (column: string, change: Record<string, unknown> = {}) => ({
      columns: {
        _most: { kind: "measure", table: "lineas", column, agg: "max" },
        _place: { kind: "dimension", table: "tiendas", column: "region" },
      },
      measures: ["_most"],
      by: [{ dimension: "_place" }],
      slots: { rows: ["_place"], values: ["_most"] },
      ...change,
    });
    const versioned = (widgets: Record<string, unknown>[]) => ({
      ...documentOf(widgets),
      schemaVersion: 8,
      measures: {},
    });
    const publish = async (document: unknown) => {
      const { page, version } = await newPage(document);
      const target = { workspaceId, pageId: page.id };
      await publishPageVersion(pages(), ana, { ...target, versionId: version.id });
      return { target, versionId: version.id };
    };

    it("gives each person the figure of their rows, also whoever only sees pages", async () => {
      const { target, versionId } = await publish(versioned([table("w1", 0, own("importe_neto"))]));
      const read = async (actor: Actor) => {
        const parts = await servePageData(
          pages(),
          actor,
          target,
          { versionId, widgets: ["w1"], variables: {}, strict: true },
          pageDataProvider(makeDeps(), actor, workspaceId, {
            parallel: 4,
            registerDenied: () => undefined,
            runner,
          }),
        );
        for await (const part of parts) if (part.status === "ok") return part.data.main;
        throw new Error("The widget has no data");
      };
      const wanted = async (where: string) =>
        (
          await oracle(`select s.region, max(l.importe_neto) from ref.venta_lineas l
            join ref.tiendas s on s.tienda_id = l.tienda_id where ${where} group by 1`)
        )
          .map(([name, most]) => [name, Number(most)])
          .sort(byName);
      const found = await read(beto);
      expect(found.rows.map(([name, most]) => [name, Number(most)])).toEqual(
        await wanted(`s.region = '${region}'`),
      );
      // It is known by its column, and how it is calculated tells it from another of the same.
      expect(found.columns).toMatchObject([
        { name: "_place", label: "region" },
        { name: "_most", label: "importe_neto", agg: "max" },
      ]);
      expect((await read(dario)).rows).toEqual([]);

      const listed = (await pagesOfModel({ db }, ana, { workspaceId, modelId })).pages;
      expect(listed.find((one) => one.id === target.pageId)?.measures).toEqual([]);
    });

    it("does not publish one its table no longer brings, and names the column", async () => {
      const error = await failure(publish(versioned([table("w1", 0, own("peso"))])));
      expect(error.details.reason).toBe("page_not_publishable");
      expect(error.details.problems).toEqual([
        expect.objectContaining({
          path: "/widgets/0/modelData",
          reason: "model_field_lost",
          params: { name: "peso", column: "peso" },
        }),
      ]);
    });

    it("does not let whoever only sees pages ask for another column", async () => {
      const { slots: _slots, ...question } = own("importe_neto");
      expect((await failure(ask(dario, question))).code).toBe("forbidden");
    });
  });

  it("no publica una pregunta que el modelo publicado no sabe responder", async () => {
    const made = await newPage(
      documentOf([table("w1", 0, { measures: ["margen"], slots: { values: ["margen"] } })]),
    );
    const error = await failure(
      publishPageVersion(pages(), ana, {
        workspaceId,
        pageId: made.page.id,
        versionId: made.version.id,
      }),
    );
    expect(error.details.reason).toBe("page_not_publishable");
    expect(error.details.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "/widgets/0/modelData",
          reason: "model_question",
          params: { problem: "unknown_name", name: "margen" },
        }),
      ]),
    );
  });

  it("no publica una métrica que pide comparar en un widget que no compara", async () => {
    const own = await publishedModelOf(`Comparado ${uuidv7()}`, {
      schemaVersion: 2,
      tables: { tiendas: { kind: "rows", datasetId: stores, key: ["tienda_id"] } },
      relations: {},
      dimensions: { region: { table: "tiendas", column: "region" } },
      hierarchies: {},
      measures: {
        tiendas: { table: "tiendas", value: { kind: "aggregate", agg: "count_rows" } },
        variacion: {
          value: {
            kind: "formula",
            formula: { kind: "call", fn: "change", args: [{ kind: "measure", name: "tiendas" }] },
          },
        },
      },
      openTables: [],
    });
    const asked = {
      measures: ["variacion"],
      by: [{ dimension: "region" }],
      slots: { rows: ["region"], values: ["variacion"] },
    };
    const made = await newPage(documentOf([table("w1", 0, asked)], own));
    const error = await failure(
      publishPageVersion(pages(), ana, {
        workspaceId,
        pageId: made.page.id,
        versionId: made.version.id,
      }),
    );
    expect(error.details.problems).toEqual([
      expect.objectContaining({
        path: "/widgets/0/modelData",
        reason: "model_question",
        params: { problem: "comparison_required", name: "variacion" },
      }),
    ]);
  });

  it("no publica sobre un modelo sin versión publicada", async () => {
    const empty = await createDataModel({ db }, ana, { workspaceId, name: "Sin publicar" });
    const made = await newPage(documentOf([table("w1", 0, byRegion)], empty.id));
    const error = await failure(
      publishPageVersion(pages(), ana, {
        workspaceId,
        pageId: made.page.id,
        versionId: made.version.id,
      }),
    );
    expect(error.details.problems).toEqual([
      expect.objectContaining({ path: "/models/ventas/id", reason: "model_not_published" }),
    ]);
  });

  it("no deja borrar un modelo que usa una página publicada", async () => {
    await published([table("w1", 0, byRegion)]);
    const error = await failure(deleteDataModel({ db }, ana, { workspaceId, modelId }));
    expect(error.details.reason).toBe("model_in_use");
  });

  it("una página borrada no retiene su modelo ni deja preguntarle", async () => {
    const own = await publishedModelOf(`Aparte ${uuidv7()}`, {
      schemaVersion: 1,
      tables: { tiendas: { kind: "rows", datasetId: stores, key: ["tienda_id"] } },
      relations: {},
      dimensions: { region: { table: "tiendas", column: "region" } },
      hierarchies: {},
      measures: { tiendas: { table: "tiendas", value: { kind: "aggregate", agg: "count_rows" } } },
      openTables: [],
    });
    const counts = {
      measures: ["tiendas"],
      by: [{ dimension: "region" }],
      slots: { rows: ["region"], values: ["tiendas"] },
    };
    const made = await newPage(documentOf([table("w1", 0, counts)], own));
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    const publishes = () => pagePublishesModel(db, workspaceId, made.page.id, own);
    expect(await publishes()).toBe(true);

    await deletePage({ db }, ana, target);
    expect(await publishes()).toBe(false);
    await deleteDataModel({ db }, ana, { workspaceId, modelId: own });
    // It comes back the same, and the widget is what says its model is no longer there.
    await restorePage({ db }, ana, target);
  });
});
