/**
 * What each column of a table brings (ADR 0371), against a real Postgres: it is worked out once and
 * kept, each person gets that of the rows they can see, nothing is said of what is protected, and
 * what costs is not read until someone asks for it. The workspaces, the people and the data are made up.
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
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { type Database, queryRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, createPostgresCache, createResultCache } from "@mixto/platform";
import { createManualClock, type ManualClock } from "@mixto/platform/testing";
import { count, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatasetProfile } from "@/lib/column-profile/profile";
import { invalidateCache } from "./cache-invalidation";
import { datasetProfile } from "./column-profile";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import {
  createDataModel,
  openDataModelDraft,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import { LIVE_ANSWER_MS } from "./kept-answers";
import { modelFigures } from "./model-figures";
import { fingerprintKey, type QueryRunDeps } from "./query-run";
import { acquireSlot } from "./query-slots";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);
const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});
const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
let reader: ReaderAccount;
let db: Database;
let dir: string;
let clock: ManualClock;
let workspaceId: string;
let connectionId: string;
let loans: string;
/** Sees everything. */
let ana: Actor;
/** Only sees one branch. */
let beto: Actor;
/** Only sees pages. */
let dario: Actor;

interface Changes {
  readonly maxRows?: number;
  readonly maxWaitMs?: number;
  /** The source charges for each reading. */
  readonly billed?: boolean;
}

function makeDeps({
  maxRows = 1000,
  maxWaitMs = 5000,
  billed = false,
}: Changes = {}): QueryRunDeps {
  const postgres = createPostgresConnector();
  const registry = createConnectorRegistry();
  registry.register(
    billed
      ? {
          ...postgres,
          manifest: {
            ...postgres.manifest,
            capabilities: [...postgres.manifest.capabilities, "async_jobs"],
          },
        }
      : postgres,
  );
  const cache = createPostgresCache(db);
  return {
    db,
    box,
    registry,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    logger: createLogger({ level: "error", sink: () => undefined }),
    limits: { maxRows, timeoutMs: 30_000, maxResultBytes: 1024 ** 2, maxBytesRead: 10 ** 9 },
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({
        cache,
        files: createDiskFileStore(dir),
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 30 * LIVE_ANSWER_MS,
        now: clock.now,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 30 * LIVE_ANSWER_MS,
      now: clock.now,
    },
  };
}

const profile = (
  actor: Actor,
  {
    asked = false,
    datasetId = loans,
    ...changes
  }: Changes & { asked?: boolean; datasetId?: string } = {},
) => datasetProfile(makeDeps(changes), actor, workspaceId, { datasetId, asked, runner });

const column = (found: DatasetProfile, name: string) =>
  found.kind === "ready" ? found.columns.find((one) => one.name === name) : undefined;

const reasonOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.details.reason ?? error.code;
    throw error;
  }
  return "no error";
};

/** How many readings of the source the history has. */
const readings = async (): Promise<number> => {
  const [row] = await db
    .select({ runs: count() })
    .from(queryRun)
    .where(eq(queryRun.workspaceId, workspaceId));
  return row?.runs ?? 0;
};

const COLUMNS = [
  plainColumn("libro", "text"),
  plainColumn("sede", "text"),
  plainColumn("paginas", "integer"),
  plainColumn("multa", "decimal"),
  plainColumn("prestado", "date"),
  plainColumn("devuelto", "boolean"),
  plainColumn("nota", "text"),
  plainColumn("extra", "json"),
];

async function publish(name: string, query: string, columns = COLUMNS): Promise<string> {
  const { id } = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name,
    query,
    definition: { parameters: [], columns, references: [], summaryOf: null },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: id, publish: true });
  return id;
}

