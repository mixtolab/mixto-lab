/**
 * A model that reads the saved copies of its datasets (F5a task 7, ADR 0272), against a real
 * Postgres and with the reference data (made up). The same model is there twice: one over datasets
 * queried live, and another over the same datasets saved and spread across two connections. The
 * figures against the count by hand are tested in `model-engine.test.ts`; here, that the copies
 * change none.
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
  type AppConfig,
  AppError,
  createLogger,
  createSecretBox,
  loadConfig,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  type DataModel,
  dataModelQuestionSchema,
  serializeDataModel,
} from "@mixto/core/data-model";
import { parseFormula } from "@mixto/core/formula";
import {
  closeDatabase,
  connection,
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
  type MaterializationStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import type { ModelEngineInput } from "@mixto/query/model";
import { loadIntoPostgres } from "@mixto/reference-data";
import { SHORT_CONFIG } from "@mixto/reference-data/testing";
import { mockRegistry } from "@mixto/widgets/testing";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WidgetDataPart } from "@/lib/viewer/protocol";
import { createComparisonRule } from "./comparison-rules";
import { createConnection, updateConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import {
  createDataModel,
  openDataModelDraft,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import { askDataModel } from "./model-query";
import { pageDataProvider } from "./page-data";
import { servePageData } from "./page-viewer";
import { createPage, publishPageVersion } from "./pages";
import { listQueryRuns } from "./query-history";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { copyTableOf, savedPlaceOf } from "./saved-copy";
import {
  DEFAULT_SAVED,
  refreshSavedDataset,
  type SavedDatasetDeps,
  type SavedSettings,
  setSavedDataset,
} from "./saved-datasets";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { buildModel, columnsOf, must, random, SOURCES, type Source } from "./testing/model-fixture";

/** What a request to the route finds, and what the engine does before responding. */
const world = vi.hoisted(
  (): {
    userId: string | null;
    db: Database | null;
    config: AppConfig | null;
    deps: QueryRunDeps | null;
    first: ((input: ModelEngineInput) => Promise<ModelEngineInput>) | null;
  } => ({ userId: null, db: null, config: null, deps: null, first: null }),
);
const ready = <T>(value: T | null): T => {
  if (value === null) throw new Error("La prueba todavía no está lista");
  return value;
};
vi.mock("@/server/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/config")>()),
  getConfig: () => ready(world.config),
  servedOverHttps: () => false,
}));
vi.mock("@/server/db", () => ({ getDb: () => ready(world.db) }));
vi.mock("@/server/query-run-deps", () => ({ getQueryRunDeps: () => ready(world.deps) }));
vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  getSession: async () => ({
    user: { id: ready(world.userId), email: "", name: "", locale: null, image: null },
    session: { id: uuidv7(), expiresAt: new Date(8.64e15) },
  }),
}));
vi.mock("@mixto/query/model", async (importOriginal) => {
  const real = await importOriginal<typeof import("@mixto/query/model")>();
  return {
    ...real,
    answerModelQuestion: async (input: ModelEngineInput) =>
      real.answerModelQuestion(world.first === null ? input : await world.first(input)),
  };
});
const { POST } = await import("@/app/api/w/[slug]/models/[modelId]/query/route");

const COMPILED = await compiledWorker(SHAPE_WORKER);
const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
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
let slug: string;
let role: string;
/** Sees all regions. */
let ana: Actor;
/** Sees a single region. */
let beto: Actor;
/** The two connections: the same database, with different names. */
let one: string;
let other: string;
const liveIds = new Map<Source, string>();
const savedIds = new Map<Source, string>();
let liveModel: string;
let savedModel: string;

const formula = (text: string): DataModel["measures"][string] => {
  const parsed = parseFormula(text, { kind: "model" });
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return { value: { kind: "formula", formula: parsed.formula } };
};

async function publish(name: string, ids: ReadonlyMap<Source, string>): Promise<string> {
  const modelDeps = { db, dialectOf: () => POSTGRES_MANIFEST.dialect };
  const document = buildModel(
    { zone: "Europe/Madrid", weekStart: 1, yearStartMonth: 4, currency: "XAA" },
    (m) => {
      m.measures.ticket = formula("[venta] / [boletas]");
      m.measures.parte = formula("[venta] / TOTAL([venta])");
      m.measures.neto = formula("SUM([lineas].[importe_neto] * [lineas].[unidades])");
      m.measures.acumulado = formula("RUNNING([venta])");
    },
    (source) => must(ids.get(source)),
  );
  const created = await createDataModel(modelDeps, ana, { workspaceId, name });
  const target = { workspaceId, modelId: created.id };
  const draft = await openDataModelDraft(modelDeps, ana, target);
  await saveDataModelDraft(modelDeps, ana, {
    ...target,
    document: serializeDataModel(document),
    expectedRevision: draft.revision,
  });
  await saveDataModelVersion(modelDeps, ana, { ...target, publish: true });
  return created.id;
}

