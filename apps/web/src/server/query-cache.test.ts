/**
 * Caché de resultados (tarea 10 de F1, ADR 0041) de punta a punta, con la base de verdad, la caché
 * de Postgres, un almacén de archivos y fuentes de mentira que cuentan cuántas consultas reciben.
 *
 * Tres grupos: la condición de la tarea (veinte peticiones simultáneas, dos instancias, una sola
 * consulta), las cuatro políticas, y las reglas de caché del contrato de acceso a datos (ADR
 * 0032): alcance distinto no comparte, un cambio de regla invalida, y sin política todo es como
 * antes. Las personas, las ventas y los documentos son inventados.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnectorRegistry } from "@mixto/connectors";
import {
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
  type CachePolicy,
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  closeDatabase,
  connection,
  createDatabase,
  type Database,
  queryRun,
  workspace,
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
  pruneResultFiles,
  type RedisCache,
} from "@mixto/platform";
import { createManualClock, type ManualClock } from "@mixto/platform/testing";
import { checkService, missingServiceMessage } from "@mixto/platform/testing/services";
import { eq, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { setDatasetCachePolicy } from "./cache-settings";
import { createConnection, updateConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, publishVersion, saveVersion, updateDataset } from "./datasets";
import {
  connectionStamp,
  epochName,
  invalidateQueryCache,
  type QueryCacheDeps,
  queryCacheDigest,
  readEpochs,
} from "./query-cache";
import { fingerprintKey, type QueryRunDeps, type QueryRunRequest, runQuery } from "./query-run";
import { acquireSlot, personShareOnConnection } from "./query-slots";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const KEY = fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456");
const CEILING = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};
const SLOW_PORT = 7001;
const MAX_AGE_MS = 30 * 24 * 3600_000;

/** Ventas de una tienda inventada: id, región, sucursal, vendedora y documento. */
const SALES = {
  path: ["tienda", "ventas"],
  kind: "table" as const,
  columns: [
    { name: "id", type: "integer" as const },
    { name: "region", type: "text" as const },
    { name: "sucursal", type: "integer" as const },
    { name: "vendedora", type: "text" as const },
    { name: "documento", type: "text" as const },
  ],
  rows: [
    [1, "norte", 10, "Rosa Paz", "DOC-1001"],
    [2, "norte", 20, "Lola Mar", "DOC-1002"],
    [3, "sur", 20, "Lola Mar", "DOC-1003"],
    [4, "sur", 30, "Inés Sol", "DOC-1004"],
    [5, "centro", 30, "Inés Sol", "DOC-1005"],
    [6, "centro", 10, "Rosa Paz", "DOC-1006"],
  ],
};
/** Las ventas del norte: otra tabla, para tener una consulta distinta con la fuente de mentira. */
const NORTH = {
  path: ["tienda", "ventas_norte"],
  kind: "table" as const,
  columns: SALES.columns,
  rows: SALES.rows.slice(0, 2),
};
/** Las mismas ventas del norte, en una tabla que tarda un segundo en responder. */
const PAUSED = { ...NORTH, path: ["tienda", "ventas_pausadas"], batchDelayMs: 1000 };
const PAUSED_SQL = 'select * from "tienda"."ventas_pausadas"';
const NORTH_SQL = 'select * from "tienda"."ventas_norte"';
const SALES_SQL = 'select * from "tienda"."ventas"';
const ALL_IDS = [1, 2, 3, 4, 5, 6];

let t: TestDatabase;
let second: Database;
let db: Database;
let dir: string;
let files: FileStore;
let clock: ManualClock;
let source: MemorySource;
let slow: MemorySource;
let first: QueryRunDeps;
let other: QueryRunDeps;
let workspaceId: string;
let ana: Actor;
let beto: Actor;
let beto2: Actor;
let caro: Actor;
let dani: Actor;
let connectionId: string;
let slowConnectionId: string;
let regionId: string;
let sales: string;
let governed: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  // La segunda instancia tiene su propio grupo de conexiones a la misma base.
  second = createDatabase(t.url, { poolMax: 8 });
});
afterAll(async () => {
  await closeDatabase(second);
  await t?.drop();
});

/** Una instancia de la app: su propia base, su propia caché, su propio registro de conectores. */
function instance(
  database: Database,
  options: {
    inlineMaxBytes?: number;
    installationSeconds?: number;
    cache?: Cache;
    /** Corre antes de que la consulta llegue a la fuente, con lo que el motor le pide. */
    beforeExecute?: (asked: { timeoutMs: number }, signal: AbortSignal) => Promise<void>;
  } = {},
): QueryRunDeps {
  const registry = createConnectorRegistry();
  const connector = createMemorySqlConnector([source, slow]);
  const { beforeExecute } = options;
  registry.register(
    beforeExecute === undefined
      ? connector
      : {
          ...connector,
          async open(...args: Parameters<typeof connector.open>) {
            const session = await connector.open(...args);
            return {
              ...session,
              async execute(request, call) {
                await beforeExecute(request.limits, call.signal);
                return session.execute(request, call);
              },
            };
          },
        },
  );
  const cache = options.cache ?? createPostgresCache(database, { now: clock.now });
  const queryCache: QueryCacheDeps = {
    results: createResultCache({
      cache,
      files,
      inlineMaxBytes: options.inlineMaxBytes ?? 256 * 1024,
      maxAgeMs: MAX_AGE_MS,
      now: clock.now,
      pollMs: { min: 10, max: 50 },
    }),
    cache,
    installation:
      options.installationSeconds === undefined
        ? { kind: "none" }
        : { kind: "duration", seconds: options.installationSeconds },
    maxAgeMs: MAX_AGE_MS,
    now: clock.now,
  };
  return {
    db: database,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: CEILING,
    concurrency: { maxConcurrent: 4, maxWaiting: 64, maxWaitMs: 20_000 },
    fingerprintKey: KEY,
    queryCache,
  };
}

beforeEach(async () => {
  await db.execute(sql`truncate cache_entry`);
  clock = createManualClock(new Date("2031-06-10T12:00:00.000Z"));
  dir = await mkdtemp(join(tmpdir(), "mixto-qcache-"));
  files = createDiskFileStore(dir);
  source = createSampleSource({ tables: [SALES, NORTH] });
  slow = createSampleSource({
    tables: [SALES, NORTH, PAUSED],
    port: SLOW_PORT,
    batchDelayMs: 400,
  });
  first = instance(db);
  other = instance(second);

  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  beto2 = await person("beto2", "editor");
  caro = await person("caro", "editor");
  dani = await person("dani", "editor");

  const connect = async (name: string, port: number) =>
    (
      await createConnection(roomy(first), ana, {
        workspaceId,
        name,
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  connectionId = await connect("Tienda", 7000);
  slowConnectionId = await connect("Tienda lenta", SLOW_PORT);
  sales = await newDataset("Ventas", connectionId);
  governed = await newDataset("Ventas con política", connectionId);

  regionId = (await createUserAttribute({ db }, ana, { workspaceId, key: "region", type: "text" }))
    .id;
  const grant = (subject: { userId: string }, values: readonly string[] | "all") =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject,
      grant: values === "all" ? { all: true } : { all: false, values },
    });
  await grant({ userId: ana.userId }, "all");
  await grant({ userId: beto.userId }, ["norte"]);
  await grant({ userId: beto2.userId }, ["norte"]);
  await grant({ userId: caro.userId }, ["sur", "centro"]);
  await setDatasetAccess({ db }, ana, {
    workspaceId,
    datasetId: governed,
    rows: [{ column: "region", attributeId: regionId }],
    columns: [],
  });
  return async () => {
    await rm(dir, { recursive: true, force: true });
  };
});

async function newDataset(name: string, onConnection: string, query = SALES_SQL): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: onConnection,
    name,
    query,
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

const policy = (datasetId: string, value: CachePolicy | null) =>
  setDatasetCachePolicy(
    { db, installation: { kind: "none" } },
    ana,
    { workspaceId, datasetId },
    value,
  );

const published = (datasetId: string, extra: Partial<QueryRunRequest> = {}): QueryRunRequest => ({
  target: { kind: "dataset", datasetId, source: "published" },
  params: {},
  origin: "editor",
  ...extra,
});

const run = (actor: Actor, request: QueryRunRequest, deps: QueryRunDeps = first) =>
  runQuery(deps, actor, workspaceId, request);
/**
 * Para una prueba que deja peticiones esperando algo que solo ella suelta. Si Vitest la corta por
 * plazo, su cuerpo sigue: al terminar, como sea que termine, se sueltan (`release`) y se espera a
 * que acaben, antes de que la siguiente vacíe la caché. Si no, escriben en lo que ella cuenta.
 */
function drainedAtEnd(release: () => void) {
  const started: Promise<unknown>[] = [];
  onTestFinished(async () => {
    release();
    await Promise.allSettled(started);
  });
  return <T>(work: Promise<T>): Promise<T> => {
    started.push(work);
    return work;
  };
}
const ids = (result: { rows: readonly (readonly unknown[])[] }) => result.rows.map((row) => row[0]);
const history = () =>
  db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId)).orderBy(queryRun.id);

