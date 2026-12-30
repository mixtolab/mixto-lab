/**
 * The result cache (task 10, ADR 0041) through the long query queue (task 11, ADR 0034). The queue
 * goes through `runQuery`, so it uses the same key as the direct path and takes the access decision
 * on running. What is tested:
 *
 * - two equal long queries share, and someone with another scope does not receive the other's;
 * - a rule change between asking and running counts: the decision at running time rules;
 * - a draft does not get into the cache;
 * - the queue and the direct path share the key when they ask for the same limits, and not when
 *   the time of each is different (the time goes in the key);
 * - a query that already launched its job at the source (another call) does not go through the
 *   cache:
 *   what is saved is not served and what it collects is not saved.
 *
 * Each test runs through both paths of the queue when it matters: a source that launches jobs
 * (`async_jobs`) and one that runs whole inside the call. The people and sales are made up.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createMemoryInlineConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  type MemorySource,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { type Database, queryJob, queryRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createResultCache,
  type FileStore,
} from "@mixto/platform";
import { createManualClock, type ManualClock } from "@mixto/platform/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatasetCachePolicy } from "./cache-settings";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import {
  getQueryJob,
  localRunsIdle,
  type QueryJobDeps,
  type QueryJobRequest,
  type QueryJobView,
  runQueryJobs,
  submitQueryJob,
} from "./query-jobs";
import { fingerprintKey, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const CEILING = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};
const PORT_JOBS = 7030;
const PORT_WHOLE = 7031;
const HOUR = 3600;

const SALES = {
  path: ["tienda", "ventas"],
  kind: "table" as const,
  columns: [
    { name: "id", type: "integer" as const },
    { name: "region", type: "text" as const },
    { name: "monto", type: "decimal" as const },
  ],
  rows: [
    [1, "norte", "120.00"],
    [2, "sur", "80.50"],
    [3, "norte", "45.00"],
    [4, "centro", "310.25"],
    [5, "sur", "99.99"],
    [6, "norte", "15.00"],
  ],
};
const SQL_JOBS = 'select * from "tienda"."ventas"';
const SQL_WHOLE = "select * from `tienda`.`ventas`";
const ALL_IDS = [1, 2, 3, 4, 5, 6];

let t: TestDatabase;
let db: Database;
let dir: string;
let files: FileStore;
let results: FileStore;
let jobsSource: MemorySource;
let wholeSource: MemorySource;
let workspaceId: string;
let ana: Actor;
let beto: Actor;
let regionId: string;
let jobsConnection: string;
let wholeConnection: string;
let jobsDataset: string;
let wholeDataset: string;
/**
 * The process stays alive between calls (server mode): a source that launches jobs finishes within
 * the same call. With `false` (serverless) each call releases the query while the source works, and
 * the one that collects is another.
 */
let resident = true;
/**
 * The result cache clock, if the test drives it. The database cache (`cache_entry`) keeps the
 * database time: that way what is tested is the freshness the queue looks at, not the row's expiry.
 */
let clock: ManualClock | null = null;
const MAX_AGE_MS = 30 * 24 * 3600_000;
/** The keys someone claimed to calculate (the shared wait). */
let claims: string[] = [];

