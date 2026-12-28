/**
 * Quitar una conexión sin perder sus datos (ADR 0056), con la base y el almacén de
 * verdad. Las cifras y los nombres son inventados.
 *
 * Lo que se promete: nunca queda una conexión o un dataset sin sus tablas ni sus trozos. O el
 * borrado se rechaza y todo sigue intacto, o la conexión se borra entera.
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
  // El rol de lectura de cada conexión es del servidor entero: se borra al final.
  for (const id of [target.connectionId])
    roles.add((await store.placeOf({ workspaceId, connectionId: id })).role);
});

// ── Ayudas ─────────────────────────────────────────────────────────────────────────────

/** Sube un archivo entero (cabe en un trozo). */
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

/** Una conexión con dos tablas cargadas y una subida sin cargar. */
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

/** Las tablas que de verdad existen en el almacén, en el lugar de la conexión. */
async function storeTables(connectionId = target.connectionId): Promise<string[]> {
  const place = await store.placeOf({ workspaceId, connectionId });
  const result = await db.execute(
    sql`select table_name from information_schema.tables where table_schema = ${place.schema} order by 1`,
  );
  return (result.rows as { table_name: string }[]).map((r) => r.table_name);
}

/** Un almacén cuyo `dropTable` corre primero un gancho (una sola vez). */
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

// Lo que viene aquí no corre sobre main: usa la marca y las funciones nuevas del ADR 0056.

/** Un almacén de archivos cuyo `delete` corre antes un gancho (cada vez, con su número de llamada). */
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

/** Un almacén de archivos cuyo `get` corre antes un gancho. */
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

/** Todo lo que se espera de una conexión "en borrado": no se ve, no se usa, no admite nada. */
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
    // El almacén falla en la primera tabla: la conexión queda marcada con todo lo suyo todavía ahí.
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
    // Nada de eso cambió lo que había: lo termina el borrado.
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
      // La marca de un borrado que llega justo ahora, entre la vista previa y la carga.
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
    // Ninguna tabla se creó, ni fila ni en el almacén, y el borrado termina.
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
    // Quedó marcada, con una tabla ya quitada y la otra todavía ahí.
    expect(await marked()).toBe(true);
    expect((await tableRows()).map((row) => row.tableName)).toEqual(["cifras_b"]);
    await expectUnusable();

    // La cola termina el trabajo.
    const swept = await sweepDeletingConnections(deps, {});
    expect(swept).toEqual({ finished: 1, busy: 0, failed: 0 });
    expect(await connectionRows()).toEqual([]);
    expect(await tableRows()).toEqual([]);
    expect(await uploadRows()).toEqual([]);
    expect(await storeTables()).toEqual([]);
    expect(await objectKeys()).toEqual([]);
    // Y repetirlo no es un error: ya no hay nada.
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
    // Las tablas ya se habían quitado; una subida se fue y las otras no.
    expect(await tableRows()).toEqual([]);
    expect((await uploadRows()).length).toBeGreaterThan(0);
    await expectUnusable();
    // Las subidas que quedan ya no aceptan nada: están en descarte.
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
    // La conexión nueva no se tocó.
    expect((await getConnection(deps, owner, { workspaceId, connectionId: again.id })).name).toBe(
      "Archivos de ventas",
    );
  });
});

describe("el borrado con el almacén detenido", () => {
  /** Lo que mira otra conexión a Postgres mientras el borrado espera al almacén. */
  async function probeFromOutside() {
    // Otra conexión toma la fila de la conexión sin esperar: si el borrado la tuviera tomada,
    // `nowait` fallaría con "lock not available".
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
    // El dataset no se movió.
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
    // Terminar o fallar la carga que ya venía no se rechaza: la marca no deja a nadie sin poder
    // cerrar lo que abrió.
    await db
      .update(materialization)
      .set({ status: "ready" })
      .where(eq(materialization.connectionId, target.connectionId));
  });
});

// ── Las carreras, con concurrencia de verdad ───────────────────────────────────────────

/** Espera (sin suponer cuánto tarda) a que alguna consulta de la base esté esperando un candado. */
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
      // Con el dataset sin confirmar, el borrado queda esperando la fila de la conexión.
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
      // El dataset entra por la base directo, sin pasar por la revisión de la app: es el
      // disparador el que tiene que verlo.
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
 * Otra entrada a la misma base cuyas sesiones parten en otro aislamiento, como quedaría una
 * instalación que lo fija por defecto en su base o en su rol (`default_transaction_isolation`).
 */
