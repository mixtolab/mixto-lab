/**
 * Saved datasets (F4 task 3, ADR 0269) end to end: the real database, the real store and a fake
 * source that counts how many queries it receives and whose delivery can be cut halfway.
 *
 * First the task's condition: a refresh that fails halfway leaves the previous version serving. Then
 * what makes it true: the change in one go, who wins between two refreshes, the limits, freshness,
 * per-person access and cleanup. People and sales are made up.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnectorRegistry, type ResultCursor } from "@mixto/connectors";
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
  AGENT_SUMMARY_INITIAL,
  type AgentSummaryRule,
  createLogger,
  createSecretBox,
  type DatasetColumn,
  type DatasetSummaryOf,
  defaultColumnRole,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  auditLog,
  closeDatabase,
  connection,
  createDatabase,
  type Database,
  dataset,
  datasetCopy,
  datasetSaved,
  queryRun,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createPostgresMaterializationStore,
  createResultCache,
  type FileStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { createManualClock, type ManualClock } from "@mixto/platform/testing";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agentOutputOf, runAgentShapes } from "./agent-data";
import { setDatasetCachePolicy } from "./cache-settings";
import { datasetProfile } from "./column-profile";
import { createConnection, updateConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { chainDatasetUsages, fingerprintToday, publishedQuery } from "./dataset-chain";
import {
  createDataset,
  deleteDataset,
  openDraft,
  publishVersion,
  saveDraft,
  saveVersion,
} from "./datasets";
import { runComparedQuery } from "./query-compare";
import {
  checkRunRequest,
  copyDataset,
  estimateQuery,
  fingerprintKey,
  type QueryRunRequest,
  type QueryRunResponse,
  runQuery,
} from "./query-run";
import { runShapedQuery } from "./query-shape";
import { copyTableOf, savedPlaceOf } from "./saved-copy";
import {
  DEFAULT_SAVED,
  getSavedDataset,
  refreshSavedDataset,
  type SavedDatasetDeps,
  type SavedProgress,
  type SavedSettings,
  setSavedDataset,
  sweepSavedCopies,
} from "./saved-datasets";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: await compiledWorker(SHAPE_WORKER),
});

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const MB = 1024 * 1024;
const COLUMNS = [
  { name: "id", type: "integer" as const },
  { name: "region", type: "text" as const },
  { name: "monto", type: "decimal" as const },
];
const FIRST_ROWS = [
  [3, "sur", "10.50"],
  [1, "norte", "20.25"],
  [2, "norte", "30.00"],
];
const NEXT_ROWS = [
  [9, "norte", "1.00"],
  [8, "sur", "2.00"],
  [7, "sur", "3.00"],
  [6, "centro", "4.00"],
];
const VIEWER_SQL = 'select * from "tienda"."ventas" where "region" = {{user.email}}';
const NORTH_SQL = `select * from "tienda"."ventas" where "region" = 'norte'`;
const ZONE_SQL = `select * from "tienda"."ventas" where 'A' < {{workspace.timezone}}`;
const SALES_SQL = 'select * from "tienda"."ventas"';

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
let clock: ManualClock;
let source: MemorySource;
/** What is in the source today. */
let rows: readonly (readonly unknown[])[];
/** What the source does after each batch. With nothing, it delivers and that is it. */
let afterBatch: ((batch: number) => Promise<void>) | undefined;
let deps: SavedDatasetDeps;
let workspaceId: string;
let ana: Actor;
/** Edits datasets, but only sees the north. */
let beto: Actor;
let connectionId: string;
let datasetId: string;
const roles = new Set<string>();

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
  folder = await mkdtemp(join(tmpdir(), "mixto-guardados-"));
  files = createDiskFileStore(folder);
});

afterAll(async () => {
  await runner.close();
  await store?.close();
  await t?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(folder, { recursive: true, force: true });
});

/** The fake connector, delivering one row at a time and with `afterBatch` after each. */
function watchedConnector() {
  const connector = createMemorySqlConnector([source]);
  return {
    ...connector,
    async open(...args: Parameters<typeof connector.open>) {
      const session = await connector.open(...args);
      const { execute } = session;
      if (execute === undefined) return session;
      return {
        ...session,
        async execute(...[request, call]: Parameters<typeof execute>): Promise<ResultCursor> {
          const cursor = await execute.call(
            session,
            { ...request, limits: { ...request.limits, maxBatchRows: 1 } },
            call,
          );
          let batches = 0;
          return {
            columns: cursor.columns,
            stats: () => cursor.stats(),
            close: () => cursor.close(),
            async next() {
              if (batches > 0) await afterBatch?.(batches);
              batches += 1;
              return cursor.next();
            },
          };
        },
      };
    },
  };
}

beforeEach(async () => {
  await db.execute(sql`truncate cache_entry`);
  clock = createManualClock(new Date("2031-06-10T12:00:00.000Z"));
  rows = FIRST_ROWS;
  afterBatch = undefined;
  source = createSampleSource({
    tables: [
      {
        path: ["tienda", "ventas"],
        kind: "table",
        columns: COLUMNS,
        get rows() {
          return rows;
        },
      },
    ],
  });
  const registry = createConnectorRegistry();
  registry.register(watchedConnector());
  const cache = createPostgresCache(db, { now: clock.now });
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    store,
    limits: { maxRows: 1000, timeoutMs: 10_000, maxResultBytes: MB, maxBytesRead: 10 ** 9 },
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({
        cache,
        files,
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 30 * 24 * 3600_000,
        now: clock.now,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 30 * 24 * 3600_000,
      now: clock.now,
    },
    now: clock.now,
    ceilings: { maxRows: 1000, maxBytes: 50 * MB, workspaceBytes: 100 * MB },
    refreshTimeoutMs: 20_000,
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  roles.add((await store.placeOf(savedPlaceOf(workspaceId))).role);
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
  datasetId = await newDataset("Ventas");
});

async function newDataset(name: string, query = SALES_SQL): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name,
    query,
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

/** Publishes a version with another text, like someone who edits and saves. */
async function publishOther(query = NORTH_SQL): Promise<void> {
  const draft = await openDraft({ db }, ana, target());
  await saveDraft({ db }, ana, {
    ...target(),
    query,
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
    expectedRevision: draft.revision,
  });
  await saveVersion({ db }, ana, { ...target(), publish: true });
}

const target = (id = datasetId) => ({ workspaceId, datasetId: id });
const save = (settings: Partial<SavedSettings> = {}, id = datasetId) =>
  setSavedDataset(deps, ana, target(id), { ...DEFAULT_SAVED, enabled: true, ...settings });
const refresh = (id = datasetId, extra: { signal?: AbortSignal } = {}) =>
  refreshSavedDataset(deps, ana, { ...target(id), ...extra });
const view = (id = datasetId) => getSavedDataset(deps, ana, target(id));
const ask = (
  actor: Actor = ana,
  extra: Partial<QueryRunRequest> = {},
  id = datasetId,
): Promise<QueryRunResponse> =>
  runQuery(deps, actor, workspaceId, {
    target: { kind: "dataset", datasetId: id, source: "published" },
    params: {},
    origin: "page",
    ...extra,
  });
const ids = (result: { rows: readonly (readonly unknown[])[] }) => result.rows.map((row) => row[0]);
const copies = () => db.select().from(datasetCopy).where(eq(datasetCopy.workspaceId, workspaceId));
/** The tables that really exist in the place of this workspace's datasets. */
async function tables(): Promise<string[]> {
  const { schema } = await store.placeOf(savedPlaceOf(workspaceId));
  const found = await db.execute<{ name: string }>(
    sql`select tablename as name from pg_tables where schemaname = ${schema} order by 1`,
  );
  return found.rows.map((row) => row.name);
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { code: error.code, reason: error.details.reason };
  }
  throw new Error("expected an error");
}

