/**
 * "Serve and refresh" (task 31 of F1, ADR 0111), with the real database, the Postgres cache with
 * the test clock, the long query queue and a fake source that counts how many queries it receives.
 * The people, sales and regions are made up.
 *
 * Each test is a sentence of the promise the team approved on 22-Nov-2026:
 * - the expired is delivered only to a dataset that turned on the option, marked, within its cap;
 * - with the usual key: never something foreign;
 * - it is recalculated in the background, one per key, through the queue;
 * - if the refresh fails, takes long or dies, nothing is lost or damaged;
 * - an invalidation, a new version or a permission change cut the expired.
 *
 * The cache time is moved by the test (`createManualClock`, ADR 0042). What uses the database time
 * (the refresh cooldown, the queue turns) is moved by writing in its rows, not by waiting.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AnyConnector, createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  type MemorySource,
  type MemoryTable,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  closeDatabase,
  createDatabase,
  type Database,
  dataset,
  member,
  queryJob,
  queryRun,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  type Cache,
  createDiskFileStore,
  createMemoryCache,
  createPostgresCache,
  createRedisCache,
  createResultCache,
  type FileStore,
  type RedisCache,
  resultNames,
} from "@mixto/platform";
import { createManualClock, type ManualClock, serviceSuite } from "@mixto/platform/testing";
import { mockRegistry } from "@mixto/widgets/testing";
import { eq, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { invalidateCache } from "./cache-invalidation";
import { getDatasetCacheSettings, setDatasetCachePolicy, setDatasetStale } from "./cache-settings";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import { createPage, publishPageVersion, savePageVersion } from "./pages";
import { runPrewarm } from "./prewarm";
import { runResultSchema } from "./query-api";
import type { QueryCacheDeps } from "./query-cache";
import {
  QUERY_JOB_REQUEST_VERSION,
  type QueryJobDeps,
  REFRESH_COOLDOWN_MS,
  runQueryJobs,
  submitQueryJob,
  submitRefreshJob,
} from "./query-jobs";
import { fingerprintKey, type QueryRunRequest, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MAX_AGE_MS = 30 * 24 * HOUR;
const SALES = {
  path: ["tienda", "ventas"],
  kind: "table" as const,
  columns: [
    { name: "id", type: "integer" as const },
    { name: "region", type: "text" as const },
  ],
  rows: [
    [1, "norte"],
    [2, "sur"],
  ] as unknown[][],
};
const SALES_SQL = 'select * from "tienda"."ventas"';
const LIMITS = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};

/**
 * Whoever checks the pages on saving and publishing (ADR 0159, note): the real thread group,
 * already compiled.
 */
const reviewer = new ShapeRunner({
  size: 1,
  memoryMb: 512,
  rowsMb: 256,
  workerOptions: COMPILED,
});
afterAll(() => reviewer.close());

