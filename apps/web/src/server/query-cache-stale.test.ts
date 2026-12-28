/**
 * "Servir y refrescar" (tarea 31 de F1, ADR 0111), con la base de verdad, la caché de Postgres con
 * el reloj de la prueba, la cola de consultas largas y una fuente de mentira que cuenta cuántas
 * consultas recibe. Las personas, las ventas y las regiones son inventadas.
 *
 * Cada prueba es una frase de la promesa que aprobó el equipo el 22-nov-2026:
 * - lo vencido se entrega solo a un dataset que encendió la opción, marcado, dentro de su tope;
 * - con la misma llave de siempre: nunca algo ajeno;
 * - se recalcula en segundo plano, de a uno por llave, por la cola;
 * - si el refresco falla, tarda o muere, no se pierde ni se daña nada;
 * - una invalidación, una versión nueva o un cambio de permiso cortan lo vencido.
 *
 * El tiempo de la caché lo mueve la prueba (`createManualClock`, ADR 0042). Lo que usa la hora de
 * la base (el enfriamiento del refresco, los turnos de la cola) se mueve escribiendo en sus filas,
 * no esperando.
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

// Las formas corren en un hilo: aquí arranca ya compilado (ADR 0263).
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
 * Quien revisa las páginas al guardar y publicar (ADR 0159, nota): el grupo de hilos de
 * verdad, ya compilados.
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
  /** Las tablas y las filas de la fuente de esta prueba: se pueden cambiar entre una lectura y otra. */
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
  /** Los otros "procesos" que se abrieron en la prueba: su base se cierra al terminar. */
  const extra: Database[] = [];
  /** La caché compartida por todas las "instancias" de la prueba, si el adaptador no es Postgres. */
  let shared: Cache | null = null;
  /** Lo que hay que cerrar y borrar al terminar la prueba (Redis). */
  const cleanups: (() => Promise<void>)[] = [];
  /** Retiene en la fuente las consultas que llegan mientras está cerrada (ver `withGate`). */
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
  /** Lo que la fuente dice que leería una consulta; `null`: lo que estime ella (nada que avisar). */
  let estimatedBytes: number | null = null;
  /** El mismo conector, con `execute` detrás de la compuerta: una consulta retenida sigue "en vuelo". */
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

  /** Las dependencias de una instancia: su propia base, pero la caché y la fuente son las mismas. */
  function makeDeps(
    database: Database,
    options: {
      maxAgeMs?: number;
      asyncSourcesStore?: boolean;
      resident?: boolean;
      limits?: QueryJobDeps["limits"];
      /** Cuánto atrasa el reloj de esta instancia respecto del servicio de caché. */
      lagMs?: number;
      /** `QUERY_QUEUE_MAX`: cuántas esperan en la cola corta, y el tope de refrescos pendientes. */
      maxWaiting?: number;
    } = {},
  ): QueryJobDeps {
    const registry = createConnectorRegistry();
    const memory = createMemorySqlConnector([source]);
    registry.register(withGate(memory));
    // La misma fuente sin trabajos: la consulta corre entera dentro de la llamada.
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
    // Postgres: cada instancia con su propia base. Memoria y Redis: una sola caché para todas (la
    // memoria es de un proceso; con Redis, lo que se comparte es el servicio).
    const cache =
      adapter === "postgres" || shared === null
        ? createPostgresCache(database, { now: clock.now })
        : shared;
    const maxAgeMs = options.maxAgeMs ?? MAX_AGE_MS;
    // El reloj del proceso. El del servicio de caché (el adaptador) es siempre `clock`.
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
    // Una fuente que no lanza trabajos, y otra que sí (`async_jobs`).
    connectionId = await connect("memory-sql-whole", "Tienda");
    asyncConnectionId = await connect("memory-sql", "Tienda con trabajos");
    sales = await newDataset("Ventas", connectionId);
    // Un minuto de vigencia y diez de tolerancia: lo que usan casi todas las pruebas.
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

  /** Una página publicada que declara esos datasets, sin widgets: lo que abre es su declaración. */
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

  /** Publica una versión nueva de la página que ya no declara ningún dataset. */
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

  /** Lo que cambia la fuente: ahora las ventas son otras. */
  function changeSource(...next: string[]) {
    salesRows.splice(0, salesRows.length, ...next.map((region, i) => [i + 1, region]));
  }

  const jobs = () => db.select().from(queryJob).where(eq(queryJob.workspaceId, workspaceId));
  const history = () =>
    db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId)).orderBy(queryRun.id);
  const age = (ms: number) => clock.advance(ms);

  /** Corre la cola hasta que no quede nada por hacer, como lo harían las llamadas de tareas. */
  async function drain(deps: QueryJobDeps = jobDeps) {
    for (let call = 0; call < 10; call += 1) {
      await db.execute(sql`update query_job set run_after = now() - interval '1 second'`);
      await runQueryJobs(deps);
      const open = (await jobs()).filter((j) => j.status === "queued" || j.status === "running");
      if (open.length === 0) return;
    }
    throw new Error("the queue did not drain");
  }

  /** Deja pasar el enfriamiento del refresco, que lo mide la base. */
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

  /** Lee una vez, deja pasar la política y la deja vencida pero dentro del tope. */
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
      // La ruta responde con este esquema, que es estricto: los dos campos tienen que estar en él.
      expect(runResultSchema.parse(served)).toMatchObject({
        stale: true,
        refresh: "started",
        expiresAt: "2031-06-10T12:01:00.000Z",
      });
      expect(regions(served.rows)).toEqual(["norte", "sur"]);
      // La ejecución queda en el historial como una de la caché.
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
      // Vence a los 60 s y se tolera 600 s más: hasta el segundo 660.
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
      // Vigente hasta el tope de vida: no es "vencido".
      expect(await read(beto)).toMatchObject({ origin: "cache", stale: false, refresh: null });
      // Con "sin caché" no se guarda nada: tampoco hay qué entregar vencido.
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
      // La entrada se guardó sin tolerancia: ya no existe. Encender la opción ahora no la trae.
      await stale(sales, 600);
      expect(await read(beto)).toMatchObject({ origin: "source", stale: false });
      // Guardada con la opción encendida, sí se entrega; apagarla la deja de entregar.
      age(90_000);
      expect((await read(beto)).stale).toBe(true);
      await stale(sales, null);
      expect(await read(beto)).toMatchObject({ origin: "source", stale: false });
    });

    it("el precalentado y la cola de consultas largas nunca reciben lo vencido", async () => {
      await expired();
      // El precalentado calcula lo vencido: no lo toma por vigente ni por entregable.
      await db.update(dataset).set({ prewarmUserId: beto.userId }).where(eq(dataset.id, sales));
      const warmed = await runPrewarm(jobDeps, { now: new Date(), batch: 10 });
      expect(warmed).toMatchObject({ warmed: 1, fresh: 0 });
      await db.update(dataset).set({ prewarmUserId: null }).where(eq(dataset.id, sales));
      expect(await jobs()).toHaveLength(0);

      // Una consulta larga corre contra la fuente cuando lo guardado venció.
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
      // Nada guardado antes: lo único que hay es lo que dejó la consulta larga.
      await submitQueryJob(jobDeps, beto, workspaceId, {
        target: { kind: "dataset", datasetId: sales, source: "published" },
        params: {},
        origin: "page",
        // Con el mismo tiempo que los lectores, la cola y el camino directo comparten llave (ADR 0041).
        limits: LIMITS,
      });
      await drain();
      age(90_000);
      expect(await read(caro)).toMatchObject({ origin: "cache", stale: true });
    });

    it("una instancia con el reloj atrasado no entrega lo vencido sin marca: ni con la opción, ni tras apagarla, ni por la cola, ni al precalentado", async () => {
      // El vencimiento lo cuenta el servicio de caché, no el reloj de cada proceso (ADR 0111,
      // "Cambios de la revisión"). Esta instancia cree que faltan dos minutos para lo que ya venció.
      const late = makeDeps(db, { lagMs: 2 * MINUTE });
      await expired();
      const before = source.activity.queries;
      // Con la opción: para su reloj no venció, y lo vigente ya no está. Calcula; no lo da por vigente.
      expect(await read(caro, sales, late)).toMatchObject({ origin: "source", stale: false });
      expect(source.activity.queries).toBe(before + 1);
      // Lo que recién guardó vence a su vez, y se apaga la opción: tampoco lo recibe como vigente.
      age(90_000);
      await stale(sales, null);
      expect(await read(caro, sales, late)).toMatchObject({ origin: "source", stale: false });
      expect(source.activity.queries).toBe(before + 2);
      // Con la opción de nuevo encendida: ni la cola ni el precalentado lo toman por vigente.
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
      // Caro tiene otro alcance: va a la fuente y recibe lo suyo, no lo vencido de Beto.
      const hers = await read(caro);
      expect(hers).toMatchObject({ origin: "source", stale: false, refresh: null });
      expect(regions(hers.rows)).toEqual(["sur"]);
      // Y después, lo vencido de ella es de ella.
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
      // Ahora Beto ve las dos regiones: su alcance cambió, su llave también.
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
      // Lo que guardó el refresco también se puede entregar vencido cuando le toque: vive más.
      age(90_000);
      expect(await read(caro)).toMatchObject({ origin: "cache", stale: true });
      // El trabajo es de quien recibió lo vencido, deja su historial y ningún resultado largo.
      const [job] = await jobs();
      expect(job).toMatchObject({
        userId: beto.userId,
        origin: "page",
        status: "succeeded",
        resultKey: null,
        request: null,
        requestVersion: 5,
      });
      expect(job?.refreshKey).toMatch(/^[0-9a-f]{64}$/);
      expect(await files.list(`query-jobs/${workspaceId}/`)).toHaveLength(0);
      const runs = await history();
      expect(runs.filter((r) => !r.fromCache)).toHaveLength(2); // la primera y el refresco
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
      // Lo vencido sale ya, y el refresco queda en la cola: antes salía `unavailable` y nada.
      const answer = await byPage(dani);
      expect(answer).toMatchObject({ stale: true, refresh: "started" });
      expect(regions(answer.rows)).toEqual(["norte", "sur"]);
      const [queued] = await jobs();
      expect(queued).toMatchObject({ userId: dani.userId, status: "queued", requestVersion: 5 });
      await drain();
      expect((await jobs())[0]).toMatchObject({ status: "succeeded", error: null });
      // El siguiente lector, por la página, lo recibe vigente.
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
      // Antes de que corra, la página se publica sin el dataset.
      await republishWithout(pageId);
      const before = source.activity.queries;
      await drain();
      expect(source.activity.queries).toBe(before);
      expect((await jobs())[0]).toMatchObject({
        status: "failed",
        error: expect.objectContaining({ code: "forbidden" }),
      });
      // Nada nuevo en la caché: quien edita sigue recibiendo lo vencido de antes.
      expect(regions((await read(beto)).rows)).toEqual(["norte", "sur"]);
    });

    it("aunque al trabajo le quede otro plazo, guarda bajo la llave de quien recibió lo vencido", async () => {
      await expired();
      await read(beto);
      // El plazo que le queda a un trabajo que ya tenía su corte fijado no es el del lector.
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
      // Corriendo (tomado por la cola) tampoco se encola otro.
      await db
        .update(queryJob)
        .set({ status: "running", leaseUntil: sql`now() + interval '1 minute'` });
      expect((await read(caro)).refresh).toBe("pending");
      expect(await jobs()).toHaveLength(1);
    });

    it("los refrescos no se ponen delante de una consulta larga: por más que haya en la fila, la de una persona se toma primero", async () => {
      // Seis llaves vencidas del mismo dataset (seis topes de filas), y Beto las lee todas.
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
      // Después, Caro pide una consulta larga en otra conexión.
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
      // La primera llamada de tareas toma la de Caro, aunque los seis refrescos llegaron antes.
      await db.execute(sql`update query_job set run_after = now() - interval '1 second'`);
      expect(await runQueryJobs(jobDeps)).toMatchObject({ claimed: 1, succeeded: 1 });
      const after = await jobs();
      expect(after.find((job) => job.id === view.jobId)).toMatchObject({ status: "succeeded" });
      expect(
        after.filter((job) => job.refreshKey !== null && job.status === "queued"),
      ).toHaveLength(6);
      // Y los refrescos corren después, por orden de llegada.
      await drain();
      expect((await jobs()).every((job) => job.status === "succeeded")).toBe(true);
    });

    describe("el tope de refrescos pendientes de una conexión", () => {
      // El tope es `QUERY_QUEUE_MAX`: aquí, tres.
      const withRows = (maxRows: number): QueryRunRequest => ({
        ...published(sales),
        limits: { maxRows },
      });
      const pending = async () =>
        (await jobs()).filter((job) => job.status === "queued" || job.status === "running");
      /** Una llave vencida del mismo dataset por cada tope de filas. */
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
        // Las ocho a la vez, repartidas entre los dos procesos.
        const burst = await Promise.all(
          keys.map((n) => runQuery(n % 2 === 0 ? one : two, beto, workspaceId, withRows(n))),
        );
        // Todas reciben lo vencido, marcado; ninguna espera a la fuente.
        for (const answer of burst) expect(answer.stale).toBe(true);
        // Nunca más de tres en la fila, y cada "started" dejó su trabajo.
        expect((await pending()).length).toBeLessThanOrEqual(3);
        expect(burst.filter((a) => a.refresh === "started")).toHaveLength((await pending()).length);
        // De a una (sin nadie más en el candado) la fila se llena hasta el tope justo, y ni una más.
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
        // Siete: tres corren, tres entran después y una vuelve a quedar fuera.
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
      // Otra transacción reparte en la conexión: tiene tomada su fila.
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
      // Suelto el candado, el siguiente lector lo encola.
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
      // Otra instancia calcula esta llave: tiene su reclamo.
      const flight = resultNames({ workspaceId, digest: key }).flight;
      expect(
        await jobDeps.queryCache?.cache.setIfAbsent(flight, "otra-instancia", { ttlMs: MINUTE }),
      ).toBe(true);
      const before = source.activity.queries;
      await drain();
      expect(source.activity.queries).toBe(before);
      expect((await jobs())[0]).toMatchObject({ status: "succeeded", error: null });
      // No dejó una ejecución fallida ni una exitosa: no era necesario.
      expect((await history()).filter((r) => r.status === "failed")).toHaveLength(0);
      // Lo vencido sigue entregándose.
      expect((await read(beto)).stale).toBe(true);
    });

    it("si ya hay algo vigente cuando le toca al trabajo, no calcula", async () => {
      await expired();
      expect((await read(beto)).refresh).toBe("started");
      // Antes de que corra el trabajo, el precalentado recalcula y deja lo nuevo vigente.
      changeSource("norte", "sur", "este");
      await db.update(dataset).set({ prewarmUserId: beto.userId }).where(eq(dataset.id, sales));
      expect(await runPrewarm(jobDeps, { now: new Date(), batch: 10 })).toMatchObject({
        warmed: 1,
      });
      await db.update(dataset).set({ prewarmUserId: null }).where(eq(dataset.id, sales));
      const before = source.activity.queries;
      await drain();
      // El trabajo vio algo vigente y no volvió a la fuente.
      expect(source.activity.queries).toBe(before);
      expect((await jobs())[0]).toMatchObject({ status: "succeeded" });
      expect(regions((await read(caro)).rows)).toEqual(["norte", "sur", "este"]);
    });
  });

  describe("si el refresco falla, tarda o muere, no se pierde ni se daña nada", () => {
    /** Hace fallar a la fuente: la tabla ya no existe. */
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
      // Lo vencido sigue siendo lo de antes.
      const again = await read(caro);
      expect(again.stale).toBe(true);
      expect(regions(again.rows)).toEqual(["norte", "sur"]);
    });

    it("a lo más un intento por minuto por llave: tras una falla no se vuelve a pedir enseguida", async () => {
      await expired();
      breakSource();
      expect((await read(beto)).refresh).toBe("started");
      await drain();
      // Recién falló: otro lector no lanza otro intento, y lo vencido se entrega igual.
      const soon = await read(caro);
      expect(soon).toMatchObject({ stale: true, refresh: "unavailable" });
      expect(await jobs()).toHaveLength(1);
      // Pasado el enfriamiento, el siguiente lector vuelve a intentarlo.
      await coolDown();
      expect((await read(caro)).refresh).toBe("started");
      expect(await jobs()).toHaveLength(2);
    });

    it("si el proceso muere a la mitad, la cola cierra el trabajo y se vuelve a pedir", async () => {
      await expired();
      await read(beto);
      // El proceso que lo corría murió: quedó "corriendo" sin quien renueve su toma.
      await db
        .update(queryJob)
        .set({ status: "running", leaseUntil: sql`now() - interval '1 minute'` });
      await runQueryJobs(jobDeps);
      expect((await jobs())[0]).toMatchObject({ status: "failed" });
      // La entrada vieja sigue como estaba y, pasado el enfriamiento, se vuelve a pedir.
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
      // El plazo del refresco es el de quien recibió lo vencido (el tiempo va en la llave).
      const quick = makeDeps(db, { limits: { ...LIMITS, timeoutMs: 400 } });
      // El tiempo va en la llave: lo guardado y lo vencido son de quien pide con este plazo.
      expect((await read(beto, sales, quick)).origin).toBe("source");
      age(90_000);
      expect((await read(beto, sales, quick)).refresh).toBe("started");
      // La fuente no responde: la consulta del refresco queda retenida hasta pasar su plazo.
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
      // Decisión del equipo del 22-nov-2026 (ADR 0111): como el precalentado. Quien recibió lo vencido
      // ya tiene su respuesta: no hay a quién pedirle la confirmación.
      const { updateConnection } = await import("./connections");
      const { listAudit } = await import("@mixto/db");
      const MB = 1024 * 1024;
      await updateConnection(roomy(jobDeps), ana, {
        workspaceId,
        connectionId,
        queryLimits: { confirmReadMb: 100 },
      });
      estimatedBytes = 300 * MB;
      // Quien ejecuta sigue teniendo que confirmar: sin lo aceptado, no corre.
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
      // El refresco corrió sobre el umbral, sin confirmación, y guardó.
      expect(source.activity.queries).toBe(before + 1);
      expect((await jobs())[0]).toMatchObject({ status: "succeeded", error: null });
      const next = await read(caro);
      expect(next).toMatchObject({ origin: "cache", stale: false, refresh: null });
      expect(regions(next.rows)).toEqual(["este", "oeste"]);
      // Marcado en el historial, a nombre de Beto...
      const refreshed = (await history()).filter((run) => run.readUnconfirmed);
      expect(refreshed).toHaveLength(1);
      expect(refreshed[0]).toMatchObject({
        userId: beto.userId,
        status: "succeeded",
        fromCache: false,
      });
      // ...y en la auditoría.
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
      // La ficha del dataset lo dice, para que la pantalla lo avise; sin umbral, no.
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
      // Nada se guardó: lo vencido sigue siendo lo de antes, y la fuente no recibió otra consulta.
      expect(regions((await read(caro)).rows)).toEqual(["norte", "sur"]);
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
      // La fuente retiene la consulta del refresco: está en vuelo.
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
      // Lo que calculó el trabajo quedó bajo la llave de antes de invalidar: el lector va a la fuente.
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
      // Volver a escribir la misma clave sella otra vez el secreto: otra llave (ADR 0041).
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

      // Aunque alguien la deje puesta (otra instalación, un cambio de modo), el motor no la sirve.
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

      // En modo servidor la cola espera en el mismo proceso y guarda: sí se entrega.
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
      // La confirmación de una fuente con trabajos la pide quien conduce su sesión, antes de
      // lanzar el trabajo: otro camino que el de una fuente entera. La decisión es la misma.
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
      // Repetir el mismo valor no deja otra fila.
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
      // No cambió.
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