function withIsolation(level: "repeatable read" | "serializable"): Database {
  const url = new URL(t.url);
  url.searchParams.set("options", `-c default_transaction_isolation=${level.replace(" ", "\\ ")}`);
  return createDatabase(url.toString(), { poolMax: 3 });
}

describe.each(["repeatable read", "serializable"] as const)(
  "con la sesión en %s (hallazgo de la revisión)",
  (level) => {
    let other: Database;
    beforeEach(async () => {
      other = withIsolation(level);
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
        // El borrado corre por la otra entrada: su sesión no parte en READ COMMITTED. Queda
        // esperando la fila de la conexión, y el dataset se confirma mientras espera.
        deleting = failure(deleteConnection({ ...deps, db: other }, owner, target));
        await untilSomeoneWaitsForALock();
      });
      const error = await deleting;
      // Sin fijar el aislamiento de la marca, el borrado contaba con la foto de antes de esperar:
      // no veía el dataset, marcaba, quitaba las tablas y dejaba la conexión en borrado para
      // siempre, con su dataset sin datos. El escenario, entero.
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
          // La transacción del dataset ya tiene su foto...
          await tx.execute(sql`select 1`);
          // ...cuando el borrado marca la conexión y confirma.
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
      // El disparador toma la fila con candado: con una foto vieja, Postgres corta con un error de
      // serialización en vez de dejar pasar el dataset.
      const cause = (outcome as { cause?: { code?: string } } | undefined)?.cause;
      expect(cause?.code).toBe("40001");
      expect(await datasetRows()).toEqual([]);
    });
  },
);

describe("dos pasadas a la vez", () => {
  // Tres rondas, cada una en su prueba (antes eran tres vueltas de un mismo `it`): son lo mismo
  // repetido para que la carrera caiga en órdenes distintos, y juntas pasaban de los 5 s con la
  // máquina cargada (medido: 0,3 s solas, más de 5 s con `pnpm test` entero y la CPU ocupada).
  // Cada ronda lleva su conexión (`beforeEach`), así que no se ven entre sí, y comprueba lo mismo
  // que antes, ahora también la auditoría por ronda.
  //
  // Armar la conexión (crearla y cargarle dos tablas y tres subidas) era más de la mitad del
  // trabajo de cada ronda (medido solo: 60 a 100 ms de unos 160) y no es lo que se cuida: pasa al
  // gancho, que tiene su propio plazo (ADR 0042, `hookTimeout`). El plazo de la prueba queda para
  // la carrera.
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
        // Una pasada que llega tarde encuentra la conexión ya borrada, o a otra pasada todavía
        // quitando datos: lo único que se admite, y ninguna de las dos pierde nada.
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
      // Una vuelta más por si una pasada se topó con la otra a medias.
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
  // La baja de una tabla lee su fila y después quita la tabla por su nombre
  // (`removeMaterialization`, en `@mixto/platform`). Cuando las tablas eran del espacio, una
  // pasada del borrado detenida entre la lectura y el `dropTable` quitaba después la tabla que
  // otra conexión había cargado con el mismo nombre: esta prueba lo reproducía con `it.fails`.
  // Con cada conexión en su lugar (ADR 0064) el caso ya no puede darse: la pasada detenida quita
  // por nombre en el lugar de la conexión que se borra, y la tabla de la otra vive en el suyo. Lo
  // que otro cambio pedía para una misma conexión (una baja y una recarga a la vez) lo cierra el
  // ADR 0069: la tabla y la fila se quitan juntas, en una transacción del almacén.
  it("la pasada que quedó detenida no quita la tabla que otra conexión cargó después", async () => {
    await populate();
    // La marca queda puesta con las tablas todavía ahí.
    const broken: MaterializationStore = {
      ...store,
      async dropTable() {
        throw new Error("almacén caído");
      },
    };
    await expect(deleteConnection({ ...deps, store: broken }, owner, target)).rejects.toThrow();
    expect(await marked()).toBe(true);

    // Pasada 2 (la cola): ya leyó la fila de `cifras_a` y se detiene justo antes de su `dropTable`.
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

    // Pasada 1 (la persona reintenta): termina entera.
    await deleteConnection(deps, owner, target);
    expect(await connectionRows()).toEqual([]);
    expect(await storeTables()).toEqual([]);

    // Otra conexión de archivos carga una tabla con el mismo nombre, en su propio lugar.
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
    // La pasada detenida quitó por nombre en el lugar de la conexión borrada, que ya no existe.
    const gone = await store.placeOf(target);
    const schemas = await db.execute(
      sql`select count(*)::int as n from pg_namespace where nspname = ${gone.schema}`,
    );
    expect(schemas.rows).toEqual([{ n: 0 }]);
    // La fila de la otra conexión dice "lista, 3 filas": su tabla tiene que seguir en el almacén.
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
    // 1. A tiene `cifras_a` y ningún dataset; B tiene su tabla y un dataset `select n from cifras_a`.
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

    // 2. La consulta por B ya no devuelve las filas de A: la base no le deja ver esa tabla.
    expect(await reasonOf(viaB("select n from cifras_a"))).toBe("table_not_in_connection");
    expect((await viaB("select n from cifras_de_b")).rows).toEqual([[5]]);
    // 3. Quitar A se acepta.
    await deleteConnection(deps, owner, target);
    expect(await connectionRows()).toEqual([]);
    // 4. B ve exactamente lo mismo que antes, y su dataset sigue ahí.
    expect(await reasonOf(viaB("select n from cifras_a"))).toBe("table_not_in_connection");
    expect((await viaB("select n from cifras_de_b")).rows).toEqual([[5]]);
    expect(await db.select().from(dataset).where(eq(dataset.id, onB.id))).toHaveLength(1);
  });
});

