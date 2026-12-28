/**
 * Invalidar a mano y precalentar (tarea 19 de F1, ADR 0043), con la base de verdad, la caché de
 * Postgres y una fuente de mentira que cuenta cuántas consultas recibe. Las personas, las
 * ventas y los documentos son inventados.
 *
 * Qué demuestra: que invalidar vuelve a la fuente solo en su alcance, que cada invalidación y
 * cada cambio de precalentado deja su fila en la auditoría, que quien no puede no deja rastro, y
 * que el precalentado calcula lo vencido con el alcance de quien lo encendió, sin ruido en el
 * historial.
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
import { type Database, dataset, listAudit, member, queryRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, createPostgresCache, createResultCache } from "@mixto/platform";
import { createManualClock, type ManualClock } from "@mixto/platform/testing";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { invalidateCache } from "./cache-invalidation";
import { setDatasetCachePolicy, setDatasetPrewarm } from "./cache-settings";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import { runPrewarm } from "./prewarm";
import type { QueryCacheDeps } from "./query-cache";
import { fingerprintKey, type QueryRunDeps, type QueryRunRequest, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const MAX_AGE_MS = 30 * 24 * 3600_000;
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
    [3, "centro"],
  ],
};
const NORTH = { ...SALES, path: ["tienda", "ventas_norte"], rows: SALES.rows.slice(0, 1) };
const SALES_SQL = 'select * from "tienda"."ventas"';
const NORTH_SQL = 'select * from "tienda"."ventas_norte"';

let t: TestDatabase;
let db: Database;
let dir: string;
let clock: ManualClock;
let source: MemorySource;
let deps: QueryRunDeps;
let workspaceId: string;
let ana: Actor;
let beto: Actor;
let caro: Actor;
let viewer: Actor;
let connectionId: string;
let otherConnectionId: string;
let sales: string;
let north: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  await db.execute(sql`truncate cache_entry`);
  // El precalentado mira todos los espacios: lo que dejaron las pruebas anteriores no cuenta.
  await db.update(dataset).set({ prewarmUserId: null, prewarmNextAt: null });
  clock = createManualClock(new Date("2031-06-10T12:00:00.000Z"));
  dir = await mkdtemp(join(tmpdir(), "mixto-qops-"));
  source = createSampleSource({ tables: [SALES, NORTH] });
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([source]));
  const cache = createPostgresCache(db, { now: clock.now });
  const queryCache: QueryCacheDeps = {
    results: createResultCache({
      cache,
      files: createDiskFileStore(dir),
      inlineMaxBytes: 256 * 1024,
      maxAgeMs: MAX_AGE_MS,
      now: clock.now,
      pollMs: { min: 10, max: 50 },
    }),
    cache,
    installation: { kind: "none" },
    maxAgeMs: MAX_AGE_MS,
    now: clock.now,
  };
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: {
      maxRows: 1000,
      timeoutMs: 10_000,
      maxResultBytes: 1024 * 1024,
      maxBytesRead: 10 ** 9,
    },
    concurrency: { maxConcurrent: 4, maxWaiting: 64, maxWaitMs: 20_000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache,
  };

  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  caro = await person("caro", "editor");
  viewer = await person("vera", "viewer");

  const connect = async (name: string) =>
    (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name,
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  connectionId = await connect("Tienda");
  otherConnectionId = await connect("Tienda aparte");
  sales = await newDataset("Ventas", connectionId, SALES_SQL);
  north = await newDataset("Ventas del norte", otherConnectionId, NORTH_SQL);
  await policy(sales, { kind: "manual" });
  await policy(north, { kind: "manual" });
  return async () => {
    await rm(dir, { recursive: true, force: true });
  };
});

async function newDataset(name: string, onConnection: string, query: string): Promise<string> {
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

const published = (datasetId: string): QueryRunRequest => ({
  target: { kind: "dataset", datasetId, source: "published" },
  params: {},
  origin: "editor",
});
const read = (actor: Actor, datasetId: string) =>
  runQuery(deps, actor, workspaceId, published(datasetId));
const invalidate = (actor: Actor, scope: Parameters<typeof invalidateCache>[2]["scope"]) =>
  invalidateCache({ db, queryCache: deps.queryCache as QueryCacheDeps }, actor, {
    workspaceId,
    scope,
  });
const audit = async (action: string) =>
  (await listAudit(db, { workspaceId, action }, { limit: 200 })).rows.reverse();
const history = () =>
  db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId)).orderBy(queryRun.id);

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

/** Lee los dos datasets para llenar la caché y cuenta cuántas consultas hicieron falta. */
async function fill() {
  const before = source.activity.queries;
  await read(ana, sales);
  await read(ana, north);
  return source.activity.queries - before;
}