/** A gate: whoever waits passes when the test opens it. */
function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe("la condición de la tarea: un refresco que falla a la mitad deja sirviendo la anterior", () => {
  it("la fuente se corta después de entregar filas, y todos siguen viendo la copia de antes", async () => {
    await save();
    await refresh();
    const before = await ask();
    expect(ids(before)).toEqual([3, 1, 2]);
    const [kept] = await copies();

    rows = NEXT_ROWS;
    let delivered = 0;
    afterBatch = async (batch) => {
      delivered = batch;
      if (batch === 2) throw new Error("la fuente se cayó");
    };
    await expect(refresh()).rejects.toThrow();
    // It really failed halfway: two batches of the four had already arrived.
    expect(delivered).toBe(2);

    afterBatch = undefined;
    const asked = source.activity.queries;
    const after = await ask();
    expect(after.rows).toEqual(before.rows);
    expect(after.saved?.readAt).toEqual(before.saved?.readAt);
    // And not because it went to the source: it comes from the same copy.
    expect(source.activity.queries).toBe(asked);
    expect(await copies()).toEqual([kept]);
    expect(await tables()).toEqual([copyTableOf(kept?.id ?? "")]);

    // The dataset says it failed, and it can be tried again.
    const state = await view();
    expect(state.refreshing).toBeNull();
    expect(state.failure?.failedAt).toBeInstanceOf(Date);
    expect(state.copy).toMatchObject({ rowCount: 3, outdated: null });
    await refresh();
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
    expect((await view()).failure).toBeNull();
  });

  it("si falla al poner la copia, con todas las filas ya escritas, tampoco cambia nada", async () => {
    await save();
    await refresh();
    rows = NEXT_ROWS;
    const broken: SavedDatasetDeps = {
      ...deps,
      store: {
        ...store,
        dialect: store.dialect,
        openSession: store.openSession.bind(store),
        dropTable: store.dropTable.bind(store),
        replaceTable: (request) =>
          store.replaceTable({
            ...request,
            account: async (tx, loaded) => {
              await request.account?.(tx, loaded);
              throw new Error("la base se cayó antes de confirmar");
            },
          }),
      },
    };
    await expect(refreshSavedDataset(broken, ana, target())).rejects.toThrow();
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect(await copies()).toHaveLength(1);
    expect(await tables()).toHaveLength(1);
    expect((await view()).copy).toMatchObject({ rowCount: 3 });
  });

  it("quien lee durante el refresco ve la anterior entera; al terminar, la nueva entera", async () => {
    await save();
    await refresh();
    rows = NEXT_ROWS;
    const half = gate();
    const go = gate();
    afterBatch = async (batch) => {
      if (batch !== 2) return;
      half.open();
      await go.opened;
    };
    const running = refresh();
    await half.opened;
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect((await view()).refreshing?.startedAt).toBeInstanceOf(Date);
    go.open();
    await running;
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
    // The previous one no longer takes space.
    expect(await copies()).toHaveLength(1);
    expect(await tables()).toHaveLength(1);
  });

  it("si el proceso se cae a la mitad, la anterior sigue y el turno vence solo", async () => {
    await save();
    await refresh();
    // What a process that fell leaves: the turn taken and nobody to release it.
    await db
      .update(datasetSaved)
      .set({
        loadId: uuidv7(),
        loadStartedAt: sql`now() - interval '1 hour'`,
        loadExpiresAt: sql`now() + interval '1 hour'`,
      })
      .where(eq(datasetSaved.datasetId, datasetId));
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect(await failure(refresh())).toEqual({ code: "conflict", reason: "refresh_running" });
    await db
      .update(datasetSaved)
      .set({ loadExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(datasetSaved.datasetId, datasetId));
    expect((await view()).refreshing).toBeNull();
    rows = NEXT_ROWS;
    await refresh();
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
  });
});

/** Beto now sees only the north, and Ana everything. */
async function limitBeto(): Promise<void> {
  const attribute = await createUserAttribute({ db }, ana, {
    workspaceId,
    key: "region",
    type: "text",
  });
  const grant = (userId: string, value: { all: true } | { all: false; values: string[] }) =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: attribute.id,
      subject: { userId },
      grant: value,
    });
  await grant(ana.userId, { all: true });
  await grant(beto.userId, { all: false, values: ["norte"] });
  await setDatasetAccess({ db }, ana, {
    ...target(),
    rows: [{ column: "region", attributeId: attribute.id }],
    columns: [],
  });
}

describe("quien no recibe todas las filas", () => {
  it("no se le dice cuántas hay ni cuánto ocupan, tampoco desde otro dataset del espacio", async () => {
    const other = await newDataset("Otras ventas");
    await save();
    await refresh();
    expect((await getSavedDataset(deps, beto, target())).copy).toMatchObject({
      rowCount: 3,
      sizesWithheld: false,
    });
    await limitBeto();
    const seen = await getSavedDataset(deps, beto, target());
    expect(ids(await ask(beto))).toEqual([1, 2]);
    expect(seen.copy).toMatchObject({ rowCount: null, bytes: null, sizesWithheld: true });
    expect(seen.workspaceBytesUsed).toBeNull();
    expect((await getSavedDataset(deps, beto, target(other))).workspaceBytesUsed).toBeNull();
    const whole = await view();
    expect(whole.copy).toMatchObject({ rowCount: 3, sizesWithheld: false });
    expect(whole.workspaceBytesUsed).toBeGreaterThan(0);
    // Nor is it left in the audit, which whoever administers reads even if they do not see the
    // data.
    const entries = await db
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(
        and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "dataset.saved_refreshed")),
      );
    expect(entries).toEqual([{ after: { version: 1 } }]);
  });

  it("no cambia el modo ni refresca, y la copia de los demás queda como estaba", async () => {
    await save({ fallback: "unavailable" });
    await refresh();
    expect((await getSavedDataset(deps, beto, target())).mayChange).toBe(true);
    await limitBeto();
    expect((await getSavedDataset(deps, beto, target())).mayChange).toBe(false);
    expect((await view()).mayChange).toBe(true);
    const restricted = { code: "forbidden", reason: "data_access_restricted" };
    for (const enabled of [false, true]) {
      const change = setSavedDataset(deps, beto, target(), { ...DEFAULT_SAVED, enabled });
      expect(await failure(change)).toEqual(restricted);
    }
    expect(await failure(refreshSavedDataset(deps, beto, target()))).toEqual(restricted);
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect((await view()).settings).toMatchObject({ enabled: true, fallback: "unavailable" });
  });
});

describe("lo que cambia mientras se copia", () => {
  /** A refresh stopped after the first batch; on releasing it, it says how it failed. */
  async function halfway() {
    const entered = gate();
    const go = gate();
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      entered.open();
      await go.opened;
    };
    const running = failure(refresh());
    await Promise.race([entered.opened, running]);
    afterBatch = undefined;
    return () => {
      go.open();
      return running;
    };
  }
  const outdated = { code: "conflict", reason: "refresh_outdated" };

  it("volver a la versión anterior: la copia que vuelve a valer no se cambia por la nueva", async () => {
    await save({ fallback: "unavailable" });
    await refresh();
    const [kept] = await copies();
    const [first] = await db
      .select({ id: dataset.publishedVersionId })
      .from(dataset)
      .where(eq(dataset.id, datasetId));
    await publishOther();
    const finish = await halfway();
    await publishVersion({ db }, ana, { ...target(), versionId: first?.id ?? "" });
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect(await finish()).toEqual(outdated);
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect(await copies()).toEqual([kept]);
    expect(await tables()).toEqual([copyTableOf(kept?.id ?? "")]);
    expect((await view()).failure).toMatchObject({ reason: "refresh_outdated" });
  });

  it.each([
    ["publican otra versión", () => publishOther()],
    [
      "cambia la conexión",
      () =>
        updateConnection(roomy(deps), ana, {
          workspaceId,
          connectionId,
          name: "Tienda",
          config: { host: SAMPLE_HOST, port: 7000, user: "editora", password: SAMPLE_PASSWORD },
        } as Parameters<typeof updateConnection>[2]),
    ],
    [
      "cambia la zona horaria que la consulta usa",
      () =>
        db.update(workspace).set({ timezone: "Asia/Tokyo" }).where(eq(workspace.id, workspaceId)),
    ],
  ])("si %s, no se pone y lo dice; el siguiente sí", async (_name, change) => {
    await publishOther(ZONE_SQL);
    await save();
    const finish = await halfway();
    await change();
    expect(await finish()).toEqual(outdated);
    expect(await copies()).toEqual([]);
    expect(await tables()).toEqual([]);
    await refresh();
    expect((await view()).copy).toMatchObject({ outdated: null });
    expect((await view()).failure).toBeNull();
  });
});

