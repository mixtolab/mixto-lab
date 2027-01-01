/**
 * Removing a connection without losing its data (ADR 0056), with the real database and store. The
 * figures and names are made up.
 *
 * What is promised: a connection or a dataset is never left without its tables or its chunks.
 * Either the deletion is rejected and everything stays intact, or the connection is deleted whole.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesConnector } from "@mixto/connector-files";
import { type ConnectorRegistry, createConnectorRegistry } from "@mixto/connectors";
import { createMemorySqlConnector, createTestContext } from "@mixto/connectors/testing";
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
  connection,
  createDatabase,
  type Database,
  dataset,
  fileUpload,
  listAudit,
  materialization,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createMemoryCache,
  createPostgresMaterializationStore,
  type FileStore,
  type MaterializationStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createConnection,
  deleteConnection,
  getConnection,
  listConnections,
  listDeletingConnections,
  sweepDeletingConnections,
} from "./connections";
import { createDataset, listConnectionChoices } from "./datasets";
import { isConnectionDeleting } from "./db-errors";
import {
  completeUpload,
  type FileDeps,
  listFiles,
  loadUpload,
  previewUpload,
  putPart,
  removeTable,
  startUpload,
} from "./files";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { appJobsOf, CONNECTION_DELETE_KIND } from "./tick";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
let registry: ConnectorRegistry;
let deps: FileDeps;
let workspaceId: string;
let owner: Actor;
let target: { workspaceId: string; connectionId: string };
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
  folder = await mkdtemp(join(tmpdir(), "mixto-borrado-"));
  files = createDiskFileStore(folder);
});

afterAll(async () => {
  await store?.close();
  await t?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(folder, { recursive: true, force: true });
});

beforeEach(async () => {
  registry = createConnectorRegistry();
  registry.register(createFilesConnector());
  registry.register(createMemorySqlConnector([]));
  deps = {
    db,
    box,
    registry,
    network: createTestContext().network,
    logger: createLogger({ sink: () => {} }),
    files,
    store,
    limits: { maxUploadBytes: 50 * 1024 * 1024, maxRows: 1_000_000 },
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const ana = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  const created = await createConnection(roomy(deps), owner, {
    workspaceId,
    name: "Archivos de ventas",
    connectorId: "files",
    config: {},
  });
  target = { workspaceId, connectionId: created.id };
  // The read role of each connection belongs to the whole server: it is dropped at the end.
  for (const id of [target.connectionId])
    roles.add((await store.placeOf({ workspaceId, connectionId: id })).role);
});

// ── Helpers ────────────────────────────────────────────────────────────────────────────

/** Uploads a whole file (it fits in one chunk). */
async function upload(text: string, connectionId = target.connectionId) {
  const bytes = new TextEncoder().encode(text);
  const where = { workspaceId, connectionId };
  const { upload: announced } = await startUpload(deps, owner, {
    ...where,
    fileName: "cifras.csv",
    size: bytes.byteLength,
  });
  for (let index = 0; index < announced.partCount; index += 1) {
    await putPart(deps, owner, {
      ...where,
      uploadId: announced.id,
      index,
      body: bytes.subarray(index * announced.partSize, (index + 1) * announced.partSize),
    });
  }
  return (await completeUpload(deps, owner, { ...where, uploadId: announced.id })).upload;
}

/** A connection with two loaded tables and one unloaded upload. */
async function populate(prefix = "") {
  for (const name of [`${prefix}cifras_a`, `${prefix}cifras_b`]) {
    const stored = await upload("n\n1\n2\n");
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: target.connectionId,
      uploadId: stored.id,
      table: name,
      options: {},
      typeOverrides: {},
    });
  }
  await upload("n\n3\n");
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    return error;
  }
  return undefined;
}

async function appFailure(run: Promise<unknown>) {
  const error = await failure(run);
  if (!isAppError(error)) throw error ?? new Error("expected an error");
  return error;
}

const connectionRows = () =>
  db.select().from(connection).where(eq(connection.id, target.connectionId));
const datasetRows = () =>
  db.select().from(dataset).where(eq(dataset.connectionId, target.connectionId));
const tableRows = () =>
  db.select().from(materialization).where(eq(materialization.connectionId, target.connectionId));
const uploadRows = () =>
  db.select().from(fileUpload).where(eq(fileUpload.connectionId, target.connectionId));
const objectKeys = async () => (await files.list(`uploads/${workspaceId}/`)).map((f) => f.key);

/** The tables that really exist in the store, in the connection's place. */
async function storeTables(connectionId = target.connectionId): Promise<string[]> {
  const place = await store.placeOf({ workspaceId, connectionId });
  const result = await db.execute(
    sql`select table_name from information_schema.tables where table_schema = ${place.schema} order by 1`,
  );
  return (result.rows as { table_name: string }[]).map((r) => r.table_name);
}

/** A store whose `dropTable` first runs a hook (only once). */
function withHook(hook: () => Promise<void>): MaterializationStore {
  let spent = false;
  return {
    ...store,
    async dropTable(...args) {
      if (!spent) {
        spent = true;
        await hook();
      }
      return store.dropTable(...args);
    },
  };
}