/** The data of the two connections. */
const connectionConfig = () => {
  const url = new URL(t.url);
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: reader.user,
    password: reader.password,
    sslMode: "disable",
  };
};

const keep = (source: Source, settings: Partial<SavedSettings> = {}) =>
  setSavedDataset(
    deps,
    ana,
    { workspaceId, datasetId: must(savedIds.get(source)) },
    { ...DEFAULT_SAVED, enabled: true, ...settings },
  );
const refresh = (source: Source) =>
  refreshSavedDataset(deps, ana, { workspaceId, datasetId: must(savedIds.get(source)) });
/** Saves again a dataset that stopped being saved: turning it off throws away its copy. */
const again = async (source: Source) => {
  await keep(source);
  await refresh(source);
};
/** The copy that is in place. */
const copyOf = async (source: Source): Promise<string> => {
  const [row] = await db
    .select({ copyId: datasetSaved.copyId })
    .from(datasetSaved)
    .where(eq(datasetSaved.datasetId, must(savedIds.get(source))));
  return must(row?.copyId);
};

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  reader = await createReaderAccount(t.url);
  dir = await mkdtemp(join(tmpdir(), "mixto-modelo-guardado-"));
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
  slug = `ws-${uuidv7().slice(-8)}`;
  workspaceId = await insertWorkspace(db, slug, "XAA");
  world.db = db;
  world.config = loadConfig({
    DATABASE_URL: t.url,
    APP_URL: "http://mixto.test",
    AUTH_SECRET: randomBytes(32).toString("base64url"),
    TICK_SECRET: randomBytes(32).toString("base64url"),
    MASTER_KEY: `prueba-${uuidv7().slice(-8)}:${randomBytes(32).toString("base64")}`,
    FILES_DIR: dir,
    LOG_LEVEL: "error",
  });
  const person = async (name: string, roleName: string) =>
    addMember(
      db,
      workspaceId,
      (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id,
      roleName,
    );
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  role = (await store.placeOf(savedPlaceOf(workspaceId))).role;
  const connect = async (name: string) =>
    (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name,
        connectorId: POSTGRES_MANIFEST.id,
        config: connectionConfig(),
      })
    ).id;
  one = await connect("Una");
  other = await connect("Otra");
  const make = async (source: Source, connectionId: string, name: string) => {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId,
      name: `${source} ${name}`,
      query: `select * from ref.${source} -- todas`,
      definition: {
        parameters: [],
        columns: columnsOf(source),
        references: [],
        summaryOf: null,
      },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
    return created.id;
  };
  for (const [i, source] of SOURCES.entries()) {
    liveIds.set(source, await make(source, one, "en vivo"));
    // The tables that are crossed are left in different connections.
    savedIds.set(source, await make(source, i % 2 === 0 ? one : other, "guardado"));
    await keep(source);
    await refresh(source);
  }
  liveModel = await publish("En vivo", liveIds);
  savedModel = await publish("Guardado", savedIds);

  const attribute = await createUserAttribute({ db }, ana, {
    workspaceId,
    key: "region",
    type: "text",
  });
  const found = await db.$client.query<{ region: string }>(
    "select region from ref.tiendas group by 1 order by count(*) desc, 1",
  );
  const grant = (actor: Actor, value: { all: true } | { all: false; values: string[] }) =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: attribute.id,
      subject: { userId: actor.userId },
      grant: value,
    });
  await grant(ana, { all: true });
  await grant(beto, { all: false, values: [must(found.rows[0]).region] });
  for (const ids of [liveIds, savedIds]) {
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: must(ids.get("tiendas")),
      rows: [{ column: "region", attributeId: attribute.id }],
      columns: [],
    });
  }
}, 240_000);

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

type Question = Record<string, unknown>;

const ask = async (
  actor: Actor,
  modelId: string,
  question: Question,
  using: SavedDatasetDeps = deps,
  origin: "editor" | "agent" = "editor",
) => {
  const { model: _model, ...asked } = dataModelQuestionSchema.parse({
    model: modelId,
    ...question,
  });
  return askDataModel(using, actor, workspaceId, { modelId, question: asked, origin });
};

const failure = async (promise: Promise<unknown>): Promise<AppError> => {
  const found = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(found instanceof AppError)) throw new Error(`Tenía que fallar con un error: ${found}`);
  return found;
};