describe("invalidar a mano", () => {
  it("un dataset: vuelve a la fuente solo ese, y queda en la auditoría con su autor", async () => {
    expect(await fill()).toBe(2);
    expect(await fill()).toBe(0); // todo sale de la caché

    await invalidate(beto, { kind: "dataset", datasetId: sales });
    const again = await read(caro, sales);
    expect(again.origin).toBe("source");
    expect((await read(caro, north)).origin).toBe("cache");

    const [row, ...rest] = await audit("cache.invalidated");
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({
      action: "cache.invalidated",
      entityType: "dataset",
      entityId: sales,
      actorId: beto.userId,
      after: { scope: "dataset" },
    });
  });

  it("una conexión: lo de sus datasets vuelve a la fuente, lo de otra conexión no", async () => {
    await fill();
    await invalidate(ana, { kind: "connection", connectionId });
    expect((await read(beto, sales)).origin).toBe("source");
    expect((await read(beto, north)).origin).toBe("cache");
    expect(await audit("cache.invalidated")).toMatchObject([
      { entityType: "connection", entityId: connectionId, actorId: ana.userId },
    ]);
  });

  it("todo el espacio: todo vuelve a la fuente", async () => {
    await fill();
    await invalidate(ana, { kind: "all" });
    expect(await fill()).toBe(2);
    expect(await audit("cache.invalidated")).toMatchObject([
      { entityType: "workspace", entityId: workspaceId, after: { scope: "all" } },
    ]);
  });

  it("cada invalidación deja su fila, también la repetida", async () => {
    await invalidate(ana, { kind: "dataset", datasetId: sales });
    await invalidate(ana, { kind: "dataset", datasetId: sales });
    expect(await audit("cache.invalidated")).toHaveLength(2);
  });

  it("quien no puede no invalida ni deja fila: lector, editor sobre una conexión, editor sobre todo", async () => {
    await fill();
    for (const [actor, scope] of [
      [viewer, { kind: "dataset", datasetId: sales }],
      [beto, { kind: "connection", connectionId }],
      [beto, { kind: "all" }],
    ] as const) {
      expect((await failure(invalidate(actor, scope))).code).toBe("forbidden");
    }
    expect(await audit("cache.invalidated")).toHaveLength(0);
    expect(await fill()).toBe(0);
  });

  it("un dataset o una conexión que no son del espacio dan no_encontrado y no dejan fila", async () => {
    // Un dataset de otro espacio: existe, pero no en este.
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const stranger = await addMember(
      db,
      other,
      (await insertUser(db, `eva-${uuidv7()}@ejemplo.test`)).id,
      OWNER_ROLE,
    );
    const foreignConnection = (
      await createConnection(roomy(deps), stranger, {
        workspaceId: other,
        name: "Ajena",
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
    const foreign = (
      await createDataset({ db }, stranger, {
        workspaceId: other,
        connectionId: foreignConnection,
        name: "Ajeno",
        query: SALES_SQL,
        definition: { parameters: [], columns: [], references: [], summaryOf: null },
      })
    ).id;
    expect((await failure(invalidate(ana, { kind: "dataset", datasetId: foreign }))).code).toBe(
      "not_found",
    );
    expect(
      (await failure(invalidate(ana, { kind: "connection", connectionId: foreignConnection })))
        .code,
    ).toBe("not_found");
    expect((await failure(invalidate(ana, { kind: "dataset", datasetId: uuidv7() }))).code).toBe(
      "not_found",
    );
    expect(
      (await failure(invalidate(ana, { kind: "connection", connectionId: "no-es-un-id" }))).code,
    ).toBe("not_found");
    expect(await audit("cache.invalidated")).toHaveLength(0);
  });

  it("si la caché falla, la fila de auditoría no queda", async () => {
    const broken = {
      ...(deps.queryCache as QueryCacheDeps),
      cache: {
        ...(deps.queryCache as QueryCacheDeps).cache,
        set: async () => {
          throw new Error("caché caída");
        },
      },
    };
    await expect(
      invalidateCache({ db, queryCache: broken }, ana, {
        workspaceId,
        scope: { kind: "dataset", datasetId: sales },
      }),
    ).rejects.toThrow("caché caída");
    expect(await audit("cache.invalidated")).toHaveLength(0);
  });
});

describe("el precalentado", () => {
  const at = () => clock.now();
  const warm = (extra: { batch?: number } = {}) => runPrewarm(deps, { now: at(), ...extra });

  beforeEach(async () => {
    await policy(sales, { kind: "duration", seconds: 300 });
    await policy(north, { kind: "duration", seconds: 300 });
  });

  it("encenderlo y apagarlo deja su fila, con su autor, y solo lo hace quien edita consultas", async () => {
    const settings = { db, installation: { kind: "none" } as const };
    const target = { workspaceId, datasetId: sales };
    expect((await failure(setDatasetPrewarm(settings, viewer, target, true))).code).toBe(
      "forbidden",
    );
    expect((await setDatasetPrewarm(settings, beto, target, true)).prewarm).toEqual({
      enabled: true,
      byUserId: beto.userId,
      active: true,
      blocked: [],
    });
    // Encenderlo otra vez, la misma persona: no hay cambio y no hay fila nueva.
    await setDatasetPrewarm(settings, beto, target, true);
    expect((await setDatasetPrewarm(settings, ana, target, false)).prewarm?.enabled).toBe(false);
    expect(await audit("dataset.prewarm_changed")).toMatchObject([
      { actorId: beto.userId, before: { prewarm: false }, after: { prewarm: true } },
      { actorId: ana.userId, before: { prewarm: true }, after: { prewarm: false } },
    ]);
  });

  async function enable(datasetId: string, actor: Actor = beto) {
    await setDatasetPrewarm(
      { db, installation: { kind: "none" } },
      actor,
      { workspaceId, datasetId },
      true,
    );
  }

  it("calcula lo vencido y un lector del mismo alcance lo recibe de la caché, sin otra consulta", async () => {
    await enable(sales);
    const first = await warm();
    expect(first).toMatchObject({ checked: 1, warmed: 1, fresh: 0 });
    expect(source.activity.queries).toBe(1);

    // Otra persona, el mismo alcance: sin precalentado habría ido a la fuente.
    const reader = await read(caro, sales);
    expect(reader.origin).toBe("cache");
    expect(source.activity.queries).toBe(1);

    const rows = await history();
    expect(rows.filter((row) => row.origin === "prewarm")).toMatchObject([
      { status: "succeeded", fromCache: false, userId: beto.userId, datasetId: sales },
    ]);
  });

  it("sin precalentado, el mismo lector va a la fuente (control)", async () => {
    expect((await read(caro, sales)).origin).toBe("source");
    expect(source.activity.queries).toBe(1);
  });

  it("mientras lo guardado vale no hace nada ni deja filas; al vencer, vuelve a calcular", async () => {
    await enable(sales);
    await warm();
    const rowsAfterFirst = (await history()).length;

    clock.advance(70_000); // pasó el minuto de espera, lo guardado (300 s) sigue vigente
    expect(await warm()).toMatchObject({ checked: 1, warmed: 0, fresh: 1 });
    expect(source.activity.queries).toBe(1);
    expect((await history()).length).toBe(rowsAfterFirst);

    clock.advance(300_000); // venció
    expect(await warm()).toMatchObject({ warmed: 1 });
    expect(source.activity.queries).toBe(2);
    expect((await history()).filter((row) => row.origin === "prewarm")).toHaveLength(2);
    // El lector sigue recibiendo de la caché, sin esperar a la fuente.
    expect((await read(caro, sales)).origin).toBe("cache");
    expect(source.activity.queries).toBe(2);
  });

  it("una invalidación a mano se recompone sola en el turno siguiente", async () => {
    await enable(sales);
    await warm();
    await invalidate(ana, { kind: "dataset", datasetId: sales });
    clock.advance(70_000);
    expect(await warm()).toMatchObject({ warmed: 1 });
    expect((await read(caro, sales)).origin).toBe("cache");
    expect(source.activity.queries).toBe(2);
  });

  it("dos instancias a la vez no toman el mismo dataset: una sola consulta", async () => {
    await enable(sales);
    const [a, b] = await Promise.all([warm(), warm()]);
    expect(a.checked + b.checked).toBe(1);
    expect(source.activity.queries).toBe(1);
  });

  it("no mira los que no tienen versión publicada, los apagados ni los de política sin caché", async () => {
    const draft = (
      await createDataset({ db }, ana, {
        workspaceId,
        connectionId,
        name: "Sin publicar",
        query: SALES_SQL,
        definition: { parameters: [], columns: [], references: [], summaryOf: null },
      })
    ).id;
    await enable(draft);
    expect((await warm()).checked).toBe(0);

    await policy(sales, { kind: "none" });
    await enable(sales);
    expect(await warm()).toMatchObject({ checked: 1, skipped: 1, warmed: 0 });
    expect(source.activity.queries).toBe(0);
    expect(await history()).toHaveLength(0);
  });

  it("si quien lo encendió ya no es miembro, se salta y no deja ejecución", async () => {
    await enable(sales, caro);
    await db
      .delete(member)
      .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, caro.userId)));
    expect(await warm()).toMatchObject({ checked: 1, skipped: 1, warmed: 0 });
    expect(source.activity.queries).toBe(0);
    expect(await history()).toHaveLength(0);
    const settings = { db, installation: { kind: "none" } as const };
    expect(
      (
        await (
          await import("./cache-settings")
        ).getDatasetCacheSettings(settings, ana, { workspaceId, datasetId: sales })
      ).prewarm,
    ).toMatchObject({ enabled: true, active: false });
  });

  // Revisión de la tarea 19 (propuesta): las esperas y la señal no tenían prueba. Cada una falla
  // si se quita su defensa.
  it("quien lo encendió ya no puede editar consultas: se salta sin consultar y espera una hora", async () => {
    await enable(sales, caro);
    await db
      .update(member)
      .set({ role: "viewer" })
      .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, caro.userId)));
    expect(await warm()).toMatchObject({ checked: 1, skipped: 1, warmed: 0, failed: 0 });
    expect(source.activity.queries).toBe(0);
    expect(await history()).toHaveLength(0);

    // Recupera el permiso: no se vuelve a mirar hasta pasada la hora.
    await db
      .update(member)
      .set({ role: "editor" })
      .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, caro.userId)));
    clock.advance(59 * 60_000);
    expect((await warm()).checked).toBe(0);
    clock.advance(2 * 60_000);
    expect(await warm()).toMatchObject({ checked: 1, warmed: 1 });
    expect(source.activity.queries).toBe(1);
  });

  it("sin política que guarde se salta y espera diez minutos, sin consultar", async () => {
    await policy(sales, { kind: "none" });
    await enable(sales);
    expect(await warm()).toMatchObject({ checked: 1, skipped: 1 });
    clock.advance(9 * 60_000);
    expect((await warm()).checked).toBe(0);
    // Con una política que guarda, pasados los diez minutos ya se calienta.
    await policy(sales, { kind: "duration", seconds: 3600 });
    clock.advance(2 * 60_000);
    expect(await warm()).toMatchObject({ checked: 1, warmed: 1 });
    expect(source.activity.queries).toBe(1);
  });

  it("con la señal ya cancelada no calcula nada: lo que tomó vuelve a tocar en el turno siguiente", async () => {
    await enable(sales);
    const stop = new AbortController();
    stop.abort();
    expect(await runPrewarm(deps, { now: at(), signal: stop.signal })).toMatchObject({
      checked: 0,
      warmed: 0,
    });
    expect(source.activity.queries).toBe(0);
    clock.advance(61_000);
    expect(await warm()).toMatchObject({ checked: 1, warmed: 1 });
  });

  it("una falla queda como una ejecución fallida y espera quince minutos: no llena el historial", async () => {
    // Una consulta publicada que la fuente rechaza (la tabla ya no existe).
    const broken = await newDataset("Rota", connectionId, 'select * from "tienda"."no_existe"');
    await policy(broken, { kind: "duration", seconds: 300 });
    await enable(broken);
    expect(await warm()).toMatchObject({ checked: 1, failed: 1 });
    const failed = (await history()).filter((row) => row.origin === "prewarm");
    expect(failed).toHaveLength(1);
    expect(failed[0]?.status).toBe("failed");

    clock.advance(120_000);
    expect(await warm()).toMatchObject({ checked: 0 });
    expect((await history()).filter((row) => row.origin === "prewarm")).toHaveLength(1);
  });

  it("con una política de acceso, calienta solo el alcance de quien lo encendió: otro alcance no lo recibe", async () => {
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
    await enable(sales, beto);
    expect(await warm()).toMatchObject({ warmed: 1 });
    expect(source.activity.queries).toBe(1);

    // Beto, que tiene el alcance del precalentado, lo recibe de la caché y solo con lo suyo.
    const mine = await read(beto, sales);
    expect(mine.origin).toBe("cache");
    expect(mine.rows.map((row) => row[1])).toEqual(["norte"]);
    // Caro tiene otro alcance: ni ve lo de Beto ni lo recibe de la caché.
    const hers = await read(caro, sales);
    expect(hers.origin).toBe("source");
    expect(hers.rows.map((row) => row[1])).toEqual(["sur"]);
    expect(source.activity.queries).toBe(2);
  });

  it("la fila del dataset guarda quién y cuándo toca, sin tocar su versión", async () => {
    await enable(sales);
    const [row] = await db.select().from(dataset).where(eq(dataset.id, sales));
    expect(row?.prewarmUserId).toBe(beto.userId);
    expect(row?.prewarmNextAt).toBeNull();
  });
});
