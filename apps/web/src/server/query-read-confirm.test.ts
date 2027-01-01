/**
 * The connection's warning threshold is enforced by the engine (review of task 30, ADR 0090), with
 * the real database and an in-memory source that reports what it would read. What matters: a query
 * whose estimate reaches the threshold is not executed without whoever asks accepting it, whoever
 * calls (the screen, the agent or another call to the route); the rejection executes nothing and
 * leaves no row in the history; what was accepted covers up to that number and no more; and
 * prewarming, which has nobody to confirm, runs and is noted.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AnyConnector,
  createConnectorRegistry,
  defineConnector,
  type Estimate,
} from "@mixto/connectors";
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
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import { auditLog, type Database, queryRun, querySlot } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createResultCache,
  type FileStore,
} from "@mixto/platform";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatasetCachePolicy, setDatasetPrewarm } from "./cache-settings";
import { createConnection, updateConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import { runPrewarm } from "./prewarm";
import { estimateBodySchema, runBodySchema } from "./query-api";
import type { QueryCacheDeps } from "./query-cache";
import { listQueryRuns } from "./query-history";
import {
  fingerprintKey,
  isReadConfirmationRequired,
  type QueryRunDeps,
  type QueryRunRequest,
  runQuery,
} from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const MB = 1024 * 1024;
const CEILING = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 12,
};
const CUSTOMERS = 'select * from "tienda"."clientes"';
const ORDERS = 'select * from "tienda"."pedidos"';

let t: TestDatabase;
let db: Database;
let dir: string;
let files: FileStore;
let lines: string[];
let deps: QueryRunDeps;
let sample: MemorySource;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
/** A connection whose source estimates what `estimateOf` says, with a threshold of 100 MB. */
let warned: string;
/** The same source, without a threshold. */
let plain: string;
/** A source that does not know how to estimate, with a threshold. */
let blind: string;
/** Two that answer in the same call, without and with a threshold; the others launch jobs. */
let direct: string;
let directWarned: string;
/** What the source estimates of each query: it is set in each test. */
let estimateOf: (sql: string) => Estimate;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-umbral-"));
  files = createDiskFileStore(dir);
});
afterAll(async () => {
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

/** The in-memory connector, with another name and estimating what the test says. */
function sizedConnector(
  base: ReturnType<typeof createMemorySqlConnector>,
  { id = "memory-sql-sized", jobs = true }: { id?: string; jobs?: boolean } = {},
): AnyConnector {
  return defineConnector({
    upgrades: base.upgrades,
    test: base.test,
    manifest: {
      ...base.manifest,
      id,
      capabilities: base.manifest.capabilities.filter((one) => jobs || one !== "async_jobs"),
    },
    async open(config, context) {
      const session = await base.open(config, context);
      return {
        ...session,
        estimate: async (request) => estimateOf(request.sql),
        close: () => session.close(),
      };
    },
  }) as AnyConnector;
}

beforeEach(async () => {
  lines = [];
  sample = createSampleSource();
  estimateOf = () => ({ bytesRead: 300 * MB });
  const registry = createConnectorRegistry();
  registry.register(sizedConnector(createMemorySqlConnector([sample])));
  registry.register(
    sizedConnector(createMemorySqlConnector([sample]), { id: "memory-direct", jobs: false }),
  );
  registry.register(createMemoryInlineConnector([sample]));
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "debug", sink: (line) => lines.push(line) }),
    limits: CEILING,
    concurrency: { maxConcurrent: 8, maxWaiting: 16, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  owner = await person("ana", OWNER_ROLE);
  editor = await person("beto", "editor");
  const connect = async (connectorId: string, name: string, confirmReadMb: number | null) => {
    const { id } = await createConnection(roomy(deps), owner, {
      workspaceId,
      name,
      connectorId,
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    });
    if (confirmReadMb !== null) {
      await updateConnection(roomy(deps), owner, {
        workspaceId,
        connectionId: id,
        queryLimits: { confirmReadMb },
      });
    }
    return id;
  };
  warned = await connect("memory-sql-sized", "Bodega con umbral", 100);
  plain = await connect("memory-sql-sized", "Bodega sin umbral", null);
  blind = await connect("memory-inline", "Fuente que no estima", 100);
  direct = await connect("memory-direct", "Direct", null);
  directWarned = await connect("memory-direct", "Direct with a threshold", 100);
});

function adHoc(
  connectionId: string,
  extra: Partial<QueryRunRequest> = {},
  text = CUSTOMERS,
): QueryRunRequest {
  return {
    target: { kind: "ad_hoc", connectionId, text, parameters: [] },
    params: {},
    origin: "editor",
    ...extra,
  };
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

const history = () => db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));

