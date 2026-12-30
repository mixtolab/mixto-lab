/**
 * The queue task that leaves behind the previous store format (ADR 0064), with the real database
 * and store: it moves the tables of a workspace to the connection that loaded them, warns only once
 * of the datasets that name tables of another connection, does not delete or change any, and the
 * screen receives the reason for the failure. If an instance with the previous code reappears in an
 * already retired workspace, the task ends with error and touches nothing. The figures and names
 * are made up.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesConnector } from "@mixto/connector-files";
import { createConnectorRegistry } from "@mixto/connectors";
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
import { closeDatabase, createDatabase, type Database, dataset } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createMemoryCache,
  createPostgresMaterializationStore,
  type FileStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { buildLegacyLayout, loadWithLegacyFormat } from "@mixto/platform/testing";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { createDataset, saveVersion } from "./datasets";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import {
  convertSharedStore,
  namesTable,
  STORE_CONVERSION_KIND,
  splitDatasetsOf,
} from "./store-conversion";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { appJobsOf } from "./tick";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
const roles = new Set<string>();
const registry = createConnectorRegistry();
registry.register(createFilesConnector());
registry.register(createMemorySqlConnector([]));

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
  folder = await mkdtemp(join(tmpdir(), "mixto-conversion-"));
  files = createDiskFileStore(folder);
});

afterAll(async () => {
  await store?.close();
  await t?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
});

describe("si una consulta nombra una tabla", () => {
  it("la reconoce con comillas tal cual, y sin comillas como palabra entera", () => {
    expect(namesTable("select * from ventas", "ventas")).toBe(true);
    expect(namesTable("SELECT * FROM Ventas v", "ventas")).toBe(true);
    expect(namesTable('select * from "ventas"', "ventas")).toBe(true);
    expect(namesTable("select * from x join ventas_2024 on true", "ventas")).toBe(false);
    expect(namesTable("select ventas_total from x", "ventas")).toBe(false);
    expect(namesTable('select * from "Ventas 2024"', "Ventas 2024")).toBe(true);
    // A name with upper case or spaces is only written between quotes.
    expect(namesTable("select * from ventas 2024", "Ventas 2024")).toBe(false);
    expect(namesTable('select * from "di""cho"', 'di"cho')).toBe(true);
    expect(namesTable("select * from a$b", "a$b")).toBe(true);
    expect(namesTable("select * from ab", "a$b")).toBe(false);
    // Outside ASCII it is also written without quotes: the database only lowers ASCII letters.
    expect(namesTable("select * from años", "años")).toBe(true);
    expect(namesTable("select * from AÑOS", "aÑos")).toBe(true);
    expect(namesTable("select * from añosx join xaños on true", "años")).toBe(false);
    expect(namesTable("select * from ventas_ñ", "ventas")).toBe(false);
    expect(namesTable("select * from 2024ventas", "2024ventas")).toBe(false);
  });
});

describe("la tarea que deja atrás el formato anterior", () => {
  it("pasa las tablas, avisa una vez de los datasets partidos, y no borra ninguno", async () => {
    const workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const ana: Actor = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `ana-${uuidv7()}@ejemplo.test`)).id,
      OWNER_ROLE,
    );
    const deps = {
      db,
      box,
      registry,
      network: createTestContext().network,
      logger: createLogger({ sink: () => {} }),
      store,
    };
    const connect = async (name: string, connectorId: string, config: Record<string, unknown>) =>
      (await createConnection(roomy(deps), ana, { workspaceId, name, connectorId, config })).id;
    const a = await connect("Ventas", "files", {});
    const b = await connect("Metas", "files", {});
    const tienda = await connect("Tienda", "memory-sql", {
      host: "tienda.ejemplo.test",
      port: 7000,
      user: "lectora",
      password: "clave-1234",
    });
    for (const connectionId of [a, b]) {
      roles.add((await store.placeOf({ workspaceId, connectionId })).role);
    }
    // The workspace place, as the app left it before ADR 0064.
    roles.add(
      await buildLegacyLayout(db, store, workspaceId, [
        { name: "ventas", owner: { workspaceId, connectionId: a }, rows: 3 },
        { name: "metas", owner: { workspaceId, connectionId: b }, rows: 2 },
      ]),
    );

    const newDataset = async (connectionId: string, name: string, query: string) =>
      (
        await createDataset({ db }, ana, {
          workspaceId,
          connectionId,
          name,
          query,
          definition: { parameters: [], columns: [], references: [], summaryOf: null },
        })
      ).id;
    const publish = (datasetId: string) =>
      saveVersion({ db }, ana, { workspaceId, datasetId, publish: true });
    // In A: one that joins its table with B's, and another that reads only its own.
    const joined = await newDataset(
      a,
      "Ventas contra metas",
      "select v.n, m.n as meta from ventas v join metas m on m.n = v.n order by v.n",
    );
    await publish(joined);
    const own = await newDataset(a, "Ventas", "select n from ventas order by n");
    await publish(own);
    // In B: the published one reads its own, but a draft names A's table.
    const drafted = await newDataset(b, "Metas", "select n from metas");
    await publish(drafted);
    await db.execute(
      sql`update dataset_draft set query_text = 'select n from ventas' where dataset_id = ${drafted}`,
    );
    // On the SQL connection, the same name is a table of its database: it does not count.
    const elsewhere = await newDataset(tienda, "Metas de la tienda", "select * from metas");

    expect(
      (await splitDatasetsOf({ db, registry }, workspaceId)).map((each) => each.datasetId).sort(),
    ).toEqual([joined, drafted].sort());

    const lines: Record<string, unknown>[] = [];
    const logger = createLogger({ sink: (line) => lines.push(JSON.parse(line)) });
    const legacy = store.legacy;
    const first = await convertSharedStore({ db, legacy, registry, logger });
    expect(first).toEqual({
      workspaces: 1,
      moved: 2,
      replaced: 0,
      unsettled: 0,
      retired: 1,
      pending: 0,
      reappeared: 0,
      failed: 0,
      splitDatasets: 2,
    });
    const warned = () =>
      lines
        .filter((line) => line.msg === "materialization.dataset_split")
        .map((line) => line.datasetId)
        .sort();
    expect(warned()).toEqual([joined, drafted].sort());
    expect(
      lines.find(
        (line) => line.datasetId === joined && line.msg === "materialization.dataset_split",
      ),
    ).toMatchObject({ workspaceId, connectionId: a, otherConnections: 1 });

    // Another turn: nothing is left of the previous format, and it does not warn again.
    expect(await convertSharedStore({ db, legacy, registry, logger })).toMatchObject({
      workspaces: 0,
      splitDatasets: 0,
    });
    expect(warned()).toEqual([joined, drafted].sort());

    // No dataset was deleted or changed connection.
    const kept = await db
      .select({ id: dataset.id, connectionId: dataset.connectionId })
      .from(dataset)
      .where(inArray(dataset.id, [joined, own, drafted, elsewhere]));
    expect(kept).toHaveLength(4);
    expect(kept.find((row) => row.id === joined)?.connectionId).toBe(a);

    // The one that reads its own runs with its rows; the split one fails with its reason.
    const queryDeps: QueryRunDeps = {
      ...deps,
      limits: {
        maxRows: 1000,
        timeoutMs: 20_000,
        maxResultBytes: 1_000_000,
        maxBytesRead: 10 ** 9,
      },
      fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
      concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    };
    const run = (datasetId: string) =>
      runQuery(queryDeps, ana, workspaceId, {
        target: { kind: "dataset", datasetId, source: "published" },
        params: {},
        origin: "editor",
      });
    expect((await run(own)).rows).toEqual([[1], [2], [3]]);
    const failure = await run(joined).then(
      () => null,
      (error: unknown) => error,
    );
    expect(isAppError(failure) && failure.details.reason).toBe("table_not_in_connection");
    // The audit row of each table still says which connection it belongs to.
    const owners = await db.execute(
      sql`select table_name, connection_id from materialization where workspace_id = ${workspaceId} order by 1`,
    );
    expect(owners.rows).toEqual([
      { table_name: "metas", connection_id: b },
      { table_name: "ventas", connection_id: a },
    ]);
    expect(await db.select().from(dataset).where(eq(dataset.id, joined))).toHaveLength(1);
  });

  it("si una instancia anterior reaparece en un espacio ya retirado, la tarea termina con error y no toca nada", async () => {
    const workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const ana: Actor = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `ana-${uuidv7()}@ejemplo.test`)).id,
      OWNER_ROLE,
    );
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger({ sink: (line) => lines.push(JSON.parse(line)) });
    const deps = {
      db,
      box,
      registry,
      network: createTestContext().network,
      logger,
      store,
    };
    const owner = {
      workspaceId,
      connectionId: (
        await createConnection(roomy(deps), ana, {
          workspaceId,
          name: "Ventas",
          connectorId: "files",
          config: {},
        })
      ).id,
    };
    const place = await store.placeOf(owner);
    const legacy = await store.legacyPlaceOf(workspaceId);
    roles.add(place.role);
    roles.add(
      await buildLegacyLayout(db, store, workspaceId, [{ name: "ventas", owner, rows: 3 }]),
    );

    const job = appJobsOf(
      () => ({
        ...deps,
        files,
        limits: {
          maxRows: 1000,
          timeoutMs: 20_000,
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
    ).find((entry) => entry.definition.kind === STORE_CONVERSION_KIND);
    if (job === undefined) throw new Error("The conversion job was expected");
    const runJob = () =>
      job.definition.run({
        db,
        now: new Date(),
        signal: new AbortController().signal,
        logger,
        job: { id: uuidv7(), kind: STORE_CONVERSION_KIND, workspaceId: null, payload: null },
      });
    const logged = (msg: string) => lines.filter((line) => line.msg === msg);
    const rowsIn = async (schema: string) =>
      (await db.execute(sql.raw(`select count(*)::int as n from "${schema}"."ventas"`))).rows[0];

    // The first turn converts and retires, without error.
    await runJob();
    expect(logged("materialization.convert_swept")).toMatchObject([
      { moved: 1, retired: 1, reappeared: 0, failed: 0 },
    ]);

    // An instance with the previous code, which did not stop, loads "ventas" again.
    roles.add(await loadWithLegacyFormat(db, store, owner, "ventas", 5));

    // The task ends with error, with the reason: the queue leaves the run failed and notes it
    // (`jobs.run_failed`). The log keeps the workspace and what was seen.
    const failure = await runJob().then(
      () => null,
      (error: unknown) => error,
    );
    expect(isAppError(failure) && failure.details).toEqual({
      reason: "legacy_reappeared",
      workspaces: 1,
    });
    expect(logged("materialization.legacy_reappeared")).toMatchObject([
      { workspaceId, role: true, tables: 1 },
    ]);
    // Neither of the two copies was touched, and the task keeps saying so on each turn.
    expect(await rowsIn(legacy.schema)).toEqual({ n: 5 });
    expect(await rowsIn(place.schema)).toEqual({ n: 3 });
    await expect(runJob()).rejects.toMatchObject({ details: { reason: "legacy_reappeared" } });
    expect(logged("materialization.legacy_reappeared")).toHaveLength(2);
    expect(await rowsIn(legacy.schema)).toEqual({ n: 5 });
    expect(await rowsIn(place.schema)).toEqual({ n: 3 });
  });
});