describe("leer la copia", () => {
  it("no va a la fuente, respeta el orden y los tipos, y dice de cuándo es", async () => {
    const live = await ask();
    expect(live.saved).toBeNull();
    await save();
    // On but without a copy: it is queried live, which is what was chosen from the start.
    expect((await ask()).saved).toBeNull();
    await refresh();
    const asked = source.activity.queries;
    clock.advance(60_000);
    rows = NEXT_ROWS;
    const read = await ask();
    expect(source.activity.queries).toBe(asked);
    expect(read.rows).toEqual(live.rows);
    expect(read.columns.map(({ name, type }) => ({ name, type }))).toEqual(
      live.columns.map(({ name, type }) => ({ name, type })),
    );
    expect(read.saved).toEqual({
      readAt: new Date("2031-06-10T12:00:00.000Z"),
      expectedSeconds: null,
      late: false,
    });
  });

  it("aplica a cada persona su política, y una regla nueva vale sin refrescar", async () => {
    await save();
    await refresh();
    await limitBeto();
    const asked = source.activity.queries;
    expect(ids(await ask(ana))).toEqual([3, 1, 2]);
    expect(ids(await ask(beto))).toEqual([1, 2]);
    expect(source.activity.queries).toBe(asked);
    // And copying asks to see the whole connection: whoever only sees the north cannot refresh.
    expect((await failure(refreshSavedDataset(deps, beto, target()))).code).toBe("forbidden");
  });

  it("con caché, un refresco se ve al tiro: la entrada es de la copia, no del dataset", async () => {
    await setDatasetCachePolicy({ db, installation: { kind: "none" } }, ana, target(), {
      kind: "duration",
      seconds: 3600,
    });
    await save();
    await refresh();
    expect((await ask()).origin).toBe("source");
    expect((await ask()).origin).toBe("cache");
    rows = NEXT_ROWS;
    await refresh();
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
  });

  it("si la tabla ya no está, se vuelve a la fuente y no falla", async () => {
    await save();
    await refresh();
    const [copy] = await copies();
    await store.dropTable(savedPlaceOf(workspaceId), copyTableOf(copy?.id ?? ""));
    const read = await ask();
    expect(ids(read)).toEqual([3, 1, 2]);
    expect(read.saved).toBeNull();
  });
});

describe("the shapes of a dataset come out of its copy (ADR 0315)", () => {
  type Sent = Partial<Parameters<typeof runShapedQuery>[3]>;
  const SHAPES = new Map([
    [
      "regions",
      {
        shape: {
          groupBy: ["region"],
          measures: [{ name: "n", agg: "count_rows" as const }],
          sort: [{ field: "n", direction: "desc" as const }],
        },
        slots: { x: ["region"], y: ["n"] },
      },
    ],
    [
      "amount",
      {
        shape: { measures: [{ name: "total", agg: "sum" as const, field: "monto" }] },
        slots: { value: ["total"] },
      },
    ],
    [
      "rows",
      {
        shape: { measures: [{ name: "n", agg: "count_rows" as const }] },
        slots: { value: ["n"] },
      },
    ],
  ]);
  /** The rows of each shape, by its name. */
  async function shapes(actor: Actor = ana, with_: SavedDatasetDeps = deps, extra: Sent = {}) {
    const response = await runShapedQuery(with_, actor, workspaceId, {
      datasetId,
      params: {},
      results: SHAPES,
      variables: {},
      runner,
      ...extra,
    });
    const found = [...response.results].map(([name, outcome]) => {
      if (!outcome.ok) throw outcome.error;
      return [name, outcome.result.rows] as const;
    });
    return { rows: Object.fromEntries(found), run: response.run };
  }
  const FIRST = {
    regions: [
      ["norte", 2],
      ["sur", 1],
    ],
    amount: [["60.75"]],
    rows: [[3]],
  };
  const NEXT = {
    regions: [
      ["sur", 2],
      ["centro", 1],
      ["norte", 1],
    ],
    amount: [["10.00"]],
    rows: [[4]],
  };
  /** What the history says of who looks at pages. */
  const history = () =>
    db
      .select()
      .from(queryRun)
      .where(and(eq(queryRun.workspaceId, workspaceId), eq(queryRun.origin, "page")));
  /** The store, doing something else just before opening its session number `at`. */
  const beforeSession = (at: number, work: () => Promise<unknown>): SavedDatasetDeps => {
    let opened = 0;
    return {
      ...deps,
      store: {
        ...store,
        dialect: store.dialect,
        capabilities: store.capabilities,
        dropTable: store.dropTable.bind(store),
        replaceTable: store.replaceTable.bind(store),
        openSession: async (...call) => {
          opened += 1;
          if (opened === at) await work();
          return store.openSession(...call);
        },
      },
    };
  };

  it("only what comes out travels, in a single run, and the source is not asked", async () => {
    expect((await shapes()).rows).toEqual(FIRST);
    await db.delete(queryRun);
    await save();
    await refresh();
    const asked = source.activity.queries;
    const { rows: seen, run } = await shapes();
    expect(seen).toEqual(FIRST);
    expect(run).toMatchObject({
      origin: "source",
      truncated: false,
      saved: { readAt: clock.now(), late: false },
    });
    expect(source.activity.queries).toBe(asked);
    // Two regions, an amount and a count, instead of the three rows of the copy for each one.
    expect(await history()).toMatchObject([
      { id: run.runId, status: "succeeded", rowCount: 4, fromCache: false, datasetId },
    ]);
  });

  it("as many come as fit in a page: the lanes do not lose or repeat any", async () => {
    await save();
    await refresh();
    const one = SHAPES.get("amount");
    if (one === undefined) throw new Error("no shape");
    const many = new Map(Array.from({ length: 23 }, (_, at) => [`w${at}`, one]));
    const { rows: seen } = await shapes(ana, deps, { results: many });
    expect(Object.keys(seen)).toEqual([...many.keys()]);
    expect(Object.values(seen)).toEqual(Array.from({ length: 23 }, () => [["60.75"]]));
    expect(await history()).toMatchObject([{ rowCount: 23 }]);
  });

  it.each([1, 2, 3])("a refresh before statement %i: all come from the same copy", async (at) => {
    await save();
    await refresh();
    let refreshed = 0;
    const halfway = beforeSession(at, async () => {
      refreshed += 1;
      rows = NEXT_ROWS;
      clock.advance(60_000);
      await refresh();
    });
    const { rows: seen, run } = await shapes(ana, halfway);
    expect(refreshed).toBe(1);
    // The first copy no longer exists: what had come from it does not stay next to the other.
    expect(await copies()).toHaveLength(1);
    expect(seen).toEqual(NEXT);
    expect(run.saved?.readAt).toEqual(clock.now());
    expect(await history()).toMatchObject([{ id: run.runId, status: "succeeded" }]);
  });

  it("a policy that changes halfway holds from the next time, not for half of the widgets", async () => {
    await save();
    await refresh();
    const halfway = beforeSession(2, () => limitBeto());
    expect((await shapes(beto, halfway)).rows).toEqual(FIRST);
    expect((await shapes(beto)).rows).toEqual({
      regions: [["norte", 2]],
      amount: [["50.25"]],
      rows: [[2]],
    });
    expect((await shapes(ana)).rows).toEqual(FIRST);
  });

  it("with cache, the second time does not touch the store, and it is not delivered to another", async () => {
    await setDatasetCachePolicy({ db, installation: { kind: "none" } }, ana, target(), {
      kind: "duration",
      seconds: 3600,
    });
    await save();
    await refresh();
    await limitBeto();
    const closed = beforeSession(1, () => Promise.reject(new Error("the store was opened")));
    expect((await shapes()).run.origin).toBe("source");
    clock.advance(5_000);
    const again = await shapes(ana, closed);
    expect(again.rows).toEqual(FIRST);
    expect(again.run).toMatchObject({ origin: "cache", ageSeconds: 5 });
    expect((await history()).map(({ fromCache }) => fromCache).sort()).toEqual([false, true]);
    const mine = await shapes(beto);
    expect(mine.run.origin).toBe("source");
    expect(mine.rows.amount).toEqual([["50.25"]]);
    // And a refresh is seen at once.
    rows = NEXT_ROWS;
    await refresh();
    expect((await shapes()).rows).toEqual(NEXT);
  });

  it("if the store fails, the request fails and the history says it once", async () => {
    await save();
    await refresh();
    const broken = beforeSession(2, () => Promise.reject(new Error("the store is down")));
    await expect(shapes(ana, broken)).rejects.toThrow("the store is down");
    expect(await history()).toMatchObject([{ status: "failed", errorCode: "internal" }]);
  });

  it("whoever stops waiting cuts it, and it stays as cancelled", async () => {
    await save();
    await refresh();
    const leaves = new AbortController();
    const slow = beforeSession(1, async () => leaves.abort());
    await expect(shapes(ana, slow, { signal: leaves.signal })).rejects.toMatchObject({
      details: { reason: "cancelled" },
    });
    expect(await history()).toMatchObject([{ status: "cancelled" }]);
  });

  it("without a copy that holds: live or its reason, as chosen, and noted once", async () => {
    await save({ fallback: "unavailable" });
    expect(await failure(shapes())).toEqual({ code: "conflict", reason: "saved_copy_missing" });
    expect(await history()).toMatchObject([{ status: "failed", errorCode: "conflict" }]);
    await save({ fallback: "source" });
    expect((await shapes()).run.saved).toBeNull();
    expect(await history()).toHaveLength(2);
  });

  it("whoever cannot see the dataset receives nothing of its copy, and neither does another workspace", async () => {
    await save();
    await refresh();
    const outside = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const other = await insertUser(db, `carla-${uuidv7()}@ejemplo.test`);
    const carla = await addMember(db, outside, other.id, OWNER_ROLE);
    expect((await failure(shapes(carla))).code).toBe("forbidden");
    const theirs = runShapedQuery(deps, carla, outside, {
      datasetId,
      params: {},
      results: SHAPES,
      variables: {},
      runner,
    });
    expect((await failure(theirs)).code).toBe("not_found");
    const viewer = (await insertUser(db, `vera-${uuidv7()}@ejemplo.test`)).id;
    const vera = await addMember(db, workspaceId, viewer, "viewer");
    expect((await failure(shapes(vera))).code).toBe("forbidden");
  });

  it("compared with another measure, it comes out the same as over the rows and without bringing them", async () => {
    const results = new Map([
      [
        "total",
        {
          shape: {
            shape: {
              groupBy: ["region"],
              measures: [
                { name: "total", agg: "sum" as const, field: "monto" },
                { name: "goal", agg: "max" as const, field: "id" },
              ],
              sort: [{ field: "region", direction: "asc" as const }],
            },
            slots: { x: ["region"], y: ["total"] },
            compare: { against: { kind: "measure" as const, field: "goal" } },
          },
          compare: {
            spec: { against: { kind: "measure" as const, field: "goal" } },
            path: "/widgets/0/data/compare",
          },
        },
      ],
    ]);
    const compare = async () => {
      const response = await runComparedQuery(
        { ...deps, securityLog: { registerDenied: () => {} } },
        ana,
        workspaceId,
        { datasetId, params: {}, results, variables: {}, pageRules: new Set(), runner },
      );
      return response.results.get("total");
    };
    const live = await compare();
    expect(live).toMatchObject({ ok: true, comparison: { ok: true } });
    await db.delete(queryRun);
    await save();
    await refresh();
    expect(await compare()).toEqual(live);
    expect(await history()).toMatchObject([{ status: "succeeded", rowCount: 2 }]);
  });
});