/** The same dependencies, with the result cache. */
function withCache(installation: QueryCacheDeps["installation"]): QueryRunDeps {
  const cache = createPostgresCache(db);
  return {
    ...deps,
    queryCache: {
      results: createResultCache({
        cache,
        files,
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 60 * 60_000,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation,
      maxAgeMs: 60 * 60_000,
      now: () => new Date(),
    },
  };
}

describe("una llamada directa sobre el umbral", () => {
  it("se rechaza sin ejecutar, sin fila en el historial y sin lugar tomado después", async () => {
    const error = await failure(runQuery(deps, editor, workspaceId, adHoc(warned)));
    expect(isReadConfirmationRequired(error)).toBe(true);
    expect(toPublicError(error)).toMatchObject({
      code: "conflict",
      details: {
        reason: "read_confirmation_required",
        estimatedBytesRead: 300 * MB,
        confirmReadBytes: 100 * MB,
        withheld: false,
      },
    });
    // It is not a run: there is no run number, no row, no query in the source.
    expect(error.details).not.toHaveProperty("runId");
    expect(sample.activity.queries).toBe(0);
    expect(await history()).toHaveLength(0);
    expect(await db.select().from(querySlot)).toHaveLength(0);
    // One line is left in the log, without text or values.
    const logged = lines.find((line) => line.includes("query.run.confirmation_required")) ?? "";
    expect(logged).toContain(warned);
    expect(logged).not.toContain("clientes");
  });

  it("con lo aceptado, ejecuta, y la fila del historial no queda marcada", async () => {
    const ran = await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc(warned, { confirmRead: { bytesRead: 300 * MB } }),
    );
    expect(ran.rows.length).toBeGreaterThan(0);
    expect(sample.activity.queries).toBe(1);
    expect(await history()).toMatchObject([{ status: "succeeded", readUnconfirmed: false }]);
  });

  it("bajo el umbral ejecuta directo; en el umbral ya pide confirmar", async () => {
    estimateOf = () => ({ bytesRead: 100 * MB - 1 });
    await runQuery(deps, editor, workspaceId, adHoc(warned));
    expect(sample.activity.queries).toBe(1);
    estimateOf = () => ({ bytesRead: 100 * MB });
    const error = await failure(runQuery(deps, editor, workspaceId, adHoc(warned)));
    expect(error.details.reason).toBe("read_confirmation_required");
    expect(sample.activity.queries).toBe(1);
  });

  it("sin umbral, o con una fuente que no sabe estimar, ejecuta directo como antes", async () => {
    await runQuery(deps, editor, workspaceId, adHoc(plain));
    await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc(blind, {}, "select * from `tienda`.`clientes`"),
    );
    expect(sample.activity.queries).toBe(2);
    expect(await history()).toHaveLength(2);
  });

  it("el umbral que vale es el de ahora: ponerlo después de abrir el editor también rechaza", async () => {
    // The editor was opened when the connection did not ask for confirmation: it runs without
    // estimating first.
    await runQuery(deps, editor, workspaceId, adHoc(plain));
    await updateConnection(roomy(deps), owner, {
      workspaceId,
      connectionId: plain,
      queryLimits: { confirmReadMb: 100 },
    });
    // The same request, without reloading anything: now the engine stops it.
    const error = await failure(runQuery(deps, editor, workspaceId, adHoc(plain)));
    expect(error.details).toMatchObject({
      reason: "read_confirmation_required",
      confirmReadBytes: 100 * MB,
    });
    expect(sample.activity.queries).toBe(1);
  });
});

