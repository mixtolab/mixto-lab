/**
 * La caché de resultados (tarea 10, ADR 0041) sobre las conexiones de archivos (tarea 17, ADR 0040):
 * sus filas viven en el almacén de materialización, y una consulta sobre el almacén ve solo las
 * tablas de su conexión (ADR 0064). Lo que se prueba es que recargar una tabla de la conexión,
 * quitarla o cargar otra cambia lo que entrega la caché desde la consulta siguiente (nunca sale lo
 * viejo), y que lo que carga otra conexión no la toca: no puede leerlo. Las ventas y las personas
 * son inventadas.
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
/** Edita datasets pero solo ve el norte. */
let beto: Actor;
/** Dos conexiones de archivos del mismo espacio: sus tablas viven juntas en el almacén. */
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

/** Sube un archivo a una conexión y lo carga en una tabla (si ya existía, dice que la reemplaza). */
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
  // El rol de lectura de cada conexión es del servidor entero: se borra al final.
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

    // Recargar la misma tabla con otros datos.
    await load(connectionA, "ventas", sales([10, "norte", 7], [11, "centro", 9]));
    const reloaded = await run(ana, dataset);
    expect(reloaded.origin).toBe("source");
    expect(ids(reloaded)).toEqual([10, 11]);
    expect(amounts(reloaded)).toEqual([7, 9]);
    // Y lo nuevo sí se guarda.
    const again = await run(ana, dataset);
    expect(again.origin).toBe("cache");
    expect(ids(again)).toEqual([10, 11]);
  });

  it("una recarga hecha por una instancia con el formato anterior no deja en la caché la carga de antes", async () => {
    // Durante una actualización sin detener todo, una instancia con el código anterior carga en
    // el esquema del espacio (ADR 0064). Lo que entrega la consulta siguiente, y lo que guarda la
    // caché bajo la huella nueva, tiene que ser esa carga y no la que ya estaba en la conexión.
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
    // Antes del ADR 0064 el almacén era uno por espacio y esto corría. Ahora la tabla de B no está
    // en el lugar de A: la base no la encuentra, y por eso lo que cargue B no puede cambiar lo que
    // entrega una consulta de A.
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
    // No quedó nada guardado de la primera vez, y la segunda falla igual.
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
    // Antes del ADR 0064 una consulta sobre el almacén podía leer cualquier tabla del espacio, y
    // cargar una cambiaba la llave de todas. Ahora lo que carga B no está al alcance de A (la
    // prueba de arriba): lo guardado de A sigue valiendo.
    await load(connectionA, "ventas", sales([1, "norte", 100]));
    const dataset = await newDataset("Ventas", connectionA, "select * from ventas");
    await run(ana, dataset);
    expect((await run(ana, dataset)).origin).toBe("cache");
    await load(connectionB, "otra", sales([1, "sur", 1]));
    expect((await run(ana, dataset)).origin).toBe("cache");
    // Y una tabla nueva de A sí cambia la llave: puede leerla.
    await load(connectionA, "otra_de_a", sales([1, "sur", 1]));
    expect((await run(ana, dataset)).origin).toBe("source");
  });

  it("una carga que no llegó a marcarse lista no deja servir lo viejo después de cambiar la tabla", async () => {
    // Lo que deja `materialize` si falla (o muere) entre cambiar la tabla y marcar la fila como
    // lista: la fila en `loading` con el número de esa carga, y la tabla ya cambiada. Nadie la
    // retoma sola, y por una hora nadie puede recargar ni quitar esa tabla (revisión de la
    // integración).
    await load(connectionA, "ventas", sales([1, "norte", 100]));
    const dataset = await newDataset("Ventas", connectionA, "select * from ventas order by id");
    expect((await run(ana, dataset)).origin).toBe("source");
    expect((await run(ana, dataset)).origin).toBe("cache");

    await db.execute(sql`
      update materialization
         set status = 'loading', load_id = gen_random_uuid(), load_started_at = now()
       where workspace_id = ${workspaceId} and table_name = 'ventas'`);
    // Mientras la fila dice que se está cargando, lo que se consulta no se guarda.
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
      // Quitar una tabla hace que la huella vuelva a un valor que ya tuvo (la fila desaparece).
      // Si una carga entera cae entre leer la huella y leer los datos, lo calculado ve la tabla
      // nueva pero queda bajo la huella de antes; al quitarla, esa huella vuelve a armarse
      // (revisión de la integración).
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

      // La carga cae justo antes de que la consulta abra su sesión en el almacén.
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
      // Sin la tabla, falla como sin caché: no se entrega lo de la tabla quitada.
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

    // Lo que carga B cambia la suya, no la de A.
    await load(connectionB, "metas", sales([1, "norte", 50]));
    expect(await storeStamp(db, mine)).toBe(before);
    expect(await storeStamp(db, theirs)).not.toBe(before);
    // Una carga en curso en B deja sin huella a B, no a A.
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
    // Cada vuelta, un poco después de la anterior: el dataset vuelve a tocar cada minuto.
    let minutes = 0;
    const warm = () => {
      minutes += 2;
      return runPrewarm(queryDeps, { now: new Date(Date.now() + minutes * 60_000) });
    };
    expect(await warm()).toMatchObject({ checked: 1, warmed: 1, fresh: 0, failed: 0 });
    expect(await warm()).toMatchObject({ checked: 1, warmed: 0, fresh: 1 });

    // B carga una tabla: no está al alcance de A, así que lo guardado de A sigue valiendo.
    await load(connectionB, "metas", sales([1, "norte", 50]));
    expect(await warm()).toMatchObject({ checked: 1, warmed: 0, fresh: 1 });

    // A recarga la suya: hay que calcular de nuevo, y lo nuevo es lo que se entrega.
    await load(connectionA, "ventas", sales([2, "sur", 200]));
    expect(await warm()).toMatchObject({ checked: 1, warmed: 1, fresh: 0 });
    const served = await run(ana, dataset);
    expect(served.origin).toBe("cache");
    expect(ids(served)).toEqual([2]);
  });
});
