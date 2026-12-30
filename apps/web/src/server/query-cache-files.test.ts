/**
 * The result cache (task 10, ADR 0041) over file connections (task 17, ADR 0040): their rows live in
 * the materialization store, and a query over the store sees only the tables of its connection (ADR
 * 0064). What is tested is that reloading a table of the connection, removing it or loading another
 * changes what the cache delivers from the next query on (the old never comes out), and that what
 * another connection loads does not touch it: it cannot read it. The sales and people are made up.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesConnector } from "@mixto/connector-files";
import { csvText } from "@mixto/connector-files/testing";
import { createConnectorRegistry } from "@mixto/connectors";
import { createMemorySqlConnector, createTestContext } from "@mixto/connectors/testing";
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
import { closeDatabase, createDatabase, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createPostgresMaterializationStore,
  createResultCache,
  type FileStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { loadWithLegacyFormat } from "@mixto/platform/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatasetCachePolicy, setDatasetPrewarm } from "./cache-settings";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import {
  completeUpload,
  type FileDeps,
  listFiles,
  loadUpload,
  putPart,
  removeTable,
  startUpload,
} from "./files";
import { runPrewarm } from "./prewarm";
import { storeStamp } from "./query-cache";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, replacing, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const CEILING = {
  maxRows: 1000,
  timeoutMs: 20_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};
const HOUR = 3600;

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let uploads: FileStore;
let deps: FileDeps;
let queryDeps: QueryRunDeps;
let workspaceId: string;
let ana: Actor;
/** Edits datasets but only sees the north. */
let beto: Actor;
/** Two file connections of the same workspace: their tables live together in the store. */
let connectionA: string;
let connectionB: string;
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
  folder = await mkdtemp(join(tmpdir(), "mixto-cache-archivos-"));
});

afterAll(async () => {
  await store?.close();
  await t?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(folder, { recursive: true, force: true });
});

/**
 * Uploads a file to a connection and loads it into a table (if it already existed, says it replaces
 * it).
 */
async function load(
  connectionId: string,
  table: string,
  text: string,
  actor: Actor = ana,
): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const target = { workspaceId, connectionId };
  const { upload } = await startUpload(deps, actor, {
    ...target,
    fileName: `${table}.csv`,
    size: bytes.byteLength,
  });
  await putPart(deps, actor, { ...target, uploadId: upload.id, index: 0, body: bytes });
  await completeUpload(deps, actor, { ...target, uploadId: upload.id });
  await loadUpload(deps, actor, {
    ...target,
    uploadId: upload.id,
    table,
    options: {},
    typeOverrides: {},
    ...(await replacing(db, target, table)),
  });
  return upload.id;
}

const sales = (...rows: [number, string, number][]) =>
  csvText(["id", "region", "monto"], rows as unknown as (string | number)[][]);

beforeEach(async () => {
  await db.execute(sql`truncate cache_entry`);
  const registry = createConnectorRegistry();
  registry.register(createFilesConnector());
  registry.register(createMemorySqlConnector([]));
  const logger = createLogger({ sink: () => {} });
  const network = createTestContext().network;
  uploads = createDiskFileStore(folder);
  deps = {
    db,
    box,
    registry,
    network,
    logger,
    files: uploads,
    store,
    limits: { maxUploadBytes: 1024 * 1024, maxRows: 1000 },
  };
  const cache = createPostgresCache(db);
  queryDeps = {
    db,
    box,
    registry,
    network,
    logger,
    store,
    limits: CEILING,
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    queryCache: {
      results: createResultCache({
        cache,
        files: createDiskFileStore(join(folder, "resultados")),
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 30 * 24 * 3600_000,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 30 * 24 * 3600_000,
      now: () => new Date(),
    },
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  ana = await addMember(
    db,
    workspaceId,
    (await insertUser(db, `ana-${uuidv7()}@ejemplo.test`)).id,
    OWNER_ROLE,
  );
  beto = await addMember(
    db,
    workspaceId,
    (await insertUser(db, `beto-${uuidv7()}@ejemplo.test`)).id,
    "admin",
  );
  const connect = async (name: string) =>
    (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name,
        connectorId: "files",
        config: {},
      })
    ).id;
  connectionA = await connect("Archivos de ventas");
  connectionB = await connect("Archivos de metas");
  // The read role of each connection belongs to the whole server: it is dropped at the end.
  for (const id of [connectionA, connectionB])
    roles.add((await store.placeOf({ workspaceId, connectionId: id })).role);
});

async function newDataset(
  name: string,
  connectionId: string,
  query: string,
  cache: CachePolicy | null = { kind: "duration", seconds: HOUR },
): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name,
    query,
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  if (cache !== null) {
    await setDatasetCachePolicy(
      { db, installation: { kind: "none" } },
      ana,
      { workspaceId, datasetId: created.id },
      cache,
    );
  }
  return created.id;
}