beforeAll(async () => {
  t = await createTestDatabase();
  reader = await createReaderAccount(t.url);
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-trae-"));
  await db.$client.query(`
    create schema prueba;
    create table prueba.prestamos (
      libro text, sede text, paginas int, multa numeric(10,2), prestado date, devuelto boolean,
      nota text, extra jsonb
    );
    insert into prueba.prestamos values
      ('Rayuela', 'Norte', 600, 0, '2026-01-05', true, null, '{}'),
      ('Ficciones', 'Norte', 174, 1.50, '2026-02-10', true, null, '{}'),
      ('Pedro Páramo', 'Sur', 124, 12.25, '2026-03-20', false, null, '{}'),
      ('Rayuela', 'Centro', 600, 0, '2026-12-01', true, null, '{}'),
      ('El túnel', null, 158, null, '2025-11-30', true, null, '{}');
  `);
}, 120_000);

afterAll(async () => {
  await runner.close();
  await t?.drop();
  await reader?.drop();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.execute(sql`truncate query_job, query_slot, cache_entry`);
  clock = createManualClock(new Date("2030-01-01T00:00:00.000Z"));
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  dario = await person("dario", "viewer");
  const url = new URL(t.url);
  connectionId = (
    await createConnection(roomy(makeDeps()), ana, {
      workspaceId,
      name: "Fuente",
      connectorId: POSTGRES_MANIFEST.id,
      config: {
        host: url.hostname,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        user: reader.user,
        password: reader.password,
        sslMode: "disable",
      },
    })
  ).id;
  loans = await publish("Préstamos", "select * from prueba.prestamos");
});

/** Beto only sees the loans of one branch, and nobody but the owner sees what is sensitive. */
async function restrict(columns: { column: string; class: "sensitive" | "hidden" }[] = []) {
  const branch = await createUserAttribute({ db }, ana, { workspaceId, key: "sede", type: "text" });
  const grant = (actor: Actor, value: { all: true } | { all: false; values: string[] }) =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: branch.id,
      subject: { userId: actor.userId },
      grant: value,
    });
  await grant(ana, { all: true });
  await grant(beto, { all: false, values: ["Norte"] });
  await setDatasetAccess({ db }, ana, {
    workspaceId,
    datasetId: loans,
    rows: [{ column: "sede", attributeId: branch.id }],
    columns,
  });
}

describe("what each column brings", () => {
  it("goes from the lowest to the highest, or says which values repeat the most", async () => {
    const found = await profile(ana);
    expect(found).toMatchObject({ kind: "ready", rows: 5 });
    expect(column(found, "paginas")).toEqual({
      name: "paginas",
      type: "integer",
      filled: 5,
      distinct: 4,
      range: { from: 124, to: 600 },
    });
    expect(column(found, "multa")).toMatchObject({
      filled: 4,
      distinct: 3,
      range: { from: "0.00", to: "12.25" },
    });
    expect(column(found, "prestado")?.range).toEqual({ from: "2025-11-30", to: "2026-12-01" });
    // Rows without a value are not one more of its names.
    expect(column(found, "sede")).toEqual({
      name: "sede",
      type: "text",
      filled: 4,
      distinct: 3,
      top: [
        { value: "Norte", count: 2 },
        { value: "Centro", count: 1 },
        { value: "Sur", count: 1 },
      ],
    });
    expect(column(found, "devuelto")?.top).toEqual([
      { value: true, count: 4 },
      { value: false, count: 1 },
    ]);
    // Empty, and of a type that has neither order nor names.
    expect(column(found, "nota")).toMatchObject({ filled: 0, distinct: 0, top: [] });
    expect(column(found, "extra")).toBeUndefined();
  });

  it("says it of a table without rows, and of one with a column called like its count", async () => {
    const empty = await publish("Nada", "select * from prueba.prestamos where false");
    expect(await profile(ana, { datasetId: empty })).toMatchObject({ kind: "ready", rows: 0 });
    const clash = await publish(
      "Choque",
      "select sede as rows, count(*)::int as _rows from prueba.prestamos group by 1",
      [plainColumn("rows", "text"), plainColumn("_rows", "integer")],
    );
    const found = await profile(ana, { datasetId: clash });
    expect(column(found, "rows")).toMatchObject({ filled: 3, distinct: 3 });
    expect(column(found, "_rows")?.range).toEqual({ from: 1, to: 2 });
  });
});