describe("cuándo una copia deja de valer", () => {
  it("al publicar otra versión: no se lee la vieja, y la pantalla dice por qué", async () => {
    await save();
    await refresh();
    await publishOther();
    expect(ids(await ask())).toEqual([1, 2]);
    expect((await view()).copy?.outdated).toBe("version");
    await refresh();
    expect((await view()).copy?.outdated).toBeNull();
  });

  it("al volver a publicar la versión de la copia, vuelve a valer", async () => {
    await save();
    await refresh();
    const [first] = await db
      .select({ id: dataset.publishedVersionId })
      .from(dataset)
      .where(eq(dataset.id, datasetId));
    await publishOther();
    expect((await ask()).saved).toBeNull();
    await publishVersion({ db }, ana, { ...target(), versionId: first?.id ?? "" });
    expect((await ask()).saved).not.toBeNull();
  });

  it("al cambiar la conexión o la zona horaria del espacio", async () => {
    await save();
    await refresh();
    await db.update(workspace).set({ timezone: "Asia/Tokyo" }).where(eq(workspace.id, workspaceId));
    // The query does not use the time zone: the copy stays valid.
    expect((await ask()).saved).not.toBeNull();
    await updateConnection(roomy(deps), ana, {
      workspaceId,
      connectionId,
      name: "Tienda",
      config: { host: SAMPLE_HOST, port: 7000, user: "editora", password: SAMPLE_PASSWORD },
    } as Parameters<typeof updateConnection>[2]);
    expect((await ask()).saved).toBeNull();
    expect((await view()).copy?.outdated).toBe("source");
  });

  it("elegir que no se consulte en vivo: sin copia que valga, falla con su motivo", async () => {
    await save({ fallback: "unavailable" });
    const asked = source.activity.queries;
    expect(await failure(ask())).toEqual({ code: "conflict", reason: "saved_copy_missing" });
    expect(source.activity.queries).toBe(asked);
    await refresh();
    expect((await ask()).saved).not.toBeNull();
  });
});

describe("límites", () => {
  it("una fila de más y no se guarda nada; la anterior queda", async () => {
    await save({ maxRows: 3 });
    await refresh();
    rows = NEXT_ROWS;
    expect((await failure(refresh())).reason).toBe("too_many_rows");
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect((await view()).failure).toMatchObject({ reason: "too_many_rows" });
  });

  it("lo que ocupa el dataset y lo que ocupan todos los del espacio son dos límites distintos", async () => {
    await save({ maxBytes: 1024 });
    expect((await failure(refresh())).reason).toBe("saved_too_large");
    await save({ maxBytes: null });
    await refresh();
    const used = (await view()).workspaceBytesUsed ?? Number.NaN;
    expect(used).toBeGreaterThan(0);

    const second = await newDataset("Ventas otra vez");
    deps = { ...deps, ceilings: { ...deps.ceilings, workspaceBytes: used + 1024 } };
    await save({}, second);
    expect((await failure(refresh(second))).reason).toBe("saved_space_full");
    // The copy being replaced does not count twice: the first can still be refreshed.
    await refresh();
    expect((await view()).workspaceBytesUsed).toBe(used);
  });

  it("dos refrescos a la vez no se pasan juntos del límite del espacio", async () => {
    await save();
    await refresh();
    const used = (await view()).workspaceBytesUsed ?? Number.NaN;
    const second = await newDataset("Segundo");
    const third = await newDataset("Tercero");
    await save({}, second);
    await save({}, third);
    // One more fits, not two.
    deps = { ...deps, ceilings: { ...deps.ceilings, workspaceBytes: used * 2 + 1024 } };
    const both = gate();
    let waiting = 0;
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      waiting += 1;
      if (waiting === 2) both.open();
      await both.opened;
    };
    const done = await Promise.allSettled([refresh(second), refresh(third)]);
    expect(done.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await view()).workspaceBytesUsed).toBeLessThanOrEqual(used * 2 + 1024);
  });

  it("no deja pedir más que la instalación, ni un número que no sirve", async () => {
    for (const bad of [
      { maxRows: 1001 },
      { maxRows: 0 },
      { maxBytes: 51 * MB },
      { expectedSeconds: 1.5 },
    ]) {
      expect((await failure(save(bad))).reason).toBe("invalid_saved_limit");
    }
  });
});

describe("frescura esperada", () => {
  it("avisa cuando la copia pasó del plazo que se declaró, y la sigue sirviendo", async () => {
    await save({ expectedSeconds: 3600 });
    await refresh();
    expect((await ask()).saved?.late).toBe(false);
    clock.advance(3601 * 1000);
    expect((await ask()).saved).toMatchObject({ late: true, expectedSeconds: 3600 });
    expect((await view()).copy?.late).toBe(true);
    await refresh();
    expect((await ask()).saved?.late).toBe(false);
  });
});