/** The history rows since the last test, from oldest to newest. */
const runs = () => db.select().from(queryRun).orderBy(queryRun.createdAt, queryRun.id);
beforeEach(async () => {
  await db.delete(queryRun);
});

const BY_REGION: Question = { measures: ["venta"], by: [{ dimension: "region" }] };

/** A comparison rule with its own saved calendar, and a question that uses it. */
const calendarRule = async (name: string) => {
  const calendar = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: one,
    name: `Calendario de ${name}`,
    query: "select fecha, (fecha - 7)::date as comparada from ref.calendario",
    definition: {
      parameters: [],
      columns: columnsOf("calendario").flatMap((column) =>
        column.name === "fecha" ? [column, { ...column, name: "comparada" }] : [],
      ),
      references: [],
      summaryOf: null,
    },
  });
  const target = { workspaceId, datasetId: calendar.id };
  await saveVersion({ db }, ana, { ...target, publish: true });
  await setSavedDataset(deps, ana, target, {
    ...DEFAULT_SAVED,
    enabled: true,
    expectedSeconds: 60,
  });
  await refreshSavedDataset(deps, ana, target);
  await createComparisonRule({ db }, ana, {
    workspaceId,
    name,
    alignment: {
      kind: "calendar",
      datasetId: calendar.id,
      dateColumn: "fecha",
      compareColumn: "comparada",
    },
  });
  const question = {
    measures: ["venta"],
    filters: [{ field: "fecha", op: "between", value: ["2026-08-08", "2026-08-14"] }],
    compare: { kind: "rule", name },
  };
  return { target, question };
};

describe("las cifras", () => {
  it("a saved copy uses the question's declared time level for period comparisons", async () => {
    for (const level of ["day", "week", "month"]) {
      const question = {
        measures: ["venta"],
        by: [{ dimension: "fecha", level }],
        filters: [{ field: "fecha", op: "between", value: ["2026-09-01", "2026-09-30"] }],
        compare: { kind: "previous_period" },
      };
      const live = await ask(ana, liveModel, question);
      const saved = await ask(ana, savedModel, question);
      expect(live.saved).toBeNull();
      expect(saved.saved).toMatchObject({ late: false });
      expect(saved.answer.rows.length).toBeGreaterThan(0);
      expect(saved.answer).toEqual(live.answer);
    }
  });

  it("de las copias son las de la fuente, también juntando dos conexiones", {
    timeout: 300_000,
  }, async () => {
    const fixed: Question[] = [
      { measures: ["pedidos"], currency: "XCC", by: [{ dimension: "fecha", level: "month" }] },
      { measures: ["pedidos"], by: [{ dimension: "fecha", level: "month" }] },
      { measures: ["existencias", "variantes"], by: [{ dimension: "fecha", level: "month" }] },
      { measures: ["presupuesto", "venta"], by: [{ dimension: "marca" }] },
      { measures: ["venta"], by: [{ dimension: "evento" }] },
      {
        measures: ["compradores"],
        by: [{ dimension: "cliente" }],
        limit: { count: 5, rest: true },
      },
      // An instant: its day depends on the model's zone.
      {
        measures: ["boletas_total"],
        by: [{ dimension: "fecha", level: "day" }],
        relations: ["momento"],
      },
      {
        measures: ["venta", "acumulado"],
        by: [{ dimension: "fecha", level: "week" }],
        filters: [{ field: "fecha", op: "between", value: ["2026-09-01", "2026-09-30"] }],
        compare: { kind: "previous_period" },
      },
    ];
    const dice = random(5);
    const measures = [
      "venta",
      "unidades",
      "boletas",
      "promedio",
      "mayor",
      "ticket",
      "parte",
      "neto",
    ];
    for (let i = 0; i < 25; i += 1) {
      const by = dice.some(["region", "tienda", "marca", "cadena", "canal", "fecha"], 3);
      fixed.push({
        measures: [dice.pick(measures), ...dice.some(["lineas", "compradores"], 1)],
        by: by.map((dimension) =>
          dimension === "fecha"
            ? { dimension, level: dice.pick(["day", "week", "month", "quarter", "year"]) }
            : { dimension },
        ),
        filters: dice.some<Record<string, unknown>>(
          [
            { field: "canal", op: "eq", value: 1 },
            { field: "fecha", op: "gte", value: "2026-09-01" },
            { field: "marca", op: "not_null" },
          ],
          2,
        ),
      });
    }
    let rows = 0;
    for (const question of fixed) {
      for (const actor of [ana, beto]) {
        const live = await ask(actor, liveModel, question);
        const saved = await ask(actor, savedModel, question);
        expect(saved.answer, JSON.stringify(question)).toEqual(live.answer);
        expect(live.saved).toBeNull();
        // Beto does not get what cannot be limited to their region: nothing was read there.
        if (actor === ana) expect(saved.saved).toMatchObject({ late: false });
        rows += live.answer.rows.length;
      }
    }
    expect(rows).toBeGreaterThan(500);
    // And none of the saved ones touched the source: its datasets belong to two connections.
    const mixed = await ask(beto, liveModel, BY_REGION);
    expect(mixed.answer.rows).toHaveLength(1);
  });

  it("si una tabla no está guardada, la pregunta sale entera de la fuente que las tiene a todas", async () => {
    // Lines and stores belong to different connections: without a copy there is nowhere to join
    // them.
    await keep("tiendas", { enabled: false });
    try {
      const error = await failure(ask(ana, savedModel, BY_REGION));
      expect(error).toMatchObject({ code: "conflict", details: { reason: "needs_saved_copy" } });
      expect(await runs()).toEqual([]);
      // What does not use it keeps coming from the copies.
      const brands = { measures: ["venta"], by: [{ dimension: "marca" }] };
      expect((await ask(ana, savedModel, brands)).saved).not.toBeNull();
    } finally {
      await again("tiendas");
    }
    // Sales and stores share a connection: there they join, without mixing with the other one's
    // copy.
    await keep("ventas", { enabled: false });
    try {
      const question = {
        measures: ["boletas_total"],
        by: [{ dimension: "region" }],
        relations: ["venta_tienda"],
      };
      await db.delete(queryRun);
      const { answer, saved } = await ask(beto, savedModel, question);
      expect(answer).toEqual((await ask(beto, liveModel, question)).answer);
      expect(saved).toBeNull();
      expect(new Set((await runs()).map((run) => run.connectionId))).toEqual(new Set([one]));
    } finally {
      await again("ventas");
    }
  });

  it("con «no mostrar» nunca va a la fuente, tampoco para juntarla con una en vivo", async () => {
    await keep("ventas", { fallback: "unavailable" });
    await keep("tiendas", { enabled: false });
    try {
      const question = {
        measures: ["boletas_total"],
        by: [{ dimension: "region" }],
        relations: ["venta_tienda"],
      };
      const error = await failure(ask(ana, savedModel, question));
      expect(error).toMatchObject({ details: { reason: "needs_saved_copy" } });
      expect(await runs()).toEqual([]);
    } finally {
      await keep("ventas");
      await again("tiendas");
    }
  });
});