const published = (datasetId: string) => ({
  target: { kind: "dataset" as const, datasetId, source: "published" as const },
  params: {},
  origin: "editor" as const,
});
const run = (actor: Actor, datasetId: string) =>
  runQuery(queryDeps, actor, workspaceId, published(datasetId));
const ids = (result: { rows: readonly (readonly unknown[])[] }) => result.rows.map((row) => row[0]);
const amounts = (result: { rows: readonly (readonly unknown[])[] }) =>
  result.rows.map((row) => Number(row[2]));

describe("recargar un archivo no deja salir lo viejo de la caché", () => {
  it("cargar, consultar, consultar (caché), recargar con otros datos, consultar: salen los nuevos", async () => {
    await load(connectionA, "ventas", sales([1, "norte", 100], [2, "sur", 200], [3, "sur", 300]));
    const dataset = await newDataset("Ventas", connectionA, "select * from ventas order by id");

    const first = await run(ana, dataset);
    expect(first.origin).toBe("source");
    expect(ids(first)).toEqual([1, 2, 3]);
    const second = await run(ana, dataset);
    expect(second.origin).toBe("cache");
    expect(amounts(second)).toEqual([100, 200, 300]);

    // Reload the same table with other data.
    await load(connectionA, "ventas", sales([10, "norte", 7], [11, "centro", 9]));
    const reloaded = await run(ana, dataset);
    expect(reloaded.origin).toBe("source");
    expect(ids(reloaded)).toEqual([10, 11]);
    expect(amounts(reloaded)).toEqual([7, 9]);
    // And the new is indeed saved.
    const again = await run(ana, dataset);
    expect(again.origin).toBe("cache");
    expect(ids(again)).toEqual([10, 11]);
  });

  it("una recarga hecha por una instancia con el formato anterior no deja en la caché la carga de antes", async () => {
    // During an update without stopping everything, an instance with the previous code loads into
    // the workspace schema (ADR 0064). What the next query delivers, and what the cache saves under
    // the new fingerprint, has to be that load and not the one already in the connection.
    const owner = { workspaceId, connectionId: connectionA };
    roles.add(await loadWithLegacyFormat(db, store, owner, "ventas", 2));
    const dataset = await newDataset("Ventas", connectionA, "select count(*)::int from ventas");
    expect((await run(ana, dataset)).rows).toEqual([[2]]);
    expect((await run(ana, dataset)).origin).toBe("cache");

    roles.add(await loadWithLegacyFormat(db, store, owner, "ventas", 5));
    const reloaded = await run(ana, dataset);
    expect(reloaded.origin).toBe("source");
    expect(reloaded.rows).toEqual([[5]]);
    const again = await run(ana, dataset);
    expect(again.origin).toBe("cache");
    expect(again.rows).toEqual([[5]]);
  });

  it("un dataset de A no lee la tabla que cargó B: falla con su motivo y no guarda nada", async () => {
    // Before ADR 0064 the store was one per workspace and this ran. Now B's table is not in A's
    // place: the database does not find it, and so what B loads cannot change what a query of A
    // delivers.
    await load(connectionB, "metas", sales([1, "norte", 50], [2, "sur", 60]));
    const dataset = await newDataset("Metas", connectionA, "select * from metas order by id");
    const reasonOf = async () => {
      const failure = await run(ana, dataset).then(
        () => null,
        (error: unknown) => error,
      );
      return isAppError(failure) ? failure.details.reason : failure;
    };
    expect(await reasonOf()).toBe("table_not_in_connection");
    await load(connectionB, "metas", sales([1, "norte", 500], [2, "sur", 600], [3, "centro", 700]));
    // Nothing was saved from the first time, and the second fails the same.
    expect(await reasonOf()).toBe("table_not_in_connection");
  });

  it("quitar la tabla no deja servir lo guardado: la consulta falla como falla sin caché", async () => {
    await load(connectionA, "ventas", sales([1, "norte", 100]));
    const dataset = await newDataset("Ventas", connectionA, "select * from ventas");
    await run(ana, dataset);
    expect((await run(ana, dataset)).origin).toBe("cache");

    const overview = await listFiles(deps, ana, { workspaceId, connectionId: connectionA });
    const table = overview.tables.find((entry) => entry.table === "ventas");
    if (table === undefined) throw new Error("the table is not listed");
    await removeTable(deps, ana, {
      workspaceId,
      connectionId: connectionA,
      materializationId: table.id,
    });
    let error: unknown;
    try {
      await run(ana, dataset);
    } catch (caught) {
      error = caught;
    }
    expect(isAppError(error)).toBe(true);
  });

  it("cargar una tabla de otra conexión no toca lo guardado de esta, que no puede leerla", async () => {
    // Before ADR 0064 a query over the store could read any table of the workspace, and loading one
    // changed the key of all. Now what B loads is out of A's reach (the test above): what A saved
    // stays valid.
    await load(connectionA, "ventas", sales([1, "norte", 100]));
    const dataset = await newDataset("Ventas", connectionA, "select * from ventas");
    await run(ana, dataset);
    expect((await run(ana, dataset)).origin).toBe("cache");
    await load(connectionB, "otra", sales([1, "sur", 1]));
    expect((await run(ana, dataset)).origin).toBe("cache");
    // And a new table of A does change the key: it can read it.
    await load(connectionA, "otra_de_a", sales([1, "sur", 1]));
    expect((await run(ana, dataset)).origin).toBe("source");
  });

  it("una carga que no llegó a marcarse lista no deja servir lo viejo después de cambiar la tabla", async () => {
    // What `materialize` leaves if it fails (or dies) between changing the table and marking the
    // row as ready: the row in `loading` with the number of that load, and the table already
    // changed. Nobody takes it up by itself, and for an hour nobody can reload or remove that table
    // (integration review).
    await load(connectionA, "ventas", sales([1, "norte", 100]));
    const dataset = await newDataset("Ventas", connectionA, "select * from ventas order by id");
    expect((await run(ana, dataset)).origin).toBe("source");
    expect((await run(ana, dataset)).origin).toBe("cache");

    await db.execute(sql`
      update materialization
         set status = 'loading', load_id = gen_random_uuid(), load_started_at = now()
       where workspace_id = ${workspaceId} and table_name = 'ventas'`);
    // While the row says it is loading, what is queried is not saved.
    const during = await run(ana, dataset);
    expect(during.origin).toBe("source");
    expect(ids(during)).toEqual([1]);

    await store.replaceTable({
      workspaceId,
      connectionId: connectionA,
      table: "ventas",
      columns: [
        { name: "id", type: "integer" },
        { name: "region", type: "text" },
        { name: "monto", type: "integer" },
      ],
      rows: [[[9, "sur", 900]]],
    });
    const after = await run(ana, dataset);
    expect(after.origin).toBe("source");
    expect(ids(after)).toEqual([9]);
    expect(amounts(after)).toEqual([900]);
  });

  for (const background of [false, true]) {
    const path = background ? "por la cola" : "directo";
    it(`${path}: lo que se calculó mientras cambió lo cargado no se guarda; quitar la tabla después no lo revive`, async () => {
      // Removing a table makes the fingerprint return to a value it already had (the row
      // disappears). If a whole load falls between reading the fingerprint and reading the data,
      // what was calculated sees the new table but stays under the previous fingerprint; on
      // removing it, that fingerprint is built again (integration review).
      await load(connectionA, "ventas", sales([1, "norte", 100]));
      const dataset = await newDataset("Ventas", connectionA, "select * from ventas order by id");
      const listed = await listFiles(deps, ana, { workspaceId, connectionId: connectionA });
      const removeVentas = async () => {
        const overview = await listFiles(deps, ana, { workspaceId, connectionId: connectionA });
        const table = overview.tables.find((entry) => entry.table === "ventas");
        if (table === undefined) throw new Error("the table is not listed");
        await removeTable(deps, ana, {
          workspaceId,
          connectionId: connectionA,
          materializationId: table.id,
        });
      };
      expect(listed.tables).toHaveLength(1);
      await removeVentas();

      // The load falls just before the query opens its session in the store.
      let loadFirst = true;
      queryDeps = {
        ...queryDeps,
        store: {
          ...store,
          openSession: async (id, options) => {
            if (loadFirst) {
              loadFirst = false;
              await load(connectionA, "ventas", sales([7, "sur", 70]));
            }
            return store.openSession(id, options);
          },
        },
      };
      const request = { ...published(dataset), ...(background ? { background: true } : {}) };
      const during = await runQuery(queryDeps, ana, workspaceId, request);
      expect(during.origin).toBe("source");
      expect(ids(during)).toEqual([7]);

      await removeVentas();
      let error: unknown;
      try {
        await runQuery(queryDeps, ana, workspaceId, request);
      } catch (caught) {
        error = caught;
      }
      // Without the table, it fails as without cache: that of the removed table is not delivered.
      expect(isAppError(error)).toBe(true);
    });
  }

  it("la huella de lo cargado es de la conexión: otra del espacio, u otro espacio, no la mueven", async () => {
    const mine = { workspaceId, connectionId: connectionA };
    const theirs = { workspaceId, connectionId: connectionB };
    await load(connectionA, "ventas", sales([1, "norte", 100]));
    const before = await storeStamp(db, mine);
    expect(before).not.toBeNull();
    expect(await storeStamp(db, mine)).toBe(before);

    // What B loads changes its own, not A's.
    await load(connectionB, "metas", sales([1, "norte", 50]));
    expect(await storeStamp(db, mine)).toBe(before);
    expect(await storeStamp(db, theirs)).not.toBe(before);
    // A load in progress in B leaves B without a fingerprint, not A.
    await db.execute(sql`
      update materialization
         set status = 'loading', load_id = gen_random_uuid(), load_started_at = now()
       where workspace_id = ${workspaceId} and connection_id = ${connectionB}`);
    expect(await storeStamp(db, theirs)).toBeNull();
    expect(await storeStamp(db, mine)).toBe(before);

    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    expect(await storeStamp(db, { workspaceId: other, connectionId: connectionA })).not.toBe(
      before,
    );
    expect(await storeStamp(db, mine)).toBe(before);

    await load(connectionA, "ventas", sales([2, "sur", 5]));
    expect(await storeStamp(db, mine)).not.toBe(before);
  });
});