describe("a reading nobody asked for: a screen that opens with its rows (ADR 0359)", () => {
  const publishedOf = async (connectionId: string): Promise<QueryRunRequest> => {
    const { id } = await createDataset({ db }, owner, {
      workspaceId,
      connectionId,
      name: "Rows on opening",
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: id, publish: true });
    return {
      target: { kind: "dataset", datasetId: id, source: "published" },
      params: {},
      origin: "editor",
    };
  };

  it("reads a source where looking does not cost", async () => {
    const ran = await runQuery(deps, editor, workspaceId, {
      ...(await publishedOf(direct)),
      unasked: true,
    });
    expect(ran.rows.length).toBeGreaterThan(0);
    expect(sample.activity.queries).toBe(1);
  });

  it("asks to confirm a large read, like any other", async () => {
    const request = { ...(await publishedOf(directWarned)), unasked: true };
    const error = await failure(runQuery(deps, editor, workspaceId, request));
    expect(isReadConfirmationRequired(error)).toBe(true);
    expect(sample.activity.queries).toBe(0);
  });

  it("does not launch a job in a warehouse: it delivers what is kept, or says there is nothing", async () => {
    const cached = withCache({ kind: "duration", seconds: 600 });
    const request = await publishedOf(plain);
    const error = await failure(
      runQuery(cached, editor, workspaceId, { ...request, unasked: true }),
    );
    expect(toPublicError(error)).toMatchObject({
      code: "conflict",
      details: { reason: "nothing_kept" },
    });
    expect(sample.activity.queries).toBe(0);
    expect(await history()).toHaveLength(0);

    // Someone reads it: from there on, whoever opens the screen sees it without reading again.
    await runQuery(cached, editor, workspaceId, request);
    expect(sample.activity.queries).toBe(1);
    const kept = await runQuery(cached, editor, workspaceId, { ...request, unasked: true });
    expect(kept.origin).toBe("cache");
    expect(kept.rows.length).toBeGreaterThan(0);
    expect(sample.activity.queries).toBe(1);
  });
});

describe("lo aceptado cubre hasta ese número, y no más", () => {
  it("si la estimación creció después de aceptar, se vuelve a pedir con el número nuevo", async () => {
    estimateOf = () => ({ bytesRead: 900 * MB });
    const error = await failure(
      runQuery(deps, editor, workspaceId, adHoc(warned, { confirmRead: { bytesRead: 300 * MB } })),
    );
    expect(error.details).toMatchObject({
      reason: "read_confirmation_required",
      estimatedBytesRead: 900 * MB,
    });
    expect(sample.activity.queries).toBe(0);
    // If it went down, what was accepted is enough.
    estimateOf = () => ({ bytesRead: 200 * MB });
    await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc(warned, { confirmRead: { bytesRead: 300 * MB } }),
    );
    expect(sample.activity.queries).toBe(1);
  });

  it("una versión publicada entre el aviso y la confirmación vuelve a pedir confirmación", async () => {
    // Version 1 reads a little more than the threshold; 2, which another person publishes, much
    // more.
    estimateOf = (sql) => ({ bytesRead: sql.includes("pedidos") ? 900 * MB : 300 * MB });
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: warned,
      name: "Lo que se vende",
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const dataset = { workspaceId, datasetId: created.id };
    await saveVersion({ db }, owner, { ...dataset, publish: true });
    const published = (confirmRead?: { bytesRead: number | null }): QueryRunRequest => ({
      target: { kind: "dataset", datasetId: created.id, source: "published" },
      params: {},
      origin: "editor",
      ...(confirmRead ? { confirmRead } : {}),
    });
    const first = await failure(runQuery(deps, editor, workspaceId, published()));
    expect(first.details).toMatchObject({ estimatedBytesRead: 300 * MB });
    // While Beto looks at the warning, Ana publishes version 2.
    const draft = await openDraft({ db }, owner, dataset);
    await saveDraft({ db }, owner, {
      ...dataset,
      query: ORDERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: draft.revision,
    });
    await saveVersion({ db }, owner, { ...dataset, publish: true });
    // Beto confirms what they saw: it is not enough for what would now be executed.
    const second = await failure(
      runQuery(deps, editor, workspaceId, published({ bytesRead: 300 * MB })),
    );
    expect(second.details).toMatchObject({
      reason: "read_confirmation_required",
      estimatedBytesRead: 900 * MB,
    });
    expect(sample.activity.queries).toBe(0);
    expect(await history()).toHaveLength(0);
    // Accepts the new number, and then version 2 does run.
    await runQuery(deps, editor, workspaceId, published({ bytesRead: 900 * MB }));
    expect(await history()).toMatchObject([{ status: "succeeded", datasetVersion: 2 }]);
  });

  it("si la fuente no informó bytes no se puede saber: se pide confirmar, y se acepta sin número", async () => {
    estimateOf = () => ({ rows: 10 });
    const error = await failure(runQuery(deps, editor, workspaceId, adHoc(warned)));
    expect(error.details).toMatchObject({
      reason: "read_confirmation_required",
      estimatedBytesRead: null,
      withheld: false,
    });
    // A number accepted earlier does not cover what is now unknown.
    const still = await failure(
      runQuery(deps, editor, workspaceId, adHoc(warned, { confirmRead: { bytesRead: 300 * MB } })),
    );
    expect(still.details.reason).toBe("read_confirmation_required");
    expect(sample.activity.queries).toBe(0);
    await runQuery(deps, editor, workspaceId, adHoc(warned, { confirmRead: { bytesRead: null } }));
    expect(sample.activity.queries).toBe(1);
    // And accepting without a number does not cover a number that was reported.
    estimateOf = () => ({ bytesRead: 300 * MB });
    const numbered = await failure(
      runQuery(deps, editor, workspaceId, adHoc(warned, { confirmRead: { bytesRead: null } })),
    );
    expect(numbered.details).toMatchObject({ estimatedBytesRead: 300 * MB });
  });
});