const PATHS = [
  {
    path: "lanza trabajos",
    dataset: () => jobsDataset,
    connection: () => jobsConnection,
    source: () => jobsSource,
    text: SQL_JOBS,
  },
  {
    path: "corre entera",
    dataset: () => wholeDataset,
    connection: () => wholeConnection,
    source: () => wholeSource,
    text: SQL_WHOLE,
  },
] as const;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-cola-cache-"));
  files = createDiskFileStore(join(dir, "jobs"));
  results = createDiskFileStore(join(dir, "results"));
});
afterAll(async () => {
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

/** The dependencies of a call: all new (like a serverless function), except the common. */
function makeDeps(overrides: Partial<QueryJobDeps> = {}): QueryJobDeps {
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([jobsSource]));
  registry.register(createMemoryInlineConnector([wholeSource]));
  const base = createPostgresCache(db);
  const cache: typeof base = {
    ...base,
    setIfAbsent: async (key, value, options) => {
      if (key.startsWith("qflight/")) claims.push(key);
      return base.setIfAbsent(key, value, options);
    },
  };
  return {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: CEILING,
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({
        cache,
        files: results,
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: MAX_AGE_MS,
        pollMs: { min: 10, max: 50 },
        ...(clock === null ? {} : { now: clock.now }),
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: MAX_AGE_MS,
      now: clock?.now ?? (() => new Date()),
    },
    files,
    jobTimeoutMs: 60_000,
    resultTtlMs: 60 * 60_000,
    resident,
    checkPollMs: 50,
    ...overrides,
  };
}

async function newDataset(name: string, connectionId: string, query: string): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name,
    query,
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  await setDatasetCachePolicy(
    { db, installation: { kind: "none" } },
    ana,
    { workspaceId, datasetId: created.id },
    { kind: "duration", seconds: HOUR },
  );
  return created.id;
}

const grant = (actor: Actor, values: readonly unknown[] | "all") =>
  setAttributeGrant({ db }, ana, {
    workspaceId,
    attributeId: regionId,
    subject: { userId: actor.userId },
    grant: values === "all" ? { all: true } : { all: false, values },
  });

beforeEach(async () => {
  // What an earlier test left running in the process finishes before emptying the queue.
  await localRunsIdle();
  await db.execute(sql`truncate query_job, query_slot, cache_entry`);
  resident = true;
  clock = null;
  claims = [];
  jobsSource = createSampleSource({ port: PORT_JOBS, tables: [SALES], checksUntilDone: 2 });
  wholeSource = createSampleSource({ port: PORT_WHOLE, tables: [SALES] });
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");

  const deps = makeDeps();
  const connect = async (connectorId: string, name: string, port: number) =>
    (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name,
        connectorId,
        config: { host: SAMPLE_HOST, port, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  jobsConnection = await connect("memory-sql", "Tienda con trabajos", PORT_JOBS);
  wholeConnection = await connect("memory-inline", "Tienda en línea", PORT_WHOLE);
  jobsDataset = await newDataset("Ventas", jobsConnection, SQL_JOBS);
  wholeDataset = await newDataset("Ventas, en línea", wholeConnection, SQL_WHOLE);

  regionId = (await createUserAttribute({ db }, ana, { workspaceId, key: "region", type: "text" }))
    .id;
  await grant(ana, "all");
  await grant(beto, ["norte"]);
  for (const dataset of [jobsDataset, wholeDataset]) {
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: dataset,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [],
    });
  }
});

const published = (datasetId: string, extra: Partial<QueryJobRequest> = {}): QueryJobRequest => ({
  target: { kind: "dataset", datasetId, source: "published" },
  params: {},
  origin: "editor",
  ...extra,
});
const draft = (datasetId: string): QueryJobRequest => ({
  target: { kind: "dataset", datasetId, source: "draft" },
  params: {},
  origin: "editor",
});

const rowOf = async (jobId: string) => {
  const [row] = await db.select().from(queryJob).where(eq(queryJob.id, jobId));
  if (!row) throw new Error("the job does not exist");
  return row;
};
const runs = () => db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));
const storedResults = async () =>
  (
    await db.execute<{ n: number }>(
      sql`select count(*)::int as n from cache_entry where key like 'qres/%'`,
    )
  ).rows[0]?.n ?? 0;