describe("una copia que dejó de valer", () => {
  const BRANDS: Question = { measures: ["venta"], by: [{ dimension: "marca" }] };
  const named = (rows: readonly (readonly unknown[])[]) => rows.filter(([name]) => name !== null);

  it("por otra versión publicada: se responde con la consulta nueva", async () => {
    const datasetId = must(savedIds.get("marcas"));
    const target = { workspaceId, datasetId };
    const publishQuery = async (change: (query: string) => string) => {
      const draft = await openDraft({ db }, ana, target);
      await saveDraft({ db }, ana, {
        ...target,
        query: change(draft.query),
        definition: draft.definition,
        expectedRevision: draft.revision,
      });
      await saveVersion({ db }, ana, { ...target, publish: true });
      return draft.query;
    };
    const before = await ask(ana, savedModel, BRANDS);
    expect(before.saved).not.toBeNull();
    expect(named(before.answer.rows).length).toBeGreaterThan(1);
    const original = await publishQuery(
      () => "select * from ref.marcas where marca_id = (select min(marca_id) from ref.marcas)",
    );
    try {
      const after = await ask(ana, savedModel, BRANDS);
      expect(named(after.answer.rows)).toHaveLength(1);
      expect(after.saved).toBeNull();
      await keep("marcas", { fallback: "unavailable" });
      expect((await failure(ask(ana, savedModel, BRANDS))).details).toMatchObject({
        reason: "needs_saved_copy",
        table: "marcas",
      });
      await keep("marcas");
      await refresh("marcas");
      const renewed = await ask(ana, savedModel, BRANDS);
      expect(renewed.answer).toEqual(after.answer);
      expect(renewed.saved).not.toBeNull();
    } finally {
      await publishQuery(() => original);
      await again("marcas");
    }
    expect((await ask(ana, savedModel, BRANDS)).answer).toEqual(before.answer);
  });

  it("porque la conexión se guardó de nuevo", async () => {
    const lines = { measures: ["lineas"] };
    const before = await ask(ana, savedModel, lines);
    expect(before.saved).not.toBeNull();
    await updateConnection(roomy(deps), ana, {
      workspaceId,
      connectionId: other,
      config: connectionConfig(),
    });
    try {
      const after = await ask(ana, savedModel, lines);
      expect(after.answer).toEqual(before.answer);
      expect(after.saved).toBeNull();
      // With a table of the other connection there is no longer anywhere.
      expect((await failure(ask(ana, savedModel, BY_REGION))).details).toMatchObject({
        reason: "needs_saved_copy",
        table: "lineas",
      });
    } finally {
      for (const [i, source] of SOURCES.entries()) if (i % 2 === 1) await refresh(source);
    }
    expect((await ask(ana, savedModel, BY_REGION)).saved).not.toBeNull();
  });
});