describe("con un filtro de filas de por medio", () => {
  it("el rechazo no dice el número, y lo aceptado no sirve para averiguarlo", async () => {
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: warned,
      name: "Clientes por región",
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: created.id, publish: true });
    const regionId = (
      await createUserAttribute({ db }, owner, { workspaceId, key: "region", type: "text" })
    ).id;
    await setAttributeGrant({ db }, owner, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: editor.userId },
      grant: { all: false, values: ["norte"] },
    });
    await setDatasetAccess({ db }, owner, {
      workspaceId,
      datasetId: created.id,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [],
    });
    const published = (confirmRead?: { bytesRead: number | null }): QueryRunRequest => ({
      target: { kind: "dataset", datasetId: created.id, source: "published" },
      params: {},
      origin: "editor",
      ...(confirmRead ? { confirmRead } : {}),
    });
    const error = await failure(runQuery(deps, editor, workspaceId, published()));
    expect(error.details).toMatchObject({
      reason: "read_confirmation_required",
      estimatedBytesRead: null,
      withheld: true,
      confirmReadBytes: 100 * MB,
    });
    // With the accepted number one could ask "does it pass so much?": no number covers.
    for (const bytesRead of [1, 300 * MB, 10 ** 11]) {
      const probe = await failure(runQuery(deps, editor, workspaceId, published({ bytesRead })));
      expect(probe.details).toMatchObject({ estimatedBytesRead: null, withheld: true });
    }
    // Nor by lowering the read cap in the request: with a row filter that cap does not move, so the
    // answer is always the same and nothing is left in the history.
    for (const maxBytesRead of [1, 200 * MB, 400 * MB]) {
      const probe = await failure(
        runQuery(deps, editor, workspaceId, { ...published(), limits: { maxBytesRead } }),
      );
      expect(probe.details).toMatchObject({
        reason: "read_confirmation_required",
        estimatedBytesRead: null,
      });
    }
    expect(sample.activity.queries).toBe(0);
    expect(await history()).toHaveLength(0);
    // Accepts without a number, and receives only their rows.
    const ran = await runQuery(deps, editor, workspaceId, published({ bytesRead: null }));
    expect(ran.rows.length).toBeGreaterThan(0);
    expect(sample.activity.queries).toBe(1);
    // Whoever receives no row (has no value on the attribute) is not told either.
    const nobody = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `caro-${uuidv7()}@ejemplo.test`)).id,
      "editor",
    );
    const blind = await failure(runQuery(deps, nobody, workspaceId, published()));
    expect(blind.details).toMatchObject({
      reason: "read_confirmation_required",
      estimatedBytesRead: null,
      withheld: true,
    });
    const probe = await failure(
      runQuery(deps, nobody, workspaceId, published({ bytesRead: 300 * MB })),
    );
    expect(probe.details).toMatchObject({ estimatedBytesRead: null, withheld: true });
  });
});

