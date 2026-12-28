/**
 * Cargar una colección de MongoDB al almacén, consultarla con SQL desde un dataset y refrescarla a
 * mano (tarea 5 de F1b, ADR 0278), por el mismo camino que un recurso de una API (ADR 0091) y sin nada
 * propio de MongoDB en la app. Contra un MongoDB, la base y el almacén de verdad. Los pedidos, las
 * regiones y las personas son inventados.
 *
 * Lo que se prueba, y sobre todo lo que el refresco supone que no pasa: que aparezca un campo que no
 * estaba, que un valor cambie de tipo, que la colección desaparezca, que la fuente deje de reconocer
 * la credencial. En cada caso la carga anterior queda entera. Y que la contraseña no llegue a ningún
 * lado.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMongodbConnector, MONGODB_MANIFEST } from "@mixto/connector-mongodb";
import {
  BSON,
  createMongodbTestDatabase,
  type TestDatabase as MongodbTestDatabase,
} from "@mixto/connector-mongodb/testing";
import { createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { serviceSuite } from "@mixto/connectors/testing/services";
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
import {
  auditLog,
  closeDatabase,
  createDatabase,
  type Database,
  materialization,
  queryRun,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createPostgresMaterializationStore,
  createResultCache,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatasetCachePolicy } from "./cache-settings";
import { createConnection, testConnection } from "./connections";
import { readsByOptions, toResourceForm } from "./connector-form";
import { createDataset, saveVersion } from "./datasets";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import {
  listResourceTables,
  loadResource,
  previewResource,
  type ResourceDeps,
  refreshResource,
} from "./resource-load";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy, roomyTestGuard } from "./test-helpers";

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

// ── Los pedidos ────────────────────────────────────────────────────────────────────────

/** Un pedido como lo guarda una aplicación: con su cliente y sus líneas adentro. */
const order = (id: number, region: string, total: number, client: string, commune?: string) => ({
  _id: id,
  region,
  total,
  cliente: {
    nombre: client,
    ...(commune === undefined ? {} : { direccion: { comuna: commune } }),
  },
  lineas: [{ sku: `A-${id}`, cantidad: id }],
  creado: new Date(`2026-05-0${id}T12:00:00Z`),
});
const ORDERS = [
  order(1, "norte", 100, "Ana Ruiz", "Ovalle"),
  order(2, "sur", 200, "Beto Gil"),
  order(3, "norte", 300, "Carla Paz", "Salamanca"),
  order(4, "centro", 400, "Dani Soto"),
  order(5, "sur", 500, "Eli Mora", "Frutillar"),
];
const BY_ID = `select _id, region, total from pedidos order by _id`;