describe("it is worked out once per reading", () => {
  it("reads the source once, although the table keeps no results", async () => {
    const first = await profile(ana);
    expect(await readings()).toBe(1);
    expect(await profile(ana)).toEqual(first);
    // Whoever would receive the same rows shares it.
    expect(await profile(beto)).toEqual(first);
    expect(await readings()).toBe(1);
  });

  it("reads once for several who ask at the same time", async () => {
    await Promise.all([profile(ana), profile(ana), profile(beto)]);
    expect(await readings()).toBe(1);
  });

  it("is worked out again when it is old, when it is asked to read again and with another version", async () => {
    await profile(ana);
    clock.advance(LIVE_ANSWER_MS + 1000);
    await profile(ana);
    expect(await readings()).toBe(2);
    const { queryCache } = makeDeps();
    if (queryCache === undefined) throw new Error("La prueba necesita dónde guardar");
    await invalidateCache({ db, queryCache }, ana, {
      workspaceId,
      scope: { kind: "dataset", datasetId: loans },
    });
    await profile(ana);
    expect(await readings()).toBe(3);
    const target = { workspaceId, datasetId: loans };
    const draft = await openDraft({ db }, ana, target);
    await saveDraft({ db }, ana, {
      ...target,
      query: "select * from prueba.prestamos where sede = 'Sur'",
      definition: draft.definition,
      expectedRevision: draft.revision,
    });
    await saveVersion({ db }, ana, { ...target, publish: true });
    expect(await profile(ana)).toMatchObject({ rows: 1 });
    expect(await readings()).toBe(4);
  });
});

describe("each person gets that of what they can see", () => {
  for (const [name, order] of [
    ["first whoever sees everything", ["ana", "beto"]],
    ["first whoever sees a part", ["beto", "ana"]],
  ] as const) {
    it(`of their rows (${name})`, async () => {
      await restrict();
      for (const who of [...order, ...order]) {
        const found = await profile(who === "ana" ? ana : beto);
        expect(found).toMatchObject({ kind: "ready", rows: who === "ana" ? 5 : 2 });
        expect(column(found, "sede")?.distinct).toBe(who === "ana" ? 3 : 1);
      }
      expect(await readings()).toBe(2);
    });
  }

  it("says nothing of a protected column", async () => {
    await restrict([
      { column: "multa", class: "sensitive" },
      { column: "libro", class: "hidden" },
    ]);
    const [whole, limited] = [await profile(ana), await profile(beto)];
    expect(column(whole, "multa")?.range).toEqual({ from: "0.00", to: "12.25" });
    expect(column(limited, "multa")).toBeUndefined();
    // Hidden is hidden from everyone (ADR 0032).
    expect(column(whole, "libro")).toBeUndefined();
    expect(JSON.stringify([whole, limited])).not.toContain("Rayuela");
  });

  it("does not answer whoever cannot query, although it is kept", async () => {
    await profile(ana);
    expect(await reasonOf(profile(dario))).toBe("missing_permission");
  });
});

describe("what costs is not read on its own", () => {
  it("does not go to a source that bills until someone asks, and then it is there for all", async () => {
    expect(await reasonOf(profile(ana, { billed: true }))).toBe("nothing_kept");
    expect(await readings()).toBe(0);
    // Someone asks for it. Here it is read by the usual way: the bill is only simulated.
    const found = await profile(ana, { asked: true });
    expect(found).toMatchObject({ kind: "ready", rows: 5 });
    expect(await profile(beto, { billed: true })).toEqual(found);
    expect(await readings()).toBe(1);
  });

  it("does not read whole a table that does not fit until someone asks", async () => {
    expect(await profile(ana, { maxRows: 3 })).toEqual({ kind: "large" });
    // That it does not fit is also kept.
    expect(await profile(ana, { maxRows: 3 })).toEqual({ kind: "large" });
    expect(await readings()).toBe(1);
    const found = await profile(ana, { maxRows: 3, asked: true });
    // Its range and its count are of all its rows, and not of those that fit.
    expect(found).toMatchObject({ kind: "ready", rows: 5 });
    expect(column(found, "paginas")?.range).toEqual({ from: 124, to: 600 });
    expect(column(found, "sede")).toMatchObject({ distinct: 3 });
    // Which names repeat the most would be another query for each column.
    expect(column(found, "sede")?.top).toBeUndefined();
    expect(await profile(ana, { maxRows: 3 })).toEqual(found);
  });
});

