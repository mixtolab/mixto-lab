/**
 * The prewarming rule (ADR 0116): a dataset with a mandatory parameter without a default value is
 * not prewarmed. The rule lives in the server: it is tested on turning it on, in the task that
 * prewarms (also with what was already on), in the cache record and in the log warning, with the
 * real database and a source that counts its queries. The people and sales are made up.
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
  createLogger,
  createSecretBox,
  type DatasetParameter,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { type Database, dataset, listAudit, queryRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createResultCache,
  type JobContext,
} from "@mixto/platform";
import { createManualClock, type ManualClock } from "@mixto/platform/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  getDatasetCacheSettings,
  setDatasetCachePolicy,
  setDatasetPrewarm,
} from "./cache-settings";
import { createConnection } from "./connections";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import { prewarmJob, runPrewarm } from "./prewarm";
import { parametersWithoutValue } from "./prewarm-rule";
import type { QueryCacheDeps } from "./query-cache";
import { fingerprintKey, type QueryRunDeps } from "./query-run";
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
  ],
};
const SALES_SQL = 'select * from "tienda"."ventas"';
const BY_REGION = `${SALES_SQL} where "region" = {{region}}`;

const text = (
  name: string,
  over: Partial<Extract<DatasetParameter, { type: "text" }>> = {},
): DatasetParameter => ({
  name,
  label: null,
  required: true,
  type: "text",
  default: null,
  validation: { minLength: null, maxLength: null },
  ...over,
});
const list = (name: string, defaultValue: (string | number)[] | null): DatasetParameter => ({
  name,
  label: null,
  required: true,
  type: "list",
  itemType: "text",
  default: defaultValue,
  validation: { maxItems: null },
});

let t: TestDatabase;
let db: Database;
let dir: string;
let clock: ManualClock;
let source: MemorySource;
let deps: QueryRunDeps;
let workspaceId: string;
let ana: Actor;
let beto: Actor;
let lines: Record<string, unknown>[];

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
  dir = await mkdtemp(join(tmpdir(), "mixto-prewarm-rule-"));
  source = createSampleSource({ tables: [SALES] });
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
  lines = [];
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
  connectionId = (
    await createConnection(roomy(deps), ana, {
      workspaceId,
      name: "Tienda",
      connectorId: "memory-sql",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    })
  ).id;
  return async () => {
    await rm(dir, { recursive: true, force: true });
  };
});

let connectionId: string;

/** A dataset with a saving policy and its parameters, already published. */
async function publishedDataset(parameters: DatasetParameter[]): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name: `Ventas ${uuidv7().slice(-6)}`,
    query: parameters.length > 0 ? BY_REGION : SALES_SQL,
    definition: { parameters, columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  await setDatasetCachePolicy(
    { db, installation: { kind: "none" } },
    ana,
    { workspaceId, datasetId: created.id },
    { kind: "duration", seconds: 300 },
  );
  return created.id;
}

/** Publishes another version of the dataset with other parameters. */
async function publishWith(datasetId: string, parameters: DatasetParameter[]): Promise<void> {
  const target = { workspaceId, datasetId };
  const draft = await openDraft({ db }, ana, target);
  await saveDraft({ db }, ana, {
    ...target,
    query: parameters.length > 0 ? BY_REGION : SALES_SQL,
    definition: { ...draft.definition, parameters },
    expectedRevision: draft.revision,
  });
  await saveVersion({ db }, ana, { ...target, publish: true });
}

const settingsDeps = () => ({ db, installation: { kind: "none" } }) as const;
const enable = (datasetId: string, actor: Actor = beto) =>
  setDatasetPrewarm(settingsDeps(), actor, { workspaceId, datasetId }, true);
const settingsOf = (datasetId: string) =>
  getDatasetCacheSettings(settingsDeps(), ana, { workspaceId, datasetId });
const warm = (extra: { announced?: Set<string> } = {}) =>
  runPrewarm(deps, {
    now: clock.now(),
    logger: createLogger({ sink: (line) => lines.push(JSON.parse(line)), level: "warn" }),
    ...extra,
  });