describe("el precalentado, que no tiene quién confirme", () => {
  it("corre sobre el umbral y queda anotado en el historial y en la auditoría", async () => {
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: warned,
      name: "Clientes precalentados",
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: created.id, publish: true });
    const ran = await runQuery(deps, owner, workspaceId, {
      target: { kind: "dataset", datasetId: created.id, source: "published" },
      params: undefined,
      origin: "prewarm",
    });
    expect(sample.activity.queries).toBe(1);
    expect(await history()).toMatchObject([
      { id: ran.runId, origin: "prewarm", status: "succeeded", readUnconfirmed: true },
    ]);
    const audit = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.workspaceId, workspaceId),
          eq(auditLog.action, "query_run.read_unconfirmed"),
        ),
      );
    expect(audit).toMatchObject([
      {
        actorId: owner.userId,
        entityType: "dataset",
        entityId: created.id,
        after: {
          runId: ran.runId,
          origin: "prewarm",
          connectionId: warned,
          confirmReadBytes: 100 * MB,
          estimatedBytesRead: 300 * MB,
        },
      },
    ]);
    // Whoever lists the history sees it marked.
    const listed = await listQueryRuns({ db }, owner, workspaceId, {});
    expect(listed.runs).toMatchObject([{ id: ran.runId, readUnconfirmed: true }]);
  });

  it("por la tarea de precalentado: calcula, guarda en la caché y queda anotado", async () => {
    const cached = withCache({ kind: "none" });
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: warned,
      name: "Clientes que se precalientan",
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const target = { workspaceId, datasetId: created.id };
    await saveVersion({ db }, owner, { ...target, publish: true });
    const settings = { db, installation: { kind: "none" } as const };
    await setDatasetCachePolicy(settings, owner, target, { kind: "duration", seconds: 300 });
    await setDatasetPrewarm(settings, owner, target, true);
    // The task runs by itself, with nobody in front: it does not stop for the threshold.
    expect(await runPrewarm(cached, { now: new Date() })).toMatchObject({
      checked: 1,
      warmed: 1,
      failed: 0,
    });
    expect(sample.activity.queries).toBe(1);
    expect(await history()).toMatchObject([
      { origin: "prewarm", status: "succeeded", userId: owner.userId, readUnconfirmed: true },
    ]);
    expect(
      await db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.workspaceId, workspaceId),
            eq(auditLog.action, "query_run.read_unconfirmed"),
          ),
        ),
    ).toMatchObject([
      { actorId: owner.userId, entityId: created.id, after: { origin: "prewarm" } },
    ]);
    // Whoever reads afterwards receives it from the cache: the source reads no more, and there is
    // nothing to confirm.
    const read = await runQuery(cached, editor, workspaceId, {
      target: { kind: "dataset", datasetId: created.id, source: "published" },
      params: {},
      origin: "editor",
    });
    expect(read.origin).toBe("cache");
    expect(sample.activity.queries).toBe(1);
  });

  it("bajo el umbral no anota nada, y lo que pide una persona nunca queda marcado", async () => {
    estimateOf = () => ({ bytesRead: 5 * MB });
    await runQuery(deps, owner, workspaceId, { ...adHoc(warned), origin: "prewarm" });
    estimateOf = () => ({ bytesRead: 300 * MB });
    await runQuery(
      deps,
      owner,
      workspaceId,
      adHoc(warned, { confirmRead: { bytesRead: 300 * MB } }),
    );
    expect((await history()).map((row) => row.readUnconfirmed)).toEqual([false, false]);
    expect(
      await db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.workspaceId, workspaceId),
            eq(auditLog.action, "query_run.read_unconfirmed"),
          ),
        ),
    ).toHaveLength(0);
  });
});

describe("lo que sale de la caché no lee de la fuente", () => {
  it("un resultado guardado se entrega sin pedir confirmación", async () => {
    const cached = withCache({ kind: "duration", seconds: 600 });
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: warned,
      name: "Clientes en caché",
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: created.id, publish: true });
    const published = (confirmRead?: { bytesRead: number | null }): QueryRunRequest => ({
      target: { kind: "dataset", datasetId: created.id, source: "published" },
      params: {},
      origin: "editor",
      ...(confirmRead ? { confirmRead } : {}),
    });
    // With nothing saved one has to go to the source: it asks for confirmation.
    const error = await failure(runQuery(cached, editor, workspaceId, published()));
    expect(error.details.reason).toBe("read_confirmation_required");
    // Ana confirms it and the result is saved.
    const first = await runQuery(cached, owner, workspaceId, published({ bytesRead: 300 * MB }));
    expect(first.origin).toBe("source");
    // It reaches Beto from the cache: the source reads nothing more, and there is nothing to
    // confirm.
    const second = await runQuery(cached, editor, workspaceId, published());
    expect(second.origin).toBe("cache");
    expect(sample.activity.queries).toBe(1);
  });
});

describe("el cuerpo de las rutas", () => {
  it("ejecutar y pedir una consulta larga aceptan lo confirmado; estimar no lo admite", () => {
    const body = { datasetId: "d1", source: "published", confirmRead: { bytesRead: 5 } };
    expect(runBodySchema.safeParse(body).success).toBe(true);
    expect(runBodySchema.safeParse({ ...body, confirmRead: { bytesRead: null } }).success).toBe(
      true,
    );
    for (const bad of [
      { bytesRead: -1 },
      { bytesRead: "5" },
      {},
      { bytesRead: 5, extra: 1 },
      true,
    ]) {
      expect(runBodySchema.safeParse({ ...body, confirmRead: bad }).success).toBe(false);
    }
    expect(estimateBodySchema.safeParse(body).success).toBe(false);
    expect(estimateBodySchema.safeParse({ datasetId: "d1", source: "draft" }).success).toBe(true);
  });
});
