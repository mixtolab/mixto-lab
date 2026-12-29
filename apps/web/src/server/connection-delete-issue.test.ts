/**
 * The test of ADR 0056, with the real database and store. It uses only what already existed in main
 * before the fix: on main it FAILS (the dataset comes in halfway through the deletion and the
 * tables are gone), and with the fix it passes. The figures and names are made up.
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
  materialization,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresMaterializationStore,
  type FileStore,
  type MaterializationStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConnection, deleteConnection } from "./connections";
import { createDataset } from "./datasets";
import { completeUpload, type FileDeps, loadUpload, putPart, startUpload } from "./files";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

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

async function _appFailure(run: Promise<unknown>) {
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
async function storeTables(): Promise<string[]> {
  const place = await store.placeOf(target);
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

// ── The issue's race ───────────────────────────────────────────────────────────────────

describe("quitar una conexión mientras alguien le crea un dataset", () => {
  it("nunca deja una conexión o un dataset sin sus tablas ni sus trozos", async () => {
    await populate();
    expect(await tableRows()).toHaveLength(2);
    const keysBefore = await objectKeys();
    expect(keysBefore.length).toBe(3);

    // The hook creates a dataset on the connection just as the deletion is about to remove the
    // first table: after the first check and before deleting the connection.
    let created: unknown;
    const hooked = withHook(async () => {
      created = await failure(newDataset());
    });
    const outcome = await failure(deleteConnection({ ...deps, store: hooked }, owner, target));

    const datasets = await datasetRows();
    const alive = (await connectionRows()).length > 0;
    if (datasets.length > 0) {
      // The dataset came in: the deletion is rejected and everything stays intact.
      expect(outcome).toBeDefined();
      expect(alive).toBe(true);
      expect(await tableRows()).toHaveLength(2);
      expect(await storeTables()).toEqual(["cifras_a", "cifras_b"]);
      expect(await objectKeys()).toEqual(keysBefore);
    } else {
      // The dataset was rejected: the connection is deleted whole.
      expect(created).toBeDefined();
      expect(outcome).toBeUndefined();
      expect(alive).toBe(false);
      expect(await tableRows()).toEqual([]);
      expect(await uploadRows()).toEqual([]);
      expect(await storeTables()).toEqual([]);
      expect(await objectKeys()).toEqual([]);
    }
  });
});
