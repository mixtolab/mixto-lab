/**
 * La caché de resultados (tarea 10, ADR 0041) por la cola de consultas largas (tarea 11, ADR 0034).
 * La cola pasa por `runQuery`, así que usa la misma llave que el camino directo y toma la decisión
 * de acceso al correr. Lo que se prueba:
 *
 * - dos consultas largas iguales comparten, y alguien con otro alcance no recibe lo del otro;
 * - un cambio de regla entre pedir y correr vale: manda la decisión de al correr;
 * - un borrador no entra a la caché;
 * - la cola y el camino directo comparten la llave cuando piden los mismos límites, y no cuando
 *   el tiempo de cada una es otro (el tiempo va en la llave);
 * - una consulta que ya lanzó su trabajo en la fuente (otra llamada) no pasa por la caché: no se
 *   sirve lo guardado ni se guarda lo que recoja.
 *
 * Cada prueba corre por los dos caminos de la cola cuando importa: una fuente que lanza trabajos
 * (`async_jobs`) y una que corre entera dentro de la llamada. Las personas y las ventas son
 * inventadas.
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
 * El proceso se queda vivo entre llamadas (modo servidor): una fuente que lanza trabajos termina
 * dentro de la misma llamada. En `false` (serverless) cada llamada suelta la consulta mientras la
 * fuente trabaja, y la que recoge es otra.
 */
let resident = true;
/**
 * El reloj de la caché de resultados, si la prueba lo maneja. La caché de la base (`cache_entry`)
 * sigue con la hora de la base: así lo que se prueba es la vigencia que mira la cola, no el
 * vencimiento de la fila.
 */
let clock: ManualClock | null = null;
const MAX_AGE_MS = 30 * 24 * 3600_000;
/** Las llaves que alguien reclamó para calcular (la espera compartida). */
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

/** Las dependencias de una llamada: todo nuevo (como una función de serverless), menos lo común. */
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
  // Lo que una prueba anterior dejó corriendo en el proceso termina antes de vaciar la cola.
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

/** Llamadas de tareas hasta que la consulta termine, sin esperar entre una y otra. */
async function drain(jobId: string): Promise<void> {
  for (let call = 0; call < 100; call += 1) {
    await db.execute(sql`update query_job set run_after = now() - interval '1 second'`);
    await runQueryJobs(makeDeps());
    const { status } = await rowOf(jobId);
    if (status !== "queued" && status !== "running") return;
    // En modo servidor, pedirla también la toma de inmediato: se espera a que termine.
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
      // El historial lo cuenta: la segunda no leyó nada de la fuente.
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
      // Beto, con el norte, deja guardado lo suyo. Pide otra consulta larga; antes de que corra,
      // su regla pasa al sur. Recibe el sur, no lo que quedó guardado para el norte.
      const warmed = await throughQueue(beto, published(dataset()));
      expect(ids(warmed)).toEqual([1, 3, 6]);

      // Sin que pedirla la tome de inmediato: corre en la llamada de tareas, después del cambio. La
      // corredora que partió al pedir la anterior puede no haber mirado la cola todavía (la llamada
      // de tareas le ganó): se espera, o toma la nueva antes del cambio.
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
      // Una fuente lenta (más de un segundo) y una política de un segundo: lo que la consulta
      // leyó al empezar ya venció al terminar, así que no se guarda. Fechado al terminar, quedaba
      // un segundo más como recién hecho (revisión de la integración).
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
      // Llega con su lugar en la conexión ya tomado: esperar a otra que calcula lo mismo podría
      // tener ocupado el lugar que la otra necesita. Y una fuente con trabajos se corta entre
      // llamadas, lo que soltaría el reclamo a mitad (ADR 0041, "Integración con las tareas 11
      // y 17").
      expect((await throughQueue(ana, published(dataset()))).result?.origin).toBe("source");
      expect((await throughQueue(ana, published(dataset()))).result?.origin).toBe("cache");
      expect(claims).toEqual([]);
      // El camino directo sí reclama: la prueba mira lo que debe.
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
      // La política es de una hora. La fila de la caché sigue (su hora es la de la base).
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
      // Una consulta larga corre con `jobTimeoutMs` (60 s aquí), la directa con 10 s.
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
  // En serverless la que lanza el trabajo y la que lo recoge son llamadas distintas.
  beforeEach(() => {
    resident = false;
  });

  /** Lanza el trabajo en la fuente y deja la consulta esperando la llamada siguiente. */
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
    // Mientras tanto otra petición, con el mismo tiempo, deja el resultado en la caché.
    const warmed = await runQuery(makeDeps(), ana, workspaceId, {
      target: { kind: "dataset", datasetId: jobsDataset, source: "published" },
      params: {},
      origin: "editor",
    });
    expect(warmed.origin).toBe("source");
    expect(await storedResults()).toBe(1);

    await drain(jobId);
    const view = await getQueryJob(makeDeps(), ana, workspaceId, jobId);
    // Recogió lo suyo de la fuente: sirvió de la caché dejaría su trabajo corriendo sin dueño.
    expect(view.result?.origin).toBe("source");
    expect(ids(view)).toEqual(ALL_IDS);
    expect(await storedResults()).toBe(1);
    // Su historial dice que salió de la fuente.
    const mine = (await runs()).find((row) => row.id === jobId);
    expect(mine?.fromCache).toBe(false);
  });
});