function newDataset() {
  return createDataset({ db }, owner, {
    workspaceId,
    connectionId: target.connectionId,
    name: "Cifras",
    query: "select n from cifras_a",
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
}

// What comes here does not run on main: it uses the placeholder and the new functions of ADR 0056.

/** A file store whose `delete` first runs a hook (each time, with its call number). */
function withFileHook(hook: (call: number) => Promise<void>): FileStore {
  let calls = 0;
  return {
    ...files,
    async delete(key) {
      calls += 1;
      await hook(calls);
      return files.delete(key);
    },
  };
}

/** A file store whose `get` first runs a hook. */
function withFileGetHook(hook: () => Promise<void>): FileStore {
  return {
    ...files,
    async get(key) {
      await hook();
      return files.get(key);
    },
  };
}

const marked = async () =>
  (await connectionRows()).filter((row) => row.deletingAt !== null).length === 1;

/**
 * Everything expected of a connection "being deleted": it is not seen, not used, admits nothing.
 */
async function expectUnusable() {
  const code = async (run: Promise<unknown>) => (await appFailure(run)).code;
  expect(await code(getConnection(deps, owner, target))).toBe("not_found");
  expect((await listConnections(deps, owner, workspaceId)).map((c) => c.id)).not.toContain(
    target.connectionId,
  );
  expect((await listConnectionChoices(deps, owner, workspaceId)).map((c) => c.id)).not.toContain(
    target.connectionId,
  );
  const queryDeps: QueryRunDeps = {
    ...deps,
    limits: { maxRows: 1000, timeoutMs: 60_000, maxResultBytes: 1_000_000, maxBytesRead: 10 ** 9 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
  };
  expect(
    await code(
      runQuery(queryDeps, owner, workspaceId, {
        target: {
          kind: "ad_hoc",
          connectionId: target.connectionId,
          text: "select 1",
          parameters: [],
        },
        params: {},
        origin: "editor",
      }),
    ),
  ).toBe("not_found");
  expect(await code(upload("n\n9\n"))).toBe("not_found");
  expect(await code(newDataset())).toBe("validation_failed");
}

describe("lo que ya existía sobre una conexión en borrado tampoco se usa", () => {
  it("ni sus tablas ni sus subidas se ven, se quitan, se leen ni se cargan", async () => {
    await populate();
    const [table] = await tableRows();
    const [pending] = (await uploadRows()).filter((row) => row.tableName === null);
    if (!table || !pending) throw new Error("the connection was not populated");
    // The store fails on the first table: the connection is left marked with all its things still
    // there.
    const stuck: MaterializationStore = {
      ...store,
      async dropTable() {
        throw new Error("el almacén se cayó");
      },
    };
    await expect(deleteConnection({ ...deps, store: stuck }, owner, target)).rejects.toThrow();
    expect(await marked()).toBe(true);
    const where = { workspaceId, connectionId: target.connectionId };
    const code = async (run: Promise<unknown>) => (await appFailure(run)).code;
    expect(await code(listFiles(deps, owner, where))).toBe("not_found");
    expect(await code(removeTable(deps, owner, { ...where, materializationId: table.id }))).toBe(
      "not_found",
    );
    const upload = { ...where, uploadId: pending.id };
    expect(await code(previewUpload(deps, owner, { ...upload, options: {} }))).toBe("not_found");
    expect(
      await code(
        loadUpload(deps, owner, { ...upload, table: "nueva", options: {}, typeOverrides: {} }),
      ),
    ).toBe("not_found");
    expect(
      await code(putPart(deps, owner, { ...upload, index: 0, body: new Uint8Array([1]) })),
    ).toBe("not_found");
    expect(await code(completeUpload(deps, owner, upload))).toBe("not_found");
    // None of that changed what there was: the deletion finishes it.
    expect(await tableRows()).toHaveLength(2);
    await sweepDeletingConnections(deps, {});
    expect(await connectionRows()).toEqual([]);
    expect(await objectKeys()).toEqual([]);
  });

  it("la marca entra mientras se lee el archivo para cargarlo: la tabla nueva se rechaza", async () => {
    const stored = await upload("n\n1\n2\n");
    let marks = 0;
    const racing = withFileGetHook(async () => {
      if (marks > 0) return;
      marks += 1;
      // The mark of a deletion that arrives just now, between the preview and the load.
      await db
        .update(connection)
        .set({ deletingAt: new Date(), deletingBy: owner.userId })
        .where(eq(connection.id, target.connectionId));
    });
    const error = await appFailure(
      loadUpload({ ...deps, files: racing }, owner, {
        workspaceId,
        connectionId: target.connectionId,
        uploadId: stored.id,
        table: "tarde",
        options: {},
        typeOverrides: {},
      }),
    );
    expect(marks).toBe(1);
    expect(error.code).toBe("not_found");
    // No table was created, neither row nor in the store, and the deletion finishes.
    expect(await tableRows()).toEqual([]);
    expect(await storeTables()).toEqual([]);
    await deleteConnection(deps, owner, target);
    expect(await connectionRows()).toEqual([]);
    expect(await objectKeys()).toEqual([]);
  });
});

describe("el borrado que se corta a la mitad", () => {
  it("el almacén de tablas falla en la segunda: la conexión queda en borrado y la cola la termina", async () => {
    await populate();
    let drops = 0;
    const flaky: MaterializationStore = {
      ...store,
      async dropTable(...args) {
        drops += 1;
        if (drops === 2) throw new Error("el almacén se cayó");
        return store.dropTable(...args);
      },
    };
    await expect(deleteConnection({ ...deps, store: flaky }, owner, target)).rejects.toThrow(
      "el almacén se cayó",
    );
    // It was left marked, with one table already removed and the other still there.
    expect(await marked()).toBe(true);
    expect((await tableRows()).map((row) => row.tableName)).toEqual(["cifras_b"]);
    await expectUnusable();

    // The queue finishes the work.
    const swept = await sweepDeletingConnections(deps, {});
    expect(swept).toEqual({ finished: 1, busy: 0, failed: 0 });
    expect(await connectionRows()).toEqual([]);
    expect(await tableRows()).toEqual([]);
    expect(await uploadRows()).toEqual([]);
    expect(await storeTables()).toEqual([]);
    expect(await objectKeys()).toEqual([]);
    // And repeating it is not an error: there is nothing left.
    expect(await sweepDeletingConnections(deps, {})).toEqual({ finished: 0, busy: 0, failed: 0 });
    const error = await appFailure(deleteConnection(deps, owner, target));
    expect(error.code).toBe("not_found");
  });

  it("el almacén de archivos falla en el segundo objeto: pedir el borrado otra vez lo termina", async () => {
    await populate();
    const flaky = withFileHook(async (call) => {
      if (call === 2) throw new Error("el disco se llenó");
    });
    await expect(deleteConnection({ ...deps, files: flaky }, owner, target)).rejects.toThrow(
      "el disco se llenó",
    );
    expect(await marked()).toBe(true);
    // The tables had already been removed; one upload left and the others did not.
    expect(await tableRows()).toEqual([]);
    expect((await uploadRows()).length).toBeGreaterThan(0);
    await expectUnusable();
    // The remaining uploads no longer accept anything: they are being discarded.
    for (const row of await uploadRows()) expect(row.discardingAt).not.toBeNull();

    await deleteConnection(deps, owner, target);
    expect(await connectionRows()).toEqual([]);
    expect(await uploadRows()).toEqual([]);
    expect(await objectKeys()).toEqual([]);
    expect(await storeTables()).toEqual([]);
  });

  it("la auditoría del borrado que termina la cola lleva a quien lo pidió, una sola vez", async () => {
    await populate();
    const flaky = withFileHook(async () => {
      throw new Error("sin disco");
    });
    await expect(deleteConnection({ ...deps, files: flaky }, owner, target)).rejects.toThrow();
    await sweepDeletingConnections(deps, {});
    const entries = (await listAudit(db, { workspaceId })).rows.filter(
      (row) => row.action === "connection.deleted",
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.actorId).toBe(owner.userId);
    expect(entries[0]?.entityId).toBe(target.connectionId);
  });

  it("el nombre de una conexión en borrado queda libre, y sus tablas siguen siendo suyas hasta irse", async () => {
    await populate();
    const flaky = withFileHook(async () => {
      throw new Error("sin disco");
    });
    await expect(deleteConnection({ ...deps, files: flaky }, owner, target)).rejects.toThrow();
    const again = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Archivos de ventas",
      connectorId: "files",
      config: {},
    });
    expect(again.id).not.toBe(target.connectionId);
    await sweepDeletingConnections(deps, {});
    expect(await connectionRows()).toEqual([]);
    // The new connection was not touched.
    expect((await getConnection(deps, owner, { workspaceId, connectionId: again.id })).name).toBe(
      "Archivos de ventas",
    );
  });
});

describe("el borrado con el almacén detenido", () => {
  /** What another Postgres connection looks at while the deletion waits for the store. */
  async function probeFromOutside() {
    // Another connection takes the connection row without waiting: if the deletion held it,
    // `nowait` would fail with "lock not available".
    await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: connection.id })
        .from(connection)
        .where(eq(connection.id, target.connectionId))
        .for("update", { noWait: true });
      expect(rows).toHaveLength(1);
    });
    const open = await db.execute(
      sql`select count(*)::int as n from pg_stat_activity
          where datname = current_database() and pid <> pg_backend_pid()
            and state like 'idle in transaction%'`,
    );
    expect((open.rows[0] as { n: number }).n).toBe(0);
  }

  it("con el almacén de tablas detenido, nada queda tomado en la base", async () => {
    await populate();
    let probed = 0;
    await deleteConnection(
      {
        ...deps,
        store: withHook(async () => {
          await probeFromOutside();
          probed += 1;
        }),
      },
      owner,
      target,
    );
    expect(probed).toBe(1);
    expect(await connectionRows()).toEqual([]);
  });

  it("con el almacén de archivos detenido, tampoco", async () => {
    await populate();
    let probed = 0;
    await deleteConnection(
      {
        ...deps,
        files: withFileHook(async () => {
          await probeFromOutside();
          probed += 1;
        }),
      },
      owner,
      target,
    );
    expect(probed).toBeGreaterThan(0);
    expect(await connectionRows()).toEqual([]);
  });
});