describe("el acceso a datos sigue mandando sobre los archivos", () => {
  it("quien ve el norte no recibe lo que guardó quien lo ve todo, también tras recargar", async () => {
    await load(connectionA, "ventas", sales([1, "norte", 100], [2, "sur", 200]));
    const dataset = await newDataset("Ventas por región", connectionA, "select * from ventas");
    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: region.id,
      subject: { userId: ana.userId },
      grant: { all: true },
    });
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: region.id,
      subject: { userId: beto.userId },
      grant: { all: false, values: ["norte"] },
    });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: dataset,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });

    expect(ids(await run(ana, dataset))).toEqual([1, 2]);
    const beto1 = await run(beto, dataset);
    expect(beto1.origin).toBe("source");
    expect(ids(beto1)).toEqual([1]);
    expect((await run(beto, dataset)).origin).toBe("cache");

    await load(connectionA, "ventas", sales([5, "norte", 1], [6, "sur", 2], [7, "norte", 3]));
    expect(ids(await run(beto, dataset))).toEqual([5, 7]);
    expect(ids(await run(ana, dataset))).toEqual([5, 6, 7]);
  });
});

describe("el precalentado de un dataset de archivos", () => {
  it("lo que carga otra conexión no lo vuelve a calcular; lo que carga la suya, sí", async () => {
    await load(connectionA, "ventas", sales([1, "norte", 100]));
    const dataset = await newDataset("Ventas", connectionA, "select * from ventas order by id");
    await setDatasetPrewarm(
      { db, installation: { kind: "none" } },
      ana,
      { workspaceId, datasetId: dataset },
      true,
    );
    // Each turn, a little after the previous one: the dataset touches again each minute.
    let minutes = 0;
    const warm = () => {
      minutes += 2;
      return runPrewarm(queryDeps, { now: new Date(Date.now() + minutes * 60_000) });
    };
    expect(await warm()).toMatchObject({ checked: 1, warmed: 1, fresh: 0, failed: 0 });
    expect(await warm()).toMatchObject({ checked: 1, warmed: 0, fresh: 1 });

    // B loads a table: it is out of A's reach, so what A saved stays valid.
    await load(connectionB, "metas", sales([1, "norte", 50]));
    expect(await warm()).toMatchObject({ checked: 1, warmed: 0, fresh: 1 });

    // A reloads its own: it has to be calculated again, and the new is what is delivered.
    await load(connectionA, "ventas", sales([2, "sur", 200]));
    expect(await warm()).toMatchObject({ checked: 1, warmed: 1, fresh: 0 });
    const served = await run(ana, dataset);
    expect(served.origin).toBe("cache");
    expect(ids(served)).toEqual([2]);
  });
});
