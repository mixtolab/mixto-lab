/**
 * Loading an API resource to the store, querying it with SQL from a dataset and refreshing it by
 * hand (task 28 of F1, ADR 0091). Against the simulated service of the reference, with the real
 * database and store. The orders, regions and people are made up.
 *
 * What is tested, and above all what the fix assumes does not happen: that a read is cut halfway (a
 * 500, a value that does not match the type, cancelling, passing a cap), that two refreshes arrive
 * at once, that what is saved can no longer be read, and that a connection secret gets anywhere.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiConnector } from "@mixto/connector-api";
import { type SimulatedService, startSimulatedService } from "@mixto/connector-api/testing";
import { createFilesConnector } from "@mixto/connector-files";
import {
  type ConnectorManifest,
  createConnectorRegistry,
  cursorFromBatches,
  defineConnector,
  SourceError,
  testReport,
} from "@mixto/connectors";
import { conformanceFixture } from "@mixto/connectors/conformance";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { createTestContext } from "@mixto/connectors/testing";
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
  type FileStore,
  MATERIALIZATION_MAX_LOAD_MS,
  materialize,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseLoadEvent } from "@/lib/file-api";
import { setDatasetCachePolicy } from "./cache-settings";
import { createConnection, deleteConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import { streamLoad } from "./file-load-stream";
import { type FileDeps, listFiles, removeTable, startUpload } from "./files";
import { listQueryRuns } from "./query-history";
import { estimateQuery, fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import {
  listResourceTables,
  loadResource,
  previewResource,
  RESOURCE_PREVIEW_TIMEOUT_MS,
  type ResourceDeps,
  refreshResource,
} from "./resource-load";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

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
const CEILING_LIMITS = { maxRows: 1000, maxBatchRows: 100, timeoutMs: 5000 };

// ── The orders service ─────────────────────────────────────────────────────────────────

type Order = Record<string, unknown>;

const order = (id: number, region: string, monto: number, nombre: string): Order => ({
  id,
  region,
  monto,
  estado: id % 2 === 0 ? "abierto" : "cerrado",
  cliente: { nombre },
});

const ORDERS: readonly Order[] = [
  order(1, "norte", 100, "Ana Ruiz"),
  order(2, "sur", 200, "Beto Gil"),
  order(3, "norte", 300, "Carla Paz"),
  order(4, "centro", 400, "Dani Soto"),
  order(5, "sur", 500, "Eli Mora"),
];

/** How `/pedidos` responds: two per page, by page number, and it can be broken. */
interface Orders {
  rows: Order[];
  /** This page responds 500. */
  failAtPage: number | null;
  /** How long each page waits before responding. */
  delayMs: number;
  /** This page waits until it is released. */
  hold: { page: number; until: Promise<void> } | null;
  /** What it wrote in the body of an error: repeats the credential that reached it. */
  echoCredential: boolean;
  /**
   * This page sends its headers and then drips the body without ever finishing it: one byte every
   * few milliseconds, more often than the network inactivity deadline.
   */
  dripAtPage: number | null;
  /** How many responses started to drip, and how many of them saw their connection close. */
  dripsStarted: number;
  dripsClosed: number;
  /** The pages that were asked, in order. */
  pages: number[];
}

const PAGE_SIZE = 2;

function newOrders(): Orders {
  return {
    rows: ORDERS.map((row) => ({ ...row })),
    failAtPage: null,
    delayMs: 0,
    hold: null,
    echoCredential: false,
    dripAtPage: null,
    dripsStarted: 0,
    dripsClosed: 0,
    pages: [],
  };
}

let service: SimulatedService;
let orders: Orders;