describe("lo que dice la respuesta de las copias", () => {
  it("si el motor dejó las copias por la conexión, no dice que las leyó", async () => {
    const lines = { measures: ["lineas"] };
    const wanted = (await ask(ana, liveModel, lines)).answer;
    // The engine looks before reading and almost never moves once started: here it reads a copy and
    // moves.
    world.first = async (input) => {
      const [datasetId, found] = must([...input.datasets].find(([, one]) => one.places[0]?.saved));
      const place = must(found.places[0]);
      await input.run({
        location: place.location,
        datasets: [datasetId],
        query: { sql: "select 1 as uno", params: [] },
        access: null,
        governed: false,
      });
      const live = [...input.datasets].map(
        ([id, one]) => [id, { ...one, places: one.places.filter((each) => !each.saved) }] as const,
      );
      return { ...input, datasets: new Map(live) };
    };
    try {
      expect(await ask(ana, savedModel, lines)).toMatchObject({ answer: wanted, saved: null });
    } finally {
      world.first = null;
    }
  });

  it("por la ruta: de cuándo es la más vieja y si alguna está atrasada", async () => {
    const post = async (modelId: string, using: QueryRunDeps) => {
      world.userId = ana.userId;
      world.deps = using;
      const response = await POST(
        new Request("http://mixto.test/api", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(BY_REGION),
        }),
        { params: Promise.resolve({ slug, modelId }) },
      );
      expect(response.status).toBe(200);
      return (await response.json()).saved;
    };
    const { saved } = await ask(ana, savedModel, BY_REGION);
    const readAt = must(saved).readAt.toISOString();
    expect(await post(savedModel, deps)).toEqual({ readAt, late: false });
    expect(await post(liveModel, deps)).toBeNull();
    await keep("tiendas", { expectedSeconds: 60 });
    try {
      const hourLater = { ...deps, now: () => new Date(must(saved).readAt.getTime() + 3600_000) };
      expect(await post(savedModel, hourLater)).toMatchObject({ late: true });
    } finally {
      await keep("tiendas");
    }
  });
});

