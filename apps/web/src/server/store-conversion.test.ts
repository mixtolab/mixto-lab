/**
 * La tarea de la cola que deja atrás el formato anterior del almacén (ADR 0064), con la base y el
 * almacén de verdad: pasa las tablas de un espacio a la conexión que las cargó, avisa una sola vez
 * de los datasets que nombran tablas de otra conexión, no borra ni cambia ninguno, y la pantalla
 * recibe el motivo de la falla. Si una instancia con el código anterior reaparece en un espacio
 * ya retirado, la tarea termina con error y no toca nada. Las cifras y los nombres son inventados.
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
    // Un nombre con mayúsculas o espacios solo se escribe entre comillas.
    expect(namesTable("select * from ventas 2024", "Ventas 2024")).toBe(false);
    expect(namesTable('select * from "di""cho"', 'di"cho')).toBe(true);
    expect(namesTable("select * from a$b", "a$b")).toBe(true);
    expect(namesTable("select * from ab", "a$b")).toBe(false);
    // Fuera de ASCII también se escribe sin comillas: la base solo baja las letras ASCII.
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
    // El lugar del espacio, como lo dejó la app antes del ADR 0064.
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
    // En A: uno que junta su tabla con la de B, y otro que lee solo lo suyo.
    const joined = await newDataset(
      a,
      "Ventas contra metas",
      "select v.n, m.n as meta from ventas v join metas m on m.n = v.n order by v.n",
    );
    await publish(joined);
    const own = await newDataset(a, "Ventas", "select n from ventas order by n");
    await publish(own);
    // En B: lo publicado lee lo suyo, pero un borrador nombra la tabla de A.
    const drafted = await newDataset(b, "Metas", "select n from metas");
    await publish(drafted);
    await db.execute(
      sql`update dataset_draft set query_text = 'select n from ventas' where dataset_id = ${drafted}`,
    );
    // En la conexión de SQL, el mismo nombre es una tabla de su base: no cuenta.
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

    // Otra vuelta: ya no queda nada del formato anterior, y no se avisa de nuevo.
    expect(await convertSharedStore({ db, legacy, registry, logger })).toMatchObject({
      workspaces: 0,
      splitDatasets: 0,
    });
    expect(warned()).toEqual([joined, drafted].sort());

    // Ningún dataset se borró ni cambió de conexión.
    const kept = await db
      .select({ id: dataset.id, connectionId: dataset.connectionId })
      .from(dataset)
      .where(inArray(dataset.id, [joined, own, drafted, elsewhere]));
    expect(kept).toHaveLength(4);
    expect(kept.find((row) => row.id === joined)?.connectionId).toBe(a);

    // El que lee lo suyo corre con sus filas; el partido falla con su motivo.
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
    // La fila de la cuenta de cada tabla sigue diciendo de qué conexión es.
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

    // La primera vuelta convierte y retira, sin error.
    await runJob();
    expect(logged("materialization.convert_swept")).toMatchObject([
      { moved: 1, retired: 1, reappeared: 0, failed: 0 },
    ]);

    // Una instancia con el código anterior, que no se detuvo, vuelve a cargar "ventas".
    roles.add(await loadWithLegacyFormat(db, store, owner, "ventas", 5));

    // La tarea termina con error, con el motivo: la cola deja la corrida fallida y la anota
    // (`jobs.run_failed`). En el registro queda el espacio y lo que se vio.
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
    // Ninguna de las dos copias se tocó, y la tarea lo sigue diciendo en cada vuelta.
    expect(await rowsIn(legacy.schema)).toEqual({ n: 5 });
    expect(await rowsIn(place.schema)).toEqual({ n: 3 });
    await expect(runJob()).rejects.toMatchObject({ details: { reason: "legacy_reappeared" } });
    expect(logged("materialization.legacy_reappeared")).toHaveLength(2);
    expect(await rowsIn(legacy.schema)).toEqual({ n: 5 });
    expect(await rowsIn(place.schema)).toEqual({ n: 3 });
  });
});