const prewarmRuns = () => db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));
const prewarmOwner = async (datasetId: string) =>
  (await db.select({ id: dataset.prewarmUserId }).from(dataset).where(eq(dataset.id, datasetId)))[0]
    ?.id;
const audit = async (action: string) =>
  (await listAudit(db, { workspaceId, action }, { limit: 50 })).rows;

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

const SETTINGS = { timezone: "Etc/UTC", weekStart: 1 };

describe("qué es un parámetro obligatorio sin valor", () => {
  it("lo decide el motor: sin valor por defecto, con una lista vacía, y no uno con valor ni uno opcional", () => {
    expect(
      parametersWithoutValue(
        [
          text("a"),
          text("b", { default: "norte" }),
          text("c", { required: false }),
          list("d", []),
          list("e", ["x"]),
          list("f", null),
        ],
        SETTINGS,
      ),
    ).toEqual(["a", "d", "f"]);
  });

  it("una fecha relativa como valor por defecto cuenta como valor", () => {
    expect(
      parametersWithoutValue(
        [
          {
            name: "dia",
            label: null,
            required: true,
            type: "date",
            default: { kind: "relative", preset: "today" },
            validation: { min: null, max: null },
          },
        ],
        SETTINGS,
      ),
    ).toEqual([]);
  });

  it("nombra todos aunque pasen del tope de problemas del motor", () => {
    const many = Array.from({ length: 30 }, (_, i) => text(`p${String(i).padStart(2, "0")}`));
    expect(parametersWithoutValue(many, SETTINGS)).toEqual(many.map((p) => p.name));
  });
});

describe("encender el precalentado", () => {
  it("se rechaza con un obligatorio sin valor: nombra cuáles, no cambia nada y no deja fila", async () => {
    const id = await publishedDataset([text("region"), text("canal", { default: "web" })]);
    const error = await failure(enable(id));
    expect(error).toMatchObject({
      code: "validation_failed",
      details: { reason: "prewarm_needs_values", parameters: ["region"] },
    });
    expect(await prewarmOwner(id)).toBeNull();
    expect(await audit("dataset.prewarm_changed")).toHaveLength(0);
    // The record says the same: it is not on and what it is missing.
    expect((await settingsOf(id)).prewarm).toEqual({
      enabled: false,
      byUserId: null,
      active: false,
      blocked: ["region"],
    });
  });

  it("una lista vacía como valor por defecto tampoco sirve", async () => {
    const id = await publishedDataset([list("regiones", [])]);
    expect(await failure(enable(id))).toMatchObject({
      details: { reason: "prewarm_needs_values", parameters: ["regiones"] },
    });
  });

  it("con valor por defecto, y con un parámetro opcional sin valor, se enciende", async () => {
    const withDefault = await publishedDataset([text("region", { default: "norte" })]);
    expect((await enable(withDefault)).prewarm).toEqual({
      enabled: true,
      byUserId: beto.userId,
      active: true,
      blocked: [],
    });
    const optional = await publishedDataset([text("region", { required: false })]);
    expect((await enable(optional)).prewarm?.enabled).toBe(true);
  });

  it("otra persona que lo toma sobre uno que ya no cumple también se rechaza; apagarlo siempre se puede", async () => {
    const id = await publishedDataset([text("region", { default: "norte" })]);
    await enable(id, beto);
    await publishWith(id, [text("region")]);
    expect(await failure(enable(id, ana))).toMatchObject({
      details: { reason: "prewarm_needs_values" },
    });
    expect(await prewarmOwner(id)).toBe(beto.userId);
    const off = await setDatasetPrewarm(settingsDeps(), ana, { workspaceId, datasetId: id }, false);
    expect(off.prewarm?.enabled).toBe(false);
    expect(await prewarmOwner(id)).toBeNull();
  });
});