describe("la base rechaza lo nuevo sobre una conexión en borrado", () => {
  const markDeleting = () =>
    db
      .update(connection)
      .set({ deletingAt: new Date() })
      .where(eq(connection.id, target.connectionId));

  it("un dataset, una subida y una tabla nuevos, y mover un dataset hacia ella", async () => {
    const other = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Otra",
      connectorId: "files",
      config: {},
    });
    const moving = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: other.id,
      name: "Mover",
      query: "select 1",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await markDeleting();
    const where = { workspaceId, connectionId: target.connectionId };
    const rejected = async (run: PromiseLike<unknown>) => {
      expect(isConnectionDeleting(await failure(Promise.resolve(run)))).toBe(true);
    };
    await rejected(db.insert(dataset).values({ ...where, name: "Nuevo", createdBy: owner.userId }));
    await rejected(
      db.insert(fileUpload).values({
        ...where,
        fileName: "x.csv",
        sizeBytes: 1,
        partSize: 1,
        partCount: 1,
        status: "uploading",
      }),
    );
    await rejected(
      db.insert(materialization).values({
        ...where,
        tableName: "nueva",
        status: "loading",
        loadId: uuidv7(),
        loadStartedAt: new Date(),
      }),
    );
    await rejected(
      db
        .update(dataset)
        .set({ connectionId: target.connectionId })
        .where(eq(dataset.id, moving.id)),
    );
    // The dataset did not move.
    const [still] = await db.select().from(dataset).where(eq(dataset.id, moving.id));
    expect(still?.connectionId).toBe(other.id);
    expect(await datasetRows()).toEqual([]);
    expect(await uploadRows()).toEqual([]);
    expect(await tableRows()).toEqual([]);
  });

  it("recargar una tabla de la conexión marcada tampoco", async () => {
    const stored = await upload("n\n1\n");
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: target.connectionId,
      uploadId: stored.id,
      table: "cifras_a",
      options: {},
      typeOverrides: {},
    });
    await markDeleting();
    const error = await failure(
      db
        .update(materialization)
        .set({ status: "loading", loadId: uuidv7(), loadStartedAt: new Date() })
        .where(eq(materialization.connectionId, target.connectionId)),
    );
    expect(isConnectionDeleting(error)).toBe(true);
    // Finishing or failing the load already coming is not rejected: the mark leaves nobody unable
    // to close what they opened.
    await db
      .update(materialization)
      .set({ status: "ready" })
      .where(eq(materialization.connectionId, target.connectionId));
  });
});