describe("lo que no puede guardarse", () => {
  it("una consulta con parámetros o con variables de la persona: se dice cuáles", async () => {
    const parameters = await createDataset({ db }, ana, {
      workspaceId,
      connectionId,
      name: "Con parámetro",
      query: 'select * from "tienda"."ventas" where "region" = {{region}}',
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
    await saveVersion({ db }, ana, { ...target(parameters.id), publish: true });
    const viewer = await newDataset("De quien mira", VIEWER_SQL);
    expect((await view(parameters.id)).blockers).toEqual({ parameters: ["region"], variables: [] });
    expect((await view(viewer)).blockers).toEqual({ parameters: [], variables: ["user.email"] });
    expect((await failure(save({}, parameters.id))).reason).toBe("saved_not_possible");
    expect((await failure(save({}, viewer))).reason).toBe("saved_not_possible");
  });

  it("publicarla después no se bloquea: rige lo elegido para cuando no hay copia", async () => {
    await save();
    await refresh();
    await publishOther(VIEWER_SQL);
    const state = await view();
    expect(state.settings.enabled).toBe(true);
    expect(state.blockers.variables).toEqual(["user.email"]);
    expect((await failure(refresh())).reason).toBe("saved_not_possible");
    expect((await ask()).saved).toBeNull();
  });
});

describe("quién gana", () => {
  it("apagarlo a mitad de un refresco: no pone la copia, y no queda nada", async () => {
    await save();
    await refresh();
    const half = gate();
    const go = gate();
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      half.open();
      await go.opened;
    };
    const running = failure(refresh());
    await half.opened;
    await save({ enabled: false });
    go.open();
    expect(await running).toEqual({ code: "conflict", reason: "refresh_superseded" });
    expect(await copies()).toEqual([]);
    expect(await tables()).toEqual([]);
    const state = await view();
    expect(state).toMatchObject({ copy: null, failure: null, refreshing: null });
  });

  it("un refresco al que se le pasó el turno no pisa al que siguió", async () => {
    await save();
    const half = gate();
    const go = gate();
    let calls = 0;
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      calls += 1;
      if (calls > 1) return;
      half.open();
      await go.opened;
    };
    const slow = failure(refresh());
    await half.opened;
    await db
      .update(datasetSaved)
      .set({ loadExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(datasetSaved.datasetId, datasetId));
    rows = NEXT_ROWS;
    await refresh();
    go.open();
    expect((await slow).reason).toBe("refresh_superseded");
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
    expect((await view()).failure).toBeNull();
  });

  it("cortarlo no es una falla: la anterior sigue y no queda marcado", async () => {
    await save();
    await refresh();
    const stop = new AbortController();
    afterBatch = async () => stop.abort();
    expect((await failure(refresh(datasetId, { signal: stop.signal }))).reason).toBe("cancelled");
    expect((await view()).failure).toBeNull();
    expect((await view()).refreshing).toBeNull();
    expect(ids(await ask())).toEqual([3, 1, 2]);
  });

  it("sin el modo guardado no hay nada que refrescar", async () => {
    expect((await failure(refresh())).reason).toBe("not_saved");
    expect(source.activity.queries).toBe(0);
  });
});

describe("rastro y limpieza", () => {
  it("queda en la auditoría y en el historial, y avisa cuánto lleva", async () => {
    await save({ expectedSeconds: 60 });
    const seen: SavedProgress[] = [];
    await refreshSavedDataset(deps, ana, { ...target(), onProgress: (p) => seen.push(p) });
    expect(seen).toEqual([
      { phase: "waiting", rows: 0 },
      { phase: "copying", rows: 1 },
      { phase: "copying", rows: 2 },
      { phase: "copying", rows: 3 },
    ]);
    const audited = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.entityId, datasetId)));
    expect(audited.map((one) => one.action)).toEqual(
      expect.arrayContaining(["dataset.saved_changed", "dataset.saved_refreshed"]),
    );
    const [run] = await db.select().from(queryRun).where(eq(queryRun.datasetId, datasetId));
    expect(run).toMatchObject({ origin: "refresh", status: "succeeded", rowCount: 3 });
  });

  it("borrar el dataset deja la copia para la limpieza, que la quita del almacén", async () => {
    await save();
    await refresh();
    await deleteDataset({ db } as Parameters<typeof deleteDataset>[0], ana, target());
    expect(await copies()).toHaveLength(1);
    expect(await sweepSavedCopies(deps)).toMatchObject({ removed: expect.any(Number), failed: 0 });
    expect(await copies()).toEqual([]);
    expect(await tables()).toEqual([]);
  });

  it("borrarlo a mitad de un refresco: no queda ni la tabla", async () => {
    await save();
    const half = gate();
    const go = gate();
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      half.open();
      await go.opened;
    };
    const running = failure(refresh());
    await half.opened;
    await deleteDataset({ db } as Parameters<typeof deleteDataset>[0], ana, target());
    go.open();
    expect((await running).reason).toBe("refresh_superseded");
    expect(await tables()).toEqual([]);
  });

  it("un dataset de otro espacio no existe", async () => {
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    expect(
      (await failure(getSavedDataset(deps, ana, { workspaceId: other, datasetId }))).code,
    ).toMatch(/forbidden|not_found/);
  });

  it("copiar un dataset sin versión publicada se rechaza antes de abrir la fuente", async () => {
    const draft = await createDataset({ db }, ana, {
      workspaceId,
      connectionId,
      name: "Sin publicar",
      query: SALES_SQL,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    expect((await view(draft.id)).published).toBe(false);
    await save({}, draft.id);
    expect((await failure(refresh(draft.id))).reason).toBe("not_published");
    expect(
      (
        await failure(
          copyDataset(
            deps,
            ana,
            workspaceId,
            { datasetId: draft.id, maxRows: 10, timeoutMs: 1000 },
            async () => null,
          ),
        )
      ).code,
    ).toBe("not_found");
    expect(source.activity.queries).toBe(0);
  });
});

// ── Datasets that read from others (F4 task 4, ADR 0275) ───────────────────────────────

/** Creates and publishes a dataset that reads from others, with its query over the copies. */
async function derived(
  name: string,
  sources: Record<string, string>,
  query: string,
  extra: { summaryOf?: DatasetSummaryOf; columns?: DatasetColumn[] } = {},
): Promise<string> {
  const definition = {
    parameters: [],
    columns: extra.columns ?? [],
    references: Object.entries(sources).map(([table, id]) => ({ name: table, datasetId: id })),
    summaryOf: extra.summaryOf ?? null,
  };
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: null,
    name,
    query,
    definition,
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

/** The base sales dataset with its copy made. */
async function savedSales(id = datasetId): Promise<void> {
  await save({}, id);
  await refresh(id);
}

/** Changes what the published version of a dataset that reads from others reads. */
async function republish(id: string, sources: Record<string, string>, query: string) {
  const draft = await openDraft({ db }, ana, target(id));
  await saveDraft({ db }, ana, {
    ...target(id),
    query,
    definition: {
      parameters: [],
      columns: [],
      references: Object.entries(sources).map(([table, ref]) => ({ name: table, datasetId: ref })),
      summaryOf: null,
    },
    expectedRevision: draft.revision,
  });
  return saveVersion({ db }, ana, { ...target(id), publish: true });
}

const ALL_SALES = 'select * from "ventas" order by "id"';
const restrictedSource = { code: "forbidden", reason: "source_access_restricted" };

describe("un dataset que lee de otros", () => {
  it("cruza las copias de datasets de conexiones distintas sin ir a la fuente", async () => {
    await savedSales();
    const otherConnection = (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name: "Otra tienda",
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
    const north = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: otherConnection,
      name: "Norte",
      query: NORTH_SQL,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: north.id, publish: true });
    await savedSales(north.id);
    const both = await derived(
      "Ambas",
      { ventas: datasetId, norte: north.id },
      'select v."id", n."monto" from "ventas" v join "norte" n on n."id" = v."id" order by 1',
    );
    const asked = source.activity.queries;
    const read = await ask(ana, {}, both);
    expect(read.rows).toEqual([
      [1, "20.25"],
      [2, "30.00"],
    ]);
    expect(source.activity.queries).toBe(asked);
  });

  it("en vivo lee la copia que sus orígenes tienen ese momento", async () => {
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    expect(ids(await ask(ana, {}, chained))).toEqual([1, 2, 3]);
    rows = NEXT_ROWS;
    expect(ids(await ask(ana, {}, chained))).toEqual([1, 2, 3]);
    await refresh();
    expect(ids(await ask(ana, {}, chained))).toEqual([6, 7, 8, 9]);
  });

  it("un origen sin copia o sin modo guardado lo dice", async () => {
    await save();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    expect((await failure(ask(ana, {}, chained))).reason).toBe("source_copy_missing");
    await setSavedDataset(deps, ana, target(), { ...DEFAULT_SAVED, enabled: false });
    expect((await failure(ask(ana, {}, chained))).reason).toBe("source_not_saved");
    expect((await failure(derived("Otro", { ventas: datasetId }, ALL_SALES))).reason).toBe(
      "source_not_saved",
    );
  });

  it("no se publica sin orígenes, ni uno sobre una conexión puede nombrarlos", async () => {
    await savedSales();
    expect((await failure(derived("Nada", {}, "select 1 as uno"))).reason).toBe("no_sources");
    const draft = await openDraft({ db }, ana, target());
    await saveDraft({ db }, ana, {
      ...target(),
      query: SALES_SQL,
      definition: {
        parameters: [],
        columns: [],
        references: [{ name: "x", datasetId }],
        summaryOf: null,
      },
      expectedRevision: draft.revision,
    });
    await expect(saveVersion({ db }, ana, { ...target(), publish: true })).rejects.toThrow(
      "A connection query reads no dataset",
    );
  });
});