describe("la condición de la tarea: veinte peticiones simultáneas, dos instancias, una consulta", () => {
  it("la fuente recibe exactamente una consulta y las veinte reciben el mismo resultado", async () => {
    const slowDataset = await newDataset("Ventas lentas", slowConnectionId);
    await policy(slowDataset, { kind: "duration", seconds: 300 });

    const started = performance.now();
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        run(ana, published(slowDataset), i % 2 === 0 ? first : other),
      ),
    );
    const elapsed = Math.round(performance.now() - started);

    expect(slow.activity.queries).toBe(1);
    expect(source.activity.queries).toBe(0);
    for (const answer of answers) {
      expect(answer.rows).toEqual(answers[0]?.rows);
      expect(answer.columns).toEqual(answers[0]?.columns);
      expect(ids(answer)).toEqual(ALL_IDS);
    }
    expect(answers.filter((a) => a.origin === "source")).toHaveLength(1);
    expect(answers.filter((a) => a.origin === "cache")).toHaveLength(19);

    // Las veinte quedan en el historial: una de la fuente y diecinueve de la caché.
    const rows = await history();
    expect(rows.filter((row) => row.datasetId === slowDataset)).toHaveLength(20);
    expect(rows.filter((row) => row.fromCache)).toHaveLength(19);
    expect(rows.filter((row) => row.fromCache && row.bytesRead !== null)).toHaveLength(0);
    // Las diecinueve esperaron lo que tarda la fuente (400 ms), no veinte veces eso.
    expect(elapsed).toBeLessThan(2500);
    console.info(
      `[tarea 10] 20 peticiones, 2 instancias: ${slow.activity.queries} consulta a la fuente, ` +
        `${answers.filter((a) => a.origin === "cache").length} de la caché, ${elapsed} ms`,
    );
  });

  it("sin la espera compartida serían veinte: la prueba lo detecta", async () => {
    // La misma ráfaga con una política sin caché llega veinte veces a la fuente. Es el control
    // de la prueba anterior: lo que baja de veinte a uno es la caché, no la fuente.
    const uncached = await newDataset("Ventas sin caché", connectionId);
    await policy(uncached, { kind: "none" });
    // Que van de verdad a la vez lo dice una barrera, no una fuente lenta: las primeras no pasan
    // hasta que hay en la fuente tantas como la conexión le deja a una sola persona (ADR 0114).
    // Con la fuente lenta, la prueba gastaba en tandas de 400 ms buena parte de sus cinco
    // segundos (ADR 0168).
    const together = personShareOnConnection(first.concurrency.maxConcurrent);
    let arrived = 0;
    let open: () => void = () => {};
    const full = new Promise<void>((resolve) => {
      open = resolve;
    });
    const beforeExecute = () => {
      arrived += 1;
      if (arrived === together) open();
      return full;
    };
    const instances = [instance(db, { beforeExecute }), instance(second, { beforeExecute })];
    const tracked = drainedAtEnd(() => open());
    // Con menos de dos, la barrera no probaría que se solapan.
    expect(together).toBeGreaterThan(1);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        tracked(run(ana, published(uncached), instances[i % 2])),
      ),
    );
    expect(source.activity.queries).toBe(20);
  });

  it("esperar a otra petición cuenta en el tiempo de la consulta: ninguna pasa de su límite (revisión)", async () => {
    // El tiempo de la consulta lo mueve la prueba, y el orden lo ponen los hechos: quién llegó a
    // la fuente y quién perdió el reclamo. Antes dormía 50 ms para que la primera ganara, la
    // cortaba a los 800 contra una fuente de 1000 y medía que la otra acabara antes de 1900: con
    // la máquina cargada, esos números medían la máquina (ADR 0168).
    await policy(sales, { kind: "manual" });
    const limit = CEILING.timeoutMs;
    let queryClock = Math.ceil(performance.now());
    const spy = vi.spyOn(performance, "now").mockImplementation(() => queryClock);
    // No en un `finally`: a una prueba que Vitest corta por plazo no le corre, y el resto del
    // archivo seguiría con el reloj quieto.
    onTestFinished(() => spy.mockRestore());
    const ended = new AbortController();
    const tracked = drainedAtEnd(() => ended.abort());
    /** Una petición de esta prueba: se cancela y se espera al terminar la prueba. */
    const ask = (deps: QueryRunDeps, signal?: AbortSignal) =>
      tracked(
        run(
          ana,
          published(sales, {
            signal: signal ? AbortSignal.any([signal, ended.signal]) : ended.signal,
          }),
          deps,
        ),
      );
    // Quien calcula llega a la fuente y se queda ahí hasta que la prueba lo corta.
    let reached: () => void = () => {};
    const atSource = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const holding = instance(db, {
      beforeExecute: (_asked, signal) => {
        reached();
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    });
    /** Una instancia que espera: avisa cuando pierde el reclamo y anota lo que pide a la fuente. */
    const follower = () => {
      let lose: () => void = () => {};
      const lost = new Promise<void>((resolve) => {
        lose = resolve;
      });
      const asked: number[] = [];
      const cache = createPostgresCache(second, { now: clock.now });
      const deps = instance(second, {
        cache: {
          ...cache,
          async setIfAbsent(name, value, options) {
            const claimed = await cache.setIfAbsent(name, value, options);
            if (name.startsWith("qflight/") && !claimed) lose();
            return claimed;
          },
        },
        beforeExecute: async (request) => {
          asked.push(request.timeoutMs);
        },
      });
      return { deps, lost, asked };
    };
    const settle = <T>(work: Promise<T>) =>
      work.then(
        (answer) => ({ answer, error: null }),
        (error: unknown) => ({ answer: null, error }),
      );

    const leaving = new AbortController();
    const leader = settle(ask(holding, leaving.signal));
    await atSource;
    const queries = source.activity.queries;

    // Quien gasta todo su límite esperando se corta, y no llega a ir a la fuente.
    const exhausted = follower();
    const late = settle(ask(exhausted.deps));
    await exhausted.lost;
    queryClock += limit;
    expect((await late).error).toMatchObject({
      details: { errorClass: "timeout", limit: "time", max: limit },
    });
    expect(exhausted.asked).toEqual([]);

    // Quien toma el turno después de esperar va a la fuente solo con lo que le queda.
    const waited = 4000;
    const heir = follower();
    const next = settle(ask(heir.deps));
    await heir.lost;
    queryClock += waited;
    leaving.abort();
    expect((await leader).error).toMatchObject({ details: { reason: "cancelled" } });
    expect((await next).error).toBeNull();
    expect(heir.asked).toEqual([limit - waited]);
    // La de quien calculaba nunca llegó a la fuente: la única consulta es la de quien heredó.
    expect(source.activity.queries - queries).toBe(1);
  });

  it("si la fuente falla, quien esperaba no se queda colgado: cada petición responde", async () => {
    const slowDataset = await newDataset(
      "Ventas con error",
      slowConnectionId,
      "select * from nada",
    );
    await policy(slowDataset, { kind: "duration", seconds: 300 });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) =>
        run(ana, published(slowDataset), i % 2 === 0 ? first : other),
      ),
    );
    expect(outcomes.every((o) => o.status === "rejected")).toBe(true);
    // Un error no se guarda ni se comparte: nada queda en la caché.
    const entries = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from cache_entry where key like 'qres/%'`,
    );
    expect(entries.rows[0]?.n).toBe(0);
  });
});

describe("las cuatro políticas", () => {
  it("sin caché: siempre consulta la fuente", async () => {
    await policy(sales, { kind: "none" });
    for (let i = 1; i <= 3; i += 1) {
      const answer = await run(ana, published(sales));
      expect(answer).toMatchObject({ origin: "source", ageSeconds: null, expiresAt: null });
      expect(source.activity.queries).toBe(i);
    }
    expect((await history()).some((row) => row.fromCache)).toBe(false);
  });

  it("por duración: vale hasta cumplirse, con su antigüedad y su vencimiento", async () => {
    await policy(sales, { kind: "duration", seconds: 120 });
    const miss = await run(ana, published(sales));
    expect(miss.origin).toBe("source");
    expect(source.activity.queries).toBe(1);

    clock.advance(30_000);
    const hit = await run(ana, published(sales));
    expect(hit).toMatchObject({ origin: "cache", ageSeconds: 30 });
    expect(hit.expiresAt?.toISOString()).toBe("2031-06-10T12:02:00.000Z");
    expect(hit.rows).toEqual(miss.rows);
    expect(source.activity.queries).toBe(1);

    clock.advance(89_999);
    expect((await run(ana, published(sales))).origin).toBe("cache");
    clock.advance(1);
    expect((await run(ana, published(sales))).origin).toBe("source");
    expect(source.activity.queries).toBe(2);
  });

  it("hasta una hora del día: vale hasta la próxima, en la zona del espacio", async () => {
    // 18:00 en Calcuta (+05:30) son las 12:30 UTC: en media hora, desde las 12:00 UTC.
    await db
      .update(workspace)
      .set({ timezone: "Asia/Kolkata" })
      .where(eq(workspace.id, workspaceId));
    await policy(sales, { kind: "daily_at", time: "18:00" });
    expect((await run(ana, published(sales))).origin).toBe("source");

    clock.advance(29 * 60_000);
    const hit = await run(ana, published(sales));
    expect(hit.origin).toBe("cache");
    expect(hit.expiresAt?.toISOString()).toBe("2031-06-10T12:30:00.000Z");

    clock.advance(60_000);
    expect((await run(ana, published(sales))).origin).toBe("source");
    // Lo nuevo vale hasta mañana a las 18:00 de allá.
    clock.advance(12 * 3600_000);
    const tomorrow = await run(ana, published(sales));
    expect(tomorrow.origin).toBe("cache");
    expect(tomorrow.expiresAt?.toISOString()).toBe("2031-06-11T12:30:00.000Z");
  });

  it("manual: vale hasta que alguien la invalide", async () => {
    await policy(sales, { kind: "manual" });
    expect((await run(ana, published(sales))).origin).toBe("source");
    clock.advance(10 * 24 * 3600_000);
    const hit = await run(ana, published(sales));
    expect(hit).toMatchObject({ origin: "cache", expiresAt: null });
    expect(source.activity.queries).toBe(1);

    await invalidateQueryCache(first.queryCache as QueryCacheDeps, workspaceId, {
      kind: "dataset",
      datasetId: sales,
    });
    expect((await run(ana, published(sales))).origin).toBe("source");
    expect(source.activity.queries).toBe(2);
    expect((await run(ana, published(sales))).origin).toBe("cache");
  });

  it("manual tiene tope de vida: lo que nadie invalida no queda para siempre", async () => {
    await policy(sales, { kind: "manual" });
    await run(ana, published(sales));
    clock.advance(MAX_AGE_MS - 1);
    expect((await run(ana, published(sales))).origin).toBe("cache");
    clock.advance(1);
    expect((await run(ana, published(sales))).origin).toBe("source");
  });

  it("invalidar por conexión y por espacio entero", async () => {
    const [a, b] = [await newDataset("A", connectionId), await newDataset("B", connectionId)];
    for (const datasetId of [a, b]) await policy(datasetId, { kind: "manual" });
    const queries = () => source.activity.queries;

    await run(ana, published(a));
    await run(ana, published(b));
    expect(queries()).toBe(2);

    // Un dataset: solo ese.
    await invalidateQueryCache(first.queryCache as QueryCacheDeps, workspaceId, {
      kind: "dataset",
      datasetId: a,
    });
    await run(ana, published(a));
    await run(ana, published(b));
    expect(queries()).toBe(3);

    // Una conexión: todos los suyos.
    await invalidateQueryCache(first.queryCache as QueryCacheDeps, workspaceId, {
      kind: "connection",
      connectionId,
    });
    await run(ana, published(a));
    await run(ana, published(b));
    expect(queries()).toBe(5);

    // Todo el espacio.
    await invalidateQueryCache(first.queryCache as QueryCacheDeps, workspaceId, { kind: "all" });
    await run(ana, published(a));
    await run(ana, published(b));
    expect(queries()).toBe(7);
    // Otra instancia ve la misma invalidación, porque la generación vive en la caché compartida.
    expect((await run(ana, published(a), other)).origin).toBe("cache");
    expect(queries()).toBe(7);
  });

  it("sin política en ningún lado, la instalación decide; sin eso, como hoy", async () => {
    // Sin nada configurado: sin caché.
    await run(ana, published(sales));
    await run(ana, published(sales));
    expect(source.activity.queries).toBe(2);

    // La instalación pide 60 segundos por defecto.
    const withDefault = instance(db, { installationSeconds: 60 });
    await run(ana, published(sales), withDefault);
    expect((await run(ana, published(sales), withDefault)).origin).toBe("cache");
    expect(source.activity.queries).toBe(3);

    // La conexión pide otra cosa: manda sobre la instalación.
    await db
      .update(connection)
      .set({ cachePolicy: "none", cacheSeconds: null, cacheDailyAt: null })
      .where(eq(connection.id, connectionId));
    expect((await run(ana, published(sales), withDefault)).origin).toBe("source");

    // Y el dataset, sobre la conexión.
    await policy(sales, { kind: "duration", seconds: 30 });
    await run(ana, published(sales), withDefault);
    expect((await run(ana, published(sales), withDefault)).origin).toBe("cache");
  });

  it("acortar la política vence lo ya guardado; quitarla deja de servirlo", async () => {
    await policy(sales, { kind: "duration", seconds: 3600 });
    await run(ana, published(sales));
    clock.advance(10 * 60_000);
    expect((await run(ana, published(sales))).origin).toBe("cache");
    await policy(sales, { kind: "duration", seconds: 300 });
    expect((await run(ana, published(sales))).origin).toBe("source");
    await policy(sales, { kind: "none" });
    const before = source.activity.queries;
    await run(ana, published(sales));
    await run(ana, published(sales));
    expect(source.activity.queries).toBe(before + 2);
  });

  it("una duración, una hora o un tipo que no existen no se guardan", async () => {
    for (const bad of [
      { kind: "duration", seconds: 0 },
      { kind: "daily_at", time: "25:00" },
      { kind: "siempre" },
    ]) {
      await expect(policy(sales, bad as unknown as CachePolicy)).rejects.toMatchObject({
        code: "validation_failed",
      });
    }
  });
});

describe("lo que nunca entra a la caché: SQL libre y borradores", () => {
  it("una consulta suelta y un borrador corren como antes, aunque haya política por defecto", async () => {
    const withDefault = instance(db, { installationSeconds: 3600 });
    const adHoc: QueryRunRequest = {
      target: { kind: "ad_hoc", connectionId, text: SALES_SQL, parameters: [] },
      params: {},
      origin: "editor",
    };
    await run(ana, adHoc, withDefault);
    await run(ana, adHoc, withDefault);
    expect(source.activity.queries).toBe(2);
    const draft: QueryRunRequest = {
      target: { kind: "dataset", datasetId: sales, source: "draft" },
      params: {},
      origin: "editor",
    };
    const { openDraft } = await import("./datasets");
    await openDraft({ db }, ana, { workspaceId, datasetId: sales });
    await run(ana, draft, withDefault);
    await run(ana, draft, withDefault);
    expect(source.activity.queries).toBe(4);
    expect(await db.execute(sql`select 1 from cache_entry where key like 'qres/%'`)).toHaveProperty(
      "rowCount",
      0,
    );
  });
});

describe("qué cambia la llave", () => {
  it("publicar una versión nueva nunca sirve el resultado anterior", async () => {
    await policy(sales, { kind: "manual" });
    expect(ids(await run(ana, published(sales)))).toEqual(ALL_IDS);
    expect((await run(ana, published(sales))).origin).toBe("cache");

    const { saveDraft, openDraft } = await import("./datasets");
    const state = await openDraft({ db }, ana, { workspaceId, datasetId: sales });
    await saveDraft({ db }, ana, {
      workspaceId,
      datasetId: sales,
      query: NORTH_SQL,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: state.revision,
    });
    const saved = await saveVersion({ db }, ana, { workspaceId, datasetId: sales, publish: true });
    expect(saved.version.number).toBeGreaterThan(1);

    const after = await run(ana, published(sales));
    expect(after.origin).toBe("source");
    expect(ids(after)).toEqual([1, 2]);
  });

  it("volver a una versión anterior sirve lo guardado de esa versión, no de la que se dejó", async () => {
    await policy(sales, { kind: "manual" });
    await run(ana, published(sales)); // versión 1
    const { saveDraft, openDraft } = await import("./datasets");
    const state = await openDraft({ db }, ana, { workspaceId, datasetId: sales });
    await saveDraft({ db }, ana, {
      workspaceId,
      datasetId: sales,
      query: NORTH_SQL,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: state.revision,
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: sales, publish: true });
    expect(ids(await run(ana, published(sales)))).toEqual([1, 2]);
    const { listVersions } = await import("./datasets");
    const versions = await listVersions({ db }, ana, { workspaceId, datasetId: sales });
    const one = versions.find((v) => v.number === 1);
    if (!one) throw new Error("version 1");
    await publishVersion({ db }, ana, { workspaceId, datasetId: sales, versionId: one.id });
    const back = await run(ana, published(sales));
    expect(ids(back)).toEqual(ALL_IDS);
  });

  it("mover el dataset a otra conexión no sirve lo que respondió la anterior", async () => {
    await policy(sales, { kind: "manual" });
    await run(ana, published(sales));
    await updateDataset({ db }, ana, {
      workspaceId,
      datasetId: sales,
      connectionId: slowConnectionId,
    });
    const after = await run(ana, published(sales));
    expect(after.origin).toBe("source");
    expect(slow.activity.queries).toBe(1);
  });

  it("cambiar a dónde apunta la conexión cambia la llave", async () => {
    await policy(sales, { kind: "manual" });
    await run(ana, published(sales));
    const [row] = await db.select().from(connection).where(eq(connection.id, connectionId));
    if (!row) throw new Error("connection");
    await db
      .update(connection)
      .set({ config: { ...(row.config as Record<string, unknown>), port: SLOW_PORT } })
      .where(eq(connection.id, connectionId));
    expect((await run(ana, published(sales))).origin).toBe("source");
    expect(slow.activity.queries).toBe(1);
    // El nombre no cuenta: renombrar no vacía la caché.
    await db.update(connection).set({ name: "Otro nombre" }).where(eq(connection.id, connectionId));
    expect((await run(ana, published(sales))).origin).toBe("cache");
  });

  it("cambiar solo la credencial de la conexión no sirve lo que respondió la anterior (revisión)", async () => {
    // En una fuente donde la credencial decide qué se ve (una bodega con una cuenta de servicio,
    // una API con su ficha), lo guardado con la credencial anterior ya no corresponde. Aquí la
    // credencial nueva no entra: si la caché la ignorara, seguiría entregando lo de antes.
    await policy(sales, { kind: "manual" });
    expect((await run(ana, published(sales))).origin).toBe("source");
    expect((await run(ana, published(sales))).origin).toBe("cache");
    const config = { host: SAMPLE_HOST, port: 7000, user: "lectora" };
    await updateConnection(roomy(first), ana, {
      workspaceId,
      connectionId,
      config: { ...config, password: "otra-clave-inventada" },
    });
    await expect(run(ana, published(sales))).rejects.toMatchObject({
      details: { errorClass: "authentication" },
    });
    // Volver a escribirla, aunque sea la misma, también va a la fuente: no se compara el valor.
    await updateConnection(roomy(first), ana, {
      workspaceId,
      connectionId,
      config: { ...config, password: SAMPLE_PASSWORD },
    });
    expect((await run(ana, published(sales))).origin).toBe("source");
    expect((await run(ana, published(sales))).origin).toBe("cache");
    // El nombre sigue sin contar.
    await updateConnection(roomy(first), ana, { workspaceId, connectionId, name: "Tienda 2" });
    expect((await run(ana, published(sales))).origin).toBe("cache");
  });

  it("los límites que pide quien consulta van en la llave: lo cortado no le sirve a quien pide más", async () => {
    await policy(sales, { kind: "manual" });
    const small = await run(ana, published(sales, { limits: { maxRows: 2 } }));
    expect(small).toMatchObject({ truncated: true, truncatedBy: "rows" });
    expect(ids(small)).toEqual([1, 2]);

    const full = await run(ana, published(sales));
    expect(full.origin).toBe("source");
    expect(ids(full)).toEqual(ALL_IDS);
    expect(full.truncated).toBe(false);

    // Cada uno se sirve después de lo suyo, y lo cortado sigue marcado como cortado.
    const smallAgain = await run(ana, published(sales, { limits: { maxRows: 2 } }));
    expect(smallAgain).toMatchObject({ origin: "cache", truncated: true, truncatedBy: "rows" });
    expect(source.activity.queries).toBe(2);
  });

  it("los parámetros distintos no comparten, los iguales sí", async () => {
    const byRegion = await createDataset({ db }, ana, {
      workspaceId,
      connectionId,
      name: "Por región",
      query: `${SALES_SQL} where "region" = {{region}}`,
      definition: {
        parameters: [
          {
            name: "region",
            label: null,
            required: true,
            type: "text",
            default: null,
            validation: { minLength: null, maxLength: null },
          },
        ],
        columns: [],
        references: [],
        summaryOf: null,
      },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: byRegion.id, publish: true });
    await policy(byRegion.id, { kind: "manual" });
    const by = (region: string) => run(ana, published(byRegion.id, { params: { region } }));
    expect(ids(await by("norte"))).toEqual([1, 2]);
    expect(ids(await by("sur"))).toEqual([3, 4]);
    expect((await by("norte")).origin).toBe("cache");
    expect(ids(await by("norte"))).toEqual([1, 2]);
    expect(source.activity.queries).toBe(2);
  });

  it("la llave cambia con cada una de sus partes", () => {
    const base = {
      workspaceId,
      connectionId,
      connectionStamp: "a",
      datasetId: sales,
      version: 1,
      fingerprint: "f".repeat(64),
      limits: CEILING,
      epochs: { all: "0", connection: "0", dataset: "0" },
      store: null,
    };
    const digest = queryCacheDigest(base);
    expect(queryCacheDigest({ ...base })).toBe(digest);
    const changes = [
      { workspaceId: uuidv7() },
      { connectionId: uuidv7() },
      { connectionStamp: "b" },
      { datasetId: uuidv7() },
      { version: 2 },
      { fingerprint: "e".repeat(64) },
      { limits: { ...CEILING, maxRows: 10 } },
      { limits: { ...CEILING, maxResultBytes: 10 } },
      { limits: { ...CEILING, timeoutMs: 10 } },
      { limits: { ...CEILING, maxBytesRead: 10 } },
      { epochs: { ...base.epochs, all: "x" } },
      { epochs: { ...base.epochs, connection: "x" } },
      { epochs: { ...base.epochs, dataset: "x" } },
      { store: "x" },
    ];
    const digests = new Set([digest, ...changes.map((c) => queryCacheDigest({ ...base, ...c }))]);
    expect(digests.size).toBe(changes.length + 1);
  });

  it("el estado de la conexión sale de a dónde apunta y con qué credencial, no de su nombre", () => {
    const row = {
      connectorId: "memory-sql",
      settingsVersion: 1,
      config: { b: 1, a: { y: 2, x: 1 } },
      secrets: "huella-inventada-de-secretos-1",
    };
    expect(connectionStamp(row)).toBe(
      connectionStamp({ ...row, config: { a: { x: 1, y: 2 }, b: 1 } }),
    );
    expect(connectionStamp(row)).not.toBe(connectionStamp({ ...row, config: { b: 2 } }));
    expect(connectionStamp(row)).not.toBe(connectionStamp({ ...row, connectorId: "otro" }));
    expect(connectionStamp(row)).not.toBe(
      connectionStamp({ ...row, secrets: "huella-inventada-de-secretos-2" }),
    );
    expect(connectionStamp(row)).not.toBe(connectionStamp({ ...row, secrets: null }));
  });
});

describe("reglas de caché del contrato de acceso a datos (ADR 0032)", () => {
  beforeEach(async () => {
    await policy(governed, { kind: "manual" });
  });

  it("alcance distinto nunca comparte un resultado", async () => {
    // Beto lo calcula y queda guardado.
    const forBeto = await run(beto, published(governed));
    expect(ids(forBeto)).toEqual([1, 2]);
    expect(forBeto.origin).toBe("source");
    expect((await run(beto, published(governed))).origin).toBe("cache");

    // Ninguna otra persona con otro alcance recibe lo de Beto, aunque ya esté guardado.
    const forCaro = await run(caro, published(governed));
    expect([forCaro.origin, ids(forCaro)]).toEqual(["source", [3, 4, 5, 6]]);
    const forAna = await run(ana, published(governed));
    expect([forAna.origin, ids(forAna)]).toEqual(["source", ALL_IDS]);
    // Quien no tiene ningún valor recibe cerrado, no lo guardado de otro.
    const forDani = await run(dani, published(governed));
    expect([forDani.origin, forDani.rows]).toEqual(["source", []]);
    expect(source.activity.queries).toBe(4);

    // Y cada uno sigue recibiendo lo suyo desde la caché.
    for (const [actor, expected] of [
      [beto, [1, 2]],
      [caro, [3, 4, 5, 6]],
      [ana, ALL_IDS],
      [dani, []],
    ] as const) {
      const again = await run(actor, published(governed));
      expect([again.origin, ids(again)]).toEqual(["cache", expected]);
    }
    expect(source.activity.queries).toBe(4);
  });

  it("el comodín y la lista completa de valores no son el mismo alcance", async () => {
    // Una persona con todos los valores explícitos no comparte con quien tiene el comodín.
    const eve = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `eve-${uuidv7()}@ejemplo.test`)).id,
      "editor",
    );
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: eve.userId },
      grant: { all: false, values: ["norte", "sur", "centro"] },
    });
    await run(ana, published(governed));
    const forEve = await run(eve, published(governed));
    expect(forEve.origin).toBe("source");
    expect(ids(forEve)).toEqual(ALL_IDS);
  });

  it("dos personas con el mismo alcance sí comparten, y se ve en el historial de cada una", async () => {
    await run(beto, published(governed));
    const shared = await run(beto2, published(governed));
    expect(shared).toMatchObject({ origin: "cache" });
    expect(ids(shared)).toEqual([1, 2]);
    expect(source.activity.queries).toBe(1);
    const mine = (await history()).filter((row) => row.userId === beto2.userId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ fromCache: true, status: "succeeded", rowCount: 2 });
  });

  it("si la consulta usa una variable de contexto de la persona, no comparten ni con el mismo alcance", async () => {
    const mine = await createDataset({ db }, ana, {
      workspaceId,
      connectionId,
      name: "Lo mío",
      query: `${SALES_SQL} where "vendedora" = {{user.email}}`,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: mine.id, publish: true });
    await policy(mine.id, { kind: "manual" });
    await run(beto, published(mine.id));
    expect((await run(beto2, published(mine.id))).origin).toBe("source");
    expect((await run(beto2, published(mine.id))).origin).toBe("cache");
  });

  it("si la regla cambia, nadie recibe un resultado guardado que la regla nueva no le daría", async () => {
    const forBeto = await run(beto, published(governed));
    expect(ids(forBeto)).toEqual([1, 2]);
    expect((await run(beto, published(governed))).origin).toBe("cache");
    const queriesBefore = source.activity.queries;

    // A Beto le cambian la región: de norte a sur.
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: beto.userId },
      grant: { all: false, values: ["sur"] },
    });
    const after = await run(beto, published(governed));
    expect(after.origin).toBe("source");
    expect(ids(after)).toEqual([3, 4]);
    expect(source.activity.queries).toBe(queriesBefore + 1);

    // Le quitan todo: lo guardado de antes no sirve; cerrado por defecto.
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: beto.userId },
      grant: { all: false, values: [] },
    });
    const none = await run(beto, published(governed));
    expect(none.rows).toEqual([]);
    expect(JSON.stringify(none)).not.toContain("DOC-100");
  });

  it("cambiar la clase de una columna cambia lo que se entrega, aunque lo anterior siga guardado", async () => {
    const before = await run(beto, published(governed));
    expect(before.columns.map((c) => c.name)).toContain("documento");
    expect(before.columns.find((c) => c.name === "documento")?.masked).toBeUndefined();
    // Ahora `documento` es sensible: quien no tiene el permiso la recibe vacía y marcada.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: governed,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [{ column: "documento", class: "sensitive" }],
    });
    const after = await run(beto, published(governed));
    expect(after.origin).toBe("source");
    expect(after.columns.find((c) => c.name === "documento")).toMatchObject({ masked: true });
    expect(JSON.stringify(after)).not.toContain("DOC-100");
    // Y lo guardado de la columna oculta tampoco la deja ver.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: governed,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [{ column: "documento", class: "hidden" }],
    });
    const hidden = await run(beto, published(governed));
    expect(hidden.columns.map((c) => c.name)).not.toContain("documento");
    expect(JSON.stringify(hidden)).not.toContain("DOC-100");
  });

  it("lo guardado es lo que el motor ya filtró: ni filas ajenas ni valores protegidos", async () => {
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: governed,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [{ column: "documento", class: "hidden" }],
    });
    await run(beto, published(governed));
    const rows = await db.execute<{ value: string }>(
      sql`select value from cache_entry where key like 'qres/%'`,
    );
    expect(rows.rows).toHaveLength(1);
    // Lo guardado va comprimido; se lee por la misma vía que usa la app.
    const { gunzipSync } = await import("node:zlib");
    const envelope = JSON.parse(rows.rows[0]?.value ?? "{}") as { body: { inline: string } };
    const text = gunzipSync(Buffer.from(envelope.body.inline, "base64")).toString("utf8");
    expect(text).toContain("norte");
    expect(text).not.toContain("sur");
    expect(text).not.toContain("centro");
    expect(text).not.toContain("DOC-100");
  });

  it("sin política de acceso, las personas comparten y la huella es la de siempre", async () => {
    await policy(sales, { kind: "manual" });
    await run(beto, published(sales));
    expect((await run(caro, published(sales))).origin).toBe("cache");
    expect((await run(dani, published(sales))).origin).toBe("cache");
    expect(source.activity.queries).toBe(1);
    // La huella del historial es idéntica para las tres: no suma nada del acceso.
    const hashes = new Set((await history()).map((row) => row.paramsHash));
    expect(hashes.size).toBe(1);
  });

  it("el SQL libre sigue pasando por el acceso completo antes de cualquier caché", async () => {
    const withDefault = instance(db, { installationSeconds: 3600 });
    const adHoc: QueryRunRequest = {
      target: { kind: "ad_hoc", connectionId, text: SALES_SQL, parameters: [] },
      params: {},
      origin: "editor",
    };
    // Alguien con acceso completo lo corre; quien no, no lo recibe, ni "de la caché".
    await run(ana, adHoc, withDefault);
    try {
      await run(beto, adHoc, withDefault);
      throw new Error("se esperaba un rechazo");
    } catch (error) {
      expect(isAppError(error) && error.code).toBe("forbidden");
    }
  });
});

describe("resultados grandes y fallos de almacenamiento", () => {
  it("un resultado que pasa del umbral va al almacén de archivos y se entrega igual", async () => {
    const tiny = instance(db, { inlineMaxBytes: 16 });
    await policy(sales, { kind: "manual" });
    const miss = await run(ana, published(sales), tiny);
    const hit = await run(ana, published(sales), tiny);
    expect([miss.origin, hit.origin]).toEqual(["source", "cache"]);
    expect(hit.rows).toEqual(miss.rows);
    const listed = await files.list("qres/");
    expect(listed).toHaveLength(1);
    expect(listed[0]?.key.startsWith(`qres/${workspaceId}/`)).toBe(true);
    expect(source.activity.queries).toBe(1);

    // Si el archivo desaparece, es un fallo de caché, no del resultado: se vuelve a calcular.
    await files.delete(listed[0]?.key ?? "");
    const again = await run(ana, published(sales), tiny);
    expect(again.origin).toBe("source");
    expect(again.rows).toEqual(miss.rows);
    expect(source.activity.queries).toBe(2);

    // Invalidar deja el archivo sin entrada y la limpieza lo borra.
    await invalidateQueryCache(tiny.queryCache as QueryCacheDeps, workspaceId, { kind: "all" });
    await db.execute(sql`delete from cache_entry where key like 'qres/%'`);
    expect(await pruneResultFiles(createPostgresCache(db, { now: clock.now }), files)).toBe(1);
    expect(await files.list("qres/")).toEqual([]);
  });

  it("si la caché no responde, la consulta sale de la fuente", async () => {
    await policy(sales, { kind: "manual" });
    const broken = instance(db);
    const queryCache = broken.queryCache as QueryCacheDeps;
    const failing = async (): Promise<never> => {
      throw new Error("la caché no responde");
    };
    const brokenCache = {
      ...queryCache.cache,
      get: failing,
      set: failing,
      setIfAbsent: failing,
    };
    const answer = await run(ana, published(sales), {
      ...broken,
      queryCache: { ...queryCache, cache: brokenCache },
    });
    expect(answer.origin).toBe("source");
    expect(ids(answer)).toEqual(ALL_IDS);
  });

  it("quien deja de esperar a otro se va con su cancelación, sin cortar al que calcula", async () => {
    const slowDataset = await newDataset("Ventas lentas", slowConnectionId);
    await policy(slowDataset, { kind: "manual" });
    const leader = run(ana, published(slowDataset));
    await new Promise((resolve) => setTimeout(resolve, 80));
    const controller = new AbortController();
    const waiting = run(ana, published(slowDataset, { signal: controller.signal }), other);
    setTimeout(() => controller.abort(), 60);
    await expect(waiting).rejects.toMatchObject({ details: { reason: "cancelled" } });
    expect((await leader).origin).toBe("source");
    expect(slow.activity.queries).toBe(1);
    const cancelled = (await history()).filter((row) => row.status === "cancelled");
    expect(cancelled).toHaveLength(1);
  });
});

describe("el lugar de la conexión (tarea 11) se toma después de la caché", () => {
  const ONE = { maxConcurrent: 1, maxWaiting: 0, maxWaitMs: 200 };
  const slots = () =>
    db
      .execute<{ n: number }>(sql`select count(*)::int as n from query_slot`)
      .then((result) => result.rows[0]?.n ?? 0);
  const hold = (connection: string, ms = 60_000) =>
    acquireSlot(db, connection, ONE, { userId: ana.userId, holdMs: ms, wait: false });

  it("lo que sale de la caché no necesita lugar: con la conexión llena, se entrega", async () => {
    const tight = { ...first, concurrency: ONE };
    await policy(sales, { kind: "duration", seconds: 300 });
    expect((await run(ana, published(sales), tight)).origin).toBe("source");

    const taken = await hold(connectionId);
    expect(taken).not.toBeNull();
    try {
      // Con el lugar ocupado por otra consulta, la guardada se entrega...
      const hit = await run(ana, published(sales), tight);
      expect(hit.origin).toBe("cache");
      expect(ids(hit)).toEqual(ALL_IDS);
      // ...y una que sí tiene que ir a la fuente recibe "demasiadas peticiones".
      await expect(
        run(ana, published(sales, { limits: { maxRows: 5 } }), tight),
      ).rejects.toMatchObject({ code: "rate_limited", details: { reason: "connection_busy" } });
    } finally {
      await taken?.release();
    }
  });

  it("veinte peticiones iguales ocupan un solo lugar, no veinte", async () => {
    const tight = { ...first, concurrency: ONE };
    const tightOther = { ...other, concurrency: ONE };
    const slowDataset = await newDataset("Ventas lentas", slowConnectionId);
    await policy(slowDataset, { kind: "duration", seconds: 300 });
    let peak = 0;
    const watcher = setInterval(() => {
      void slots().then((n) => {
        peak = Math.max(peak, n);
      });
    }, 15);
    try {
      const answers = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          run(ana, published(slowDataset), i % 2 === 0 ? tight : tightOther),
        ),
      );
      expect(answers.filter((a) => a.origin === "source")).toHaveLength(1);
      expect(answers.filter((a) => a.origin === "cache")).toHaveLength(19);
    } finally {
      clearInterval(watcher);
    }
    expect(slow.activity.queries).toBe(1);
    expect(peak).toBe(1);
  });

  it("lo que se espera por un lugar no cuenta en el tiempo de la consulta", async () => {
    // La fuente lenta tarda unos 400 ms. El lugar se libera a los 700 ms y la petición pide 900:
    // si la espera contara, 700 + 400 pasaría de su tiempo.
    const slowDataset = await newDataset("Ventas lentas", slowConnectionId);
    await policy(slowDataset, { kind: "duration", seconds: 300 });
    const patient = { ...first, concurrency: { maxConcurrent: 1, maxWaiting: 4, maxWaitMs: 5000 } };
    const taken = await acquireSlot(db, slowConnectionId, ONE, {
      userId: ana.userId,
      holdMs: 60_000,
      wait: false,
    });
    expect(taken).not.toBeNull();
    setTimeout(() => void taken?.release(), 700);
    const answer = await run(ana, published(slowDataset, { limits: { timeoutMs: 900 } }), patient);
    expect(answer.origin).toBe("source");
    expect(ids(answer)).toEqual(ALL_IDS);
  });
});

describe("una caché que no responde no deja esperando a quien lee o cambia las generaciones", () => {
  // Las generaciones se leen antes de llegar a `serve`, directo de la caché. La caché de estas
  // pruebas no da error: no responde nunca. El plazo de rendirse (3 s) es de la prueba.
  const silent = <T>(): Promise<T> => new Promise<T>(() => {});
  const mute = (): Cache => ({ ...createPostgresCache(db), get: silent, set: silent });
  const outcomeOf = async (work: Promise<unknown>): Promise<unknown> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gaveUp = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("colgada"), 3000);
    });
    try {
      return await Promise.race([
        work.then(
          () => "respondió",
          (error: unknown) => (error instanceof Error ? error.message : "otro error"),
        ),
        gaveUp,
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  it("leer las generaciones falla al cumplirse el plazo: la consulta sigue sin caché", async () => {
    const target = { workspaceId, connectionId: uuidv7(), datasetId: uuidv7() };
    expect(await outcomeOf(readEpochs(mute(), target, 150))).toBe(
      "The storage did not answer in time",
    );
  });

  it("invalidar falla al cumplirse el plazo en vez de quedarse esperando", async () => {
    const deps = { cache: mute(), maxAgeMs: 3600_000 };
    expect(await outcomeOf(invalidateQueryCache(deps, workspaceId, { kind: "all" }, 150))).toBe(
      "The storage did not answer in time",
    );
  });
});

describe("una generación que la caché pierde no revive lo invalidado (ADR 0097)", () => {
  // Con Redis una generación puede desaparecer sin que nadie invalide: la caché la expulsa por
  // falta de memoria. Antes, una generación que faltaba valía "0", el mismo valor con que se
  // habían guardado los resultados anteriores a la primera invalidación: al faltar, volvían a
  // tener llave y se entregaba lo invalidado. Hoy una que falta se crea nueva al leerla.
  // Sin Redis la variante de Redis se salta, salvo que la corrida lo exija (ADR 0107).
  const redis = checkService("redis", ["TEST_REDIS_URL"]);
  const redisUrl = redis.outcome === "ready" ? process.env.TEST_REDIS_URL : undefined;
  if (redis.outcome === "fail") {
    it("el servicio redis se exige y no está", () => {
      throw new Error(missingServiceMessage(redis));
    });
  }
  const opened: RedisCache[] = [];
  const prefixes: string[] = [];
  afterAll(async () => {
    await Promise.all(opened.splice(0).map((cache) => cache.close()));
    if (redisUrl !== undefined && prefixes.length > 0) {
      const raw = new Redis(redisUrl);
      try {
        for (const prefix of prefixes) {
          const keys = await raw.keys(`${prefix}*`);
          if (keys.length > 0) await raw.del(...keys);
        }
      } finally {
        await raw.quit();
      }
    }
  });

  const kinds: { name: string; make: (database: Database, prefix: string) => Cache }[] = [
    { name: "Postgres", make: (database) => createPostgresCache(database, { now: clock.now }) },
    ...(redisUrl === undefined
      ? []
      : [
          {
            name: "Redis",
            make: (_database: Database, prefix: string): Cache => {
              const cache = createRedisCache({
                url: redisUrl,
                connectTimeoutMs: 10_000,
                commandTimeoutMs: 10_000,
                keepAliveMs: 30_000,
                keyPrefix: prefix,
                now: clock.now,
              });
              opened.push(cache);
              return cache;
            },
          },
        ]),
  ];

  for (const { name, make } of kinds) {
    it(`con ${name}: guardar, invalidar, perder las generaciones y pedir de nuevo no entrega lo de antes`, async () => {
      const prefix = `mixto-prueba:${uuidv7()}:`;
      prefixes.push(prefix);
      const a = instance(db, { cache: make(db, prefix) });
      const b = instance(second, { cache: make(second, prefix) });
      await policy(sales, { kind: "manual" });
      const ofDataset = { kind: "dataset" as const, datasetId: sales };
      const scopes = [
        { kind: "all" as const },
        { kind: "connection" as const, connectionId },
        ofDataset,
      ];

      // Se guarda un resultado, sin haber invalidado nunca.
      expect((await run(ana, published(sales), a)).origin).toBe("source");
      expect((await run(ana, published(sales), b)).origin).toBe("cache");
      // Alguien invalida: se vuelve a calcular y se guarda con la generación nueva.
      await invalidateQueryCache(a.queryCache as QueryCacheDeps, workspaceId, ofDataset);
      expect((await run(ana, published(sales), a)).origin).toBe("source");
      expect((await run(ana, published(sales), b)).origin).toBe("cache");
      const queries = source.activity.queries;

      // La caché expulsa las generaciones (lo mismo que borrarlas).
      for (const scope of scopes) {
        await (a.queryCache as QueryCacheDeps).cache.delete(epochName(workspaceId, scope));
      }
      // Lo guardado antes de invalidar, con lo que valía una generación que falta, no se entrega:
      // se vuelve a calcular, igual que después de invalidar.
      expect((await run(ana, published(sales), a)).origin).toBe("source");
      expect(source.activity.queries).toBe(queries + 1);
      // Y las dos instancias acuerdan la nueva: la segunda ya la encuentra guardada.
      expect((await run(ana, published(sales), b)).origin).toBe("cache");
      expect(source.activity.queries).toBe(queries + 1);
    });
  }
});

describe("las generaciones: una que falta se crea nueva y las instancias acuerdan la misma (ADR 0097)", () => {
  const target = () => ({ workspaceId, connectionId: uuidv7(), datasetId: uuidv7() });
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  it('al leer por primera vez crea una generación al azar, nunca "0", y la lee igual después', async () => {
    for (const cache of [createMemoryCache(), createPostgresCache(db)]) {
      const where = target();
      const one = await readEpochs(cache, where);
      for (const value of [one.all, one.connection, one.dataset]) expect(value).toMatch(UUID);
      expect(await readEpochs(cache, where)).toEqual(one);
    }
  });

  it("si faltan, cada lectura nueva da valores que no se usaron antes", async () => {
    const cache = createPostgresCache(db);
    const where = target();
    const seen = new Set<string>();
    for (let round = 0; round < 5; round += 1) {
      const epochs = await readEpochs(cache, where);
      for (const value of [epochs.all, epochs.connection, epochs.dataset]) {
        expect(seen.has(value)).toBe(false);
        seen.add(value);
      }
      for (const scope of [
        { kind: "all" as const },
        { kind: "connection" as const, connectionId: where.connectionId },
        { kind: "dataset" as const, datasetId: where.datasetId },
      ]) {
        await cache.delete(epochName(where.workspaceId, scope));
      }
    }
  });

  it("muchas instancias que leen a la vez una generación que falta acuerdan la misma", async () => {
    const where = target();
    const reads = await Promise.all(
      Array.from({ length: 24 }, (_, i) =>
        readEpochs(createPostgresCache(i % 2 === 0 ? db : second), where),
      ),
    );
    for (const read of reads) expect(read).toEqual(reads[0]);
  });

  it("una invalidación y una pérdida seguidas dan valores distintos de todos los anteriores", async () => {
    const cache = createPostgresCache(db);
    const where = target();
    const before = await readEpochs(cache, where);
    await invalidateQueryCache({ cache, maxAgeMs: MAX_AGE_MS }, where.workspaceId, {
      kind: "dataset",
      datasetId: where.datasetId,
    });
    const invalidated = await readEpochs(cache, where);
    expect(invalidated.dataset).not.toBe(before.dataset);
    await cache.delete(
      epochName(where.workspaceId, { kind: "dataset", datasetId: where.datasetId }),
    );
    const lost = await readEpochs(cache, where);
    expect([before.dataset, invalidated.dataset]).not.toContain(lost.dataset);
  });

  it("si no se puede acordar una generación, falla a la vista en vez de usar un valor fijo", async () => {
    // Una caché donde lo que se crea nunca se ve (otra instancia la crea y se pierde, siempre):
    // tras unos intentos se rinde, y quien llama sigue sin caché.
    const churning: Cache = {
      ...createMemoryCache(),
      get: async () => undefined,
      setIfAbsent: async () => false,
    };
    await expect(readEpochs(churning, target())).rejects.toMatchObject({
      code: "internal",
      details: { reason: "cache_epoch_unreadable" },
    });
    // Un valor que no es texto no es una generación: tampoco se usa.
    const odd = createMemoryCache();
    const where = target();
    await odd.set(epochName(where.workspaceId, { kind: "all" }), 7);
    await expect(readEpochs(odd, where)).rejects.toMatchObject({
      details: { reason: "cache_epoch_unreadable" },
    });
  });
});

describe("los que esperan reciben el cálculo que esperaban, también si dura más que la política (ADR 0130)", () => {
  /**
   * El reloj de la caché corre más rápido que el real mientras dura la prueba: un cálculo que
   * tarda un segundo de verdad son varios de la caché, más que una política de dos segundos.
   */
  async function withFastClock<T>(msPerTick: number, body: () => Promise<T>): Promise<T> {
    const tick = setInterval(() => clock.advance(msPerTick), 100);
    try {
      return await body();
    } finally {
      clearInterval(tick);
    }
  }
  const settle = <T>(work: Promise<T>) =>
    work.then(
      (answer) => ({ answer, error: null }),
      (error: unknown) => ({ answer: null, error }),
    );

  it("cinco peticiones con 2,5 s de plazo y una política más corta que el cálculo: una consulta a la fuente y ninguna rechazada", async () => {
    const paused = await newDataset("Ventas pausadas", slowConnectionId, PAUSED_SQL);
    await policy(paused, { kind: "duration", seconds: 2 });
    const before = slow.activity.queries;
    const settled = await withFastClock(300, () =>
      Promise.allSettled(
        Array.from({ length: 5 }, (_, i) =>
          run(ana, published(paused, { limits: { timeoutMs: 2500 } }), i % 2 === 0 ? first : other),
        ),
      ),
    );
    expect(settled.filter((s) => s.status === "rejected")).toHaveLength(0);
    expect(slow.activity.queries - before).toBe(1);

    // Qué dice la respuesta de quien esperó: sale como de la caché, con su edad y su vencimiento
    // verdaderos (ya pasado, el cálculo duró más que la política), y no como vencida servida.
    const answers = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    const waited = answers.filter((a) => a.origin === "cache");
    expect(answers.filter((a) => a.origin === "source")).toHaveLength(1);
    expect(waited).toHaveLength(4);
    for (const answer of waited) {
      expect(answer.stale).toBe(false);
      expect(answer.refresh).toBeNull();
      expect(answer.ageSeconds).toBeGreaterThanOrEqual(0);
      expect(answer.expiresAt).not.toBeNull();
      expect((answer.expiresAt?.getTime() ?? Infinity) < clock.now().getTime()).toBe(true);
      expect(answer.rows).toEqual(answers.find((a) => a.origin === "source")?.rows);
    }
    // Su fila del historial es la de una respuesta de la caché: sin bytes leídos de la fuente.
    const rows = (await history()).filter((row) => row.datasetId === paused);
    expect(rows).toHaveLength(5);
    expect(rows.filter((row) => row.status === "succeeded")).toHaveLength(5);
    expect(rows.filter((row) => row.fromCache)).toHaveLength(4);
    expect(rows.filter((row) => row.fromCache && row.bytesRead !== null)).toHaveLength(0);
    // Y nada vencido entró a la caché: quien llega después calcula de nuevo.
    const later = await withFastClock(300, () => run(ana, published(paused), first));
    expect(later.origin).toBe("source");
    expect(slow.activity.queries - before).toBe(2);
  }, 30_000);

  for (const cut of ["invalidar", "publicar una versión", "cambiar un permiso"] as const) {
    it(`si se pide ${cut} mientras se calcula, los que esperaban reciben lo mismo que el primero y quien llega después calcula lo suyo`, async () => {
      const connection = slowConnectionId;
      const target = await newDataset(`Ventas para ${cut}`, connection, PAUSED_SQL);
      await policy(target, { kind: "duration", seconds: 2 });
      // Para el permiso: el mismo dataset, filtrado por región.
      if (cut === "cambiar un permiso") {
        await setDatasetAccess({ db }, ana, {
          workspaceId,
          datasetId: target,
          rows: [{ column: "region", attributeId: regionId }],
          columns: [],
        });
      }
      const asker = cut === "cambiar un permiso" ? beto : ana;
      const peer = cut === "cambiar un permiso" ? beto2 : ana;
      const before = slow.activity.queries;
      // Los cortes llegan cuando de verdad ya hay quien calcula y dos esperando su reclamo, no
      // después de un rato: la prueba mira los reclamos de la caché.
      let won: () => void = () => {};
      const calculating = new Promise<void>((resolve) => {
        won = resolve;
      });
      const watching = (database: Database, onLost: () => void = () => {}): Cache => {
        const cache = createPostgresCache(database, { now: clock.now });
        return {
          ...cache,
          async setIfAbsent(name, value, options) {
            const claimed = await cache.setIfAbsent(name, value, options);
            if (name.startsWith("qflight/")) {
              if (claimed) won();
              else onLost();
            }
            return claimed;
          },
        };
      };
      const lead = instance(db, { cache: watching(db) });
      // Cada una de las dos que esperan corre en su propia instancia: así se sabe que las DOS
      // perdieron su reclamo. Contando reclamos perdidos en una instancia compartida, una sola
      // que lo perdiera dos veces daba por esperando a las dos, y el corte podía llegar antes
      // de que la otra armara su llave.
      const followers = [0, 1].map(() => {
        let lost: () => void = () => {};
        const waiting = new Promise<void>((resolve) => {
          lost = resolve;
        });
        return { deps: instance(second, { cache: watching(second, lost) }), waiting };
      });
      const outcome = await withFastClock(300, async () => {
        const leader = settle(run(asker, published(target, { limits: { timeoutMs: 5000 } }), lead));
        await calculating;
        const waiting = followers.map((follower) =>
          settle(run(peer, published(target, { limits: { timeoutMs: 5000 } }), follower.deps)),
        );
        await Promise.all(followers.map((follower) => follower.waiting));
        if (cut === "invalidar") {
          await invalidateQueryCache(lead.queryCache as QueryCacheDeps, workspaceId, {
            kind: "dataset",
            datasetId: target,
          });
        } else if (cut === "publicar una versión") {
          const { saveDraft, openDraft } = await import("./datasets");
          const state = await openDraft({ db }, ana, { workspaceId, datasetId: target });
          await saveDraft({ db }, ana, {
            workspaceId,
            datasetId: target,
            query: `${PAUSED_SQL}  `,
            definition: { parameters: [], columns: [], references: [], summaryOf: null },
            expectedRevision: state.revision,
          });
          const saved = await saveVersion({ db }, ana, {
            workspaceId,
            datasetId: target,
            publish: true,
          });
          expect(saved.version.number).toBeGreaterThan(1);
        } else {
          await setAttributeGrant({ db }, ana, {
            workspaceId,
            attributeId: regionId,
            subject: { userId: beto.userId },
            grant: { all: false, values: ["sur"] },
          });
        }
        // Quien llega después del corte tiene otra llave: no se une a ese cálculo.
        const afterCut = settle(
          run(asker, published(target, { limits: { timeoutMs: 5000 } }), lead),
        );
        return {
          leader: await leader,
          waiting: await Promise.all(waiting),
          afterCut: await afterCut,
        };
      });
      expect(outcome.leader.error).toBeNull();
      expect(outcome.leader.answer?.origin).toBe("source");
      for (const waited of outcome.waiting) {
        expect(waited.error).toBeNull();
        expect(waited.answer?.origin).toBe("cache");
        expect(waited.answer?.rows).toEqual(outcome.leader.answer?.rows);
      }
      expect(outcome.afterCut.error).toBeNull();
      expect(outcome.afterCut.answer?.origin).toBe("source");
      // El primero y quien llegó después: dos consultas. Los que esperaban no sumaron ninguna.
      expect(slow.activity.queries - before).toBe(2);
    }, 30_000);
  }
});