function defineTests(adapter: "postgres" | "memory" | "redis") {
  let t: TestDatabase;
  let db: Database;
  let dir: string;
  let files: FileStore;
  let clock: ManualClock;
  let source: MemorySource;
  /** The tables and rows of this test's source: they can be changed between one read and another. */
  let tables: MemoryTable[];
  let salesRows: unknown[][];
  let jobDeps: QueryJobDeps;
  let workspaceId: string;
  let ana: Actor;
  let beto: Actor;
  let caro: Actor;
  let connectionId: string;
  let asyncConnectionId: string;
  let sales: string;
  /** The other "processes" opened in the test: their database is closed at the end. */
  const extra: Database[] = [];
  /** The cache shared by all the test "instances", if the adapter is not Postgres. */
  let shared: Cache | null = null;
  /** What has to be closed and deleted at the end of the test (Redis). */
  const cleanups: (() => Promise<void>)[] = [];
  /** Holds in the source the queries that arrive while it is closed (see `withGate`). */
  const gate: { closed: Promise<void> | null; held: number } = { closed: null, held: 0 };
  function closeGate(): () => void {
    let open: () => void = () => {};
    gate.closed = new Promise<void>((resolve) => {
      open = resolve;
    });
    return () => {
      gate.closed = null;
      open();
    };
  }
  /** What the source says a query would read; `null`: whatever it estimates (nothing to warn). */
  let estimatedBytes: number | null = null;
  /** The same connector, with `execute` behind the gate: a held query stays "in flight". */
  function withGate(inner: AnyConnector): AnyConnector {
    return {
      ...inner,
      async open(config, context) {
        const session = await inner.open(config, context);
        const { execute, estimate } = session;
        if (!execute) return session;
        return {
          ...session,
          ...(estimate
            ? {
                estimate: async (request, call) =>
                  estimatedBytes === null
                    ? estimate.call(session, request, call)
                    : { bytesRead: estimatedBytes },
              }
            : {}),
          async execute(request, call) {
            const closed = gate.closed;
            if (closed !== null) {
              gate.held += 1;
              try {
                await closed;
              } finally {
                gate.held -= 1;
              }
            }
            return execute.call(session, request, call);
          },
        };
      },
    };
  }
  async function until(check: () => boolean | Promise<boolean>, ms = 8000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("timed out waiting");
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    db = t.db;
    dir = await mkdtemp(join(tmpdir(), "mixto-qstale-"));
    files = createDiskFileStore(dir);
  });
  afterAll(async () => {
    await t?.drop();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * The dependencies of an instance: its own database, but the cache and the source are the same.
   */
  function makeDeps(
    database: Database,
    options: {
      maxAgeMs?: number;
      asyncSourcesStore?: boolean;
      resident?: boolean;
      limits?: QueryJobDeps["limits"];
      /** How much this instance's clock lags behind the cache service. */
      lagMs?: number;
      /** `QUERY_QUEUE_MAX`: how many wait in the short queue, and the cap of pending refreshes. */
      maxWaiting?: number;
    } = {},
  ): QueryJobDeps {
    const registry = createConnectorRegistry();
    const memory = createMemorySqlConnector([source]);
    registry.register(withGate(memory));
    // The same source without jobs: the query runs whole inside the call.
    registry.register(
      withGate({
        ...memory,
        manifest: {
          ...memory.manifest,
          id: "memory-sql-whole",
          capabilities: memory.manifest.capabilities.filter((c) => c !== "async_jobs"),
        },
      } as unknown as AnyConnector),
    );
    // Postgres: each instance with its own database. Memory and Redis: a single cache for all
    // (memory belongs to one process; with Redis, what is shared is the service).
    const cache =
      adapter === "postgres" || shared === null
        ? createPostgresCache(database, { now: clock.now })
        : shared;
    const maxAgeMs = options.maxAgeMs ?? MAX_AGE_MS;
    // The process clock. That of the cache service (the adapter) is always `clock`.
    const lagMs = options.lagMs ?? 0;
    const now = lagMs === 0 ? clock.now : () => new Date(clock.now().getTime() - lagMs);
    const queryCache: QueryCacheDeps = {
      results: createResultCache({
        cache,
        files,
        inlineMaxBytes: 256 * 1024,
        maxAgeMs,
        now,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs,
      now,
    };
    const deps: QueryJobDeps = {
      db: database,
      box,
      registry,
      network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
      logger: createLogger({ level: "error", sink: () => {} }),
      limits: options.limits ?? LIMITS,
      concurrency: { maxConcurrent: 4, maxWaiting: options.maxWaiting ?? 64, maxWaitMs: 20_000 },
      fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
      queryCache,
      files,
      jobTimeoutMs: 60_000,
      resultTtlMs: 60 * MINUTE,
      resident: options.resident ?? false,
      checkPollMs: 20,
    };
    deps.refresh = {
      submit: (input) => submitRefreshJob(deps, input),
      asyncSourcesStore: options.asyncSourcesStore ?? true,
    };
    return deps;
  }

  afterEach(async () => {
    gate.closed = null;
    for (const done of cleanups.splice(0).reverse()) await done();
    shared = null;
  });

  beforeEach(async () => {
    await db.execute(sql`truncate query_job, query_slot`);
    await db.update(dataset).set({ prewarmUserId: null, prewarmNextAt: null });
    clock = createManualClock(new Date("2031-06-10T12:00:00.000Z"));
    gate.closed = null;
    gate.held = 0;
    estimatedBytes = null;
    if (adapter === "memory") shared = createMemoryCache({ now: clock.now });
    if (adapter === "redis") {
      const url = process.env.TEST_REDIS_URL ?? "";
      const prefix = `mixto-prueba:${randomUUID()}:`;
      const redis: RedisCache = createRedisCache({
        url,
        connectTimeoutMs: 10_000,
        commandTimeoutMs: 10_000,
        keepAliveMs: 30_000,
        keyPrefix: prefix,
        now: clock.now,
      });
      shared = redis;
      cleanups.push(async () => {
        await redis.close();
        const raw = new Redis(url);
        const keys = await raw.keys(`${prefix}*`);
        if (keys.length > 0) await raw.del(...keys);
        await raw.quit();
      });
    }
    salesRows = SALES.rows.map((r) => [...r]);
    tables = [{ ...SALES, rows: salesRows }];
    source = createSampleSource({ tables });
    jobDeps = makeDeps(db);

    workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const person = async (name: string, role: string) =>
      addMember(
        db,
        workspaceId,
        (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id,
        role,
      );
    ana = await person("ana", OWNER_ROLE);
    beto = await person("beto", "editor");
    caro = await person("caro", "editor");

    const connect = async (connectorId: string, name: string) =>
      (
        await createConnection(roomy(jobDeps), ana, {
          workspaceId,
          name,
          connectorId,
          config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
        })
      ).id;
    // A source that does not launch jobs, and another that does (`async_jobs`).
    connectionId = await connect("memory-sql-whole", "Tienda");
    asyncConnectionId = await connect("memory-sql", "Tienda con trabajos");
    sales = await newDataset("Ventas", connectionId);
    // One minute of life and ten of tolerance: what almost all tests use.
    await policy(sales, 60);
    await stale(sales, 10 * 60);
  });

  async function newDataset(name: string, onConnection: string): Promise<string> {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: onConnection,
      name,
      query: SALES_SQL,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
    return created.id;
  }

  const settingsDeps = () => ({
    db,
    installation: { kind: "none" } as const,
    staleRefresh: { registry: jobDeps.registry, asyncSourcesStore: true },
  });
  const policy = (datasetId: string, seconds: number) =>
    setDatasetCachePolicy(
      settingsDeps(),
      ana,
      { workspaceId, datasetId },
      { kind: "duration", seconds },
    );
  const stale = (datasetId: string, seconds: number | null) =>
    setDatasetStale(settingsDeps(), ana, { workspaceId, datasetId }, seconds);

  const published = (datasetId: string): QueryRunRequest => ({
    target: { kind: "dataset", datasetId, source: "published" },
    params: {},
    origin: "page",
  });
  const read = (actor: Actor, datasetId = sales, deps: QueryJobDeps = jobDeps) =>
    runQuery(deps, actor, workspaceId, published(datasetId));
  const regions = (rows: readonly (readonly unknown[])[]) => rows.map((row) => row[1]);

  /**
   * A published page that declares those datasets, without widgets: what opens is its declaration.
   */
  async function publishedPage(datasets: Record<string, string>): Promise<string> {
    const pages = { db, widgets: mockRegistry(), reviewer };
    const made = await createPage(pages, ana, {
      workspaceId,
      name: `Tablero ${uuidv7().slice(-6)}`,
      slug: `tablero-${uuidv7().slice(-12)}`,
      document: {
        schemaVersion: 1,
        title: "Ventas",
        datasets: Object.fromEntries(Object.entries(datasets).map(([k, id]) => [k, { id }])),
        variables: {},
        widgets: [],
      },
    });
    await publishPageVersion(pages, ana, {
      workspaceId,
      pageId: made.page.id,
      versionId: made.version.id,
    });
    return made.page.id;
  }

  /** Publishes a new version of the page that no longer declares any dataset. */
  async function republishWithout(pageId: string): Promise<void> {
    const pages = { db, widgets: mockRegistry(), reviewer };
    const saved = await savePageVersion(pages, ana, {
      workspaceId,
      pageId,
      baseNumber: 1,
      document: { schemaVersion: 1, title: "Ventas", datasets: {}, variables: {}, widgets: [] },
    });
    await publishPageVersion(pages, ana, { workspaceId, pageId, versionId: saved.version.id });
  }

  /** What changes the source: now the sales are others. */
  function changeSource(...next: string[]) {
    salesRows.splice(0, salesRows.length, ...next.map((region, i) => [i + 1, region]));
  }

  const jobs = () => db.select().from(queryJob).where(eq(queryJob.workspaceId, workspaceId));
  const history = () =>
    db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId)).orderBy(queryRun.id);
  const age = (ms: number) => clock.advance(ms);

  /** Runs the queue until nothing is left to do, as the task calls would. */
  async function drain(deps: QueryJobDeps = jobDeps) {
    for (let call = 0; call < 10; call += 1) {
      await db.execute(sql`update query_job set run_after = now() - interval '1 second'`);
      await runQueryJobs(deps);
      const open = (await jobs()).filter((j) => j.status === "queued" || j.status === "running");
      if (open.length === 0) return;
    }
    throw new Error("the queue did not drain");
  }

  /** Lets the refresh cooldown pass, which the database measures. */
  const coolDown = () =>
    db.execute(
      sql`update query_job set finished_at = finished_at - ${`${REFRESH_COOLDOWN_MS * 2} milliseconds`}::interval where finished_at is not null`,
    );

  async function failure(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      if (!isAppError(error)) throw error;
      return error;
    }
    throw new Error("expected an error");
  }

  /** Reads once, lets the policy pass and leaves it expired but within the cap. */
  async function expired() {
    expect((await read(beto)).origin).toBe("source");
    age(90_000);
  }

  describe("lo vencido se entrega solo a quien lo pidió, marcado y dentro de su tope", () => {
    it("sin la opción, lo vencido nunca se entrega (como siempre) y no se encola nada", async () => {
      await stale(sales, null);
      await expired();
      const again = await read(beto);
      expect(again).toMatchObject({ origin: "source", stale: false, refresh: null });
      expect(await jobs()).toHaveLength(0);
    });

    it("con la opción, lo vencido se entrega al momento, sin ir a la fuente, marcado y con su edad", async () => {
      await expired();
      const before = source.activity.queries;
      const served = await read(caro);
      expect(source.activity.queries).toBe(before);
      expect(served).toMatchObject({
        origin: "cache",
        stale: true,
        refresh: "started",
        ageSeconds: 90,
      });
      expect(served.expiresAt?.toISOString()).toBe("2031-06-10T12:01:00.000Z");
      // The route responds with this schema, which is strict: both fields have to be in it.
      expect(runResultSchema.parse(served)).toMatchObject({
        stale: true,
        refresh: "started",
        expiresAt: "2031-06-10T12:01:00.000Z",
      });
      expect(regions(served.rows)).toEqual(["norte", "sur"]);
      // The run stays in the history as one from the cache.
      expect((await history()).at(-1)).toMatchObject({ fromCache: true, status: "succeeded" });
    });

    it("lo vigente sigue sin marcarse: no es vencido", async () => {
      await read(beto);
      age(30_000);
      expect(await read(beto)).toMatchObject({ origin: "cache", stale: false, refresh: null });
      expect(await jobs()).toHaveLength(0);
    });

    it("pasado vence + tope, vuelve a esperar a la fuente, ni un instante antes ni después", async () => {
      await read(beto);
      // It expires at 60 s and is tolerated 600 s more: until second 660.
      age(660_000 - 1);
      expect((await read(beto)).stale).toBe(true);
      age(1);
      const after = await read(beto);
      expect(after).toMatchObject({ origin: "source", stale: false, refresh: null });
    });

    it("el tope de vida de la instalación manda, también sobre lo vencido", async () => {
      const short = makeDeps(db, { maxAgeMs: 2 * HOUR });
      await policy(sales, 3600);
      await stale(sales, 7 * 24 * 3600);
      expect((await read(beto, sales, short)).origin).toBe("source");
      age(2 * HOUR - 1);
      expect((await read(beto, sales, short)).stale).toBe(true);
      age(1);
      expect(await read(beto, sales, short)).toMatchObject({ origin: "source", stale: false });
    });

    it("con una política que no vence por tiempo la opción no hace nada", async () => {
      await setDatasetCachePolicy(
        settingsDeps(),
        ana,
        { workspaceId, datasetId: sales },
        {
          kind: "manual",
        },
      );
      await read(beto);
      age(30 * 24 * HOUR - 1);
      // Current up to the life cap: it is not "expired".
      expect(await read(beto)).toMatchObject({ origin: "cache", stale: false, refresh: null });
      // With "without cache" nothing is saved: nor is there anything expired to deliver.
      await setDatasetCachePolicy(
        settingsDeps(),
        ana,
        { workspaceId, datasetId: sales },
        {
          kind: "none",
        },
      );
      expect(await read(beto)).toMatchObject({ origin: "source", stale: false });
      expect(await read(beto)).toMatchObject({ origin: "source", stale: false });
    });

    it("apagar la opción deja de entregar lo vencido en el pedido siguiente; encenderla no revive nada", async () => {
      await stale(sales, null);
      await read(beto);
      age(90_000);
      // The entry was saved without tolerance: it no longer exists. Turning the option on now does
      // not bring it.
      await stale(sales, 600);
      expect(await read(beto)).toMatchObject({ origin: "source", stale: false });
      // Saved with the option on, it is indeed delivered; turning it off stops delivering it.
      age(90_000);
      expect((await read(beto)).stale).toBe(true);
      await stale(sales, null);
      expect(await read(beto)).toMatchObject({ origin: "source", stale: false });
    });

    it("el precalentado y la cola de consultas largas nunca reciben lo vencido", async () => {
      await expired();
      // Prewarming calculates the expired: it does not take it as current or deliverable.
      await db.update(dataset).set({ prewarmUserId: beto.userId }).where(eq(dataset.id, sales));
      const warmed = await runPrewarm(jobDeps, { now: new Date(), batch: 10 });
      expect(warmed).toMatchObject({ warmed: 1, fresh: 0 });
      await db.update(dataset).set({ prewarmUserId: null }).where(eq(dataset.id, sales));
      expect(await jobs()).toHaveLength(0);

      // A long query runs against the source when what was saved expired.
      age(90_000);
      const before = source.activity.queries;
      const view = await submitQueryJob(jobDeps, beto, workspaceId, {
        ...published(sales),
        target: { kind: "dataset", datasetId: sales, source: "published" },
      });
      await drain();
      expect(source.activity.queries).toBe(before + 1);
      expect(view.jobId).toBeDefined();
    });

    it("lo que guarda la cola de consultas largas también se puede entregar vencido: vive más", async () => {
      // Nothing saved before: the only thing there is is what the long query left.
      await submitQueryJob(jobDeps, beto, workspaceId, {
        target: { kind: "dataset", datasetId: sales, source: "published" },
        params: {},
        origin: "page",
        // With the same time as the readers, the queue and the direct path share a key (ADR 0041).
        limits: LIMITS,
      });
      await drain();
      age(90_000);
      expect(await read(caro)).toMatchObject({ origin: "cache", stale: true });
    });

    it("una instancia con el reloj atrasado no entrega lo vencido sin marca: ni con la opción, ni tras apagarla, ni por la cola, ni al precalentado", async () => {
      // The expiry is counted by the cache service, not by each process's clock (ADR 0111, «Changes from the review»). This instance believes there are two minutes left for what already
      // expired.
      const late = makeDeps(db, { lagMs: 2 * MINUTE });
      await expired();
      const before = source.activity.queries;
      // With the option: for its clock it did not expire, and the current is no longer there. It
      // calculates; it does not take it as current.
      expect(await read(caro, sales, late)).toMatchObject({ origin: "source", stale: false });
      expect(source.activity.queries).toBe(before + 1);
      // What it just saved expires in turn, and the option is turned off: it does not receive it as
      // current either.
      age(90_000);
      await stale(sales, null);
      expect(await read(caro, sales, late)).toMatchObject({ origin: "source", stale: false });
      expect(source.activity.queries).toBe(before + 2);
      // With the option on again: neither the queue nor prewarming take it as current.
      await stale(sales, 600);
      expect((await read(caro, sales, late)).origin).toBe("cache");
      age(90_000);
      await submitQueryJob(late, beto, workspaceId, {
        target: { kind: "dataset", datasetId: sales, source: "published" },
        params: {},
        origin: "page",
        limits: LIMITS,
      });
      await drain(late);
      expect(source.activity.queries).toBe(before + 3);
      age(90_000);
      await db.update(dataset).set({ prewarmUserId: beto.userId }).where(eq(dataset.id, sales));
      expect(await runPrewarm(late, { now: new Date(), batch: 10 })).toMatchObject({
        warmed: 1,
        fresh: 0,
      });
      await db.update(dataset).set({ prewarmUserId: null }).where(eq(dataset.id, sales));
      expect(source.activity.queries).toBe(before + 4);
    });

    it("el borrador y el SQL suelto nunca entran a la caché, tampoco vencidos", async () => {
      const run = () =>
        runQuery(jobDeps, ana, workspaceId, {
          target: { kind: "dataset", datasetId: sales, source: "draft" },
          params: {},
          origin: "editor",
        });
      expect(await run()).toMatchObject({ origin: "source", stale: false });
      age(90_000);
      expect(await run()).toMatchObject({ origin: "source", stale: false });
      expect(await jobs()).toHaveLength(0);
    });
  });

  describe("la misma llave: nunca algo ajeno", () => {
    async function scoped() {
      const region = (
        await createUserAttribute({ db }, ana, { workspaceId, key: "region", type: "text" })
      ).id;
      const grant = (userId: string, values: string[]) =>
        setAttributeGrant({ db }, ana, {
          workspaceId,
          attributeId: region,
          subject: { userId },
          grant: { all: false, values },
        });
      await grant(beto.userId, ["norte"]);
      await grant(caro.userId, ["sur"]);
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: sales,
        rows: [{ column: "region", attributeId: region }],
        columns: [],
      });
      return region;
    }

    it("otro alcance no recibe lo vencido de Beto, y recibe lo suyo", async () => {
      await scoped();
      expect(regions((await read(beto)).rows)).toEqual(["norte"]);
      age(90_000);
      const mine = await read(beto);
      expect(mine).toMatchObject({ stale: true });
      expect(regions(mine.rows)).toEqual(["norte"]);
      // Caro has another scope: goes to the source and receives their own, not Beto's expired.
      const hers = await read(caro);
      expect(hers).toMatchObject({ origin: "source", stale: false, refresh: null });
      expect(regions(hers.rows)).toEqual(["sur"]);
      // And afterwards, their expired is theirs.
      age(90_000);
      const later = await read(caro);
      expect(later.stale).toBe(true);
      expect(regions(later.rows)).toEqual(["sur"]);
    });

    it("el refresco de Beto guarda bajo el alcance de Beto: Caro nunca lo recibe", async () => {
      await scoped();
      await read(beto);
      age(90_000);
      await read(beto);
      await drain();
      expect(regions((await read(beto)).rows)).toEqual(["norte"]);
      expect((await read(caro)).origin).toBe("source");
    });

    it("si cambia la regla de acceso, lo vencido de antes no se entrega", async () => {
      const region = await scoped();
      await read(beto);
      age(90_000);
      // Now Beto sees both regions: their scope changed, their key too.
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: region,
        subject: { userId: beto.userId },
        grant: { all: false, values: ["norte", "sur"] },
      });
      const served = await read(beto);
      expect(served).toMatchObject({ origin: "source", stale: false });
      expect(regions(served.rows)).toEqual(["norte", "sur"]);
    });

    it("quien perdió el permiso para consultar no recibe lo vencido", async () => {
      await expired();
      await db
        .update(member)
        .set({ role: "viewer" })
        .where(sql`${member.userId} = ${beto.userId} and ${member.workspaceId} = ${workspaceId}`);
      const demoted: Actor = { ...beto, role: "viewer" } as Actor;
      const error = await failure(read(demoted));
      expect(error.code).toBe("forbidden");
      expect(await jobs()).toHaveLength(0);
    });
  });

  describe("el refresco corre por la cola, de a uno por llave", () => {
    it("recalcula con lo de ahora y el siguiente lector lo recibe vigente, de la misma llave", async () => {
      await expired();
      changeSource("oeste", "este", "centro");
      expect(regions((await read(beto)).rows)).toEqual(["norte", "sur"]);
      const before = source.activity.queries;
      await drain();
      expect(source.activity.queries).toBe(before + 1);
      const next = await read(caro);
      expect(next).toMatchObject({ origin: "cache", stale: false, refresh: null, ageSeconds: 0 });
      expect(regions(next.rows)).toEqual(["oeste", "este", "centro"]);
      // What the refresh saved can also be delivered expired when its turn comes: it lives longer.
      age(90_000);
      expect(await read(caro)).toMatchObject({ origin: "cache", stale: true });
      // The job belongs to whoever received the expired, leaves their history and no long result.
      const [job] = await jobs();
      expect(job).toMatchObject({
        userId: beto.userId,
        origin: "page",
        status: "succeeded",
        resultKey: null,
        request: null,
        requestVersion: QUERY_JOB_REQUEST_VERSION,
      });
      expect(job?.refreshKey).toMatch(/^[0-9a-f]{64}$/);
      expect(await files.list(`query-jobs/${workspaceId}/`)).toHaveLength(0);
      const runs = await history();
      expect(runs.filter((r) => !r.fromCache)).toHaveLength(2); // the first and the refresh
    });

    it("quien solo ve una página recibe lo vencido por ella y su refresco se encola por ella, a su nombre (ADR 0183)", async () => {
      const dani = await addMember(
        db,
        workspaceId,
        (await insertUser(db, `dani-${uuidv7()}@ejemplo.test`)).id,
        "viewer",
      );
      const pageId = await publishedPage({ ventas: sales });
      const byPage = (actor: Actor) =>
        runQuery(jobDeps, actor, workspaceId, { ...published(sales), page: { pageId } });
      await expired();
      changeSource("oeste", "este", "centro");
      // The expired comes out now, and the refresh stays in the queue: before, `unavailable` came
      // out and nothing.
      const answer = await byPage(dani);
      expect(answer).toMatchObject({ stale: true, refresh: "started" });
      expect(regions(answer.rows)).toEqual(["norte", "sur"]);
      const [queued] = await jobs();
      expect(queued).toMatchObject({
        userId: dani.userId,
        status: "queued",
        requestVersion: QUERY_JOB_REQUEST_VERSION,
      });
      await drain();
      expect((await jobs())[0]).toMatchObject({ status: "succeeded", error: null });
      // The next reader, through the page, receives it current.
      const next = await byPage(dani);
      expect(next).toMatchObject({ origin: "cache", stale: false, refresh: null });
      expect(regions(next.rows)).toEqual(["oeste", "este", "centro"]);
    });

    it("el refresco de quien solo ve se vuelve a autorizar al correr: si la página ya no declara el dataset, no corre ni guarda", async () => {
      const dani = await addMember(
        db,
        workspaceId,
        (await insertUser(db, `dani-${uuidv7()}@ejemplo.test`)).id,
        "viewer",
      );
      const pageId = await publishedPage({ ventas: sales });
      await expired();
      changeSource("oeste");
      expect(
        await runQuery(jobDeps, dani, workspaceId, { ...published(sales), page: { pageId } }),
      ).toMatchObject({ stale: true, refresh: "started" });
      // Before it runs, the page is published without the dataset.
      await republishWithout(pageId);
      const before = source.activity.queries;
      await drain();
      expect(source.activity.queries).toBe(before);
      expect((await jobs())[0]).toMatchObject({
        status: "failed",
        error: expect.objectContaining({ code: "forbidden" }),
      });
      // Nothing new in the cache: whoever edits keeps receiving the expired from before.
      expect(regions((await read(beto)).rows)).toEqual(["norte", "sur"]);
    });

    it("aunque al trabajo le quede otro plazo, guarda bajo la llave de quien recibió lo vencido", async () => {
      await expired();
      await read(beto);
      // The time left to a job that already had its cut set is not the reader's.
      await db.execute(sql`update query_job set deadline_at = now() + interval '30 seconds'`);
      await drain();
      expect(await read(caro)).toMatchObject({ origin: "cache", stale: false, refresh: null });
    });

    it("varios lectores a la vez, en dos procesos, dejan un solo trabajo en cola", async () => {
      await expired();
      const otherDb = createDatabase(t.url, { poolMax: 4 });
      extra.push(otherDb);
      const other = makeDeps(otherDb);
      const answers = await Promise.all([
        ...[0, 1, 2, 3, 4, 5].map((i) =>
          read(i % 2 === 0 ? beto : caro, sales, i % 3 === 0 ? other : jobDeps),
        ),
      ]);
      for (const answer of answers) expect(answer.stale).toBe(true);
      expect(answers.filter((a) => a.refresh === "started")).toHaveLength(1);
      expect(answers.filter((a) => a.refresh === "pending")).toHaveLength(5);
      expect(await jobs()).toHaveLength(1);
      await closeDatabase(otherDb);
      extra.length = 0;
    });

    it("mientras hay uno en cola o corriendo, otro lector recibe 'pending' y no se encola otro", async () => {
      await expired();
      expect((await read(beto)).refresh).toBe("started");
      expect((await read(caro)).refresh).toBe("pending");
      // Running (taken by the queue) another is not enqueued either.
      await db
        .update(queryJob)
        .set({ status: "running", leaseUntil: sql`now() + interval '1 minute'` });
      expect((await read(caro)).refresh).toBe("pending");
      expect(await jobs()).toHaveLength(1);
    });

    it("los refrescos no se ponen delante de una consulta larga: por más que haya en la fila, la de una persona se toma primero", async () => {
      // Six expired keys of the same dataset (six row caps), and Beto reads them all.
      const withRows = (maxRows: number): QueryRunRequest => ({
        ...published(sales),
        limits: { maxRows },
      });
      for (let n = 1; n <= 6; n += 1) {
        expect((await runQuery(jobDeps, beto, workspaceId, withRows(n))).origin).toBe("source");
      }
      age(90_000);
      for (let n = 1; n <= 6; n += 1) {
        expect(await runQuery(jobDeps, beto, workspaceId, withRows(n))).toMatchObject({
          stale: true,
          refresh: "started",
        });
      }
      expect(await jobs()).toHaveLength(6);
      // Afterwards, Caro asks for a long query on another connection.
      const elsewhere = (
        await createConnection(roomy(jobDeps), ana, {
          workspaceId,
          name: "Otra tienda",
          connectorId: "memory-sql-whole",
          config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
        })
      ).id;
      const view = await submitQueryJob(jobDeps, caro, workspaceId, {
        target: {
          kind: "dataset",
          datasetId: await newDataset("Otras ventas", elsewhere),
          source: "published",
        },
        params: {},
        origin: "editor",
      });
      // The first task call takes Caro's, even though the six refreshes arrived earlier.
      await db.execute(sql`update query_job set run_after = now() - interval '1 second'`);
      expect(await runQueryJobs(jobDeps)).toMatchObject({ claimed: 1, succeeded: 1 });
      const after = await jobs();
      expect(after.find((job) => job.id === view.jobId)).toMatchObject({ status: "succeeded" });
      expect(
        after.filter((job) => job.refreshKey !== null && job.status === "queued"),
      ).toHaveLength(6);
      // And the refreshes run afterwards, in order of arrival.
      await drain();
      expect((await jobs()).every((job) => job.status === "succeeded")).toBe(true);
    });

    describe("el tope de refrescos pendientes de una conexión", () => {
      // The cap is `QUERY_QUEUE_MAX`: here, three.
      const withRows = (maxRows: number): QueryRunRequest => ({
        ...published(sales),
        limits: { maxRows },
      });
      const pending = async () =>
        (await jobs()).filter((job) => job.status === "queued" || job.status === "running");
      /** One expired key of the same dataset for each row cap. */
      const expireKeys = async (one: ReturnType<typeof makeDeps>, keys: readonly number[]) => {
        for (const n of keys) {
          expect((await runQuery(one, beto, workspaceId, withRows(n))).origin).toBe("source");
        }
        age(90_000);
      };

      it("no lo pasa ni con dos procesos a la vez en el borde; pasado el tope responde 'unavailable' y sigue entregando lo vencido", async () => {
        const otherDb = createDatabase(t.url, { poolMax: 4 });
        extra.push(otherDb);
        const one = makeDeps(db, { maxWaiting: 3 });
        const two = makeDeps(otherDb, { maxWaiting: 3 });
        const keys = [1, 2, 3, 4, 5, 6, 7, 8];
        await expireKeys(one, keys);
        // The eight at once, spread between the two processes.
        const burst = await Promise.all(
          keys.map((n) => runQuery(n % 2 === 0 ? one : two, beto, workspaceId, withRows(n))),
        );
        // All receive the expired, marked; none waits for the source.
        for (const answer of burst) expect(answer.stale).toBe(true);
        // Never more than three in the queue, and each "started" left its job.
        expect((await pending()).length).toBeLessThanOrEqual(3);
        expect(burst.filter((a) => a.refresh === "started")).toHaveLength((await pending()).length);
        // One by one (nobody else on the lock) the queue fills to exactly the cap, and not one more.
        for (const n of keys) await runQuery(one, beto, workspaceId, withRows(n));
        expect(await pending()).toHaveLength(3);
        const full = await runQuery(two, caro, workspaceId, withRows(8));
        const waiting = new Set((await pending()).map((job) => job.refreshKey));
        expect(waiting.size).toBe(3);
        expect(full.stale).toBe(true);
        expect(["pending", "unavailable"]).toContain(full.refresh);
        await closeDatabase(otherDb);
        extra.length = 0;
      });

      it("es de la conexión: otra conexión tiene su propia fila", async () => {
        const one = makeDeps(db, { maxWaiting: 3 });
        const keys = [1, 2, 3, 4];
        await expireKeys(one, keys);
        for (const n of keys) await runQuery(one, beto, workspaceId, withRows(n));
        expect(await pending()).toHaveLength(3);
        const elsewhere = await newDataset("Ventas en otra conexión", asyncConnectionId);
        await policy(elsewhere, 60);
        await stale(elsewhere, 600);
        expect((await read(beto, elsewhere, one)).origin).toBe("source");
        age(90_000);
        expect(await read(beto, elsewhere, one)).toMatchObject({
          stale: true,
          refresh: "started",
        });
      });

      it("cuando la cola corre los que tenía, hay lugar otra vez para las llaves que quedaron fuera", async () => {
        const one = makeDeps(db, { maxWaiting: 3 });
        // Seven: three run, three get in afterwards and one is left out again.
        const keys = [1, 2, 3, 4, 5, 6, 7];
        await expireKeys(one, keys);
        for (const n of keys) await runQuery(one, beto, workspaceId, withRows(n));
        expect(await pending()).toHaveLength(3);
        await drain(one);
        const later = [];
        for (const n of keys) later.push(await runQuery(one, beto, workspaceId, withRows(n)));
        expect(later.filter((a) => a.refresh === "started")).toHaveLength(3);
        expect(await pending()).toHaveLength(3);
      });
    });

    it("el refresco se cuenta bajo el candado de su conexión: mientras otro lo tiene no se encola, y responde 'unavailable' sin esperar más que su tramo", async () => {
      await expired();
      const otherDb = createDatabase(t.url, { poolMax: 2 });
      extra.push(otherDb);
      // Another transaction distributes on the connection: it has its row taken.
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = () => {};
      const taken = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holder = otherDb.transaction(async (tx) => {
        await tx.execute(
          sql`select id from connection where id = ${connectionId} for no key update`,
        );
        locked();
        await held;
      });
      await taken;
      try {
        const served = await read(beto);
        expect(served).toMatchObject({ stale: true, refresh: "unavailable" });
        expect(await jobs()).toHaveLength(0);
      } finally {
        release();
        await holder;
      }
      // Once the lock is released, the next reader enqueues it.
      expect((await read(beto)).refresh).toBe("started");
      expect(await jobs()).toHaveLength(1);
      await closeDatabase(otherDb);
      extra.length = 0;
    });

    it("si otro ya calcula la llave (reclamo con dueño), el trabajo no calcula ni espera, y termina bien", async () => {
      await expired();
      await read(beto);
      const [job] = await jobs();
      const key = job?.refreshKey ?? "";
      // Another instance calculates this key: it has its claim.
      const flight = resultNames({ workspaceId, digest: key }).flight;
      expect(
        await jobDeps.queryCache?.cache.setIfAbsent(flight, "otra-instancia", { ttlMs: MINUTE }),
      ).toBe(true);
      const before = source.activity.queries;
      await drain();
      expect(source.activity.queries).toBe(before);
      expect((await jobs())[0]).toMatchObject({ status: "succeeded", error: null });
      // It left neither a failed run nor a successful one: it was not necessary.
      expect((await history()).filter((r) => r.status === "failed")).toHaveLength(0);
      // The expired keeps being delivered.
      expect((await read(beto)).stale).toBe(true);
    });

    it("si ya hay algo vigente cuando le toca al trabajo, no calcula", async () => {
      await expired();
      expect((await read(beto)).refresh).toBe("started");
      // Before the job runs, prewarming recalculates and leaves the new current.
      changeSource("norte", "sur", "este");
      await db.update(dataset).set({ prewarmUserId: beto.userId }).where(eq(dataset.id, sales));
      expect(await runPrewarm(jobDeps, { now: new Date(), batch: 10 })).toMatchObject({
        warmed: 1,
      });
      await db.update(dataset).set({ prewarmUserId: null }).where(eq(dataset.id, sales));
      const before = source.activity.queries;
      await drain();
      // The job saw something current and did not go back to the source.
      expect(source.activity.queries).toBe(before);
      expect((await jobs())[0]).toMatchObject({ status: "succeeded" });
      expect(regions((await read(caro)).rows)).toEqual(["norte", "sur", "este"]);
    });
  });

  describe("si el refresco falla, tarda o muere, no se pierde ni se daña nada", () => {
    /** Makes the source fail: the table no longer exists. */
    function breakSource() {
      const [table] = tables.splice(0, tables.length);
      return () => {
        if (table) tables.push(table);
      };
    }

    it("si falla no se guarda nada, queda como ejecución fallida y lo vencido se sigue entregando", async () => {
      await expired();
      const restore = breakSource();
      await read(beto);
      await drain();
      const [job] = await jobs();
      expect(job).toMatchObject({ status: "failed" });
      expect((await history()).some((r) => r.status === "failed")).toBe(true);
      restore();
      // The expired is still the previous one.
      const again = await read(caro);
      expect(again.stale).toBe(true);
      expect(regions(again.rows)).toEqual(["norte", "sur"]);
    });

    it("a lo más un intento por minuto por llave: tras una falla no se vuelve a pedir enseguida", async () => {
      await expired();
      breakSource();
      expect((await read(beto)).refresh).toBe("started");
      await drain();
      // It just failed: another reader does not launch another attempt, and the expired is
      // delivered all the same.
      const soon = await read(caro);
      expect(soon).toMatchObject({ stale: true, refresh: "unavailable" });
      expect(await jobs()).toHaveLength(1);
      // Once the cooldown passes, the next reader tries again.
      await coolDown();
      expect((await read(caro)).refresh).toBe("started");
      expect(await jobs()).toHaveLength(2);
    });

    it("si el proceso muere a la mitad, la cola cierra el trabajo y se vuelve a pedir", async () => {
      await expired();
      await read(beto);
      // The process running it died: it was left "running" with nobody to renew its take.
      await db
        .update(queryJob)
        .set({ status: "running", leaseUntil: sql`now() - interval '1 minute'` });
      await runQueryJobs(jobDeps);
      expect((await jobs())[0]).toMatchObject({ status: "failed" });
      // The old entry stays as it was and, once the cooldown passes, it is asked for again.
      await coolDown();
      const again = await read(caro);
      expect(again).toMatchObject({ stale: true, refresh: "started" });
      expect(regions(again.rows)).toEqual(["norte", "sur"]);
    });

    it("el reclamo de quien refrescaba vence solo: otro refresco puede calcular", async () => {
      await expired();
      await read(beto);
      const [job] = await jobs();
      const flight = resultNames({ workspaceId, digest: job?.refreshKey ?? "" }).flight;
      await jobDeps.queryCache?.cache.setIfAbsent(flight, "proceso-muerto", { ttlMs: 15_000 });
      age(16_000);
      changeSource("nuevo");
      await drain();
      expect(regions((await read(caro)).rows)).toEqual(["nuevo"]);
    });

    it("si tarda más que su plazo se corta por tiempo: no guarda nada y lo vencido se sigue entregando", async () => {
      // The refresh time limit is that of whoever received the expired (the time goes in the key).
      const quick = makeDeps(db, { limits: { ...LIMITS, timeoutMs: 400 } });
      // The time goes in the key: what is saved and what is expired belong to whoever asks with
      // this limit.
      expect((await read(beto, sales, quick)).origin).toBe("source");
      age(90_000);
      expect((await read(beto, sales, quick)).refresh).toBe("started");
      // The source does not respond: the refresh query is held until it passes its deadline.
      const open = closeGate();
      changeSource("nunca llega");
      await drain(quick);
      open();
      const [job] = await jobs();
      expect(job).toMatchObject({ status: "failed" });
      expect(job?.error).toMatchObject({ details: { limit: "time" } });
      const served = await read(caro, sales, quick);
      expect(served.stale).toBe(true);
      expect(regions(served.rows)).toEqual(["norte", "sur"]);
    });

    it("en una conexión con umbral de aviso, el refresco corre sin confirmar, guarda y queda marcado en el historial y en la auditoría, a nombre de quien recibió lo vencido", async () => {
      // Team decision of 22-Nov-2026 (ADR 0111): like prewarming. Whoever received the expired already
      // has their answer: there is nobody to ask for confirmation.
      const { updateConnection } = await import("./connections");
      const { listAudit } = await import("@mixto/db");
      const MB = 1024 * 1024;
      await updateConnection(roomy(jobDeps), ana, {
        workspaceId,
        connectionId,
        queryLimits: { confirmReadMb: 100 },
      });
      estimatedBytes = 300 * MB;
      // Whoever runs still has to confirm: without acceptance, it does not run.
      const asked = await failure(read(beto));
      expect(asked.details).toMatchObject({ reason: "read_confirmation_required" });
      const first = await runQuery(jobDeps, beto, workspaceId, {
        ...published(sales),
        confirmRead: { bytesRead: 300 * MB },
      });
      expect(first.origin).toBe("source");
      expect((await history()).at(-1)).toMatchObject({ readUnconfirmed: false });
      age(90_000);
      changeSource("este", "oeste");
      expect(await read(beto)).toMatchObject({ stale: true, refresh: "started" });
      const before = source.activity.queries;
      await drain();
      // The refresh ran over the threshold, without confirmation, and saved.
      expect(source.activity.queries).toBe(before + 1);
      expect((await jobs())[0]).toMatchObject({ status: "succeeded", error: null });
      const next = await read(caro);
      expect(next).toMatchObject({ origin: "cache", stale: false, refresh: null });
      expect(regions(next.rows)).toEqual(["este", "oeste"]);
      // Marked in the history, in Beto's name...
      const refreshed = (await history()).filter((run) => run.readUnconfirmed);
      expect(refreshed).toHaveLength(1);
      expect(refreshed[0]).toMatchObject({
        userId: beto.userId,
        status: "succeeded",
        fromCache: false,
      });
      // ...and in the audit.
      const audit = (
        await listAudit(db, { workspaceId, action: "query_run.read_unconfirmed" }, { limit: 50 })
      ).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actorId: beto.userId,
        entityId: sales,
        after: {
          runId: refreshed[0]?.id,
          confirmReadBytes: 100 * MB,
          estimatedBytesRead: 300 * MB,
        },
      });
      // The dataset record says so, so the screen warns it; without a threshold, no.
      const info = await getDatasetCacheSettings(settingsDeps(), ana, {
        workspaceId,
        datasetId: sales,
      });
      expect(info.stale?.unconfirmedReads).toBe(true);
      const elsewhere = await newDataset("Sin umbral", asyncConnectionId);
      const plain = await getDatasetCacheSettings(settingsDeps(), ana, {
        workspaceId,
        datasetId: elsewhere,
      });
      expect(plain.stale?.unconfirmedReads).toBe(false);
    });

    it("si los límites de la instalación cambiaron desde que se pidió, no guarda bajo la llave vieja", async () => {
      await expired();
      await read(beto);
      changeSource("otro", "otro2");
      const smaller = { ...jobDeps, limits: { ...LIMITS, maxRows: 1 } };
      await drain(smaller);
      expect((await jobs())[0]).toMatchObject({ status: "succeeded" });
      // Nothing was saved: the expired is still the previous one, and the source received no other
      // query.
      expect(regions((await read(caro)).rows)).toEqual(["norte", "sur"]);
    });
  });

  describe("a refresh still waiting in the queue runs only if it is still wanted (#14)", () => {
    /** Leaves one refresh queued and returns how many runs the history had at that moment. */
    async function queuedRefresh(): Promise<number> {
      await expired();
      expect((await read(beto)).refresh).toBe("started");
      return (await history()).length;
    }

    /** Publishes a version of the dataset that reads only the north. */
    async function saveNorthOnly(publish: boolean) {
      const draft = await openDraft({ db }, ana, { workspaceId, datasetId: sales });
      await saveDraft({ db }, ana, {
        workspaceId,
        datasetId: sales,
        query: 'select * from "tienda"."ventas" where region = \'norte\'',
        definition: draft.definition,
        expectedRevision: draft.revision,
      });
      await saveVersion({ db }, ana, { workspaceId, datasetId: sales, publish });
    }

    async function skipped(runsBefore: number) {
      await drain();
      expect((await jobs()).map((job) => job.status)).toEqual(["succeeded"]);
      // A run of the source leaves its row in the history: there is none.
      expect(await history()).toHaveLength(runsBefore);
    }

    it("turning the option off while it waits: the source is not asked", async () => {
      const before = await queuedRefresh();
      await stale(sales, null);
      await skipped(before);
    });

    it("publishing another version while it waits: the old text is not run", async () => {
      const before = await queuedRefresh();
      await saveNorthOnly(true);
      await skipped(before);
    });

    it("turned off and on again before it runs: it refreshes", async () => {
      const before = await queuedRefresh();
      await stale(sales, null);
      await stale(sales, 10 * 60);
      changeSource("tarde");
      await drain();
      expect(await history()).toHaveLength(before + 1);
      expect(regions((await read(caro)).rows)).toEqual(["tarde"]);
    });

    it("saving a version without publishing it: it refreshes", async () => {
      const before = await queuedRefresh();
      await saveNorthOnly(false);
      await drain();
      expect(await history()).toHaveLength(before + 1);
    });

    it("a queue without someone to ask for more refreshes still runs this one", async () => {
      const before = await queuedRefresh();
      const { refresh: _, ...withoutRefresh } = jobDeps;
      await drain(withoutRefresh);
      expect(await history()).toHaveLength(before + 1);
    });
  });

  describe("una invalidación, una versión nueva o un cambio de fuente cortan lo vencido", () => {
    it.each(["dataset", "connection", "all"] as const)(
      "invalidar a mano (%s) deja de entregar lo vencido",
      async (kind) => {
        const own = await newDataset(`Ventas ${kind}`, connectionId);
        await policy(own, 60);
        await stale(own, 600);
        expect((await read(beto, own)).origin).toBe("source");
        age(90_000);
        expect((await read(caro, own)).stale).toBe(true);
        const scope =
          kind === "dataset"
            ? { kind, datasetId: own }
            : kind === "connection"
              ? { kind, connectionId }
              : { kind };
        await invalidateCache({ db, queryCache: jobDeps.queryCache as QueryCacheDeps }, ana, {
          workspaceId,
          scope,
        });
        expect(await read(caro, own)).toMatchObject({
          origin: "source",
          stale: false,
          refresh: null,
        });
      },
    );

    it("un refresco que ya estaba calculando cuando se invalida guarda bajo la llave vieja: nadie lo ve", async () => {
      await expired();
      await read(beto);
      // The source holds the refresh query: it is in flight.
      const open = closeGate();
      const running = drain();
      await until(() => gate.held === 1);
      await invalidateCache({ db, queryCache: jobDeps.queryCache as QueryCacheDeps }, ana, {
        workspaceId,
        scope: { kind: "dataset", datasetId: sales },
      });
      changeSource("tarde");
      open();
      await running;
      // What the job calculated was left under the key from before invalidating: the reader goes to
      // the source.
      const served = await read(caro);
      expect(served).toMatchObject({ origin: "source", stale: false });
      expect(regions(served.rows)).toEqual(["tarde"]);
    });

    it("uno que todavía esperaba en la cola cuando se invalida corre después, lee las generaciones nuevas y guarda lo nuevo", async () => {
      await expired();
      await read(beto);
      await invalidateCache({ db, queryCache: jobDeps.queryCache as QueryCacheDeps }, ana, {
        workspaceId,
        scope: { kind: "dataset", datasetId: sales },
      });
      changeSource("tarde");
      await drain();
      const served = await read(caro);
      expect(served).toMatchObject({ origin: "cache", stale: false, refresh: null });
      expect(regions(served.rows)).toEqual(["tarde"]);
    });

    it("una versión nueva del dataset no recibe lo vencido de la anterior", async () => {
      await expired();
      const draft = await openDraft({ db }, ana, { workspaceId, datasetId: sales });
      await saveDraft({ db }, ana, {
        workspaceId,
        datasetId: sales,
        query: 'select * from "tienda"."ventas" where region = \'norte\'',
        definition: draft.definition,
        expectedRevision: draft.revision,
      });
      await saveVersion({ db }, ana, { workspaceId, datasetId: sales, publish: true });
      expect(await read(caro)).toMatchObject({ origin: "source", stale: false, refresh: null });
    });

    it("cambiar la credencial de la conexión corta lo vencido", async () => {
      await expired();
      const { updateConnection } = await import("./connections");
      // Writing the same key again seals the secret again: another key (ADR 0041).
      await updateConnection(roomy(jobDeps), ana, {
        workspaceId,
        connectionId,
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      });
      expect(await read(caro)).toMatchObject({ origin: "source", stale: false });
    });
  });

  describe("una fuente que lanza trabajos, en modo servidor y en serverless", () => {
    it("en serverless la opción no se enciende y lo vencido no se entrega, aunque la columna esté puesta", async () => {
      const onAsync = await newDataset("Ventas con trabajos", asyncConnectionId);
      const serverless = {
        ...settingsDeps(),
        staleRefresh: { registry: jobDeps.registry, asyncSourcesStore: false },
      };
      const error = await failure(
        setDatasetStale(serverless, ana, { workspaceId, datasetId: onAsync }, 600),
      );
      expect(error.details.reason).toBe("stale_not_available");
      const info = await getDatasetCacheSettings(serverless, ana, {
        workspaceId,
        datasetId: onAsync,
      });
      expect(info.stale).toMatchObject({ seconds: null, available: false });

      // Even if someone leaves it set (another installation, a mode change), the engine does not
      // serve it.
      await policy(onAsync, 60);
      await db.update(dataset).set({ cacheStaleSeconds: 600 }).where(eq(dataset.id, onAsync));
      const serverlessDeps = makeDeps(db, { asyncSourcesStore: false });
      expect((await read(beto, onAsync, serverlessDeps)).origin).toBe("source");
      age(90_000);
      expect(await read(beto, onAsync, serverlessDeps)).toMatchObject({
        origin: "source",
        stale: false,
        refresh: null,
      });
      expect(await jobs()).toHaveLength(0);

      // In server mode the queue waits in the same process and saves: it is indeed delivered.
      const inServer = await newDataset("Ventas con trabajos, en servidor", asyncConnectionId);
      await policy(inServer, 60);
      await stale(inServer, 600);
      const server = makeDeps(db, { asyncSourcesStore: true });
      await read(beto, inServer, server);
      age(90_000);
      expect((await read(beto, inServer, server)).stale).toBe(true);
      const ok = await getDatasetCacheSettings(settingsDeps(), ana, {
        workspaceId,
        datasetId: inServer,
      });
      expect(ok.stale).toMatchObject({ seconds: 600, available: true });
    });

    it("en modo servidor, con la cola que espera en el proceso, el refresco de una fuente con trabajos guarda y el siguiente lector lo recibe", async () => {
      const onAsync = await newDataset("Ventas con trabajos, residente", asyncConnectionId);
      await policy(onAsync, 60);
      await stale(onAsync, 600);
      const resident = makeDeps(db, { asyncSourcesStore: true, resident: true });
      expect((await read(beto, onAsync, resident)).origin).toBe("source");
      age(90_000);
      changeSource("nuevo");
      const served = await read(beto, onAsync, resident);
      expect(served).toMatchObject({ stale: true, refresh: "started" });
      await until(async () => (await jobs()).every((job) => job.status === "succeeded"), 15_000);
      const next = await read(caro, onAsync, resident);
      expect(next).toMatchObject({ origin: "cache", stale: false, refresh: null });
      expect(regions(next.rows)).toEqual(["nuevo"]);
    });

    it("en modo servidor, con umbral de aviso en una fuente con trabajos, el refresco también corre sin confirmar, guarda y queda marcado", async () => {
      // The confirmation of a source with jobs is asked by whoever drives its session, before
      // launching the job: a different path from that of a whole source. The decision is the same.
      const { updateConnection } = await import("./connections");
      const { listAudit } = await import("@mixto/db");
      const MB = 1024 * 1024;
      const onAsync = await newDataset("Ventas con trabajos y umbral", asyncConnectionId);
      await policy(onAsync, 60);
      await stale(onAsync, 600);
      await updateConnection(roomy(jobDeps), ana, {
        workspaceId,
        connectionId: asyncConnectionId,
        queryLimits: { confirmReadMb: 100 },
      });
      estimatedBytes = 300 * MB;
      const resident = makeDeps(db, { asyncSourcesStore: true, resident: true });
      const first = await runQuery(resident, beto, workspaceId, {
        ...published(onAsync),
        confirmRead: { bytesRead: 300 * MB },
      });
      expect(first.origin).toBe("source");
      age(90_000);
      changeSource("nuevo");
      expect(await read(beto, onAsync, resident)).toMatchObject({
        stale: true,
        refresh: "started",
      });
      await until(
        async () =>
          (await jobs()).every((job) => job.status !== "queued" && job.status !== "running"),
        15_000,
      );
      expect((await jobs())[0]).toMatchObject({ status: "succeeded", error: null });
      const next = await read(caro, onAsync, resident);
      expect(next).toMatchObject({ origin: "cache", stale: false, refresh: null });
      expect(regions(next.rows)).toEqual(["nuevo"]);
      const refreshed = (await history()).filter((run) => run.readUnconfirmed);
      expect(refreshed).toHaveLength(1);
      expect(refreshed[0]).toMatchObject({ userId: beto.userId, status: "succeeded" });
      const audit = (
        await listAudit(db, { workspaceId, action: "query_run.read_unconfirmed" }, { limit: 50 })
      ).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actorId: beto.userId, entityId: onAsync });
    });

    it("sin quien refresque, ningún dataset entrega lo vencido", async () => {
      await expired();
      const { refresh: _refresh, ...without } = jobDeps;
      const served = await runQuery(without, beto, workspaceId, published(sales));
      expect(served).toMatchObject({ origin: "source", stale: false, refresh: null });
    });
  });

  describe("elegir la opción", () => {
    it("queda en la auditoría con su antes y su después, y pide poder editar consultas", async () => {
      const { listAudit } = await import("@mixto/db");
      await stale(sales, 7200);
      const rows = (await listAudit(db, { workspaceId, action: "dataset.updated" }, { limit: 50 }))
        .rows;
      expect(rows[0]).toMatchObject({
        entityId: sales,
        before: { cacheStaleSeconds: 600 },
        after: { cacheStaleSeconds: 7200 },
      });
      // Repeating the same value does not leave another row.
      await stale(sales, 7200);
      expect(
        (await listAudit(db, { workspaceId, action: "dataset.updated" }, { limit: 50 })).rows,
      ).toHaveLength(rows.length);
      const viewer = await addMember(
        db,
        workspaceId,
        (await insertUser(db, `vera-${uuidv7()}@ejemplo.test`)).id,
        "viewer",
      );
      const denied = await failure(
        setDatasetStale(settingsDeps(), viewer, { workspaceId, datasetId: sales }, 1),
      );
      expect(denied.code).toBe("forbidden");
      // It did not change.
      const [row] = await db.select().from(dataset).where(eq(dataset.id, sales));
      expect(row?.cacheStaleSeconds).toBe(7200);
    });

    it("de 1 segundo a 7 días; fuera de eso se rechaza y no cambia nada", async () => {
      for (const bad of [0, -5, 604_801, 1.5]) {
        const error = await failure(stale(sales, bad));
        expect(error.code, String(bad)).toBe("validation_failed");
      }
      await stale(sales, 1);
      await stale(sales, 604_800);
      const [row] = await db.select().from(dataset).where(eq(dataset.id, sales));
      expect(row?.cacheStaleSeconds).toBe(604_800);
    });

    it("la ficha dice si aplica con la política de hoy", async () => {
      const info = await getDatasetCacheSettings(settingsDeps(), ana, {
        workspaceId,
        datasetId: sales,
      });
      expect(info.stale).toEqual({
        seconds: 600,
        available: true,
        applies: true,
        unconfirmedReads: false,
      });
      await setDatasetCachePolicy(
        settingsDeps(),
        ana,
        { workspaceId, datasetId: sales },
        {
          kind: "manual",
        },
      );
      const manual = await getDatasetCacheSettings(settingsDeps(), ana, {
        workspaceId,
        datasetId: sales,
      });
      expect(manual.stale?.applies).toBe(false);
    });
  });
}

describe("con la caché en Postgres", () => defineTests("postgres"));
describe("con la caché en memoria", () => defineTests("memory"));
serviceSuite("redis", ["TEST_REDIS_URL"], "con la caché en Redis", () => defineTests("redis"));