describe("what each column brings (ADR 0371)", () => {
  const brings = async (id: string, actor: Actor = ana) => {
    const found = await datasetProfile(deps, actor, workspaceId, {
      datasetId: id,
      asked: false,
      runner,
    });
    if (found.kind !== "ready") throw new Error(`expected a summary and got ${found.kind}`);
    const range = found.columns.find((one) => one.name === "id")?.range;
    return { rows: found.rows, range, readAt: found.readAt };
  };

  it("comes from the copy, says when it was read, and is another one when the copy is renewed", async () => {
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    const first = await brings(datasetId);
    expect(first).toMatchObject({ rows: 3, range: { from: 1, to: 3 } });
    expect(first.readAt).toBe((await copies())[0]?.readAt.toISOString());
    expect(await brings(chained)).toMatchObject({ rows: 3, range: { from: 1, to: 3 } });

    // The source has other rows, but nobody has copied them: what is said is what is served.
    rows = NEXT_ROWS;
    clock.advance(60_000);
    const asked = source.activity.queries;
    expect(await brings(datasetId)).toEqual(first);
    expect(source.activity.queries).toBe(asked);

    await refresh();
    const renewed = await brings(datasetId);
    expect(renewed).toMatchObject({ rows: 4, range: { from: 6, to: 9 } });
    expect(renewed.readAt).not.toBe(first.readAt);
    expect(await brings(chained)).toMatchObject({ rows: 4, range: { from: 6, to: 9 } });
  });
});

describe("quien no ve entero un origen no ve el encadenado", () => {
  it("ni con una copia vieja, ni a través de otro encadenado, y no se le nombra el origen", async () => {
    await savedSales();
    const first = await derived("Primero", { ventas: datasetId }, ALL_SALES);
    await savedSales(first);
    const second = await derived("Segundo", { primero: first }, 'select * from "primero"');
    await savedSales(second);
    expect(ids(await ask(beto, {}, second))).toHaveLength(3);
    // The rule arrives afterwards: the copies are already made.
    await limitBeto();
    for (const id of [first, second]) {
      expect(await failure(ask(beto, {}, id))).toEqual(restrictedSource);
      expect(await failure(refreshSavedDataset(deps, beto, target(id)))).toEqual(restrictedSource);
      expect((await getSavedDataset(deps, beto, target(id))).mayChange).toBe(false);
    }
    await expect(ask(beto, {}, second)).rejects.not.toThrow(/Ventas|Primero/);
    // Nor can they publish another over them.
    const draft = await createDataset({ db }, beto, {
      workspaceId,
      connectionId: null,
      name: "De Beto",
      query: ALL_SALES,
      definition: {
        parameters: [],
        columns: [],
        references: [{ name: "ventas", datasetId }],
        summaryOf: null,
      },
    });
    expect(
      await failure(saveVersion({ db }, beto, { workspaceId, datasetId: draft.id, publish: true })),
    ).toEqual(restrictedSource);
    expect(ids(await ask(ana, {}, second))).toEqual([1, 2, 3]);
  });

  it("su política propia se aplica sobre el resultado", async () => {
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    const attribute = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    for (const [userId, grant] of [
      [ana.userId, { all: true as const }],
      [beto.userId, { all: false as const, values: ["sur"] }],
    ] as const) {
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: attribute.id,
        subject: { userId },
        grant,
      });
    }
    await setDatasetAccess({ db }, ana, {
      ...target(chained),
      rows: [{ column: "region", attributeId: attribute.id }],
      columns: [],
    });
    expect(ids(await ask(beto, {}, chained))).toEqual([3]);
    expect(ids(await ask(ana, {}, chained))).toEqual([1, 2, 3]);

    // Sees the origin whole, but not this one: does not change how it is saved or refresh it.
    const restricted = { code: "forbidden", reason: "data_access_restricted" };
    expect((await getSavedDataset(deps, beto, target(chained))).mayChange).toBe(false);
    expect(await failure(refreshSavedDataset(deps, beto, target(chained)))).toEqual(restricted);
    expect(
      await failure(
        setSavedDataset(deps, beto, target(chained), { ...DEFAULT_SAVED, enabled: true }),
      ),
    ).toEqual(restricted);
  });

  it("el nombre de tabla lleva las letras de cualquier idioma, sin comillas", async () => {
    await savedSales();
    const chained = await derived(
      "Del año",
      { año_señal: datasetId },
      'select * from año_señal order by "id"',
    );
    expect(ids(await ask(ana, {}, chained))).toEqual([1, 2, 3]);
    await savedSales(chained);
    expect(ids(await ask(ana, {}, chained))).toEqual([1, 2, 3]);
  });

  it("la columna oculta de un origen no llega, tampoco desde una copia anterior a ocultarla", async () => {
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    await savedSales(chained);
    expect((await ask(ana, {}, chained)).columns.map((c) => c.name)).toContain("monto");
    await setDatasetAccess({ db }, ana, {
      ...target(),
      rows: [],
      columns: [{ column: "monto", class: "hidden" }],
    });
    const read = await ask(ana, {}, chained);
    expect(read.columns.map((c) => c.name)).toEqual(["id", "region"]);
    const named = await derived("Nombra la oculta", { ventas: datasetId }, ALL_SALES);
    await republish(named, { ventas: datasetId }, 'select "monto" from "ventas"');
    await expect(ask(ana, {}, named)).rejects.toThrow();
  });
});

describe("la cadena", () => {
  it("publicar lo que cierra un ciclo se rechaza con el camino", async () => {
    await savedSales();
    const first = await derived("Primero", { ventas: datasetId }, ALL_SALES);
    await savedSales(first);
    const second = await derived("Segundo", { primero: first }, 'select * from "primero"');
    await savedSales(second);
    const cycle = await republish(first, { segundo: second }, 'select * from "segundo"').then(
      () => null,
      (error: unknown) => (isAppError(error) ? error.details : null),
    );
    expect(cycle).toMatchObject({
      reason: "dataset_cycle",
      path: ["Primero", "Segundo", "Primero"],
    });
    expect((await failure(republish(first, { yo: first }, 'select * from "yo"'))).reason).toBe(
      "dataset_cycle",
    );
  });

  it("una copia armada con otra atrasada se marca, y al refrescarla deja de estarlo", async () => {
    await save({ expectedSeconds: 3600 });
    await refresh();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    await savedSales(chained);
    expect((await view(chained)).copy).toMatchObject({ late: false, behindSources: false });
    clock.advance(7200_000);
    // The source is behind: what came out of it too.
    expect((await view(chained)).copy?.late).toBe(true);
    expect((await ask(ana, {}, chained)).saved?.late).toBe(true);
    await refresh();
    expect((await view(chained)).copy).toMatchObject({ behindSources: true });
    await refresh(chained);
    expect((await view(chained)).copy).toMatchObject({ late: false, behindSources: false });
  });

  it("refrescar a la vez un dataset y el que lee de él no los deja trabados", async () => {
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    await savedSales(chained);
    const first = (await copies()).find((copy) => copy.datasetId === datasetId)?.id;
    // The chained one stops with the read of its origin's copy open, just before asking for the
    // slot lock to put its own.
    const reading = gate();
    const go = gate();
    const real = deps.store;
    let pause = true;
    deps = {
      ...deps,
      store: {
        ...real,
        replaceTable: (request) => {
          if (!pause) return real.replaceTable(request);
          pause = false;
          async function* held() {
            for await (const batch of request.rows) {
              yield batch;
              reading.open();
              await go.opened;
            }
          }
          return real.replaceTable({ ...request, rows: held() });
        },
      },
    };
    const second = refresh(chained);
    await reading.opened;

    rows = NEXT_ROWS;
    // The origin puts its copy and does not wait for whoever reads the previous one: it leaves it
    // for later.
    await refresh();
    expect((await copies()).find((copy) => copy.id === first)?.retiredAt).not.toBeNull();
    go.open();
    await second;

    // The chained one came from the previous copy, and says so.
    expect((await view(chained)).copy).toMatchObject({ behindSources: true });
    // Without readers, the cleanup removes the previous one.
    expect(await sweepSavedCopies(deps)).toMatchObject({ failed: 0 });
    expect((await copies()).map((copy) => copy.id)).not.toContain(first);
  });

  it("borrar el origen deja al que lee sin datos y sin credencial vieja", async () => {
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    expect(ids(await ask(ana, {}, chained))).toEqual([1, 2, 3]);
    await deleteDataset({ db }, ana, { ...target(), confirm: true });
    expect((await failure(ask(ana, {}, chained))).reason).toBe("source_missing");
    await deleteDataset({ db }, ana, { ...target(chained), confirm: true });
    await sweepSavedCopies({ db, store, logger: deps.logger });
    expect((await store.listReading()).filter((r) => r.workspaceId === workspaceId)).toEqual([]);
  });

  it("borrar pide confirmar si otro dataset lo lee", async () => {
    await savedSales();
    await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    expect(
      await failure(deleteDataset({ db, usageProviders: [chainDatasetUsages] }, ana, target())),
    ).toMatchObject({ reason: "in_use" });
  });

  it("no corre en segundo plano ni se estima", async () => {
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    const request = {
      target: { kind: "dataset" as const, datasetId: chained, source: "published" as const },
      params: {},
      origin: "page" as const,
    };
    expect((await failure(checkRunRequest(deps, ana, workspaceId, request))).reason).toBe(
      "chain_long_query",
    );
    expect(await estimateQuery(deps, ana, workspaceId, request)).toEqual({ kind: "unsupported" });
  });

  it("un resumen que no calza con su detalle no se publica", async () => {
    await savedSales();
    const column = (name: string, type: DatasetColumn["type"]): DatasetColumn => ({
      name,
      type,
      label: null,
      format: null,
      decimals: null,
      currency: null,
      unit: null,
      role: defaultColumnRole(type),
    });
    const resume = (source: string) =>
      derived("Resumen", { ventas: datasetId }, 'select count(*) as "n" from "ventas"', {
        columns: [column("region", "text"), column("n", "integer")],
        summaryOf: {
          datasetId,
          columns: [
            { kind: "group", column: "region", source, cut: null },
            { kind: "count", column: "n", source: null },
          ],
        },
      });
    expect((await failure(resume("no_existe"))).reason).toBe("summary_mismatch");
  });
});