describe("the figures of what is published of a model", () => {
  async function model(table: Record<string, unknown> = {}): Promise<string> {
    const deps = { db, dialectOf: () => POSTGRES_MANIFEST.dialect };
    const { id } = await createDataModel(deps, ana, { workspaceId, name: "Biblioteca" });
    const target = { workspaceId, modelId: id };
    const draft = await openDataModelDraft(deps, ana, target);
    await saveDataModelDraft(deps, ana, {
      ...target,
      expectedRevision: draft.revision,
      document: {
        schemaVersion: 1,
        tables: { prestamos: { kind: "rows", datasetId: loans, ...table } },
        relations: {},
        dimensions: { sede: { table: "prestamos", column: "sede" } },
        hierarchies: {},
        measures: {
          cuantos: { table: "prestamos", value: { kind: "aggregate", agg: "count_rows" } },
          multas: { table: "prestamos", value: { kind: "aggregate", agg: "sum", column: "multa" } },
        },
        openTables: [],
      },
    });
    await saveDataModelVersion(deps, ana, { ...target, publish: true });
    return id;
  }
  const figures = (actor: Actor, modelId: string, changes: Changes & { unasked?: boolean } = {}) =>
    modelFigures(makeDeps(changes), actor, workspaceId, {
      modelId,
      question: { measures: ["cuantos", "multas"] },
      unasked: changes.unasked ?? true,
    });

  it("are calculated once, and each person gets theirs", async () => {
    await restrict();
    const id = await model();
    const first = await figures(ana, id);
    expect(first.rows).toEqual([[5, "13.75"]]);
    const after = await readings();
    expect(await figures(ana, id)).toEqual(first);
    expect(await readings()).toBe(after);
    expect((await figures(beto, id)).rows).toEqual([[2, "1.50"]]);
    expect((await figures(ana, id)).rows).toEqual([[5, "13.75"]]);
    expect(await reasonOf(figures(dario, id))).toBe("missing_permission");
  });

  it("change with the day, with what the person can see and with what is published", async () => {
    const id = await model();
    expect((await figures(beto, id)).rows).toEqual([[5, "13.75"]]);
    await restrict([{ column: "multa", class: "sensitive" }]);
    expect((await figures(beto, id)).rows.flat()).not.toContain("13.75");
    const once = await readings();
    clock.advance(LIVE_ANSWER_MS + 1000);
    await figures(beto, id);
    expect(await readings()).toBeGreaterThan(once);
  });

  it("give way to what the person is doing (ADR 0458)", async () => {
    const id = await model();
    const { concurrency } = makeDeps();
    const hold = () =>
      acquireSlot(db, connectionId, concurrency, {
        userId: beto.userId,
        holdMs: 60_000,
        wait: false,
        background: true,
      });
    // The half of the background is taken: what nobody waits for waits, and what is asked for does not.
    const held = [await hold(), await hold()];
    expect(held).not.toContain(null);
    const soon = { maxWaitMs: 50 };
    expect(await reasonOf(figures(ana, id, soon))).toBe("connection_busy");
    expect(await reasonOf(profile(ana, soon))).toBe("connection_busy");
    expect((await figures(ana, id, { ...soon, unasked: false })).rows).toEqual([[5, "13.75"]]);
    for (const slot of held) await slot?.release();
    expect((await figures(ana, id, soon)).rows).toEqual([[5, "13.75"]]);
  });

  it("do not go on their own to a source that bills", async () => {
    const id = await model();
    expect(await reasonOf(figures(ana, id, { billed: true }))).toBe("nothing_kept");
    const asked = await figures(ana, id, { unasked: false });
    expect(asked.rows).toEqual([[5, "13.75"]]);
    expect(await figures(ana, id, { billed: true })).toEqual(asked);
  });
});