describe("un refresco a mitad de una pregunta", () => {
  /** The usual store, which does something before opening its nth read session. */
  const before = (nth: number, act: () => Promise<unknown>) => {
    let opened = 0;
    const wrapped: MaterializationStore = new Proxy<MaterializationStore>(store, {
      get(target, name) {
        const value = Reflect.get(target, name, target) as unknown;
        if (name === "openSession") {
          return async (...input: Parameters<MaterializationStore["openSession"]>) => {
            opened += 1;
            if (opened === nth) await act();
            return target.openSession(...input);
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { using: { ...deps, store: wrapped }, opened: () => opened };
  };
  /** Two facts: more than one statement over the lines. */
  const question = {
    measures: ["venta", "presupuesto"],
    by: [{ dimension: "marca" }],
  };

  it("se repite entera con las copias nuevas", async () => {
    const wanted = (await ask(ana, liveModel, question)).answer;
    const old = await copyOf("presupuestos");
    const { using, opened } = before(2, () => refresh("presupuestos"));
    const { answer, saved } = await ask(ana, savedModel, question, using);
    expect(answer).toEqual(wanted);
    const now = await copyOf("presupuestos");
    expect(now).not.toBe(old);
    // The first round: one that came out and one that was not there. The second, all again.
    expect(opened()).toBe(4);
    expect((await runs()).every((run) => run.status === "succeeded")).toBe(true);
    const copies = await db
      .select({ readAt: datasetCopy.readAt })
      .from(datasetCopy)
      .innerJoin(datasetSaved, eq(datasetSaved.copyId, datasetCopy.id))
      .where(
        inArray(
          datasetSaved.datasetId,
          (["venta_lineas", "marcas", "presupuestos"] as const).map((one) =>
            must(savedIds.get(one)),
          ),
        ),
      );
    const oldest = new Date(Math.min(...copies.map(({ readAt }) => readAt.getTime())));
    expect(saved).toEqual({ readAt: oldest, late: false });
  });

  it("si la copia falta y nadie la repuso, no da vueltas: dice que faltan copias", async () => {
    const place = await store.placeOf(savedPlaceOf(workspaceId));
    await db.$client.query(
      `drop table "${place.schema}"."${copyTableOf(await copyOf("presupuestos"))}"`,
    );
    try {
      // Budgets and brands belong to different connections: without the copy there is nowhere.
      const error = await failure(ask(ana, savedModel, question));
      expect(error).toMatchObject({ details: { reason: "needs_saved_copy" } });
    } finally {
      await refresh("presupuestos");
    }
    expect((await ask(ana, savedModel, question)).saved).not.toBeNull();
  });
});

describe("por dónde corre", () => {
  it("vale el límite más bajo de las conexiones de sus copias", async () => {
    const byStore = { measures: ["venta"], by: [{ dimension: "tienda" }] };
    expect((await ask(ana, savedModel, byStore)).answer.rows.length).toBeGreaterThan(2);
    // One per turn: looking at the first is not enough.
    for (const limited of [one, other]) {
      await db.update(connection).set({ queryMaxRows: 2 }).where(eq(connection.id, limited));
      try {
        const error = await failure(ask(ana, savedModel, byStore));
        expect(error.details).toMatchObject({ problem: "truncated_input" });
      } finally {
        await db.update(connection).set({ queryMaxRows: null }).where(eq(connection.id, limited));
      }
    }
  });

  it("no lee la copia de una conexión que se está quitando", async () => {
    const copies = [
      { id: await copyOf("venta_lineas"), connectionId: other },
      { id: await copyOf("tiendas"), connectionId: one },
    ];
    const read = () =>
      runQuery(deps, ana, workspaceId, {
        target: {
          kind: "model",
          modelId: savedModel,
          place: { kind: "copies", copies },
          statement: { sql: "select 1 as uno", params: [] },
          access: null,
          governed: false,
        },
        params: {},
        origin: "editor",
      });
    expect((await read()).rows).toHaveLength(1);
    // Both alike: looking at the first is not enough.
    for (const leaving of [one, other]) {
      await db.update(connection).set({ deletingAt: new Date() }).where(eq(connection.id, leaving));
      try {
        // Whoever asks the model does not even get there: its datasets are no longer there.
        expect((await failure(ask(ana, savedModel, BY_REGION))).details).toMatchObject({
          reason: "unknown_name",
        });
        expect(await failure(read())).toMatchObject({ code: "not_found" });
      } finally {
        await db.update(connection).set({ deletingAt: null }).where(eq(connection.id, leaving));
      }
    }
  });

  it("el historial nombra la conexión si es una sola, y no muestra cifras de varias", async () => {
    await ask(ana, savedModel, { measures: ["lineas"] });
    expect(new Set((await runs()).map((run) => run.connectionId))).toEqual(new Set([other]));
    // Beto is limited by the region of the store, which is in the other connection.
    await db.delete(queryRun);
    await ask(beto, savedModel, { measures: ["lineas"] });
    expect(new Set((await runs()).map((run) => run.connectionId))).toEqual(new Set([null]));
    // Whoever lists everything does not get the figures of what another person read from several
    // connections: there is not a single one that says whether they can see them.
    const { runs: listed } = await listQueryRuns({ db }, ana, workspaceId, {});
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((run) => run.rowCount === null && run.bytesRead === null)).toBe(true);
  });

  it("el mensaje del almacén va solo a quien ve todas las conexiones, si hay política", async () => {
    const copies = [
      { id: await copyOf("venta_lineas"), connectionId: other },
      { id: await copyOf("tiendas"), connectionId: one },
    ];
    const broken = (actor: Actor, governed: boolean) =>
      failure(
        runQuery(deps, actor, workspaceId, {
          target: {
            kind: "model",
            modelId: savedModel,
            place: { kind: "copies", copies },
            statement: { sql: "select 1 / 0 as mal", params: [] },
            access: null,
            governed,
          },
          params: {},
          origin: "editor",
        }),
      );
    expect((await broken(ana, true)).details.sourceError).toBeDefined();
    expect((await broken(beto, true)).details.sourceError).toBeUndefined();
    expect((await broken(beto, false)).details.sourceError).toBeDefined();
    // What is saved in the history does not carry it when there is a policy.
    const [first] = await runs();
    expect(JSON.stringify(must(first).error)).not.toContain("zero");
  });
});

describe("un agente", () => {
  /** The installation gives rows; each connection can choose something else. */
  const agentDeps = (): SavedDatasetDeps => ({ ...deps, agentOutput: "rows" });
  type Chosen = Pick<
    typeof connection.$inferSelect,
    "agentOutput" | "agentMinRows" | "agentExtremes"
  >;
  const choose = (id: string, chosen: Partial<Chosen>) =>
    db.update(connection).set(chosen).where(eq(connection.id, id));
  const initial: Chosen = { agentOutput: null, agentMinRows: 2, agentExtremes: "ranges" };

  it("recibe lo de las copias solo si cada conexión de origen le da filas", async () => {
    const person = (await ask(ana, savedModel, BY_REGION)).answer;
    const asAgent = (using: SavedDatasetDeps) => ask(ana, savedModel, BY_REGION, using, "agent");
    const given = await asAgent(agentDeps());
    expect(given.answer).toEqual(person);
    expect(given.saved).not.toBeNull();

    let opened = 0;
    const watched: MaterializationStore = new Proxy<MaterializationStore>(store, {
      get(target, name) {
        const value = Reflect.get(target, name, target) as unknown;
        if (name === "openSession") opened += 1;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    for (const closed of [one, other]) {
      for (const agentOutput of ["aggregates", "structure"] as const) {
        await choose(closed, { agentOutput });
        try {
          const error = await failure(asAgent({ ...agentDeps(), store: watched }));
          expect(error).toMatchObject({
            code: "forbidden",
            details: { reason: "agent_output_restricted", level: agentOutput, answer: "rows" },
          });
          // Nothing changes for the person.
          expect((await ask(ana, savedModel, BY_REGION)).answer).toEqual(person);
        } finally {
          await choose(closed, initial);
        }
      }
    }
    // Without an installation or connection level, the most closed.
    const bare = await failure(asAgent({ ...deps, store: watched }));
    expect(bare.details).toMatchObject({ reason: "agent_output_restricted", level: "structure" });
    // It is decided before opening any copy.
    expect(opened).toBe(0);
  });

  it("con cifras resumidas vale la regla más estricta de todas las conexiones", async () => {
    const copies = [
      { id: await copyOf("venta_lineas"), connectionId: other },
      { id: await copyOf("tiendas"), connectionId: one },
    ];
    const read = (minRows: number, extremes: "none" | "ranges" | "all") =>
      runQuery(agentDeps(), ana, workspaceId, {
        target: {
          kind: "model",
          modelId: savedModel,
          place: { kind: "copies", copies },
          statement: { sql: "select 1 as uno", params: [] },
          access: null,
          governed: false,
        },
        params: {},
        origin: "agent",
        agentAnswer: { kind: "aggregates", minRows, extremes },
      });
    for (const [strict, loose] of [
      [one, other],
      [other, one],
    ] as const) {
      await choose(strict, { agentOutput: "aggregates", agentMinRows: 10, agentExtremes: "none" });
      await choose(loose, { agentOutput: "aggregates", agentMinRows: 3, agentExtremes: "all" });
      try {
        expect((await read(10, "none")).rows).toHaveLength(1);
        for (const [minRows, extremes] of [
          [9, "none"],
          [10, "ranges"],
          [3, "all"],
        ] as const) {
          expect((await failure(read(minRows, extremes))).details).toMatchObject({
            reason: "agent_output_changed",
          });
        }
      } finally {
        await choose(strict, initial);
        await choose(loose, initial);
      }
    }
  });

  it("no recibe una columna sensible de una copia, aunque la persona la vea", async () => {
    const datasetId = must(savedIds.get("venta_lineas"));
    const target = { workspaceId, datasetId };
    const question = { measures: ["venta", "lineas"] };
    const column = "importe_neto";
    await setDatasetAccess({ db }, ana, {
      ...target,
      rows: [],
      columns: [{ column, class: "sensitive" }],
    });
    try {
      const person = await ask(ana, savedModel, question);
      expect(person.saved).not.toBeNull();
      expect(person.answer.rows.flat()).not.toContain(null);
      const agent = await ask(ana, savedModel, question, agentDeps(), "agent");
      expect(agent.saved).not.toBeNull();
      expect(agent.answer.rows[0]?.[0]).toBeNull();
      expect(agent.answer.rows[0]?.[1]).toEqual(person.answer.rows[0]?.[1]);
      expect(agent.answer.notices.map((notice) => notice.code)).toContain("restricted");
    } finally {
      await setDatasetAccess({ db }, ana, { ...target, rows: [], columns: [] });
    }
  });

  it("no compara por un calendario cuya fecha es sensible, aunque la persona sí", async () => {
    const { target, question } = await calendarRule("solo_personas");
    const asAgent = () => ask(ana, liveModel, question, agentDeps(), "agent");
    const person = (await ask(ana, liveModel, question)).answer;
    expect((await asAgent()).answer).toEqual(person);
    await setDatasetAccess({ db }, ana, {
      ...target,
      rows: [],
      columns: [{ column: "fecha", class: "sensitive" }],
    });
    expect((await ask(ana, liveModel, question)).answer).toEqual(person);
    // They are told they have no permission, not that the calendar is missing dates.
    expect(await failure(asAgent())).toMatchObject({
      code: "forbidden",
      details: { problems: [{ path: "/compare/calendar", reason: "calendar_forbidden" }] },
    });
  });

  it("no recibe el mensaje del almacén, que puede traer un valor que él no ve", async () => {
    const datasetId = must(savedIds.get("venta_lineas"));
    const target = { workspaceId, datasetId };
    const copies = [
      { id: await copyOf("venta_lineas"), connectionId: other },
      { id: await copyOf("tiendas"), connectionId: one },
    ];
    const read = (origin: "editor" | "agent") =>
      runQuery({ ...deps, agentOutput: "rows" }, ana, workspaceId, {
        target: {
          kind: "model",
          modelId: savedModel,
          place: { kind: "copies", copies },
          statement: { sql: "select 'abc'::int as uno", params: [] },
          access: null,
          governed: true,
        },
        params: {},
        origin,
      });
    await setDatasetAccess({ db }, ana, {
      ...target,
      rows: [],
      columns: [{ column: "importe_neto", class: "sensitive" }],
    });
    try {
      const person = await failure(read("editor"));
      const agent = await failure(read("agent"));
      expect(person.details).toHaveProperty("sourceError");
      expect(agent.details).not.toHaveProperty("sourceError");
    } finally {
      await setDatasetAccess({ db }, ana, { ...target, rows: [], columns: [] });
    }
  });
});

describe("una copia atrasada", () => {
  const later = () => new Date(Date.now() + 3600_000);

  it("se dice, y solo si la pregunta la leyó", async () => {
    await keep("marcas", { expectedSeconds: 60 });
    try {
      const using = { ...deps, now: later };
      const brands = { measures: ["venta"], by: [{ dimension: "marca" }] };
      expect((await ask(ana, savedModel, brands, using)).saved?.late).toBe(true);
      expect((await ask(ana, savedModel, brands)).saved?.late).toBe(false);
      expect((await ask(ana, savedModel, BY_REGION, using)).saved?.late).toBe(false);
    } finally {
      await keep("marcas");
    }
  });

  it("también la del calendario de una regla de comparación", async () => {
    const { question } = await calendarRule("segun_calendario");
    // The model goes live: the only thing saved is the calendar.
    expect((await ask(ana, liveModel, question)).saved?.late).toBe(false);
    expect((await ask(ana, liveModel, question, { ...deps, now: later })).saved?.late).toBe(true);
  });

  it("la página la marca, y dice cuando faltan copias", async () => {
    const pages = { db, widgets: mockRegistry(), reviewer: runner };
    const box = { x: 0, y: 0, w: 4, h: 3 };
    const widget = {
      id: "cifra",
      type: "table",
      typeVersion: 1,
      layout: { phone: box, tablet: box, desktop: box },
      modelData: { model: "ventas", ...BY_REGION, slots: { rows: ["region"], values: ["venta"] } },
      options: {},
    };
    const made = await createPage(pages, ana, {
      workspaceId,
      name: "Cifras",
      slug: "cifras",
      folder: null,
      document: {
        schemaVersion: 2,
        title: "Cifras",
        datasets: {},
        models: { ventas: { id: savedModel } },
        variables: {},
        widgets: [widget],
      },
    });
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages, ana, { ...target, versionId: made.version.id });
    const open = async (using: SavedDatasetDeps): Promise<WidgetDataPart> => {
      const parts = await servePageData(
        pages,
        ana,
        target,
        { versionId: made.version.id, widgets: ["cifra"], variables: {}, strict: true },
        pageDataProvider(using, ana, workspaceId, {
          parallel: 4,
          registerDenied: () => undefined,
          runner,
        }),
      );
      const found: WidgetDataPart[] = [];
      for await (const part of parts) found.push(part);
      return must(found.at(-1));
    };
    await keep("tiendas", { expectedSeconds: 60 });
    try {
      expect(await open(deps)).toMatchObject({ status: "ok" });
      expect(await open(deps)).not.toHaveProperty("stale");
      expect(await open({ ...deps, now: later })).toMatchObject({ status: "ok", stale: true });
      await keep("tiendas", { enabled: false });
      expect(await open(deps)).toMatchObject({ status: "error", cause: "needs_saved_copy" });
    } finally {
      await again("tiendas");
    }
  });
});