/** Runs something with a database that notifies before each loose query and each transaction. */
async function watchingDb<T>(before: () => Promise<void>, run: () => Promise<T>): Promise<T> {
  const real = deps.db;
  const watched = createDatabase(t.url, { poolMax: 2 });
  const pool = watched.$client;
  const { query, connect } = pool;
  Object.assign(pool, {
    query: async (...args: unknown[]) => {
      await before();
      return Reflect.apply(query, pool, args);
    },
    connect: (...args: unknown[]) => {
      // With arguments it is asked by the same `query` above, which already notified.
      if (args.length > 0) return Reflect.apply(connect, pool, args);
      return before().then(() => Reflect.apply(connect, pool, args));
    },
  });
  deps = { ...deps, db: watched };
  try {
    return await run();
  } finally {
    deps = { ...deps, db: real };
    await closeDatabase(watched);
  }
}

/**
 * Refreshes a dataset many times, and in each one puts the change at the next point: before its
 * first query, the second, and so on until the refresh finishes without reaching it. Returns why
 * the refreshes the change invalidated failed.
 */
async function changeAtEveryPoint(
  id: string,
  steps: { reset: () => Promise<void>; change: () => Promise<void>; check: () => Promise<void> },
): Promise<{ points: number; reasons: Set<unknown> }> {
  const reasons = new Set<unknown>();
  for (let point = 1; ; point += 1) {
    await steps.reset();
    let asked = 0;
    await watchingDb(
      async () => {
        asked += 1;
        if (asked === point) await steps.change();
      },
      () => refresh(id),
    ).catch((error: unknown) => {
      if (!isAppError(error)) throw error;
      reasons.add(error.details.reason);
    });
    if (asked < point) return { points: point - 1, reasons };
    await steps.check();
  }
}

describe("un origen que cambia mientras se refresca el que lee de él", () => {
  const setHidden = (columns: string[]) =>
    setDatasetAccess({ db }, ana, {
      ...target(),
      rows: [],
      columns: columns.map((column) => ({ column, class: "hidden" as const })),
    });

  it("la columna que se oculta no se entrega, sea cual sea el momento", async () => {
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    await save({}, chained);
    const { points, reasons } = await changeAtEveryPoint(chained, {
      reset: async () => {
        await setHidden([]);
        await refresh(chained);
        const read = await ask(ana, {}, chained);
        expect(read.columns.map((column) => column.name)).toContain("monto");
      },
      change: async () => {
        await setHidden(["monto"]);
      },
      check: async () => {
        const read = await ask(ana, {}, chained);
        expect(read.columns.map((column) => column.name)).toEqual(["id", "region"]);
      },
    });
    expect(points).toBeGreaterThan(10);
    // One fell after choosing what was read: that copy was not put.
    expect(reasons).toContain("refresh_outdated");
  }, 120_000);

  it("con otra versión del origen, la copia no queda como al día", async () => {
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    await save({}, chained);
    const { points, reasons } = await changeAtEveryPoint(chained, {
      reset: async () => {
        await publishOther(SALES_SQL);
        await refresh();
        await refresh(chained);
        expect((await view(chained)).copy?.outdated).toBeNull();
      },
      change: () => publishOther(NORTH_SQL),
      check: async () => {
        // The origin does not yet refresh with the new: nothing there is came from there.
        expect((await view(chained)).copy?.outdated).toBe("source");
      },
    });
    expect(points).toBeGreaterThan(10);
    expect(reasons).toContain("refresh_outdated");
  }, 120_000);

  it("un origen nombrado dos veces se lee una vez, y la copia vale", async () => {
    await savedSales();
    const twice = await derived(
      "Dos nombres",
      { ventas: datasetId, otras: datasetId },
      'select v."id" from "ventas" v join "otras" o on o."id" = v."id" order by 1',
    );
    await savedSales(twice);
    expect((await view(twice)).copy).toMatchObject({ outdated: null, late: false });
    expect(ids(await ask(ana, {}, twice))).toEqual([1, 2, 3]);
  });
});

it("cada capa de una cadena suma lo mismo, aunque muchos caminos lleguen al mismo dataset", async () => {
  await savedSales();
  const second = await newDataset("Ventas dos");
  await savedSales(second);
  let layer: [string, string] = [datasetId, second];
  const count = async (run: () => Promise<unknown>) => {
    let asked = 0;
    await watchingDb(async () => {
      asked += 1;
    }, run);
    return asked;
  };
  const both =
    'select "id", "region", "monto" from "uno" union all select "id", "region", "monto" from "dos"';
  const counts: Record<"live" | "copying" | "saved" | "stamp", number[]> = {
    live: [],
    copying: [],
    saved: [],
    stamp: [],
  };
  for (let depth = 1; depth <= 5; depth += 1) {
    const [uno, dos] = layer;
    const left = await derived(`Capa ${depth} a`, { uno, dos }, both);
    const right = await derived(`Capa ${depth} b`, { uno, dos }, both);
    counts.live.push(await count(() => ask(ana, {}, left)));
    await savedSales(left);
    await savedSales(right);
    const request = { datasetId: left, maxRows: 1000, timeoutMs: 10_000 };
    counts.copying.push(
      await count(() =>
        copyDataset(deps, ana, workspaceId, request, async (stream) => {
          for await (const batch of stream.batches) expect(batch.length).toBeGreaterThan(0);
        }),
      ),
    );
    counts.saved.push(await count(() => ask(ana, {}, left)));
    counts.stamp.push(
      await count(async () => {
        const query = await publishedQuery(deps, deps.db, target(left));
        expect(await fingerprintToday(deps, deps.db, ana, workspaceId, query)).not.toBeNull();
      }),
    );
    layer = [left, right];
  }
  for (const [what, found] of Object.entries(counts)) {
    // From the second layer on: the first reads from datasets of one connection, which ask
    // something else.
    const [, ...rest] = found;
    const steps = rest.slice(1).map((value, index) => value - (rest[index] ?? 0));
    // Two more datasets per layer: always the same extra queries, not double each time.
    expect({ what, steps }).toEqual({ what, steps: steps.map(() => steps[0]) });
    expect(steps[0]).toBeGreaterThan(0);
  }
}, 120_000);

/** What an agent receives from a dataset, row by row. */
const asAgent = (id: string, actor: Actor = ana) =>
  ask(actor, { origin: "agent", agentAnswer: { kind: "rows" } }, id);

/** And summarized: how many rows there are. */
const agentSummary = (id: string) =>
  runAgentShapes(deps, ana, workspaceId, {
    datasetId: id,
    params: {},
    answer: "aggregates",
    variables: {},
    runner,
    results: new Map([
      ["total", { shape: { measures: [{ name: "n", agg: "count_rows" }] }, slots: { y: ["n"] } }],
    ]),
  });