/** Task calls until the query finishes, without waiting between one and another. */
async function drain(jobId: string): Promise<void> {
  for (let call = 0; call < 100; call += 1) {
    await db.execute(sql`update query_job set run_after = now() - interval '1 second'`);
    await runQueryJobs(makeDeps());
    const { status } = await rowOf(jobId);
    if (status !== "queued" && status !== "running") return;
    // In server mode, asking for it also takes it immediately: it is waited for to finish.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the job did not finish");
}

async function throughQueue(actor: Actor, request: QueryJobRequest): Promise<QueryJobView> {
  const { jobId } = await submitQueryJob(makeDeps(), actor, workspaceId, request);
  await drain(jobId);
  return getQueryJob(makeDeps(), actor, workspaceId, jobId);
}

const ids = (view: QueryJobView) => view.result?.rows.map((row) => row[0]) ?? null;

describe("la cola usa la caché de resultados con la misma llave", () => {
  for (const { path, dataset, source } of PATHS) {
    it(`${path}: la segunda consulta larga igual sale de la caché y la fuente corre una vez`, async () => {
      const first = await throughQueue(ana, published(dataset()));
      expect(first.status).toBe("succeeded");
      expect(first.result?.origin).toBe("source");
      expect(ids(first)).toEqual(ALL_IDS);
      expect(source().activity.queries).toBe(1);
      expect(await storedResults()).toBe(1);

      const second = await throughQueue(ana, published(dataset()));
      expect(second.result?.origin).toBe("cache");
      expect(ids(second)).toEqual(ALL_IDS);
      expect(source().activity.queries).toBe(1);
      // The history tells: the second read nothing from the source.
      const rows = await runs();
      expect(rows.filter((row) => row.fromCache)).toHaveLength(1);
      expect(rows.filter((row) => row.fromCache && row.bytesRead !== null)).toHaveLength(0);
    });

    it(`${path}: otro alcance no recibe lo de la primera; el mismo alcance sí lo comparte`, async () => {
      await throughQueue(ana, published(dataset()));
      const norte = await throughQueue(beto, published(dataset()));
      expect(norte.result?.origin).toBe("source");
      expect(ids(norte)).toEqual([1, 3, 6]);
      expect(source().activity.queries).toBe(2);
      const again = await throughQueue(beto, published(dataset()));
      expect(again.result?.origin).toBe("cache");
      expect(ids(again)).toEqual([1, 3, 6]);
      expect(source().activity.queries).toBe(2);
    });

    it(`${path}: la decisión de acceso es la de al correr, no la de al pedir`, async () => {
      // Beto, with the north, leaves their own saved. Asks for another long query; before it runs,
      // their rule moves to the south. They receive the south, not what was saved for the north.
      const warmed = await throughQueue(beto, published(dataset()));
      expect(ids(warmed)).toEqual([1, 3, 6]);

      // Without asking for it taking it immediately: it runs in the task call, after the change.
      // The runner that started on asking for the previous one may not have looked at the queue yet
      // (the task call beat it): it is waited for, or it takes the new one before the change.
      await localRunsIdle();
      resident = false;
      const { jobId } = await submitQueryJob(makeDeps(), beto, workspaceId, published(dataset()));
      await grant(beto, ["sur"]);
      await drain(jobId);
      const view = await getQueryJob(makeDeps(), beto, workspaceId, jobId);
      expect(ids(view)).toEqual([2, 5]);
      expect(view.result?.origin).toBe("source");
    });

    it(`${path}: lo que guarda vale desde que empezó a correr, no desde que terminó`, async () => {
      // A slow source (more than a second) and a one-second policy: what the query read on starting
      // already expired on finishing, so it is not saved. Dated on finishing, it stayed one second
      // more as just made (integration review).
      const slow = createSampleSource({ port: PORT_WHOLE, tables: [SALES], batchDelayMs: 1200 });
      const slowJobs = createSampleSource({
        port: PORT_JOBS,
        tables: [SALES],
        checksUntilDone: 2,
        batchDelayMs: 1200,
      });
      if (source() === wholeSource) wholeSource = slow;
      else jobsSource = slowJobs;
      await setDatasetCachePolicy(
        { db, installation: { kind: "none" } },
        ana,
        { workspaceId, datasetId: dataset() },
        { kind: "duration", seconds: 1 },
      );
      const first = await throughQueue(ana, published(dataset()));
      expect(first.status).toBe("succeeded");
      expect(ids(first)).toEqual(ALL_IDS);
      expect(await storedResults()).toBe(0);
    });

    it(`${path}: la cola no se une a la espera compartida: nunca reclama la llave`, async () => {
      // It arrives with its slot on the connection already taken: waiting for another that
      // calculates the same could hold the slot the other needs. And a source with jobs is cut
      // between calls, which would release the claim halfway (ADR 0041, "Integration with tasks 11
      // and 17").
      expect((await throughQueue(ana, published(dataset()))).result?.origin).toBe("source");
      expect((await throughQueue(ana, published(dataset()))).result?.origin).toBe("cache");
      expect(claims).toEqual([]);
      // The direct path does claim: the test looks at what it should.
      await runQuery(makeDeps(), beto, workspaceId, {
        target: { kind: "dataset", datasetId: dataset(), source: "published" },
        params: {},
        origin: "editor",
      });
      expect(claims).toHaveLength(1);
    });

    it(`${path}: lo guardado que venció por su política no lo sirve la cola`, async () => {
      clock = createManualClock(new Date());
      expect((await throughQueue(ana, published(dataset()))).result?.origin).toBe("source");
      clock.advance(HOUR * 1000 - 1);
      expect((await throughQueue(ana, published(dataset()))).result?.origin).toBe("cache");
      // The policy is one hour. The cache row is still there (its time is the database's).
      clock.advance(1);
      const after = await throughQueue(ana, published(dataset()));
      expect(after.result?.origin).toBe("source");
      expect(source().activity.queries).toBe(2);
    });

    it(`${path}: lo guardado que pasó el tope de vida no lo sirve la cola, aunque su política no venza`, async () => {
      clock = createManualClock(new Date());
      await setDatasetCachePolicy(
        { db, installation: { kind: "none" } },
        ana,
        { workspaceId, datasetId: dataset() },
        { kind: "manual" },
      );
      expect((await throughQueue(ana, published(dataset()))).result?.origin).toBe("source");
      clock.advance(MAX_AGE_MS - 1);
      expect((await throughQueue(ana, published(dataset()))).result?.origin).toBe("cache");
      clock.advance(1);
      const after = await throughQueue(ana, published(dataset()));
      expect(after.result?.origin).toBe("source");
      expect(source().activity.queries).toBe(2);
    });

    it(`${path}: un borrador por la cola nunca toca la caché`, async () => {
      const first = await throughQueue(ana, draft(dataset()));
      const second = await throughQueue(ana, draft(dataset()));
      expect(first.status).toBe("succeeded");
      expect(second.result?.origin).toBe("source");
      expect(source().activity.queries).toBe(2);
      expect(await storedResults()).toBe(0);
    });
  }
});

describe("la cola y el camino directo: el tiempo de la consulta va en la llave", () => {
  const direct = (datasetId: string) =>
    runQuery(makeDeps(), ana, workspaceId, {
      target: { kind: "dataset", datasetId, source: "published" },
      params: {},
      origin: "editor",
    });

  for (const { path, dataset, source } of PATHS) {
    it(`${path}: con los topes de siempre no se comparten (el tiempo de una consulta larga es otro)`, async () => {
      await direct(dataset());
      expect(source().activity.queries).toBe(1);
      // A long query runs with `jobTimeoutMs` (60 s here), the direct one with 10 s.
      const queued = await throughQueue(ana, published(dataset()));
      expect(queued.result?.origin).toBe("source");
      expect(source().activity.queries).toBe(2);
      expect(await storedResults()).toBe(2);
    });

    it(`${path}: si las dos piden el mismo tiempo, sí se comparten, en los dos sentidos`, async () => {
      await direct(dataset());
      const queued = await throughQueue(
        ana,
        published(dataset(), { limits: { timeoutMs: CEILING.timeoutMs } }),
      );
      expect(queued.result?.origin).toBe("cache");
      expect(source().activity.queries).toBe(1);
      expect(await storedResults()).toBe(1);
    });
  }
});

describe("una consulta que ya lanzó su trabajo en la fuente no pasa por la caché", () => {
  // In serverless the one that launches the job and the one that collects it are different calls.
  beforeEach(() => {
    resident = false;
  });

  /** Launches the job at the source and leaves the query waiting for the next call. */
  async function launched(actor: Actor) {
    const { jobId } = await submitQueryJob(
      makeDeps(),
      actor,
      workspaceId,
      published(jobsDataset, { limits: { timeoutMs: CEILING.timeoutMs } }),
    );
    await db.execute(sql`update query_job set run_after = now() - interval '1 second'`);
    await runQueryJobs(makeDeps());
    const row = await rowOf(jobId);
    expect(row.ticket).not.toBeNull();
    expect(["queued", "running"]).toContain(row.status);
    return jobId;
  }

  it("sin nada guardado: al terminar no guarda lo que recogió", async () => {
    const jobId = await launched(ana);
    expect(await storedResults()).toBe(0);
    await drain(jobId);
    const view = await getQueryJob(makeDeps(), ana, workspaceId, jobId);
    expect(view.status).toBe("succeeded");
    expect(ids(view)).toEqual(ALL_IDS);
    expect(await storedResults()).toBe(0);
  });

  it("con lo mismo ya guardado por otra petición: no lo sirve ni lo pisa, y el trabajo de la fuente es el suyo", async () => {
    const jobId = await launched(ana);
    expect(jobsSource.activity.queries).toBe(1);
    // Meanwhile another request, with the same time, leaves the result in the cache.
    const warmed = await runQuery(makeDeps(), ana, workspaceId, {
      target: { kind: "dataset", datasetId: jobsDataset, source: "published" },
      params: {},
      origin: "editor",
    });
    expect(warmed.origin).toBe("source");
    expect(await storedResults()).toBe(1);

    await drain(jobId);
    const view = await getQueryJob(makeDeps(), ana, workspaceId, jobId);
    // It collected its own from the source: serving from the cache would leave its job running
    // without an owner.
    expect(view.result?.origin).toBe("source");
    expect(ids(view)).toEqual(ALL_IDS);
    expect(await storedResults()).toBe(1);
    // Its history says it came from the source.
    const mine = (await runs()).find((row) => row.id === jobId);
    expect(mine?.fromCache).toBe(false);
  });
});