describe("la tarea que precalienta", () => {
  it("un dataset que ya estaba encendido y no cumple no consulta la fuente ni deja ejecuciones", async () => {
    const id = await publishedDataset([text("region")]);
    // This is how it was left before the rule: turned on by the person, without a default value.
    await db.update(dataset).set({ prewarmUserId: beto.userId }).where(eq(dataset.id, id));

    expect(await warm()).toMatchObject({ checked: 1, warmed: 0, skipped: 1, failed: 0 });
    expect(source.activity.queries).toBe(0);
    expect(await prewarmRuns()).toHaveLength(0);
    // It stays on and in the name of whoever turned it on: it did not turn off by itself.
    expect(await prewarmOwner(id)).toBe(beto.userId);
    expect((await settingsOf(id)).prewarm).toEqual({
      enabled: true,
      byUserId: beto.userId,
      active: false,
      blocked: ["region"],
    });
  });

  it("deja de calentar cuando se publica una versión que ya no cumple, y vuelve cuando se publica una que sí", async () => {
    const id = await publishedDataset([text("region", { default: "norte" })]);
    await enable(id);
    expect(await warm()).toMatchObject({ warmed: 1 });
    expect(source.activity.queries).toBe(1);

    // The new version loses the default value: it is published all the same (publishing is not
    // blocked).
    await publishWith(id, [text("region")]);
    // Everything saved expired.
    clock.advance(11 * 60_000);
    expect(await warm()).toMatchObject({ checked: 1, warmed: 0, skipped: 1, failed: 0 });
    expect(source.activity.queries).toBe(1);
    expect(await prewarmRuns()).toHaveLength(1);

    // It is fixed and comes back by itself, without anyone turning it on again.
    await publishWith(id, [text("region", { default: "sur" })]);
    clock.advance(11 * 60_000);
    expect(await warm()).toMatchObject({ checked: 1, warmed: 1, skipped: 0 });
    expect(source.activity.queries).toBe(2);
    expect(await prewarmOwner(id)).toBe(beto.userId);
  });

  it("no ocupa el turno cada minuto: un dataset sin valor vuelve a mirarse a los diez minutos", async () => {
    const id = await publishedDataset([text("region")]);
    await db.update(dataset).set({ prewarmUserId: beto.userId }).where(eq(dataset.id, id));
    expect(await warm()).toMatchObject({ checked: 1, skipped: 1 });
    clock.advance(5 * 60_000);
    expect(await warm()).toMatchObject({ checked: 0 });
    clock.advance(6 * 60_000);
    expect(await warm()).toMatchObject({ checked: 1, skipped: 1 });
  });

  it("el aviso del registro sale una vez por versión publicada, no en cada vuelta", async () => {
    const id = await publishedDataset([text("region")]);
    await db.update(dataset).set({ prewarmUserId: beto.userId }).where(eq(dataset.id, id));
    const announced = new Set<string>();
    const needsValues = () =>
      lines.filter(
        (line) => line.msg === "query.prewarm.skipped" && line.reason === "needs_values",
      );

    await warm({ announced });
    expect(needsValues()).toHaveLength(1);
    expect(needsValues()[0]).toMatchObject({ datasetId: id, parameters: ["region"] });
    // Ten more rounds with the same version: no new warning.
    for (let round = 0; round < 10; round++) {
      clock.advance(11 * 60_000);
      expect(await warm({ announced })).toMatchObject({ skipped: 1 });
    }
    expect(needsValues()).toHaveLength(1);

    // A new version that still does not comply warns again, only once.
    await publishWith(id, [text("region"), text("canal")]);
    clock.advance(11 * 60_000);
    await warm({ announced });
    clock.advance(11 * 60_000);
    await warm({ announced });
    expect(needsValues()).toHaveLength(2);
    expect(needsValues()[1]).toMatchObject({ parameters: ["region", "canal"] });
  });

  it("la tarea de la cola recuerda lo avisado entre corridas", async () => {
    const id = await publishedDataset([text("region")]);
    await db.update(dataset).set({ prewarmUserId: beto.userId }).where(eq(dataset.id, id));
    const job = prewarmJob(() => deps).definition;
    const logger = createLogger({ level: "warn", sink: (line) => lines.push(JSON.parse(line)) });
    const context = (): JobContext => ({
      db,
      now: clock.now(),
      signal: new AbortController().signal,
      logger,
      job: { id: uuidv7(), kind: job.kind, workspaceId: null, payload: null },
    });
    for (let round = 0; round < 4; round++) {
      await job.run(context());
      clock.advance(11 * 60_000);
    }
    expect(lines.filter((line) => line.msg === "query.prewarm.skipped")).toHaveLength(1);
  });
});