// ── The races, with real concurrency ───────────────────────────────────────────────────

/** Waits (without assuming how long it takes) for some database query to be waiting for a lock. */
async function untilSomeoneWaitsForALock(): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const rows = await db.execute(
      sql`select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if ((rows.rows[0] as { n: number }).n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("nobody waited for a lock");
}

describe("el dataset y el borrado a la vez", () => {
  it("el gancho del issue: el dataset se rechaza y la conexión se borra entera", async () => {
    await populate();
    let created: unknown;
    const hooked = withHook(async () => {
      created = await failure(newDataset());
    });
    await deleteConnection({ ...deps, store: hooked }, owner, target);
    expect(created).toBeDefined();
    expect(isAppError(created) && created.code).toBe("validation_failed");
    expect(await datasetRows()).toEqual([]);
    expect(await connectionRows()).toEqual([]);
    expect(await tableRows()).toEqual([]);
    expect(await storeTables()).toEqual([]);
    expect(await objectKeys()).toEqual([]);
  });

  it("si el dataset entra primero, el borrado espera, lo cuenta y se rechaza con todo intacto", async () => {
    await populate();
    const keys = await objectKeys();
    let deleting: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.insert(dataset).values({
        workspaceId,
        connectionId: target.connectionId,
        name: "Entra primero",
        createdBy: owner.userId,
      });
      // With the dataset uncommitted, the deletion is left waiting for the connection row.
      deleting = failure(deleteConnection(deps, owner, target));
      await untilSomeoneWaitsForALock();
    });
    const error = await deleting;
    expect(isAppError(error) && error.details.reason).toBe("in_use");
    expect(await marked()).toBe(false);
    expect((await connectionRows()).length).toBe(1);
    expect(await datasetRows()).toHaveLength(1);
    expect(await tableRows()).toHaveLength(2);
    expect(await storeTables()).toEqual(["cifras_a", "cifras_b"]);
    expect(await objectKeys()).toEqual(keys);
  });

  it("si la marca entra primero, un dataset que esperaba el candado la ve y se rechaza", async () => {
    await populate();
    let inserting: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx
        .select()
        .from(connection)
        .where(eq(connection.id, target.connectionId))
        .for("update");
      await tx
        .update(connection)
        .set({ deletingAt: new Date(), deletingBy: owner.userId })
        .where(eq(connection.id, target.connectionId));
      // The dataset comes in through the database directly, without going through the app check: it
      // is the trigger that has to see it.
      inserting = failure(
        db.insert(dataset).values({
          workspaceId,
          connectionId: target.connectionId,
          name: "Entra después",
          createdBy: owner.userId,
        }),
      );
      await untilSomeoneWaitsForALock();
    });
    expect(isConnectionDeleting(await inserting)).toBe(true);
    expect(await datasetRows()).toEqual([]);
  });
});

/**
 * Another entry to the same database whose sessions are in another isolation. The app's pool asks
 * for `read committed` on its connections (issue #12) and the deletion does not lean on that: all
 * of these, as many as the pool has, are left in the level asked for.
 */
async function withIsolation(level: "repeatable read" | "serializable"): Promise<Database> {
  const database = createDatabase(t.url, { poolMax: 3 });
  const clients = await Promise.all([1, 2, 3].map(() => database.$client.connect()));
  for (const client of clients) {
    await client.query(`set default_transaction_isolation = '${level}'`);
    client.release();
  }
  return database;
}

describe.each(["repeatable read", "serializable"] as const)(
  "con la sesión en %s (hallazgo de la revisión)",
  (level) => {
    let other: Database;
    beforeEach(async () => {
      other = await withIsolation(level);
      const shown = await other.execute(sql`show transaction_isolation`);
      expect(shown.rows).toEqual([{ transaction_isolation: level }]);
    });
    afterEach(async () => {
      await closeDatabase(other);
    });

    it("si el dataset entra primero, el borrado igual lo cuenta y se rechaza con todo intacto", async () => {
      await populate();
      const keys = await objectKeys();
      let deleting: Promise<unknown> = Promise.resolve();
      await db.transaction(async (tx) => {
        await tx.insert(dataset).values({
          workspaceId,
          connectionId: target.connectionId,
          name: "Entra primero",
          createdBy: owner.userId,
        });
        // The deletion runs through the other entry: its session does not start in READ COMMITTED.
        // It is left waiting for the connection row, and the dataset commits while it waits.
        deleting = failure(deleteConnection({ ...deps, db: other }, owner, target));
        await untilSomeoneWaitsForALock();
      });
      const error = await deleting;
      // Without setting the isolation of the mark, the deletion counted with the snapshot from
      // before waiting: it did not see the dataset, marked, removed the tables and left the
      // connection being deleted forever, with its dataset without data. The scenario, whole.
      expect(isAppError(error) && error.details.reason).toBe("in_use");
      expect(await marked()).toBe(false);
      expect(await datasetRows()).toHaveLength(1);
      expect(await tableRows()).toHaveLength(2);
      expect(await storeTables()).toEqual(["cifras_a", "cifras_b"]);
      expect(await objectKeys()).toEqual(keys);
    });

    it("si la marca se confirma después de la foto del dataset, la base rechaza el dataset", async () => {
      await populate();
      const outcome = await failure(
        other.transaction(async (tx) => {
          // The dataset transaction already has its snapshot...
          await tx.execute(sql`select 1`);
          // ...when the deletion marks the connection and commits.
          await db.transaction(async (mark) => {
            await mark
              .select()
              .from(connection)
              .where(eq(connection.id, target.connectionId))
              .for("update");
            await mark
              .update(connection)
              .set({ deletingAt: new Date(), deletingBy: owner.userId })
              .where(eq(connection.id, target.connectionId));
          });
          await tx.insert(dataset).values({
            workspaceId,
            connectionId: target.connectionId,
            name: "Entra después",
            createdBy: owner.userId,
          });
        }),
      );
      // The trigger takes the row with a lock: with an old snapshot, Postgres cuts with a
      // serialization error instead of letting the dataset through.
      const cause = (outcome as { cause?: { code?: string } } | undefined)?.cause;
      expect(cause?.code).toBe("40001");
      expect(await datasetRows()).toEqual([]);
    });
  },
);

describe("dos pasadas a la vez", () => {
  // Three rounds, each in its test (before they were three turns of a single `it`): they are the
  // same repeated so the race falls in different orders, and together they passed the 5 s with the
  // machine loaded (measured: 0.3 s alone, more than 5 s with the whole `pnpm test` and the CPU
  // busy). Each round has its connection (`beforeEach`), so they do not see each other, and checks
  // the same as before, now also the audit per round.
  //
  // Building the connection (creating it and loading it two tables and three uploads) was more than
  // half the work of each round (measured alone: 60 to 100 ms of some 160) and is not what is being
  // looked after: it moves to the hook, which has its own deadline (ADR 0042, `hookTimeout`). The
  // test deadline is left for the race.
  beforeEach(async () => {
    const created = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Ronda",
      connectorId: "files",
      config: {},
    });
    target = { workspaceId, connectionId: created.id };
    await populate();
  });

  it.each([0, 1, 2])(
    "no se estorban, no pierden nada y terminan el trabajo (ronda %i)",
    async () => {
      const flaky = withFileHook(async (call) => {
        if (call === 2) throw new Error("sin disco");
      });
      await expect(deleteConnection({ ...deps, files: flaky }, owner, target)).rejects.toThrow();
      const runs = await Promise.allSettled([
        sweepDeletingConnections(deps, {}),
        sweepDeletingConnections(deps, {}),
        deleteConnection(deps, owner, target),
        deleteConnection(deps, owner, target),
      ]);
      for (const run of runs) {
        // A pass that arrives late finds the connection already deleted, or another pass still
        // removing data: the only thing admitted, and neither loses anything.
        if (run.status === "rejected") {
          const reason = run.reason;
          expect(isAppError(reason)).toBe(true);
          expect(
            isAppError(reason) &&
              (reason.code === "not_found" || reason.details.reason === "in_progress"),
          ).toBe(true);
        } else {
          expect(run.value === undefined || run.value.failed === 0).toBe(true);
        }
      }
      // One more turn in case one pass ran into the other halfway.
      await sweepDeletingConnections(deps, {});
      expect(await connectionRows()).toEqual([]);
      expect(await tableRows()).toEqual([]);
      expect(await uploadRows()).toEqual([]);
      expect(await storeTables()).toEqual([]);
      expect(await objectKeys()).toEqual([]);
      const deleted = (await listAudit(db, { workspaceId })).rows.filter(
        (row) => row.action === "connection.deleted",
      );
      expect(deleted).toHaveLength(1);
    },
  );
});

describe("dos pasadas a la vez y otra conexión que carga la misma tabla (hallazgo de la revisión)", () => {
  // Dropping a table reads its row and then removes the table by its name (`removeMaterialization`,
  // in `@mixto/platform`). When the tables belonged to the workspace, a deletion pass stopped
  // between the read and the `dropTable` then removed the table another connection had loaded with
  // the same name: this test reproduced it with `it.fails`. With each connection in its place (ADR
  // 0064) the case can no longer happen: the stopped pass removes by name in the place of the
  // connection being deleted, and the other one's table lives in its own. What another change asked
  // for the same connection (a drop and a reload at once) is closed by ADR 0069: the table and the
  // row are removed together, in one store transaction.
  it("la pasada que quedó detenida no quita la tabla que otra conexión cargó después", async () => {
    await populate();
    // The mark is set with the tables still there.
    const broken: MaterializationStore = {
      ...store,
      async dropTable() {
        throw new Error("almacén caído");
      },
    };
    await expect(deleteConnection({ ...deps, store: broken }, owner, target)).rejects.toThrow();
    expect(await marked()).toBe(true);

    // Pass 2 (the queue): it already read the row of `cifras_a` and stops just before its
    // `dropTable`.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => {};
    const atGate = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const second = sweepDeletingConnections(
      {
        ...deps,
        store: withHook(async () => {
          reached();
          await gate;
        }),
      },
      {},
    );
    await atGate;

    // Pass 1 (the person retries): it finishes whole.
    await deleteConnection(deps, owner, target);
    expect(await connectionRows()).toEqual([]);
    expect(await storeTables()).toEqual([]);

    // Another file connection loads a table with the same name, in its own place.
    const other = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Archivos de ventas",
      connectorId: "files",
      config: {},
    });
    const stored = await upload("n\n7\n8\n9\n", other.id);
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: other.id,
      uploadId: stored.id,
      table: "cifras_a",
      options: {},
      typeOverrides: {},
    });
    expect(await storeTables(other.id)).toEqual(["cifras_a"]);

    release();
    await second;
    // The stopped pass removed by name in the place of the deleted connection, which no longer
    // exists.
    const gone = await store.placeOf(target);
    const schemas = await db.execute(
      sql`select count(*)::int as n from pg_namespace where nspname = ${gone.schema}`,
    );
    expect(schemas.rows).toEqual([{ n: 0 }]);
    // The row of the other connection says "ready, 3 rows": its table has to still be in the store.
    const rows = await db
      .select()
      .from(materialization)
      .where(eq(materialization.connectionId, other.id));
    expect(rows.map((row) => `${row.tableName}:${row.status}:${row.rowCount}`)).toEqual([
      "cifras_a:ready:3",
    ]);
    expect(await storeTables(other.id)).toEqual(["cifras_a"]);
  });
});

describe("la reproducción: quitar una conexión de archivos no cambia lo que ve otra", () => {
  it("el dataset de B sobre la tabla de A no lee nada de A en ningún momento, y quitar A no lo cambia", async () => {
    // 1. A has `cifras_a` and no dataset; B has its table and a dataset `select n from cifras_a`.
    await populate();
    const b = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Otras planillas",
      connectorId: "files",
      config: {},
    });
    roles.add((await store.placeOf({ workspaceId, connectionId: b.id })).role);
    const stored = await upload("n\n5\n", b.id);
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: b.id,
      uploadId: stored.id,
      table: "cifras_de_b",
      options: {},
      typeOverrides: {},
    });
    const onB = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: b.id,
      name: "Lo de A visto desde B",
      query: "select n from cifras_a",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const queryDeps: QueryRunDeps = {
      ...deps,
      limits: {
        maxRows: 1000,
        timeoutMs: 60_000,
        maxResultBytes: 1_000_000,
        maxBytesRead: 10 ** 9,
      },
      fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
      concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    };
    const viaB = (text: string) =>
      runQuery(queryDeps, owner, workspaceId, {
        target: { kind: "ad_hoc", connectionId: b.id, text, parameters: [] },
        params: {},
        origin: "editor",
      });
    const reasonOf = async (run: Promise<unknown>) => {
      const error = await failure(run);
      return isAppError(error) ? error.details.reason : error;
    };

    // 2. The query through B no longer returns A's rows: the database does not let it see that
    //    table.
    expect(await reasonOf(viaB("select n from cifras_a"))).toBe("table_not_in_connection");
    expect((await viaB("select n from cifras_de_b")).rows).toEqual([[5]]);
    // 3. Removing A is accepted.
    await deleteConnection(deps, owner, target);
    expect(await connectionRows()).toEqual([]);
    // 4. B sees exactly the same as before, and its dataset is still there.
    expect(await reasonOf(viaB("select n from cifras_a"))).toBe("table_not_in_connection");
    expect((await viaB("select n from cifras_de_b")).rows).toEqual([[5]]);
    expect(await db.select().from(dataset).where(eq(dataset.id, onB.id))).toHaveLength(1);
  });
});

describe("el lugar de la conexión en el almacén (ADR 0064)", () => {
  /** Whether the schema and the read role of the connection remain. */
  async function placeLeft(): Promise<{ schemas: number; roles: number }> {
    const { schema, role } = await store.placeOf(target);
    const result = await db.execute(
      sql`select (select count(*) from pg_namespace where nspname = ${schema})::int as schemas,
                 (select count(*) from pg_roles where rolname = ${role})::int as roles`,
    );
    const [row] = result.rows as { schemas: number; roles: number }[];
    return row ?? { schemas: -1, roles: -1 };
  }

  it("quitar una conexión de archivos borra su esquema y su rol, y nada los vuelve a crear", async () => {
    await populate();
    expect(await placeLeft()).toEqual({ schemas: 1, roles: 1 });
    await deleteConnection(deps, owner, target);
    expect(await connectionRows()).toEqual([]);
    expect(await placeLeft()).toEqual({ schemas: 0, roles: 0 });
    // A session requested afterwards (another instance, a query that arrives late) does not create
    // it.
    const late = await appFailure(store.openSession(target));
    expect(late.code).toBe("not_found");
    expect(late.details.reason).toBe("connection_removed");
    expect(await placeLeft()).toEqual({ schemas: 0, roles: 0 });
  });

  it("también se borra el lugar de una conexión que nunca tuvo tablas", async () => {
    // Opening a session prepares it without loading anything: no row is left to remember it.
    await (await store.openSession(target)).close();
    expect(await placeLeft()).toEqual({ schemas: 1, roles: 1 });
    expect(await tableRows()).toEqual([]);
    await deleteConnection(deps, owner, target);
    expect(await placeLeft()).toEqual({ schemas: 0, roles: 0 });
  });

  it("si el borrado se corta antes de quitar el lugar, la cola lo termina", async () => {
    await populate();
    const cut: MaterializationStore = {
      ...store,
      async dropConnection() {
        throw new Error("el almacén se cayó");
      },
    };
    await expect(deleteConnection({ ...deps, store: cut }, owner, target)).rejects.toThrow(
      "el almacén se cayó",
    );
    // It was left marked, without tables, and with its schema and role still in the database.
    expect(await marked()).toBe(true);
    expect(await tableRows()).toEqual([]);
    expect(await placeLeft()).toEqual({ schemas: 1, roles: 1 });

    expect(await sweepDeletingConnections(deps, {})).toEqual({ finished: 1, busy: 0, failed: 0 });
    expect(await connectionRows()).toEqual([]);
    expect(await placeLeft()).toEqual({ schemas: 0, roles: 0 });
    // Repeating does not fail or create anything.
    await store.dropConnection(target);
    expect(await placeLeft()).toEqual({ schemas: 0, roles: 0 });
  });

  it("sin almacén, una conexión de archivos no se marca aunque no tenga tablas; una de SQL sí se borra", async () => {
    const error = await appFailure(
      deleteConnection({ db, registry, logger: deps.logger }, owner, target),
    );
    expect(error.code).toBe("internal");
    expect(await marked()).toBe(false);
    // A SQL connection never had a place in the store: it is deleted without it.
    const sqlConnection = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Tienda",
      connectorId: "memory-sql",
      config: {
        host: "tienda.ejemplo.test",
        port: 7000,
        user: "lectora",
        password: "clave-1234",
      },
    });
    await deleteConnection({ db, registry }, owner, {
      workspaceId,
      connectionId: sqlConnection.id,
    });
    expect(await db.select().from(connection).where(eq(connection.id, sqlConnection.id))).toEqual(
      [],
    );
  });
});

describe("la cola de borrados", () => {
  it("una conexión que siempre falla no tapa a las demás", async () => {
    // A (the oldest) has tables the store cannot remove; B does not.
    await populate();
    const poison = withHook(async () => {});
    const stuck: MaterializationStore = {
      ...poison,
      async dropTable(...args) {
        const [, table] = args;
        if (table.startsWith("cifras")) throw new Error("no se puede");
        return store.dropTable(...args);
      },
    };
    await expect(deleteConnection({ ...deps, store: stuck }, owner, target)).rejects.toThrow();
    const a = target;
    const other = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Segunda",
      connectorId: "files",
      config: {},
    });
    target = { workspaceId, connectionId: other.id };
    const stored = await upload("n\n1\n");
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: other.id,
      uploadId: stored.id,
      table: "otra",
      options: {},
      typeOverrides: {},
    });
    await deleteConnection(
      {
        ...deps,
        files: withFileHook(async () => {
          throw new Error("sin disco");
        }),
      },
      owner,
      target,
    ).catch(() => {});
    expect(await marked()).toBe(true);

    // A single turn per round: first A (the oldest, never tried), which fails...
    const first = await sweepDeletingConnections({ ...deps, store: stuck }, { limit: 1 });
    expect(first).toEqual({ finished: 0, busy: 0, failed: 1 });
    // ...and on the next round it is B's turn, even though A is still there.
    const second = await sweepDeletingConnections({ ...deps, store: stuck }, { limit: 1 });
    expect(second).toEqual({ finished: 1, busy: 0, failed: 0 });
    expect(await connectionRows()).toEqual([]);
    const left = await db.select().from(connection).where(eq(connection.id, a.connectionId));
    expect(left).toHaveLength(1);
    expect(left[0]?.deletionTriedAt).not.toBeNull();
    // When the store comes back, A finishes.
    expect(await sweepDeletingConnections(deps, {})).toEqual({ finished: 1, busy: 0, failed: 0 });
  });

  it("la tarea de la cola termina las conexiones en borrado", async () => {
    await populate();
    await deleteConnection(
      {
        ...deps,
        files: withFileHook(async () => {
          throw new Error("sin disco");
        }),
      },
      owner,
      target,
    ).catch(() => {});
    const jobs = appJobsOf(
      () => ({
        ...deps,
        limits: {
          maxRows: 1000,
          timeoutMs: 60_000,
          maxResultBytes: 1_000_000,
          maxBytesRead: 10 ** 9,
        },
        fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
        concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
        jobTimeoutMs: 60_000,
        resultTtlMs: 60_000,
        resident: false,
      }),
      createMemoryCache(),
    );
    const wanted = jobs.find((entry) => entry.definition.kind === CONNECTION_DELETE_KIND);
    expect(wanted?.schedule).toBe("every 5m");
    await wanted?.definition.run({
      db,
      now: new Date(),
      signal: new AbortController().signal,
      logger: deps.logger,
      job: { id: uuidv7(), kind: CONNECTION_DELETE_KIND, workspaceId: null, payload: null },
    });
    expect(await connectionRows()).toEqual([]);
    expect(await objectKeys()).toEqual([]);
  });
});

describe("lo que se rechaza antes de marcar no deja marca", () => {
  it("con una tabla cargándose o un dataset, la conexión no se marca", async () => {
    await populate();
    await db
      .update(materialization)
      .set({ status: "loading", loadId: uuidv7(), loadStartedAt: new Date() })
      .where(eq(materialization.tableName, "cifras_a"));
    const loading = await appFailure(deleteConnection(deps, owner, target));
    expect(loading.details.reason).toBe("loading");
    expect(await marked()).toBe(false);
    expect(await getConnection(deps, owner, target)).toBeTruthy();
  });

  it("sin dónde guardar sus archivos no se marca, y sigue a la vista", async () => {
    await populate();
    const error = await appFailure(
      deleteConnection({ db, registry, logger: deps.logger }, owner, target),
    );
    expect(error.code).toBe("internal");
    expect(await marked()).toBe(false);
    expect(await getConnection(deps, owner, target)).toBeTruthy();
    expect(await tableRows()).toHaveLength(2);
  });
});

describe("las conexiones en borrado, a la vista de quien las administra", () => {
  const listed = () => listDeletingConnections(deps, owner, workspaceId);
  const brokenStore = (part: "dropTable" | "dropConnection"): MaterializationStore => ({
    ...store,
    [part]: () => Promise.reject(new Error("store unavailable")),
  });
  const brokenFiles = (): FileStore => ({
    ...files,
    delete: () => Promise.reject(new Error("files unavailable")),
  });

  it("una que no terminó aparece ahí, no en la lista de siempre, y dice que fallaron las tablas", async () => {
    await populate();
    expect(await listed()).toEqual([]);
    await failure(deleteConnection({ ...deps, store: brokenStore("dropTable") }, owner, target));
    expect(await listConnections(deps, owner, workspaceId)).toEqual([]);
    expect(await listed()).toEqual([
      expect.objectContaining({
        id: target.connectionId,
        name: "Archivos de ventas",
        connectorId: "files",
        failure: "tables",
      }),
    ]);
  });

  it("dice que fallaron los archivos cuando las tablas ya salieron, y reintentar la termina", async () => {
    await populate();
    await failure(deleteConnection({ ...deps, files: brokenFiles() }, owner, target));
    expect(await tableRows()).toEqual([]);
    expect((await listed()).map((c) => c.failure)).toEqual(["files"]);
    await deleteConnection(deps, owner, target);
    expect(await listed()).toEqual([]);
    expect(await connectionRows()).toEqual([]);
  });

  it("si solo falta el lugar en el almacén, también lo dice; lo anota la cola", async () => {
    const broken = { ...deps, store: brokenStore("dropConnection") };
    await failure(deleteConnection(broken, owner, target));
    await db.update(connection).set({ deletionFailure: null });
    expect((await listed()).map((c) => c.failure)).toEqual([null]);
    await sweepDeletingConnections(broken);
    expect((await listed()).map((c) => c.failure)).toEqual(["tables"]);
  });

  it("no enseña las de otro espacio ni responde a quien no administra conexiones", async () => {
    await failure(
      deleteConnection({ ...deps, store: brokenStore("dropConnection") }, owner, target),
    );
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const eva = await insertUser(db, `eva-${uuidv7()}@ejemplo.test`, "Eva");
    const elsewhere = await addMember(db, other, eva.id, OWNER_ROLE);
    expect(await listDeletingConnections(deps, elsewhere, other)).toEqual([]);
    expect((await appFailure(listDeletingConnections(deps, elsewhere, workspaceId))).code).not.toBe(
      "internal",
    );
    const leo = await insertUser(db, `leo-${uuidv7()}@ejemplo.test`, "Leo");
    const viewer = await addMember(db, workspaceId, leo.id, "viewer");
    expect((await appFailure(listDeletingConnections(deps, viewer, workspaceId))).code).toBe(
      "forbidden",
    );
  });
});