describe("el lugar de la conexión en el almacén (ADR 0064)", () => {
  /** Si siguen el esquema y el rol de lectura de la conexión. */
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
    // Una sesión que se pida después (otra instancia, una consulta que llega tarde) no lo crea.
    const late = await appFailure(store.openSession(target));
    expect(late.code).toBe("not_found");
    expect(late.details.reason).toBe("connection_removed");
    expect(await placeLeft()).toEqual({ schemas: 0, roles: 0 });
  });

  it("también se borra el lugar de una conexión que nunca tuvo tablas", async () => {
    // Abrir una sesión lo prepara sin cargar nada: no queda ninguna fila que lo recuerde.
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
    // Quedó marcada, sin tablas, y con su esquema y su rol todavía en la base.
    expect(await marked()).toBe(true);
    expect(await tableRows()).toEqual([]);
    expect(await placeLeft()).toEqual({ schemas: 1, roles: 1 });

    expect(await sweepDeletingConnections(deps, {})).toEqual({ finished: 1, busy: 0, failed: 0 });
    expect(await connectionRows()).toEqual([]);
    expect(await placeLeft()).toEqual({ schemas: 0, roles: 0 });
    // Repetir no falla ni crea nada.
    await store.dropConnection(target);
    expect(await placeLeft()).toEqual({ schemas: 0, roles: 0 });
  });

  it("sin almacén, una conexión de archivos no se marca aunque no tenga tablas; una de SQL sí se borra", async () => {
    const error = await appFailure(
      deleteConnection({ db, registry, logger: deps.logger }, owner, target),
    );
    expect(error.code).toBe("internal");
    expect(await marked()).toBe(false);
    // Una conexión de SQL nunca tuvo lugar en el almacén: se borra sin él.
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
    // A (la más vieja) tiene tablas que el almacén no puede quitar; B no.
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

    // Un solo turno por vuelta: primero A (la más vieja, nunca intentada), que falla...
    const first = await sweepDeletingConnections({ ...deps, store: stuck }, { limit: 1 });
    expect(first).toEqual({ finished: 0, busy: 0, failed: 1 });
    // ...y la vuelta siguiente le toca a B, aunque A siga ahí.
    const second = await sweepDeletingConnections({ ...deps, store: stuck }, { limit: 1 });
    expect(second).toEqual({ finished: 1, busy: 0, failed: 0 });
    expect(await connectionRows()).toEqual([]);
    const left = await db.select().from(connection).where(eq(connection.id, a.connectionId));
    expect(left).toHaveLength(1);
    expect(left[0]?.deletionTriedAt).not.toBeNull();
    // Cuando el almacén vuelve, A termina.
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
