/**
 * Invalidating by hand and prewarming (task 19 of F1, ADR 0043), with the real database, the
 * Postgres cache and a fake source that counts how many queries it receives. The people, sales and
 * documents are made up.
 *
 * What it shows: that invalidating goes back to the source only within its scope, that each
 * invalidation and each prewarming change leaves its row in the audit, that whoever cannot leaves
 * no trace, and that prewarming computes the expired with the scope of whoever turned it on,
 * without noise in the history.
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
  // Prewarming looks at all workspaces: what the earlier tests left does not count.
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

/** Reads the two datasets to fill the cache and counts how many queries were needed. */
async function fill() {
  const before = source.activity.queries;
  await read(ana, sales);
  await read(ana, north);
  return source.activity.queries - before;
}

describe("invalidar a mano", () => {
  it("un dataset: vuelve a la fuente solo ese, y queda en la auditoría con su autor", async () => {
    expect(await fill()).toBe(2);
    expect(await fill()).toBe(0); // everything comes from the cache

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
    // A dataset of another workspace: it exists, but not in this one.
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
    // Turning it on again, the same person: there is no change and no new row.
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

    // Another person, the same scope: without prewarming it would have gone to the source.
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

    clock.advance(70_000); // the minute of waiting passed, what is saved (300 s) is still current
    expect(await warm()).toMatchObject({ checked: 1, warmed: 0, fresh: 1 });
    expect(source.activity.queries).toBe(1);
    expect((await history()).length).toBe(rowsAfterFirst);

    clock.advance(300_000); // expired
    expect(await warm()).toMatchObject({ warmed: 1 });
    expect(source.activity.queries).toBe(2);
    expect((await history()).filter((row) => row.origin === "prewarm")).toHaveLength(2);
    // The reader keeps receiving from the cache, without waiting for the source.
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

  // Review of task 19 (proposal): the waits and the signal had no test. Each fails if its defense
  // is removed.
  it("quien lo encendió ya no puede editar consultas: se salta sin consultar y espera una hora", async () => {
    await enable(sales, caro);
    await db
      .update(member)
      .set({ role: "viewer" })
      .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, caro.userId)));
    expect(await warm()).toMatchObject({ checked: 1, skipped: 1, warmed: 0, failed: 0 });
    expect(source.activity.queries).toBe(0);
    expect(await history()).toHaveLength(0);

    // Recovers the permission: it is not looked at again until the hour passes.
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
    // With a policy that saves, after ten minutes it is already warmed.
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
    // A published query that the source rejects (the table no longer exists).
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

    // Beto, who has the prewarming scope, receives it from the cache and only with their own.
    const mine = await read(beto, sales);
    expect(mine.origin).toBe("cache");
    expect(mine.rows.map((row) => row[1])).toEqual(["norte"]);
    // Caro has another scope: neither sees Beto's nor receives it from the cache.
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