const agentLevel = (
  level: "structure" | "aggregates" | "rows" | null,
  id = connectionId,
  rule: AgentSummaryRule = AGENT_SUMMARY_INITIAL,
) =>
  db
    .update(connection)
    .set({ agentOutput: level, agentMinRows: rule.minRows, agentExtremes: rule.extremes })
    .where(eq(connection.id, id));

const policyOf = (id: string) => agentOutputOf(deps, { workspaceId, datasetId: id });

/** The figure an agent receives on counting rows; `null` if there are not enough rows. */
const agentCount = async (id: string) => {
  const outcome = (await agentSummary(id)).results.get("total");
  if (!outcome?.ok) throw new Error("expected a figure");
  return outcome.result.rows[0]?.[0] ?? null;
};

const restrictedAgent = { code: "forbidden", reason: "agent_output_restricted" };

describe("lo que un agente recibe de un dataset que lee de otros", () => {
  describe("lo más estricto entre las conexiones de toda la cadena, como estén hoy", () => {
    let other: string;
    let second: string;
    let third: string;
    let chain: string[];
    // The copies are already made: what counts is what the connections say on asking.
    beforeEach(async () => {
      await savedSales();
      const first = await derived("Primero", { ventas: datasetId }, ALL_SALES);
      await savedSales(first);
      second = await derived("Segundo", { primero: first }, 'select * from "primero"');
      await savedSales(second);

      other = (
        await createConnection(roomy(deps), ana, {
          workspaceId,
          name: "Otra tienda",
          connectorId: "memory-sql",
          config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
        })
      ).id;
      const north = await createDataset({ db }, ana, {
        workspaceId,
        connectionId: other,
        name: "Norte",
        query: NORTH_SQL,
        definition: { parameters: [], columns: [], references: [], summaryOf: null },
      });
      await saveVersion({ db }, ana, { workspaceId, datasetId: north.id, publish: true });
      await savedSales(north.id);
      // The third of the chain: reads from the second and from another connection. It has two rows.
      third = await derived(
        "Tercero",
        { segundo: second, norte: north.id },
        'select s."id" from "segundo" s join "norte" n on n."id" = s."id"',
      );
      chain = [first, second, third];
      await agentLevel("rows");
      await agentLevel("rows", other);
      // Everything was already delivered once: what closes afterwards counts from the next
      // question.
      for (const id of chain) {
        expect((await asAgent(id)).rows.length).toBeGreaterThan(0);
        expect(await agentCount(id)).toBeGreaterThan(0);
      }
    });

    it("todas entregan filas", async () => {
      for (const id of chain) expect(await policyOf(id)).toMatchObject({ level: "rows" });
      expect((await asAgent(third)).rows).toHaveLength(2);
      expect(await agentCount(third)).toBe(2);
    });

    it("una pide cifras resumidas: el que las junta también; los que no leen de ella, no", async () => {
      await agentLevel("aggregates", other, { minRows: 2, extremes: "all" });
      expect(await policyOf(second)).toMatchObject({ level: "rows" });
      expect(await policyOf(third)).toEqual({ level: "aggregates", minRows: 2, extremes: "all" });
      expect(await failure(asAgent(third))).toEqual(restrictedAgent);
      expect(await agentCount(third)).toBe(2);
    });

    it("las dos: el mínimo más alto y el menor y mayor más cerrado, aunque vengan de distintas", async () => {
      await agentLevel("aggregates", other, { minRows: 2, extremes: "all" });
      await agentLevel("aggregates", connectionId, { minRows: 3, extremes: "none" });
      expect(await policyOf(third)).toEqual({ level: "aggregates", minRows: 3, extremes: "none" });
      expect(await agentCount(second)).toBe(3);
      // Two rows do not reach the minimum of three: there is no figure.
      expect(await agentCount(third)).toBeNull();
      await agentLevel("aggregates", other, { minRows: 4, extremes: "all" });
      expect(await policyOf(third)).toEqual({ level: "aggregates", minRows: 4, extremes: "none" });
      expect(await policyOf(second)).toMatchObject({ minRows: 3 });
    });

    it("una no da nada, y los que leen de ella tampoco", async () => {
      await agentLevel("structure", connectionId);
      for (const id of chain) {
        expect(await policyOf(id)).toMatchObject({ level: "structure" });
        expect(await failure(asAgent(id))).toEqual(restrictedAgent);
        expect(await failure(agentSummary(id))).toEqual(restrictedAgent);
      }
      // The person does not change.
      expect(ids(await ask(ana, {}, third))).toHaveLength(2);
    });

    it("sin elegir, vale lo que fije la instalación; aquí, nada", async () => {
      await agentLevel(null, connectionId);
      expect(await policyOf(third)).toMatchObject({ level: "structure" });
    });
  });

  it("si un origen no se puede determinar, no se entrega nada", async () => {
    await agentLevel("rows");
    await savedSales();
    const first = await derived("Primero", { ventas: datasetId }, ALL_SALES);
    await savedSales(first);
    const second = await derived("Segundo", { primero: first }, 'select * from "primero"');
    expect(await policyOf(second)).toMatchObject({ level: "rows" });

    await db
      .update(connection)
      .set({ deletingAt: new Date() })
      .where(eq(connection.id, connectionId));
    expect(await policyOf(second)).toMatchObject({ level: "structure" });
    await db.update(connection).set({ deletingAt: null }).where(eq(connection.id, connectionId));

    await deleteDataset({ db }, ana, target());
    expect(await policyOf(second)).toMatchObject({ level: "structure" });
  });

  describe("una columna sensible de un origen no reaparece, ni renombrada ni desde una copia hecha antes", () => {
    let chain: string[];
    beforeEach(async () => {
      await agentLevel("rows");
      await savedSales();
      const renamed = 'select "id", "monto" as "cifra" from "ventas" order by "id"';
      const first = await derived("Primero", { ventas: datasetId }, renamed);
      await savedSales(first);
      const second = await derived("Segundo", { primero: first }, 'select * from "primero"');
      await savedSales(second);
      expect((await asAgent(second)).rows.length).toBe(3);

      await setDatasetAccess({ db }, ana, {
        ...target(),
        rows: [],
        columns: [{ column: "monto", class: "sensitive" }],
      });
      chain = [first, second];
    });

    it("el agente de Ana no recibe nada de lo que salió de ella, aunque Ana la vea", async () => {
      for (const id of chain) {
        expect(await failure(asAgent(id))).toEqual(restrictedSource);
        expect(await failure(agentSummary(id))).toEqual(restrictedSource);
        expect((await ask(ana, {}, id)).rows.length).toBe(3);
      }
    });

    it("quien no la ve tampoco, en la app", async () => {
      for (const id of chain) expect(await failure(ask(beto, {}, id))).toEqual(restrictedSource);
    });
  });

  describe("una columna oculta de un origen no reaparece aunque se llame distinto y haya copia", () => {
    let first: string;
    beforeEach(async () => {
      await agentLevel("rows");
      await savedSales();
      const renamed = 'select "id", "monto" as "cifra" from "ventas" order by "id"';
      first = await derived("Primero", { ventas: datasetId }, renamed);
      await savedSales(first);
      expect((await asAgent(first)).rows[0]).toEqual([1, "20.25"]);
    });

    it("ni al agente ni en la app, aunque ya se haya entregado", async () => {
      await setDatasetAccess({ db }, ana, {
        ...target(),
        rows: [],
        columns: [{ column: "monto", class: "hidden" }],
      });
      await expect(asAgent(first)).rejects.toThrow();
      await expect(ask(ana, {}, first)).rejects.toThrow();
    });
  });

  it("lo que el propio encadenado marca sensible le llega vacío al agente", async () => {
    await agentLevel("rows");
    await savedSales();
    const chained = await derived("Encadenado", { ventas: datasetId }, ALL_SALES);
    await savedSales(chained);
    await setDatasetAccess({ db }, ana, {
      ...target(chained),
      rows: [],
      columns: [{ column: "monto", class: "sensitive" }],
    });
    const read = await asAgent(chained);
    const at = read.columns.findIndex((c) => c.name === "monto");
    expect(read.columns[at]?.masked).toBe(true);
    expect(read.rows.map((row) => row[at])).toEqual([null, null, null]);
    expect((await ask(ana, {}, chained)).rows[0]?.[at]).toBe("20.25");
  });
});