function ordersHandler(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<void> {
  return (async () => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${service.tokens.reader}`) {
      return send(401, { error: "credencial no válida" });
    }
    const page = Number(url.searchParams.get("pagina") ?? 1);
    orders.pages.push(page);
    if (orders.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, orders.delayMs));
    if (orders.hold?.page === page) await orders.hold.until;
    if (orders.dripAtPage === page) {
      const current = orders;
      response.writeHead(200, { "content-type": "application/json" });
      response.write(" ");
      current.dripsStarted += 1;
      const timer = setInterval(() => response.write(" "), 20);
      response.on("close", () => {
        clearInterval(timer);
        current.dripsClosed += 1;
      });
      return;
    }
    if (orders.failAtPage === page) {
      return send(500, {
        error: orders.echoCredential
          ? `falló con la credencial ${String(request.headers.authorization)}`
          : "falla del servicio de pedidos",
      });
    }
    const size = Number(url.searchParams.get("tamano") ?? PAGE_SIZE);
    const from = (page - 1) * size;
    return send(200, { datos: orders.rows.slice(from, from + size) });
  })();
}

/** The options of `/pedidos`, as the person writes them in the resource form. */
const OPTIONS = {
  path: "/pedidos",
  recordsPath: "datos",
  pagination: "page",
  pageSize: PAGE_SIZE,
  pageSizeParam: "tamano",
  pageParam: "pagina",
} as const;

// ── The test installation ──────────────────────────────────────────────────────────────

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
let deps: ResourceDeps;
let fileDeps: FileDeps;
let queryDeps: QueryRunDeps;
let workspaceId: string;
let ana: Actor;
/** Administers connections but only sees the north. */
let beto: Actor;
/** Only looks at pages. */
let viewer: Actor;
let connectionId: string;
let logLines: string[];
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
  folder = await mkdtemp(join(tmpdir(), "mixto-recursos-"));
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
  await db.execute(sql`truncate cache_entry`);
  service = await startSimulatedService({ tables: conformanceFixture().tables });
  service.route("/pedidos", (request, response, url) => ordersHandler(request, response, url));
  orders = newOrders();
  logLines = [];
  const registry = createConnectorRegistry();
  registry.register(createApiConnector());
  registry.register(createFilesConnector());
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
  fileDeps = {
    db,
    box,
    registry,
    network,
    logger,
    files,
    store,
    limits: { maxUploadBytes: 50 * 1024 * 1024, maxRows: 1_000_000 },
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
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await member("ana", OWNER_ROLE);
  beto = await member("beto", "admin");
  viewer = await member("vera", "viewer");
  connectionId = await connect("Servicio de pedidos");
});

afterEach(async () => {
  await service.close();
});

/** An API connection to the simulated service. The store read role is dropped at the end. */
async function connect(name: string, token = service.tokens.reader): Promise<string> {
  const created = await createConnection(roomy(fileDeps), ana, {
    workspaceId,
    name,
    connectorId: "http-json",
    config: { baseUrl: service.baseUrl, authType: "bearer", token, allowPlainHttp: true },
  });
  roles.add((await store.placeOf({ workspaceId, connectionId: created.id })).role);
  return created.id;
}

const target = (id = connectionId) => ({ workspaceId, connectionId: id });

const load = (
  table = "pedidos",
  options: Record<string, unknown> = {},
  actor = ana,
  replaces?: string,
) =>
  loadResource(deps, actor, {
    ...target(),
    table,
    options: { ...OPTIONS, ...options },
    typeOverrides: {},
    ...(replaces === undefined ? {} : { replaces }),
  });

const refresh = (id: string, actor = ana, extra: { signal?: AbortSignal } = {}) =>
  refreshResource(deps, actor, { ...target(), materializationId: id, ...extra });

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

const rowOf = async (id: string) => {
  const [row] = await db.select().from(materialization).where(eq(materialization.id, id));
  if (!row) throw new Error("The table is missing");
  return row;
};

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
const ids = (result: { rows: readonly (readonly unknown[])[] }) => result.rows.map((row) => row[0]);

const BY_ID = "select id, region, monto from pedidos order by id";

// ── Load ───────────────────────────────────────────────────────────────────────────────

describe("cargar un recurso de la API al almacén", () => {
  it("lo deja listo, con sus columnas aplanadas y el origen anotado para refrescarlo", async () => {
    const table = await load();
    expect(table).toMatchObject({ table: "pedidos", status: "ready", rowCount: 5, error: null });
    expect(table.columns.map((column) => column.name)).toEqual([
      "id",
      "region",
      "monto",
      "estado",
      "cliente.nombre",
    ]);
    expect(table.upload).toBeNull();
    // What is noted is today's options, with their default values, and the connector version.
    expect(table.resource).toMatchObject({
      settingsVersion: 1,
      options: { path: "/pedidos", pagination: "page", maxPages: 100, flattenDepth: 3 },
      typeOverrides: {},
    });
    // It asked for the three pages with data and the empty one that says there are no more.
    expect(orders.pages).toEqual([1, 2, 3, 4]);
    // And it wrote nothing in the service.
    expect(service.stats.writes).toBe(0);
  });

  it("se consulta con SQL desde un dataset, también columnas aplanadas y agregados", async () => {
    await load();
    const dataset = await newDataset("Pedidos", BY_ID);
    const result = await run(ana, dataset);
    expect(result.origin).toBe("source");
    expect(ids(result)).toEqual([1, 2, 3, 4, 5]);
    expect(result.rows.map((row) => Number(row[2]))).toEqual([100, 200, 300, 400, 500]);

    const byRegion = await newDataset(
      "Por región",
      `select region, count(*) as n, sum(monto) as total, min("cliente.nombre") as primero
         from pedidos group by region order by region`,
      null,
    );
    const grouped = await run(ana, byRegion);
    expect(grouped.rows.map((row) => [row[0], Number(row[1]), Number(row[2]), row[3]])).toEqual([
      ["centro", 1, 400, "Dani Soto"],
      ["norte", 2, 400, "Ana Ruiz"],
      ["sur", 2, 700, "Beto Gil"],
    ]);
  });

  it("los tipos confirmados valen: lo que no calza falla sin dejar la tabla", async () => {
    orders.rows[3] = { ...orders.rows[3], monto: "no es un número" };
    const failure = await appFailure(
      loadResource(deps, ana, {
        ...target(),
        table: "pedidos",
        options: OPTIONS,
        typeOverrides: { monto: "decimal" },
      }),
    );
    expect(failure.code).toBe("source_error");
    // The first load that fails does not leave an empty table in sight.
    expect(
      await db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
    ).toEqual([]);
  });

  it("the options of a resource accept any text that starts like an address, and it still refreshes", async () => {
    for (const [index, query] of [
      "postgres://reader:invented@db.example.test/sales",
      "Server=db.example.test;Password=invented",
    ].entries()) {
      const loaded = await load(`with_text_${index}`, { query });
      expect(loaded.status).toBe("ready");
      expect((await refresh(loaded.id)).status).toBe("ready");
    }
  });

  it("revisa el nombre de la tabla, las opciones y los tipos antes de pedir nada", async () => {
    const before = service.stats.requests;
    const bad = (input: Partial<Parameters<typeof loadResource>[2]>) =>
      appFailure(
        loadResource(deps, ana, {
          ...target(),
          table: "pedidos",
          options: OPTIONS,
          typeOverrides: {},
          ...input,
        }),
      );
    expect((await bad({ table: "select" })).details).toMatchObject({
      problems: [{ field: "table", problem: "reserved_name" }],
    });
    expect((await bad({ table: "con espacio" })).code).toBe("validation_failed");
    expect((await bad({ options: { ...OPTIONS, pagination: "inventada" } })).code).toBe(
      "validation_failed",
    );
    expect((await bad({ options: {} })).code).toBe("validation_failed");
    expect((await bad({ typeOverrides: { monto: "numero_raro" } })).code).toBe("validation_failed");
    expect(service.stats.requests).toBe(before);
  });

  it("avisa su avance: las filas que van pasando, sin tamaño conocido", async () => {
    const seen: { rows: number; total: number; phase: string }[] = [];
    await loadResource(deps, ana, {
      ...target(),
      table: "pedidos",
      options: OPTIONS,
      typeOverrides: {},
      onProgress: (progress) => seen.push(progress),
    });
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((progress) => progress.total === 0 && progress.phase === "loading")).toBe(
      true,
    );
    expect(seen.at(-1)?.rows).toBe(5);
    expect(seen.map((progress) => progress.rows)).toEqual(
      [...seen.map((p) => p.rows)].sort((a, b) => a - b),
    );
  });

  it("la vista previa muestra columnas y filas sin cargar nada", async () => {
    const preview = await previewResource(deps, ana, { ...target(), options: OPTIONS });
    expect(preview.columns.map((column) => column.name)).toEqual([
      "id",
      "region",
      "monto",
      "estado",
      "cliente.nombre",
    ]);
    expect(preview.rows.length).toBeGreaterThan(0);
    expect(preview.options).toMatchObject({ path: "/pedidos" });
    expect(
      await db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
    ).toEqual([]);
  });
});

// ── Permissions and rows ───────────────────────────────────────────────────────────────

describe("los permisos y los filtros de filas son los de cualquier dataset del almacén", () => {
  it("quien no administra conexiones no ve, carga, refresca ni quita nada", async () => {
    const loaded = await load();
    const forbidden = async (run: Promise<unknown>) =>
      expect((await appFailure(run)).code).toBe("forbidden");
    await forbidden(listResourceTables(deps, viewer, target()));
    await forbidden(previewResource(deps, viewer, { ...target(), options: OPTIONS }));
    await forbidden(load("otra", {}, viewer));
    await forbidden(refresh(loaded.id, viewer));
    await forbidden(removeTable(fileDeps, viewer, { ...target(), materializationId: loaded.id }));
    expect(await rowOf(loaded.id)).toMatchObject({ status: "ready" });
  });

  it("quien administra conexiones pero no ve todas las filas tampoco ve, carga ni refresca", async () => {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID);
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
    const before = service.stats.requests;
    for (const attempt of [
      () => previewResource(deps, beto, { ...target(), options: OPTIONS }),
      () => load("pedidos", {}, beto),
      () => refresh(loaded.id, beto),
    ]) {
      const failure = await appFailure(attempt());
      expect(failure.code).toBe("forbidden");
      expect(failure.details.reason).toBe("data_access_restricted");
    }
    // Nothing was even asked of the source.
    expect(service.stats.requests).toBe(before);

    // What is queried goes through the engine: each receives their rows, before and after refreshing.
    expect(ids(await run(ana, dataset))).toEqual([1, 2, 3, 4, 5]);
    expect(ids(await run(beto, dataset))).toEqual([1, 3]);
    orders.rows.push(order(6, "norte", 600, "Fede Lara"), order(7, "sur", 700, "Gabi Ortiz"));
    await refresh(loaded.id);
    expect(ids(await run(ana, dataset))).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(ids(await run(beto, dataset))).toEqual([1, 3, 6]);
  });

  it("con filtro de filas, la estimación no entrega números y el historial es el de cada quien (revisión)", async () => {
    await load();
    const dataset = await newDataset("Pedidos", BY_ID, null);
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
    const estimate = (actor: Actor) =>
      estimateQuery(queryDeps, actor, workspaceId, {
        target: { kind: "dataset", datasetId: dataset, source: "published" },
        params: {},
      });
    // The store does not estimate (does not declare it): nobody receives numbers of an API table,
    // not even whoever has the filter in between. It is the same as with a files table.
    expect(await estimate(ana)).toEqual({ kind: "unsupported" });
    expect(await estimate(beto)).toEqual({ kind: "unsupported" });
    // The history: Beto administers and sees everyone's runs, but not the figures that count rows
    // their filter takes from them (task 30). Their own do bring their rows.
    expect(ids(await run(beto, dataset))).toEqual([1, 3]);
    expect(ids(await run(ana, dataset))).toEqual([1, 2, 3, 4, 5]);
    const seen = await listQueryRuns({ db }, beto, workspaceId, { datasetId: dataset });
    const ofAna = seen.runs.filter((item) => item.user?.id === ana.userId);
    const ofBeto = seen.runs.filter((item) => item.user?.id === beto.userId);
    expect(ofAna.length).toBeGreaterThan(0);
    expect(ofBeto.length).toBeGreaterThan(0);
    for (const item of ofAna) {
      expect(item).toMatchObject({
        sizesWithheld: true,
        rowCount: null,
        resultBytes: null,
        bytesRead: null,
        truncatedBy: null,
      });
    }
    for (const item of ofBeto) {
      expect(item).toMatchObject({ rowCount: 2, bytesRead: null });
    }
    // Ana sees all rows: nothing is removed from them.
    const whole = await listQueryRuns({ db }, ana, workspaceId, { datasetId: dataset });
    expect(whole.runs.every((item) => !item.sizesWithheld)).toBe(true);
    expect(whole.runs.find((item) => item.user?.id === ana.userId)?.rowCount).toBe(5);
  });

  it("una conexión de archivos o de SQL no carga recursos, y una de API no recibe archivos", async () => {
    const filesConnection = await createConnection(roomy(fileDeps), ana, {
      workspaceId,
      name: "Archivos",
      connectorId: "files",
      config: {},
    });
    roles.add((await store.placeOf({ workspaceId, connectionId: filesConnection.id })).role);
    const refused = await appFailure(
      loadResource(deps, ana, {
        ...target(filesConnection.id),
        table: "pedidos",
        options: {},
        typeOverrides: {},
      }),
    );
    expect(refused.details.reason).toBe("not_a_resource_source");
    const upload = await appFailure(
      startUpload(fileDeps, ana, { ...target(), fileName: "a.csv", size: 10 }),
    );
    expect(upload.details.reason).toBe("not_an_upload_source");
    expect((await appFailure(listFiles(fileDeps, ana, target()))).details.reason).toBe(
      "not_an_upload_source",
    );
  });
});

// ── Refresh ────────────────────────────────────────────────────────────────────────────

describe("refrescar a mano", () => {
  it("trae lo nuevo, en la misma tabla, y la caché del dataset no entrega lo viejo", async () => {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID);
    expect((await run(ana, dataset)).origin).toBe("source");
    expect((await run(ana, dataset)).origin).toBe("cache");

    orders.rows[0] = { ...orders.rows[0], monto: 111 };
    orders.rows.push(order(6, "norte", 600, "Fede Lara"));
    const refreshed = await refresh(loaded.id);
    expect(refreshed).toMatchObject({ id: loaded.id, status: "ready", rowCount: 6, error: null });
    expect(refreshed.refreshedAt?.getTime()).toBeGreaterThan(loaded.refreshedAt?.getTime() ?? 0);
    // It was read again with the same it was loaded with.
    expect(refreshed.resource).toEqual(loaded.resource);

    const after = await run(ana, dataset);
    expect(after.origin).toBe("source");
    expect(ids(after)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Number(after.rows[0]?.[2])).toBe(111);
    expect((await run(ana, dataset)).origin).toBe("cache");
  });

  it("una columna nueva en el servicio aparece al refrescar, y la auditoría anota cada carga sin valores", async () => {
    const loaded = await load();
    orders.rows = orders.rows.map((row) => ({ ...row, canal: "web" }));
    // The first page decides the columns: a new column from the first page gets in.
    const refreshed = await refresh(loaded.id);
    expect(refreshed.columns.map((column) => column.name)).toContain("canal");
    const audit = await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId));
    const refreshes = audit.filter((entry) => entry.action === "materialization.refreshed");
    expect(refreshes).toHaveLength(2);
    expect(JSON.stringify(refreshes.map((entry) => entry.after))).not.toContain("Ana Ruiz");
    expect(refreshes[1]?.after).toMatchObject({ table: "pedidos", rowCount: 5 });
  });

  it("una opción nueva se aplica cargando de nuevo, y el origen anotado pasa a ser el nuevo", async () => {
    const loaded = await load();
    const changed = await load("pedidos", { query: "estado=abierto" }, ana, loaded.id);
    expect(changed.id).toBe(loaded.id);
    expect(changed.resource?.options).toMatchObject({ query: "estado=abierto" });
    expect((await refresh(loaded.id)).resource?.options).toMatchObject({ query: "estado=abierto" });
  });

  it("una carga nueva con el nombre de una tabla que ya existe no la reemplaza sin decirlo", async () => {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await rowOf(loaded.id);
    const asked = service.stats.requests;
    // Another resource, the same name, and the request does not say it replaces the table.
    const clash = await appFailure(load("pedidos", { query: "estado=abierto", pageSize: 5 }));
    expect(clash.code).toBe("conflict");
    expect(clash.details).toEqual({ reason: "table_exists", tableId: loaded.id });
    // Nothing was asked of the source, and the table and its origin are the previous ones.
    expect(service.stats.requests).toBe(asked);
    expect(await rowOf(loaded.id)).toEqual(before);
    expect(ids(await run(ana, dataset))).toEqual([1, 2, 3, 4, 5]);
    const [listed] = (await listResourceTables(deps, ana, target())).tables;
    expect(listed?.resource?.options).not.toHaveProperty("query");

    // Saying it replaces another table, or one that no longer exists, does not touch it either.
    const other = await load("otra");
    const wrong = await appFailure(load("pedidos", { pageSize: 5 }, ana, other.id));
    expect(wrong.code).toBe("validation_failed");
    expect(wrong.details.problems).toEqual([{ field: "replaces", problem: "other_table" }]);
    expect((await appFailure(load("pedidos", { pageSize: 5 }, ana, uuidv7()))).code).toBe(
      "not_found",
    );
    expect(await rowOf(loaded.id)).toEqual(before);

    // Saying which, yes: it is the same table, with the new origin.
    const replaced = await load("pedidos", { pageSize: 5 }, ana, loaded.id);
    expect(replaced).toMatchObject({ id: loaded.id, status: "ready" });
    expect(replaced.resource?.options.pageSize).toBe(5);
  });

  it("dos cargas nuevas con el mismo nombre que se cruzan: la segunda no pisa a la primera", async () => {
    // Both pass the check before reading (there is no table yet). Who decides is taking the name:
    // the one that arrives when the other already finished finds the table and does not go on.
    let release: () => void = () => {};
    orders.pages = [];
    orders.hold = {
      page: 1,
      until: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    const slow = load("pedidos", { pageSize: 5 }).then(
      () => ({ ok: true as const, error: null }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await until(() => orders.pages.includes(1));
    orders.hold = null;
    const quick = await load();
    expect(quick.resource?.options.pageSize).toBe(PAGE_SIZE);
    // The row as the load that finished left it, before releasing the other.
    const settled = await rowOf(quick.id);
    release();
    const result = await slow;
    expect(result.ok).toBe(false);
    if (!isAppError(result.error)) throw new Error("It was expected to fail");
    expect(result.error.code).toBe("conflict");
    expect(result.error.details).toEqual({ reason: "table_exists", tableId: quick.id });
    // The one that arrived late did not even take it: same load, same time, same origin.
    expect(settled.status).toBe("ready");
    expect(await rowOf(quick.id)).toEqual(settled);
    const [listed] = (await listResourceTables(deps, ana, target())).tables;
    expect(listed?.resource?.options.pageSize).toBe(PAGE_SIZE);
    expect(listed?.error).toBeNull();
  });

  it("no refresca una tabla que no viene de un recurso, ni una que no existe", async () => {
    // A table loaded another way (without a noted origin).
    const bare = await materialize(db, store, {
      workspaceId,
      connectionId,
      table: "suelta",
      columns: [{ name: "n", type: "integer" }],
      rows: [[[1]]],
      actorId: ana.userId,
    });
    const before = service.stats.requests;
    expect((await appFailure(refresh(bare.id))).details.reason).toBe("not_refreshable");
    expect((await appFailure(refresh(uuidv7()))).code).toBe("not_found");
    expect((await appFailure(refresh("no-es-un-uuid"))).code).toBe("not_found");
    expect(service.stats.requests).toBe(before);
  });

  it("lo anotado que ya no se puede leer falla cerrado, sin pedir nada y sin tocar la tabla", async () => {
    const loaded = await load();
    const before = service.stats.requests;
    const dataset = await newDataset("Pedidos", BY_ID, null);

    // A document of a schema version this version does not know.
    await db
      .update(materialization)
      .set({ resourceLoad: { schemaVersion: 99, queOcurrio: "otra cosa" } })
      .where(eq(materialization.id, loaded.id));
    expect((await appFailure(refresh(loaded.id))).details.reason).toBe("unreadable_resource_load");

    // Options written with a connector version newer than the installed one.
    await db
      .update(materialization)
      .set({
        resourceLoad: {
          schemaVersion: 1,
          settingsVersion: 9,
          options: { path: "/pedidos" },
          typeOverrides: {},
        },
      })
      .where(eq(materialization.id, loaded.id));
    const newer = await appFailure(refresh(loaded.id));
    expect(newer.details).toMatchObject({ reason: "newer_version" });

    // An options version the document does not admit (0 does not exist).
    await db
      .update(materialization)
      .set({
        resourceLoad: { schemaVersion: 1, settingsVersion: 0, options: {}, typeOverrides: {} },
      })
      .where(eq(materialization.id, loaded.id));
    expect((await appFailure(refresh(loaded.id))).details.reason).toBe("unreadable_resource_load");

    // Options that no longer match the connector fields.
    await db
      .update(materialization)
      .set({
        resourceLoad: {
          schemaVersion: 1,
          settingsVersion: 1,
          options: { path: "/pedidos", pagination: "inventada" },
          typeOverrides: {},
        },
      })
      .where(eq(materialization.id, loaded.id));
    expect((await appFailure(refresh(loaded.id))).details).toMatchObject({
      reason: "invalid_fields",
    });

    expect(service.stats.requests).toBe(before);
    expect(ids(await run(ana, dataset))).toEqual([1, 2, 3, 4, 5]);
  });
});

// ── What fails halfway ─────────────────────────────────────────────────────────────────

describe("un refresco que falla deja la carga anterior entera, nunca una a medias", () => {
  /** The table as it is queried: its rows, and what its audit row says. */
  async function snapshot(id: string, dataset: string) {
    const row = await rowOf(id);
    return {
      rows: ids(await run(ana, dataset)),
      amounts: (await run(ana, dataset)).rows.map((r) => Number(r[2])),
      refreshedAt: row.refreshedAt,
      rowCount: row.rowCount,
      columns: row.columns,
      resourceLoad: row.resourceLoad,
    };
  }

  it("el servicio responde 500 en la segunda página", async () => {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await snapshot(loaded.id, dataset);

    // Changes what a whole load would give, and breaks the second page.
    orders.rows = orders.rows.map((row) => ({ ...row, monto: 9 }));
    orders.failAtPage = 2;
    orders.pages = [];
    const failure = await appFailure(refresh(loaded.id));
    expect(failure.code).toBe("source_error");
    expect(failure.details.errorClass).toBe("unavailable");
    // It managed to read the first page: the failure was halfway, not before.
    expect(orders.pages).toEqual([1, 2]);

    expect(await snapshot(loaded.id, dataset)).toEqual(before);
    const row = await rowOf(loaded.id);
    expect(row.status).toBe("failed");
    expect(row.error).toMatchObject({
      code: "source_error",
      source: { errorClass: "unavailable" },
    });
    // The screen sees the table with its error and its previous data.
    const [listed] = (await listResourceTables(deps, ana, target())).tables;
    expect(listed).toMatchObject({
      status: "failed",
      rowCount: 5,
      error: { code: "source_error", errorClass: "unavailable" },
    });

    // When the service is fixed, the next refresh leaves all the new and clears the error.
    orders.failAtPage = null;
    const fixed = await refresh(loaded.id);
    expect(fixed).toMatchObject({ status: "ready", rowCount: 5, error: null });
    expect((await snapshot(loaded.id, dataset)).amounts).toEqual([9, 9, 9, 9, 9]);
  });

  it("un valor que no calza con el tipo confirmado en una página posterior", async () => {
    const loaded = await loadResource(deps, ana, {
      ...target(),
      table: "pedidos",
      options: OPTIONS,
      typeOverrides: { monto: "decimal" },
    });
    expect(loaded.columns.find((column) => column.name === "monto")?.type).toBe("decimal");
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await snapshot(loaded.id, dataset);

    // The third page (row 5) brings an amount that is not a number.
    orders.rows[4] = { ...orders.rows[4], monto: "quinientos" };
    const failure = await appFailure(refresh(loaded.id));
    expect(failure.code).toBe("source_error");
    expect(failure.details.errorClass).toBe("configuration");
    expect(await snapshot(loaded.id, dataset)).toEqual(before);
    expect((await rowOf(loaded.id)).status).toBe("failed");
  });

  it("el servicio deja de mandar un campo que se había confirmado: la columna sigue, con nulos, y nada falla", async () => {
    const loaded = await loadResource(deps, ana, {
      ...target(),
      table: "pedidos",
      options: OPTIONS,
      typeOverrides: { monto: "decimal", estado: "text" },
    });
    expect(loaded.columns.map((column) => column.name)).toContain("monto");
    const dataset = await newDataset(
      "Pedidos",
      "select count(*) as filas, count(monto) as con_monto from pedidos",
      null,
    );
    expect(Number((await run(ana, dataset)).rows[0]?.[1])).toBe(5);

    orders.rows = orders.rows.map(({ monto: _monto, ...rest }) => rest);
    const refreshed = await refresh(loaded.id);
    // The confirmed types fix the columns: a dataset that names `monto` keeps running, and receives
    // nulls, instead of breaking when the service stops sending the field.
    expect(refreshed.status).toBe("ready");
    expect(refreshed.columns.find((column) => column.name === "monto")?.type).toBe("decimal");
    const after = (await run(ana, dataset)).rows[0] ?? [];
    expect([Number(after[0]), Number(after[1])]).toEqual([5, 0]);
  });

  it("quien pidió el refresco lo cancela a mitad de camino", async () => {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await snapshot(loaded.id, dataset);

    orders.rows = orders.rows.map((row) => ({ ...row, monto: 9 }));
    orders.pages = [];
    let release: () => void = () => {};
    orders.hold = {
      page: 2,
      until: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    const controller = new AbortController();
    const outcome = refresh(loaded.id, ana, { signal: controller.signal }).then(
      () => "terminó",
      (error: unknown) => (error instanceof Error ? error.name : "otra cosa"),
    );
    // Waits for the read to reach the second page and cuts it there.
    for (let tries = 0; tries < 200 && !orders.pages.includes(2); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(orders.pages).toContain(2);
    controller.abort();
    release();
    // It cut: it did not finish, and says so with the cancellation error.
    expect(await outcome).toBe("AbortError");

    expect(await snapshot(loaded.id, dataset)).toMatchObject({
      rows: before.rows,
      amounts: before.amounts,
      refreshedAt: before.refreshedAt,
      rowCount: before.rowCount,
    });
    // Cutting does not block the table either: the next refresh runs.
    orders.hold = null;
    expect((await refresh(loaded.id)).status).toBe("ready");
  });

  it("dos refrescos a la vez: uno corre y el otro lo sabe, sin pisarse", async () => {
    const loaded = await load();
    orders.rows = orders.rows.map((row) => ({ ...row, monto: 7 }));
    let release: () => void = () => {};
    orders.hold = {
      page: 2,
      until: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    orders.pages = [];
    const first = refresh(loaded.id);
    for (let tries = 0; tries < 200 && !orders.pages.includes(2); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const second = await appFailure(refresh(loaded.id));
    expect(second.code).toBe("conflict");
    expect(second.details.reason).toBe("loading");
    // The one running goes on and finishes well.
    release();
    expect((await first).status).toBe("ready");
    const dataset = await newDataset("Pedidos", BY_ID, null);
    expect((await run(ana, dataset)).rows.map((row) => Number(row[2]))).toEqual([7, 7, 7, 7, 7]);
  });

  it("pasarse del tope de filas: la carga anterior queda, y una primera carga no deja tabla", async () => {
    const small = { ...deps, limits: { ...deps.limits, maxRows: 5 } };
    const loaded = await loadResource(small, ana, {
      ...target(),
      table: "pedidos",
      options: OPTIONS,
      typeOverrides: {},
    });
    expect(loaded.rowCount).toBe(5);
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await snapshot(loaded.id, dataset);

    orders.rows.push(order(6, "norte", 600, "Fede Lara"));
    const over = await appFailure(
      refreshResource(small, ana, { ...target(), materializationId: loaded.id }),
    );
    expect(over.details.errorClass).toBe("limit_exceeded");
    expect(await snapshot(loaded.id, dataset)).toEqual(before);

    const first = await appFailure(
      loadResource(small, ana, {
        ...target(),
        table: "otra",
        options: OPTIONS,
        typeOverrides: {},
      }),
    );
    expect(first.details.errorClass).toBe("limit_exceeded");
    const left = await db
      .select()
      .from(materialization)
      .where(eq(materialization.workspaceId, workspaceId));
    expect(left.map((row) => row.tableName)).toEqual(["pedidos"]);
  });

  it("pasarse del tope de bytes que lee una carga es un error, no una tabla cortada", async () => {
    const tiny = { ...deps, limits: { ...deps.limits, maxBytesRead: 200 } };
    const failure = await appFailure(
      loadResource(tiny, ana, {
        ...target(),
        table: "pedidos",
        options: OPTIONS,
        typeOverrides: {},
      }),
    );
    expect(failure.details.errorClass).toBe("limit_exceeded");
    expect(
      await db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
    ).toEqual([]);
  });

  it("una página que se repite o más páginas que el máximo cortan la carga con error", async () => {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await snapshot(loaded.id, dataset);
    // With a maximum of two requests, the three pages do not fit.
    const capped = await appFailure(
      loadResource(deps, ana, {
        ...target(),
        table: "pedidos",
        options: { ...OPTIONS, maxPages: 2 },
        typeOverrides: {},
        replaces: loaded.id,
      }),
    );
    expect(capped.details.errorClass).toBe("limit_exceeded");
    expect(await snapshot(loaded.id, dataset)).toEqual(before);
  });

  it("la respuesta por líneas termina con el error de un refresco que falló, y la tabla queda", async () => {
    const loaded = await load();
    orders.failAtPage = 2;
    const response = await streamLoad((onProgress) =>
      refreshResource(deps, ana, { ...target(), materializationId: loaded.id, onProgress }),
    );
    const events = (await response.text())
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => parseLoadEvent(line));
    expect(events.every((event) => event !== null)).toBe(true);
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "error", source: { errorClass: "unavailable" } });
    expect(events.some((event) => event?.type === "progress")).toBe(true);
    expect((await rowOf(loaded.id)).rowCount).toBe(5);

    orders.failAtPage = null;
    const ok = await streamLoad((onProgress) =>
      refreshResource(deps, ana, { ...target(), materializationId: loaded.id, onProgress }),
    );
    const done = (await ok.text())
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => parseLoadEvent(line))
      .at(-1);
    expect(done).toMatchObject({ type: "done", table: { status: "ready", rowCount: 5 } });
  });
});

// ── What the refresh assumed does not happen (review) ──────────────────────────────────

describe("un refresco que se cruza con otro cambio de la tabla antes de tomar su nombre", () => {
  /**
   * A refresh that already read with which options to load and waits for the source's first page.
   */
  async function heldRefresh(id: string) {
    let release: () => void = () => {};
    orders.pages = [];
    orders.hold = {
      page: 1,
      until: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    const outcome = refresh(id).then(
      (table) => ({ ok: true as const, table }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await until(() => orders.pages.includes(1));
    expect(orders.pages).toEqual([1]);
    // Only the refresh waits: what is asked afterwards responds.
    orders.hold = null;
    return { outcome, release };
  }

  it("no revierte un 'Cambiar y cargar de nuevo' que terminó mientras esperaba a la fuente", async () => {
    const loaded = await load();
    expect(loaded.resource?.options.pageSize).toBe(PAGE_SIZE);
    const { outcome, release } = await heldRefresh(loaded.id);
    // Another person changes how the table is read, and their load finishes well.
    const changed = await load("pedidos", { pageSize: 5 }, ana, loaded.id);
    expect(changed).toMatchObject({ id: loaded.id, status: "ready" });
    expect(changed.resource?.options.pageSize).toBe(5);
    // The row as the change left it, before releasing the refresh.
    const settled = await rowOf(loaded.id);
    release();
    const result = await outcome;
    // The refresh was going to load with the previous options: it does not go on, and says so.
    expect(result.ok).toBe(false);
    if (result.ok || !isAppError(result.error)) throw new Error("It was expected to fail");
    expect(result.error.code).toBe("conflict");
    expect(result.error.details.reason).toBe("changed");
    // The table and its origin are those of the change, not what the refresh had read.
    expect(settled.status).toBe("ready");
    expect(await rowOf(loaded.id)).toEqual(settled);
    const [listed] = (await listResourceTables(deps, ana, target())).tables;
    expect(listed?.resource?.options.pageSize).toBe(5);
    expect(listed?.error).toBeNull();
    // And the next refresh, which reads the current, runs.
    expect((await refresh(loaded.id)).resource?.options.pageSize).toBe(5);
  });

  it("no vuelve a crear una tabla que se quitó mientras esperaba a la fuente", async () => {
    const loaded = await load();
    const { outcome, release } = await heldRefresh(loaded.id);
    await removeTable(fileDeps, ana, { ...target(), materializationId: loaded.id });
    release();
    const result = await outcome;
    expect(result.ok).toBe(false);
    if (result.ok || !isAppError(result.error)) throw new Error("It was expected to fail");
    expect(result.error.code).toBe("not_found");
    // It was removed: neither audit row nor table to query.
    expect((await listResourceTables(deps, ana, target())).tables).toEqual([]);
    const dataset = await newDataset("Pedidos", BY_ID, null);
    expect((await appFailure(run(ana, dataset))).code).toBe("source_error");
  });
});

/** Waits for something that has to happen to happen. It asserts nothing: the caller asserts. */
async function until(done: () => boolean) {
  for (let tries = 0; tries < 2000 && !done(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * A clock that expires when the test says so. That way the deadline is met just at the moment to be
 * tested (with the source already not answering), without competing against milliseconds: with the
 * machine loaded, a really short deadline could expire before reaching the source.
 */
function manualClock() {
  const pending: { ms: number; fire: () => void }[] = [];
  const asked: number[] = [];
  return {
    asked,
    after: (ms: number, fire: () => void) => {
      const entry = { ms, fire };
      asked.push(ms);
      pending.push(entry);
      return () => {
        const at = pending.indexOf(entry);
        if (at >= 0) pending.splice(at, 1);
      };
    },
    /** Expires the deadlines that are running. */
    expire: () => {
      for (const entry of pending.splice(0)) entry.fire();
    },
    running: () => pending.length,
  };
}

const sourceClass = (error: unknown) =>
  error instanceof SourceError ? error.errorClass : `otra cosa: ${String(error)}`;

const outcomeOf = (work: Promise<unknown>) =>
  work.then(
    () => "terminó",
    (error: unknown) => sourceClass(error),
  );

describe("una fuente que no termina de responder no deja una carga esperando sin fin", () => {
  it("la vista previa vence con su plazo y suelta la conexión con el servicio", async () => {
    const clock = manualClock();
    orders.dripAtPage = 1;
    const outcome = outcomeOf(
      previewResource({ ...deps, timeouts: { after: clock.after } }, ana, {
        ...target(),
        options: OPTIONS,
      }),
    );
    // The service already sent its headers and drips: the network inactivity deadline does not
    // expire.
    await until(() => orders.dripsStarted === 1);
    expect(orders.dripsStarted).toBe(1);
    expect(clock.asked).toEqual([RESOURCE_PREVIEW_TIMEOUT_MS]);
    clock.expire();
    expect(await outcome).toBe("timeout");
    await until(() => orders.dripsClosed === 1);
    expect(orders.dripsClosed).toBe(1);
  });

  it("una primera carga vence antes de tomar el nombre de la tabla, y no deja nada", async () => {
    const clock = manualClock();
    orders.dripAtPage = 1;
    const outcome = outcomeOf(
      loadResource({ ...deps, timeouts: { after: clock.after } }, ana, {
        ...target(),
        table: "pedidos",
        options: OPTIONS,
        typeOverrides: {},
      }),
    );
    await until(() => orders.dripsStarted === 1);
    expect(orders.dripsStarted).toBe(1);
    // The load deadline runs from when the source is opened, not from when the name is taken.
    expect(clock.asked).toEqual([MATERIALIZATION_MAX_LOAD_MS]);
    expect(
      await db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
    ).toEqual([]);
    clock.expire();
    expect(await outcome).toBe("timeout");
    await until(() => orders.dripsClosed === 1);
    expect(orders.dripsClosed).toBe(1);
    expect((await listResourceTables(deps, ana, target())).tables).toEqual([]);
    // A load that finishes well releases its clock: no deadline is left running behind.
    orders.dripAtPage = null;
    const quiet = manualClock();
    const loaded = await loadResource({ ...deps, timeouts: { after: quiet.after } }, ana, {
      ...target(),
      table: "pedidos",
      options: OPTIONS,
      typeOverrides: {},
    });
    expect(loaded.status).toBe("ready");
    expect(quiet.asked).toEqual([MATERIALIZATION_MAX_LOAD_MS]);
    expect(quiet.running()).toBe(0);
  });

  it("un refresco sin nadie que lo cancele vence, también a mitad de camino, y la tabla anterior queda", async () => {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await rowOf(loaded.id);
    for (const page of [1, 2]) {
      const clock = manualClock();
      orders.dripAtPage = page;
      const started = orders.dripsStarted;
      // Without `signal`: it is how a scheduled refresh will call it (ADR 0091).
      const outcome = outcomeOf(
        refreshResource({ ...deps, timeouts: { after: clock.after } }, ana, {
          ...target(),
          materializationId: loaded.id,
        }),
      );
      await until(() => orders.dripsStarted === started + 1);
      expect(orders.dripsStarted, `página ${page}`).toBe(started + 1);
      clock.expire();
      expect(await outcome, `página ${page}`).toBe("timeout");
      await until(() => orders.dripsClosed === started + 1);
      expect(orders.dripsClosed).toBe(started + 1);
      const row = await rowOf(loaded.id);
      // On the second page the load had already taken the name: it is left failed, with the
      // previous.
      expect(row.status).toBe(page === 1 ? "ready" : "failed");
      expect(row.refreshedAt).toEqual(before.refreshedAt);
      expect(row.resourceLoad).toEqual(before.resourceLoad);
      expect(row.rowCount).toBe(5);
      expect(ids(await run(ana, dataset))).toEqual([1, 2, 3, 4, 5]);
    }
    // The row was not left taken: with the service fixed, the refresh runs.
    orders.dripAtPage = null;
    expect((await refresh(loaded.id)).status).toBe("ready");
  });

  it("con el reloj de verdad también vence, llegue o no a la fuente antes del plazo", async () => {
    orders.dripAtPage = 1;
    // Whichever happens first (the deadline or the drip), it ends with the deadline error.
    expect(
      await outcomeOf(
        previewResource({ ...deps, timeouts: { previewMs: 150 } }, ana, {
          ...target(),
          options: OPTIONS,
        }),
      ),
    ).toBe("timeout");
    expect(
      await outcomeOf(
        loadResource({ ...deps, timeouts: { loadMs: 150 } }, ana, {
          ...target(),
          table: "pedidos",
          options: OPTIONS,
          typeOverrides: {},
        }),
      ),
    ).toBe("timeout");
    // And no response that started to drip is left with its connection open.
    await until(() => orders.dripsClosed === orders.dripsStarted);
    expect(orders.dripsClosed).toBe(orders.dripsStarted);
    expect((await listResourceTables(deps, ana, target())).tables).toEqual([]);
  });
});

/**
 * A connector that ignores the cancellation: opening the session or opening the read wait until the
 * test releases them, whatever happens with the signal. And one of its fields admits texts longer
 * than what the `resource-load` document keeps, as the contract lets it.
 */
function deafResource() {
  const state = {
    holdOpen: null as Promise<void> | null,
    holdRead: null as Promise<void> | null,
    opens: 0,
    reads: 0,
    sessionsClosed: 0,
    cursorsClosed: 0,
  };
  const connector = defineConnector({
    manifest: {
      contract: 3,
      id: "recurso-sordo",
      version: "1.0.0",
      name: { en: "Resource that does not listen", es: "Recurso que no escucha" },
      family: "api",
      settingsVersion: 1,
      config: {
        fields: [
          { key: "nombre", kind: "text", label: { en: "Name", es: "Nombre" }, required: false },
        ],
      },
      resource: {
        fields: [
          {
            key: "ruta",
            kind: "text",
            label: { en: "Path", es: "Ruta" },
            required: false,
            maxLength: 5000,
          },
        ],
      },
      capabilities: ["cancel", "streaming"],
      requirements: [],
    } as const satisfies ConnectorManifest,
    async test() {
      return testReport([{ step: "read", status: "passed" }], { writeAccess: "not_detected" });
    },
    async open() {
      state.opens += 1;
      if (state.holdOpen) await state.holdOpen;
      return {
        async read() {
          state.reads += 1;
          if (state.holdRead) await state.holdRead;
          return cursorFromBatches([{ name: "id", type: "integer" }] as const, [[[1]]], {
            onClose: () => {
              state.cursorsClosed += 1;
            },
          });
        },
        async close() {
          state.sessionsClosed += 1;
        },
      };
    },
  });
  return { connector, state };
}

describe("el plazo no depende de que el conector haga caso de la cancelación", () => {
  async function deafConnection() {
    const deaf = deafResource();
    deps.registry.register(deaf.connector);
    const created = await createConnection(roomy(fileDeps), ana, {
      workspaceId,
      name: "Recurso que no escucha",
      connectorId: "recurso-sordo",
      config: {},
    });
    roles.add((await store.placeOf({ workspaceId, connectionId: created.id })).role);
    return { ...deaf, mine: target(created.id) };
  }

  const held = () => {
    let release: () => void = () => {};
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { wait, release };
  };

  it("abrir la sesión no contesta: vence igual, y la sesión que llega tarde se cierra", async () => {
    const { state, mine } = await deafConnection();
    for (const start of [
      (timeouts: NonNullable<ResourceDeps["timeouts"]>) =>
        previewResource({ ...deps, timeouts }, ana, { ...mine, options: {} }),
      (timeouts: NonNullable<ResourceDeps["timeouts"]>) =>
        loadResource({ ...deps, timeouts }, ana, {
          ...mine,
          table: "notas",
          options: {},
          typeOverrides: {},
        }),
    ]) {
      const clock = manualClock();
      const hold = held();
      state.holdOpen = hold.wait;
      const opens = state.opens;
      const closed = state.sessionsClosed;
      const outcome = outcomeOf(start({ after: clock.after }));
      // The connector is already opening, and will not answer until it is released.
      await until(() => state.opens === opens + 1);
      expect(state.opens).toBe(opens + 1);
      clock.expire();
      expect(await outcome).toBe("timeout");
      // Nobody was waiting for it any more: when it finally arrives, it is closed.
      expect(state.sessionsClosed).toBe(closed);
      hold.release();
      await until(() => state.sessionsClosed === closed + 1);
      expect(state.sessionsClosed).toBe(closed + 1);
    }
    expect((await listResourceTables(deps, ana, mine)).tables).toEqual([]);
  });

  it("abrir la lectura no contesta: vence igual, y el resultado que llega tarde se cierra", async () => {
    const { state, mine } = await deafConnection();
    const clock = manualClock();
    const hold = held();
    state.holdRead = hold.wait;
    const outcome = outcomeOf(
      loadResource({ ...deps, timeouts: { after: clock.after } }, ana, {
        ...mine,
        table: "notas",
        options: {},
        typeOverrides: {},
      }),
    );
    await until(() => state.reads === 1);
    expect(state.reads).toBe(1);
    clock.expire();
    expect(await outcome).toBe("timeout");
    // The session was closed on exiting; the result does not exist yet.
    expect(state.sessionsClosed).toBe(1);
    expect(state.cursorsClosed).toBe(0);
    hold.release();
    await until(() => state.cursorsClosed === 1);
    expect(state.cursorsClosed).toBe(1);
    expect((await listResourceTables(deps, ana, mine)).tables).toEqual([]);
  });

  it("una opción que el conector admite pero no se puede anotar se rechaza antes de pedir nada, y la tabla queda", async () => {
    const { state, mine } = await deafConnection();
    const loaded = await loadResource(deps, ana, {
      ...mine,
      table: "notas",
      options: { ruta: "/notas" },
      typeOverrides: {},
    });
    const before = await rowOf(loaded.id);
    const opens = state.opens;
    // The field admits 5000 characters; the `resource-load` document, a thousand per value.
    const failure = await appFailure(
      loadResource(deps, ana, {
        ...mine,
        table: "notas",
        options: { ruta: `/${"n".repeat(1500)}` },
        typeOverrides: {},
        replaces: loaded.id,
      }),
    );
    expect(failure.code).toBe("validation_failed");
    expect(failure.details).toMatchObject({ kind: "resource-load", reason: "schema_mismatch" });
    expect(state.opens).toBe(opens);
    // The row was not left taken and did not change: it can be refreshed as it was.
    expect(await rowOf(loaded.id)).toEqual(before);
    expect(
      (await refreshResource(deps, ana, { ...mine, materializationId: loaded.id })).status,
    ).toBe("ready");
  });
});

// ── Secrets ────────────────────────────────────────────────────────────────────────────

describe("los secretos de la conexión no salen", () => {
  it("la clave no aparece en ninguna respuesta, error, fila de cuenta, auditoría, historial ni registro", async () => {
    const secret = service.tokens.reader;
    const everything: string[] = [];
    const keep = (value: unknown) => everything.push(JSON.stringify(value) ?? "");

    // The service repeats the credential that reached it in the body of its errors.
    orders.echoCredential = true;
    const loaded = await load();
    keep(loaded);
    keep(await listResourceTables(deps, ana, target()));
    keep(await previewResource(deps, ana, { ...target(), options: OPTIONS }));

    const dataset = await newDataset("Pedidos", BY_ID, null);
    keep(await run(ana, dataset));

    orders.failAtPage = 2;
    const failure = await appFailure(refresh(loaded.id));
    keep({ code: failure.code, message: failure.message, details: failure.details });
    const streamed = await streamLoad((onProgress) =>
      refreshResource(deps, ana, { ...target(), materializationId: loaded.id, onProgress }),
    );
    keep(await streamed.text());
    const preview = await appFailure(previewResource(deps, ana, { ...target(), options: OPTIONS }));
    keep({ code: preview.code, message: preview.message, details: preview.details });

    keep(
      await db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
    );
    keep(await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId)));
    keep(await db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId)));
    keep(logLines);

    // The credential did travel to the service (if not, the test proves nothing)...
    expect(
      service.log.some((request) => request.headers.authorization === `Bearer ${secret}`),
    ).toBe(true);
    // ...and it is in nothing that leaves the app, neither its value nor its form in the header.
    for (const text of everything) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(`Bearer ${secret}`);
    }
    expect(everything.join("")).toContain("pedidos");
  });
});

/**
 * A connector that writes its key in everything that fails: the message, the source message and the
 * cause. The first read comes out fine; the following ones are cut halfway with the key in view. If
 * the load did not go through the vault (which wraps the connector), it would come out.
 */
const LEAKED = "clave-de-prueba-9f3a7c21-no-debe-salir";

function leakyResource() {
  let reads = 0;
  return defineConnector({
    manifest: {
      contract: 3,
      id: "fuga-de-recurso",
      version: "1.0.0",
      name: { en: "Resource that leaks", es: "Recurso que filtra" },
      family: "api",
      settingsVersion: 1,
      config: {
        fields: [
          { key: "clave", kind: "secret", label: { en: "Key", es: "Clave" }, required: true },
        ],
      },
      resource: {
        fields: [{ key: "ruta", kind: "text", label: { en: "Path", es: "Ruta" }, required: false }],
      },
      capabilities: ["cancel", "streaming"],
      requirements: [],
    } as const satisfies ConnectorManifest,
    async test() {
      return testReport([{ step: "read", status: "passed" }], { writeAccess: "not_detected" });
    },
    async open(config) {
      const key = String(config.clave);
      return {
        async read() {
          reads += 1;
          const columns = [
            { name: "id", type: "integer" },
            { name: "nota", type: "text" },
          ] as const;
          if (reads === 1) return cursorFromBatches(columns, [[[1, "uno"]]]);
          async function* breaking() {
            yield [[2, `repite ${key}`]];
            throw new SourceError("unavailable", `falló con ${key}`, {
              sourceMessage: `clave=${key} rechazada; Authorization: Bearer ${key}`,
              cause: new Error(`causa con ${key}`),
            });
          }
          return cursorFromBatches(columns, breaking());
        },
        async close() {},
      };
    },
  });
}

describe("un conector que repite su clave en lo que falla", () => {
  it("la carga pasa por la bóveda: la clave no sale de un error, de su causa ni de la fila de cuenta", async () => {
    // Control: without the vault, the connector does repeat the key. If it did not, the test would
    // prove nothing.
    const bare = leakyResource();
    const context = createTestContext();
    const rawSession = await bare.open({ clave: LEAKED }, context);
    await (await rawSession.read?.({ options: {}, limits: CEILING_LIMITS }, context))?.close();
    const raw = await rawSession.read?.({ options: {}, limits: CEILING_LIMITS }, context);
    const rawFailure = await (async () => {
      for (;;) {
        if ((await raw?.next()) === null) return null;
      }
    })().catch((error: unknown) => error);
    expect(
      JSON.stringify(rawFailure) + String(rawFailure instanceof Error ? rawFailure.message : ""),
    ).toContain(LEAKED);
    await rawSession.close();

    deps.registry.register(leakyResource());
    const created = await createConnection(roomy(fileDeps), ana, {
      workspaceId,
      name: "Recurso que filtra",
      connectorId: "fuga-de-recurso",
      config: { clave: LEAKED },
    });
    roles.add((await store.placeOf({ workspaceId, connectionId: created.id })).role);
    const mine = target(created.id);
    const loaded = await loadResource(deps, ana, {
      ...mine,
      table: "notas",
      options: {},
      typeOverrides: {},
    });
    const failure = await refreshResource(deps, ana, {
      ...mine,
      materializationId: loaded.id,
    }).then(
      () => {
        throw new Error("It was expected to fail");
      },
      (error: unknown) => error,
    );
    const streamed = await streamLoad((onProgress) =>
      refreshResource(deps, ana, { ...mine, materializationId: loaded.id, onProgress }),
    );
    const seen = [
      JSON.stringify(failure),
      failure instanceof Error
        ? `${failure.message} ${String(failure.cause)} ${failure.stack}`
        : "",
      await streamed.text(),
      JSON.stringify(
        await db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
      ),
      JSON.stringify(await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId))),
      logLines.join("\n"),
    ];
    // The row was left as failed, with the source error (without the key).
    expect((await rowOf(loaded.id)).status).toBe("failed");
    expect(seen[0]).toContain("unavailable");
    for (const text of seen) expect(text).not.toContain(LEAKED);
  });
});

// ── Remove ─────────────────────────────────────────────────────────────────────────────

describe("quitar la tabla o la conexión", () => {
  it("quitar la tabla la saca del almacén y de la lista, y no deja nada que refrescar", async () => {
    const loaded = await load();
    await removeTable(fileDeps, ana, { ...target(), materializationId: loaded.id });
    expect((await listResourceTables(deps, ana, target())).tables).toEqual([]);
    expect((await appFailure(refresh(loaded.id))).code).toBe("not_found");
    const dataset = await newDataset("Pedidos", BY_ID, null);
    expect((await appFailure(run(ana, dataset))).code).toBe("source_error");
  });

  it("quitar la conexión se lleva sus tablas y su lugar en el almacén", async () => {
    const loaded = await load();
    expect(loaded.status).toBe("ready");
    await deleteConnection({ ...fileDeps }, ana, target());
    expect(
      await db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
    ).toEqual([]);
  });

  it("una conexión en borrado ya no carga ni refresca", async () => {
    const loaded = await load();
    await db.execute(
      sql`update connection set deleting_at = now(), deleting_by = ${ana.userId} where id = ${connectionId}`,
    );
    expect((await appFailure(load("otra"))).code).toBe("not_found");
    expect((await appFailure(refresh(loaded.id))).code).toBe("not_found");
  });
});