serviceSuite("mongodb", ["TEST_MONGODB_URL"], "una colección de MongoDB en la app", () => {
  let source: MongodbTestDatabase;
  let t: TestDatabase;
  let db: Database;
  let store: PostgresMaterializationStore;
  let folder: string;
  let deps: ResourceDeps;
  let queryDeps: QueryRunDeps;
  let workspaceId: string;
  let ana: Actor;
  let viewer: Actor;
  let connectionId: string;
  let logLines: string[];
  const roles = new Set<string>();

  const orders = () =>
    source.admin.collection<{ _id: number; [field: string]: unknown }>("pedidos");
  /** Cambia lo que guarda la colección, como lo haría la aplicación dueña de los datos. */
  async function setOrders(documents: readonly { _id: number }[]): Promise<void> {
    await orders().deleteMany({});
    await orders().insertMany([...documents]);
  }

  beforeAll(async () => {
    source = await createMongodbTestDatabase();
    t = await createTestDatabase();
    db = t.db;
    store = createPostgresMaterializationStore({
      pool: db.$client,
      databaseUrl: t.url,
      roleSecret: new Uint8Array(randomBytes(32)),
      readerPoolMax: 2,
      logger: createLogger({ sink: () => {} }),
    });
    folder = await mkdtemp(join(tmpdir(), "mixto-mongodb-"));
  });

  afterAll(async () => {
    await source?.drop();
    await store?.close();
    await t?.drop();
    const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
    for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
    await closeDatabase(admin);
    await rm(folder, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.execute(sql`truncate cache_entry`);
    await setOrders(ORDERS);
    logLines = [];
    const registry = createConnectorRegistry();
    registry.register(createMongodbConnector());
    const logger = createLogger({ sink: (line) => logLines.push(line) });
    const network = createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY, timeoutMs: 5_000 });
    deps = {
      db,
      box,
      registry,
      network,
      logger,
      store,
      limits: { maxRows: 1_000_000, maxBytesRead: 50 * 1024 * 1024 },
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
    const member = async (name: string, role: string) =>
      addMember(
        db,
        workspaceId,
        (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id,
        role,
      );
    ana = await member("ana", OWNER_ROLE);
    viewer = await member("vera", "viewer");
    connectionId = await connect("Base de pedidos");
  });

  /** Una conexión al servidor de la prueba. El rol de lectura del almacén se borra al final. */
  async function connect(name: string, config: Record<string, unknown> = { ...source.reader }) {
    const created = await createConnection(roomy(deps), ana, {
      workspaceId,
      name,
      connectorId: MONGODB_MANIFEST.id,
      config,
    });
    roles.add((await store.placeOf({ workspaceId, connectionId: created.id })).role);
    return created.id;
  }

  const target = () => ({ workspaceId, connectionId });
  const OPTIONS = { collection: "pedidos" };

  /** Carga como la pantalla: mira antes y fija el tipo de todas las columnas que se vieron. */
  async function load(
    options: Record<string, unknown> = {},
    corrected: Record<string, string> = {},
  ) {
    const all = { ...OPTIONS, ...options };
    const preview = await previewResource(deps, ana, { ...target(), options: all });
    const seen = Object.fromEntries(preview.columns.map((column) => [column.name, column.type]));
    return loadResource(deps, ana, {
      ...target(),
      table: "pedidos",
      options: all,
      typeOverrides: { ...seen, ...corrected },
    });
  }

  const refresh = (id: string, actor = ana) =>
    refreshResource(deps, actor, { ...target(), materializationId: id });

  async function appFailure(run: Promise<unknown>) {
    const error = await run.then(
      () => {
        throw new Error("It was expected to fail");
      },
      (caught: unknown) => caught,
    );
    if (!isAppError(error)) throw error;
    return error;
  }

  async function newDataset(
    name: string,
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

  const run = (actor: Actor, datasetId: string) =>
    runQuery(queryDeps, actor, workspaceId, {
      target: { kind: "dataset", datasetId, source: "published" },
      params: {},
      origin: "editor",
    });
  const ids = (result: { rows: readonly (readonly unknown[])[] }) =>
    result.rows.map((row) => row[0]);

  // ── Cargar y consultar ─────────────────────────────────────────────────────────────────

  it("la pantalla de recursos sale del manifiesto", () => {
    expect(readsByOptions(MONGODB_MANIFEST)).toBe(true);
    expect(toResourceForm(MONGODB_MANIFEST, "es")?.fields.map((field) => field.key)).toEqual([
      "collection",
      "filter",
      "flattenDepth",
      "sampleDocuments",
      "newFields",
    ]);
  });

  it("la vista previa muestra las columnas de los documentos anidados sin cargar nada", async () => {
    const preview = await previewResource(deps, ana, { ...target(), options: OPTIONS });
    expect(preview.columns.map((column) => `${column.name}:${column.type}`)).toEqual([
      "_id:integer",
      "region:text",
      "total:integer",
      "cliente.nombre:text",
      "cliente.direccion.comuna:text",
      "lineas:json",
      "creado:datetime",
    ]);
    expect(preview.rows).toHaveLength(5);
    expect(await db.select().from(materialization)).toEqual([]);
  });

  it("una colección con documentos anidados se carga y se consulta con SQL", async () => {
    const table = await load({}, { total: "decimal" });
    expect(table).toMatchObject({ table: "pedidos", status: "ready", rowCount: 5, error: null });
    const dataset = await newDataset(
      "Por región",
      `select region, count(*) as n, sum(total) as total, min("cliente.nombre") as primero,
            max("cliente.direccion.comuna") as comuna, sum((lineas -> 0 ->> 'cantidad')::int) as unidades
       from pedidos where creado >= '2026-05-02' group by region order by region`,
    );
    const result = await run(ana, dataset);
    expect(
      result.rows.map((row) => row.map((value) => (value === null ? null : String(value)))),
    ).toEqual([
      ["centro", "1", "400", "Dani Soto", null, "4"],
      ["norte", "1", "300", "Carla Paz", "Salamanca", "3"],
      ["sur", "2", "700", "Beto Gil", "Frutillar", "7"],
    ]);
  });

  it("la condición deja afuera lo que no cumple", async () => {
    const table = await load({ filter: '{"region": "sur", "total": {"$gte": 300}}' });
    expect(table.rowCount).toBe(1);
  });

  it("quien no administra conexiones no ve ni carga nada", async () => {
    const preview = previewResource(deps, viewer, { ...target(), options: OPTIONS });
    expect((await appFailure(preview)).code).toBe("forbidden");
    const loading = loadResource(deps, viewer, {
      ...target(),
      table: "pedidos",
      options: OPTIONS,
      typeOverrides: {},
    });
    expect((await appFailure(loading)).code).toBe("forbidden");
  });

  // ── Refrescar ──────────────────────────────────────────────────────────────────────────

  it("refrescar trae lo nuevo a la misma tabla, y la caché del dataset no entrega lo viejo", async () => {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID);
    expect(ids(await run(ana, dataset))).toEqual([1, 2, 3, 4, 5]);
    await orders().updateOne({ _id: 1 }, { $set: { total: 111 } });
    await orders().deleteOne({ _id: 5 });
    await orders().insertOne(order(6, "este", 600, "Fede Luna"));
    expect(await refresh(loaded.id)).toMatchObject({ id: loaded.id, status: "ready", rowCount: 5 });
    const result = await run(ana, dataset);
    expect(ids(result)).toEqual([1, 2, 3, 4, 6]);
    expect(Number(result.rows[0]?.[2])).toBe(111);
  });

  it("un campo nuevo aparece como columna al refrescar", async () => {
    const loaded = await load();
    await orders().updateOne({ _id: 5 }, { $set: { "cliente.correo": "eli@ejemplo.test" } });
    const refreshed = await refresh(loaded.id);
    expect(refreshed.columns.map((column) => column.name)).toContain("cliente.correo");
  });

  it("un campo que hoy nadie trae conserva su columna: lo que ya se consulta no se rompe", async () => {
    const loaded = await load();
    await orders().updateMany({}, { $unset: { region: "" } });
    await refresh(loaded.id);
    const dataset = await newDataset("Pedidos", BY_ID, null);
    expect((await run(ana, dataset)).rows.map((row) => row[1])).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  // ── Una falla ──────────────────────────────────────────────────────────────────────────

  describe("un refresco que falla deja la carga anterior entera", () => {
    async function failsLike(
      breakIt: () => Promise<unknown>,
      errorClass: string,
      options: Record<string, unknown> = {},
    ): Promise<void> {
      const loaded = await load(options);
      const dataset = await newDataset("Pedidos", BY_ID, null);
      const before = (await run(ana, dataset)).rows;
      await breakIt();
      const failure = await appFailure(refresh(loaded.id));
      expect(failure).toMatchObject({ code: "source_error", details: { errorClass } });
      expect((await run(ana, dataset)).rows).toEqual(before);
      expect((await listResourceTables(deps, ana, target())).tables[0]).toMatchObject({
        rowCount: 5,
      });

      // Cuando la fuente se arregla, el refresco siguiente funciona y limpia el error.
      await setOrders(ORDERS);
      expect(await refresh(loaded.id)).toMatchObject({ status: "ready", rowCount: 5, error: null });
    }

    it("un valor que ya no calza con el tipo de su columna", async () => {
      await failsLike(
        () => orders().updateOne({ _id: 5 }, { $set: { total: "quinientos" } }),
        "configuration",
      );
    });

    it.each([
      ["un entero largo", BSON.Long.fromString("9007199254740993")],
      ["un decimal", BSON.Decimal128.fromString("1234567890123456789.123456789012345")],
    ])("%s que perdería cifras en una columna flotante", async (_name, total) => {
      await orders().updateMany({}, { $set: { total: 1.5 } });
      await failsLike(() => orders().updateOne({ _id: 5 }, { $set: { total } }), "configuration");
    });

    it("un campo que no estaba en los documentos que se miran", async () => {
      // Se miran el primero y el último: el que cambia está al medio.
      await failsLike(
        () => orders().updateOne({ _id: 3 }, { $set: { nuevo: true } }),
        "configuration",
        { sampleDocuments: 2 },
      );
    });

    it("la colección desaparece", async () => {
      await failsLike(() => orders().drop(), "configuration");
    });

    it("la fuente deja de reconocer la credencial", async () => {
      const { user, password } = source.reader;
      const loaded = await load();
      await source.admin.command({ updateUser: user, pwd: randomBytes(12).toString("hex") });
      try {
        const failure = await appFailure(refresh(loaded.id));
        expect(failure).toMatchObject({
          code: "source_error",
          details: { errorClass: "authentication" },
        });
      } finally {
        await source.admin.command({ updateUser: user, pwd: password });
      }
      expect((await listResourceTables(deps, ana, target())).tables[0]).toMatchObject({
        rowCount: 5,
      });
      expect(await refresh(loaded.id)).toMatchObject({ status: "ready", error: null });
    });
  });

  // ── La credencial ──────────────────────────────────────────────────────────────────────

  it("la prueba de conexión advierte cuando la cuenta puede escribir", async () => {
    const testOf = (id: string) =>
      testConnection({ ...deps, testGuard: roomyTestGuard(db) }, ana, {
        workspaceId,
        connectionId: id,
      });
    expect(await testOf(connectionId)).toMatchObject({ ok: true, writeAccess: "not_detected" });
    const writer = await connect("Con cuenta que escribe", { ...source.writer });
    expect(await testOf(writer)).toMatchObject({ ok: true, writeAccess: "detected" });
  });

  it("la contraseña no aparece en respuestas, errores, auditoría, historial ni registro", async () => {
    const kept: unknown[] = [];
    const loaded = await load();
    kept.push(loaded, await listResourceTables(deps, ana, target()));
    kept.push(await run(ana, await newDataset("Pedidos", BY_ID, null)));
    await orders().drop();
    const failure = await appFailure(refresh(loaded.id));
    kept.push({ code: failure.code, message: failure.message, details: failure.details });
    for (const table of [materialization, auditLog, queryRun])
      kept.push(await db.select().from(table));
    kept.push(logLines);
    const text = JSON.stringify(kept);
    expect(text).toContain("pedidos");
    expect(text).not.toContain(String(source.reader.password));
  });
});
