/**
 * Loading a sheet of an online spreadsheet to the store, querying it with SQL from a dataset and
 * refreshing it by hand (task 23 of F1, ADR 0095), through the same path of task 28 (ADR 0091) and
 * without anything specific to the spreadsheet in the app. Against the connector's simulated
 * provider, the real database and store. The orders, regions and people are made up.
 *
 * What is tested, and above all what the refresh assumes does not happen: that the provider cuts
 * the response in half, that it responds an error, that it stops recognizing the credential, that
 * the sheet disappears or that a later value does not match the type the person confirmed. In each
 * case the previous load stays whole. And that neither the account key nor what is derived from it
 * gets anywhere.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createOnlineSpreadsheetConnector,
  ONLINE_SPREADSHEET_MANIFEST,
} from "@mixto/connector-online-spreadsheet";
import {
  SIM_FILES_READ_ONLY_SCOPE,
  SIM_READ_ONLY_SCOPE,
  type SimCell,
  type SimSpreadsheet,
  type SimulatedSheets,
  sheetsConfig,
  startSimulatedSheets,
} from "@mixto/connector-online-spreadsheet/testing";
import { createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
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
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatasetCachePolicy } from "./cache-settings";
import {
  CONNECTION_TEST_TIMEOUT_MS,
  createConnection,
  testConnection,
  updateConnection,
} from "./connections";
import { readsByOptions, toResourceForm } from "./connector-form";
import { createDataset, saveVersion } from "./datasets";
import { streamLoad } from "./file-load-stream";
import { LOAD_BATCH_ROWS } from "./files";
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

// ── The orders spreadsheet ─────────────────────────────────────────────────────────────

const HEADER: SimCell[] = ["id", "region", "monto", "cliente"];
const ORDERS: SimCell[][] = [
  [1, "norte", 100, "Ana Ruiz"],
  [2, "sur", 200, "Beto Gil"],
  [3, "norte", 300, "Carla Paz"],
  [4, "centro", 400, "Dani Soto"],
  [5, "sur", 500, "Eli Mora"],
];

let service: SimulatedSheets;
let planilla: SimSpreadsheet;

/** The resource options, as the person writes them in the form. */
const OPTIONS = () => ({ spreadsheet: planilla.id, sheet: "Pedidos", header: true });

/** Changes what the `Pedidos` sheet keeps, as whoever edits the spreadsheet would. */
function setOrders(rows: SimCell[][]): void {
  const sheet = planilla.sheets.find((one) => one.name === "Pedidos");
  if (!sheet) throw new Error("The sheet is missing");
  sheet.rows = [HEADER, ...rows];
}

// ── The test installation ──────────────────────────────────────────────────────────────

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
  folder = await mkdtemp(join(tmpdir(), "mixto-planillas-"));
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
  service = await startSimulatedSheets();
  planilla = service.addSpreadsheet(
    [{ name: "Pedidos", rows: [HEADER, ...ORDERS.map((row) => [...row])] }],
    [service.accounts.reader],
  );
  logLines = [];
  const registry = createConnectorRegistry();
  registry.register(createOnlineSpreadsheetConnector());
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
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await member("ana", OWNER_ROLE);
  viewer = await member("vera", "viewer");
  connectionId = await connect("Planilla de pedidos");
});

afterEach(async () => {
  await service.close();
});

/** A connection to the simulated provider. The store read role is dropped at the end. */
async function connect(name: string): Promise<string> {
  const created = await createConnection(roomy(deps), ana, {
    workspaceId,
    name,
    connectorId: ONLINE_SPREADSHEET_MANIFEST.id,
    // The connector builds the provider and its addresses: the test only says which spreadsheet.
    config: { ...sheetsConfig(service, service.accounts.reader), testSpreadsheet: planilla.id },
  });
  roles.add((await store.placeOf({ workspaceId, connectionId: created.id })).role);
  return created.id;
}

const target = () => ({ workspaceId, connectionId });

const load = (table = "pedidos", options: Record<string, unknown> = {}, actor = ana) =>
  loadResource(deps, actor, {
    ...target(),
    table,
    options: { ...OPTIONS(), ...options },
    typeOverrides: {},
  });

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

/**
 * What whoever asks for a refresh through the route sees: if the failure arrives before starting
 * the response by lines, it is a route error; if it arrives afterwards, it is the last line of the
 * response.
 */
async function streamedFailure(id: string): Promise<{ code: string; text: string } | null> {
  const outcome = await streamLoad((onProgress) =>
    refreshResource(deps, ana, { ...target(), materializationId: id, onProgress }),
  ).then(
    async (response) => ({ text: await response.text() }),
    (error: unknown) => {
      if (!isAppError(error)) throw error;
      return {
        text: JSON.stringify({ code: error.code, message: error.message, details: error.details }),
      };
    },
  );
  const last = outcome.text.trim().split("\n").at(-1) ?? "";
  const parsed = JSON.parse(last) as { type?: string; code?: string; error?: { code?: string } };
  const code = parsed.error?.code ?? parsed.code;
  return parsed.type === "done" ? null : { code: code ?? "unknown", text: outcome.text };
}

// ── Without a screen of its own ────────────────────────────────────────────────────────

describe("la planilla entra por el camino de la tarea 28", () => {
  it("define lo que lee con opciones y no declara catálogo: la pantalla de recursos sale del manifiesto", () => {
    expect(readsByOptions(ONLINE_SPREADSHEET_MANIFEST)).toBe(true);
    const form = toResourceForm(ONLINE_SPREADSHEET_MANIFEST, "es");
    expect(form?.fields.map((field) => field.key)).toEqual([
      "spreadsheet",
      "sheet",
      "range",
      "header",
    ]);
  });
});

// ── The key and the addresses ──────────────────────────────────────────────────────────

describe("cambiar a dónde va la llave obliga a escribirla de nuevo", () => {
  it.each([
    ["la dirección de la ficha", { tokenUrl: "http://127.0.0.1:1/otra/ficha" }],
    ["la dirección de la API", { apiUrl: "http://127.0.0.1:1" }],
    ["permitir http", { allowPlainHttp: false }],
  ] as const)("%s, sin volver a mandar la llave, se rechaza", async (_name, change) => {
    const current = sheetsConfig(service, service.accounts.reader);
    const { credentials: _credentials, ...legible } = current;
    const failure = await appFailure(
      updateConnection(roomy(deps), ana, {
        workspaceId,
        connectionId,
        config: { ...legible, testSpreadsheet: planilla.id, ...change },
      }),
    );
    expect(failure).toMatchObject({
      code: "validation_failed",
      details: { reason: "secrets_required" },
    });
    // Nothing changed: the connection keeps reading with its previous key and addresses.
    expect((await load()).status).toBe("ready");
  });
});

// ── Load and query ─────────────────────────────────────────────────────────────────────

describe("cargar una hoja al almacén y consultarla con SQL", () => {
  it("la deja lista, con su origen anotado, y no escribe nada en la planilla", async () => {
    const table = await load();
    expect(table).toMatchObject({ table: "pedidos", status: "ready", rowCount: 5, error: null });
    expect(table.columns.map((column) => `${column.name}:${column.type}`)).toEqual([
      "id:integer",
      "region:text",
      "monto:integer",
      "cliente:text",
    ]);
    // What is noted is today's options, with their default value, and the connector version.
    expect(table.resource).toMatchObject({
      settingsVersion: 2,
      options: { spreadsheet: planilla.id, sheet: "Pedidos", header: true },
      typeOverrides: {},
    });
    expect(service.stats.writes).toBe(0);
    expect(new Set(service.stats.scopes)).toEqual(new Set([SIM_READ_ONLY_SCOPE]));
  });

  it("se consulta con SQL desde un dataset, con agregados y filtros", async () => {
    await load();
    const dataset = await newDataset("Pedidos", BY_ID);
    const result = await run(ana, dataset);
    expect(result.origin).toBe("source");
    expect(ids(result)).toEqual([1, 2, 3, 4, 5]);
    expect(result.rows.map((row) => Number(row[2]))).toEqual([100, 200, 300, 400, 500]);

    const byRegion = await newDataset(
      "Por región",
      `select region, count(*) as n, sum(monto) as total, min(cliente) as primero
         from pedidos where monto >= 200 group by region order by region`,
      null,
    );
    const grouped = await run(ana, byRegion);
    expect(grouped.rows.map((row) => [row[0], Number(row[1]), Number(row[2]), row[3]])).toEqual([
      ["centro", 1, 400, "Dani Soto"],
      ["norte", 1, 300, "Carla Paz"],
      ["sur", 2, 700, "Beto Gil"],
    ]);
  });

  it("un rango y una hoja sin encabezados se cargan como se dijo", async () => {
    const loaded = await load("recorte", { range: "B2:C4", header: false });
    expect(loaded.columns.map((column) => column.name)).toEqual(["column_1", "column_2"]);
    expect(loaded.rowCount).toBe(3);
  });

  it("la vista previa muestra columnas y filas sin cargar nada, y los tipos corregidos valen", async () => {
    const preview = await previewResource(deps, ana, { ...target(), options: OPTIONS() });
    expect(preview.columns.map((column) => column.name)).toEqual([
      "id",
      "region",
      "monto",
      "cliente",
    ]);
    expect(preview.rows.length).toBeGreaterThan(0);
    expect(
      await db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
    ).toEqual([]);
    const loaded = await loadResource(deps, ana, {
      ...target(),
      table: "pedidos",
      options: OPTIONS(),
      typeOverrides: { monto: "decimal" },
    });
    expect(loaded.columns.find((column) => column.name === "monto")?.type).toBe("decimal");
  });

  it("quien no administra conexiones no ve ni carga nada", async () => {
    const failure = await appFailure(load("pedidos", {}, viewer));
    expect(failure.code).toBe("forbidden");
    expect(
      await appFailure(previewResource(deps, viewer, { ...target(), options: OPTIONS() })),
    ).toMatchObject({ code: "forbidden" });
  });
});

// ── Refresh ────────────────────────────────────────────────────────────────────────────

describe("un cambio en la planilla se ve al refrescar", () => {
  it("trae lo nuevo en la misma tabla, y la caché del dataset no entrega lo viejo", async () => {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID);
    expect(ids(await run(ana, dataset))).toEqual([1, 2, 3, 4, 5]);

    // Someone edits the spreadsheet: changes an amount, removes a row, adds two and a new column.
    setOrders([
      [1, "norte", 111, "Ana Ruiz"],
      [2, "sur", 200, "Beto Gil"],
      [3, "norte", 300, "Carla Paz"],
      [4, "centro", 400, "Dani Soto"],
      [6, "este", 600, "Fede Luna"],
      [7, "este", 700, "Gaby Ríos"],
    ]);
    const refreshed = await refresh(loaded.id);
    expect(refreshed).toMatchObject({ id: loaded.id, status: "ready", rowCount: 6, error: null });
    const result = await run(ana, dataset);
    expect(ids(result)).toEqual([1, 2, 3, 4, 6, 7]);
    expect(Number(result.rows[0]?.[2])).toBe(111);
    expect(service.stats.writes).toBe(0);
  });

  it("una columna nueva en la hoja aparece al refrescar", async () => {
    const loaded = await load();
    const sheet = planilla.sheets[0];
    if (!sheet) throw new Error("The sheet is missing");
    sheet.rows = [[...HEADER, "estado"], ...ORDERS.map((row) => [...row, "abierto"])];
    const refreshed = await refresh(loaded.id);
    expect(refreshed.columns.map((column) => column.name)).toContain("estado");
  });
});

// ── A failure halfway ──────────────────────────────────────────────────────────────────

describe("un refresco que falla deja la carga anterior entera, nunca una a medias", () => {
  /** The table as it is queried: its rows, and what its audit row says. */
  async function snapshot(id: string, dataset: string) {
    const row = await rowOf(id);
    const result = await run(ana, dataset);
    return {
      rows: ids(result),
      amounts: result.rows.map((r) => Number(r[2])),
      refreshedAt: row.refreshedAt,
      rowCount: row.rowCount,
      columns: row.columns,
      resourceLoad: row.resourceLoad,
    };
  }

  /** Changes what a whole load would give, and breaks the refresh as told. */
  async function failsLike(
    breakIt: () => void,
    repair: () => void,
    expected: { code: string; errorClass: string },
  ): Promise<void> {
    const loaded = await load();
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await snapshot(loaded.id, dataset);
    setOrders(ORDERS.map((row) => [row[0] ?? null, row[1] ?? null, 9, row[3] ?? null]));
    breakIt();
    const failure = await appFailure(refresh(loaded.id));
    expect(failure.code).toBe(expected.code);
    expect(failure.details.errorClass).toBe(expected.errorClass);

    // The provider delivers the whole range before the store touches anything: a read failure
    // arrives before taking the table name, which stays as it was, ready.
    expect(await snapshot(loaded.id, dataset)).toEqual(before);
    const row = await rowOf(loaded.id);
    expect(row).toMatchObject({ status: "ready", error: null });
    const [listed] = (await listResourceTables(deps, ana, target())).tables;
    expect(listed).toMatchObject({ status: "ready", rowCount: 5, error: null });

    // When the provider is fixed, the next refresh leaves all the new and clears the error.
    repair();
    expect(await refresh(loaded.id)).toMatchObject({ status: "ready", rowCount: 5, error: null });
    expect((await snapshot(loaded.id, dataset)).amounts).toEqual([9, 9, 9, 9, 9]);
  }

  const onValues = (path: string) => path.startsWith("/v4/") && path.includes("/values/");

  it("el proveedor corta la respuesta a la mitad", async () => {
    await failsLike(
      () => {
        service.intercept = ({ path }) => (onValues(path) ? { status: 200, cut: true } : undefined);
      },
      () => {
        service.intercept = null;
      },
      { code: "source_error", errorClass: "unavailable" },
    );
  });

  it("el proveedor responde un error del servidor", async () => {
    await failsLike(
      () => {
        service.intercept = ({ path }) =>
          onValues(path) ? { status: 500, body: { error: { status: "INTERNAL" } } } : undefined;
      },
      () => {
        service.intercept = null;
      },
      { code: "source_error", errorClass: "unavailable" },
    );
  });

  it("el proveedor deja de reconocer la credencial", async () => {
    await failsLike(
      () => {
        service.intercept = ({ path }) =>
          path === "/oauth2/token" ? { status: 400, body: { error: "invalid_grant" } } : undefined;
      },
      () => {
        service.intercept = null;
      },
      { code: "source_error", errorClass: "authentication" },
    );
  });

  it("la hoja desaparece de la planilla", async () => {
    const sheets = [...planilla.sheets];
    await failsLike(
      () => {
        planilla.sheets.splice(0, planilla.sheets.length);
      },
      () => {
        planilla.sheets.push(...sheets);
      },
      { code: "source_error", errorClass: "configuration" },
    );
  });

  it("la planilla deja de estar compartida con la cuenta", async () => {
    await failsLike(
      () => {
        planilla.sharedWith.clear();
      },
      () => {
        planilla.sharedWith.add(service.accounts.reader.email);
      },
      { code: "source_error", errorClass: "permission" },
    );
  });

  it("un valor posterior no calza con el tipo que se confirmó: falla en la fila, con la anterior intacta", async () => {
    const loaded = await loadResource(deps, ana, {
      ...target(),
      table: "pedidos",
      options: OPTIONS(),
      typeOverrides: { monto: "decimal" },
    });
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await snapshot(loaded.id, dataset);
    // The last row brings an amount that is not a number.
    setOrders([...ORDERS.slice(0, 4), [5, "sur", "quinientos", "Eli Mora"]]);
    const failure = await appFailure(refresh(loaded.id));
    expect(failure.code).toBe("source_error");
    expect(failure.details.errorClass).toBe("configuration");
    expect(await snapshot(loaded.id, dataset)).toEqual(before);
    expect((await rowOf(loaded.id)).status).toBe("failed");
  });

  it("una falla después de entregar filas de verdad (más de un lote) deja la tabla anterior, con las filas ya pasadas descartadas", async () => {
    const loaded = await loadResource(deps, ana, {
      ...target(),
      table: "pedidos",
      options: OPTIONS(),
      typeOverrides: { monto: "decimal" },
    });
    const dataset = await newDataset("Pedidos", BY_ID, null);
    const before = await snapshot(loaded.id, dataset);
    // More than two load batches: the bad value is in the third, so the store already received two
    // whole batches when the conversion fails.
    const many: SimCell[][] = Array.from({ length: 12_000 }, (_, i) => [
      i + 1,
      "norte",
      i === 11_000 ? "no es un número" : i,
      `cliente ${i}`,
    ]);
    setOrders(many);
    const seen: number[] = [];
    const failure = await appFailure(
      refreshResource(deps, ana, {
        ...target(),
        materializationId: loaded.id,
        onProgress: (progress) => seen.push(progress.rows),
      }),
    );
    expect(failure.code).toBe("source_error");
    expect(failure.details.errorClass).toBe("configuration");
    // Rows passed to the store before the failure: this is really "halfway".
    expect(Math.max(...seen)).toBeGreaterThanOrEqual(LOAD_BATCH_ROWS);
    expect(await snapshot(loaded.id, dataset)).toEqual(before);
    expect(await rowOf(loaded.id)).toMatchObject({ status: "failed", rowCount: 5 });
  });

  it("una primera carga que falla no deja una tabla a la vista", async () => {
    service.intercept = ({ path }) => (onValues(path) ? { status: 200, cut: true } : undefined);
    const failure = await appFailure(load());
    expect(failure.code).toBe("source_error");
    expect((await listResourceTables(deps, ana, target())).tables).toEqual([]);
  });

  it("una falla de lectura llega a quien pidió el refresco por la ruta, y la tabla queda", async () => {
    const loaded = await load();
    service.intercept = ({ path }) => (onValues(path) ? { status: 200, cut: true } : undefined);
    expect((await streamedFailure(loaded.id))?.code).toBe("source_error");
    expect(await rowOf(loaded.id)).toMatchObject({ status: "ready", rowCount: 5 });
  });

  it("una falla a mitad de la entrega termina la respuesta por líneas con el error, y la tabla queda", async () => {
    const loaded = await loadResource(deps, ana, {
      ...target(),
      table: "pedidos",
      options: OPTIONS(),
      typeOverrides: { monto: "decimal" },
    });
    setOrders([...ORDERS.slice(0, 4), [5, "sur", "quinientos", "Eli Mora"]]);
    expect((await streamedFailure(loaded.id))?.code).toBe("source_error");
    expect(await rowOf(loaded.id)).toMatchObject({ status: "failed", rowCount: 5 });
  });
});

// ── Secrets ────────────────────────────────────────────────────────────────────────────

describe("los secretos de la conexión no salen", () => {
  it("ni la llave, ni el pedido firmado ni la ficha aparecen en una respuesta, error, fila, auditoría, historial o registro", async () => {
    const credentials = service.accounts.reader.credentials;
    const key = (JSON.parse(credentials) as { private_key: string }).private_key;
    const keyLine = key.split("\n").find((line) => line.length > 20) ?? "";
    const everything: string[] = [];
    const keep = (value: unknown) => everything.push(JSON.stringify(value) ?? "");

    const loaded = await load();
    keep(loaded);
    keep(await listResourceTables(deps, ana, target()));
    keep(await previewResource(deps, ana, { ...target(), options: OPTIONS() }));
    const dataset = await newDataset("Pedidos", BY_ID, null);
    keep(await run(ana, dataset));

    // The provider repeats everything that reached it, and what it knows, in the body of its
    // errors.
    for (const status of [401, 403, 500]) {
      service.intercept = () => ({
        status,
        body: { error: { message: `${key} ${credentials} Bearer ya29.repetida` } },
      });
      const failure = await appFailure(refresh(loaded.id));
      keep({ code: failure.code, message: failure.message, details: failure.details });
      keep(await streamedFailure(loaded.id));
      const preview = await appFailure(
        previewResource(deps, ana, { ...target(), options: OPTIONS() }),
      );
      keep({ code: preview.code, message: preview.message, details: preview.details });
    }
    service.intercept = null;

    keep(
      await db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
    );
    keep(await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId)));
    keep(await db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId)));
    keep(logLines);

    // The token did travel to the provider (if not, the test proves nothing)...
    expect(
      service.log.some((request) => /^Bearer ya29\./.test(request.headers.authorization ?? "")),
    ).toBe(true);
    // ...and nothing that leaves the app carries it, neither the key, nor its file, nor the token.
    const text = everything.join("\n");
    expect(text).not.toContain(keyLine);
    expect(text).not.toContain(credentials);
    expect(text).not.toMatch(/ya29\./);
    expect(text).toContain("pedidos");
  });
});

describe("la prueba de conexión guardada advierte si la cuenta puede editar", () => {
  /** A connection with whatever account is told, with its test spreadsheet. */
  async function connectAs(
    account: SimulatedSheets["accounts"]["reader"],
    probe: SimSpreadsheet,
  ): Promise<string> {
    const created = await createConnection(roomy(deps), ana, {
      workspaceId,
      name: `Planilla de ${account.email.slice(0, 4)}`,
      connectorId: ONLINE_SPREADSHEET_MANIFEST.id,
      config: { ...sheetsConfig(service, account), testSpreadsheet: probe.id },
    });
    roles.add((await store.placeOf({ workspaceId, connectionId: created.id })).role);
    return created.id;
  }
  const testAs = (id: string) =>
    testConnection({ ...deps, testGuard: roomyTestGuard(db) }, ana, {
      workspaceId,
      connectionId: id,
    });
  const tested = async () =>
    (await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId))).filter(
      (row) => row.action === "connection.tested",
    );

  it("con una cuenta lectora dice que no puede escribir; con una editora advierte; ninguna mira a la otra", async () => {
    const reader = await testAs(connectionId);
    expect(reader).toMatchObject({ ok: true, writeAccess: "not_detected" });

    const mine = service.addSpreadsheet(
      [{ name: "Pedidos", rows: [HEADER] }],
      [],
      [service.accounts.editor],
    );
    const editor = await testAs(await connectAs(service.accounts.editor, mine));
    expect(editor).toMatchObject({ ok: true, writeAccess: "detected" });
    expect(editor.steps.map((step) => `${step.step}:${step.status}`)).toContain(
      "write_check:passed",
    );
  });

  it("si el segundo permiso no se concede, unknown con su motivo, y la conexión carga igual", async () => {
    service.deniedScopes.add(SIM_FILES_READ_ONLY_SCOPE);
    const report = await testAs(connectionId);
    expect(report).toMatchObject({ ok: true, writeAccess: "unknown" });
    expect(report.steps.find((step) => step.step === "write_check")).toMatchObject({
      status: "skipped",
      error: { errorClass: "permission" },
    });
    expect(await load()).toMatchObject({ status: "ready" });
  });

  it("la carga, la vista previa y el refresco que siguen a una prueba piden solo el permiso de lectura", async () => {
    await testAs(connectionId);
    const before = service.stats.scopes.length;
    expect(service.stats.scopes.slice(0, before)).toEqual([
      SIM_READ_ONLY_SCOPE,
      SIM_FILES_READ_ONLY_SCOPE,
    ]);
    const loaded = await load();
    await previewResource(deps, ana, { ...target(), options: OPTIONS() });
    await refresh(loaded.id);
    const after = service.stats.scopes.slice(before);
    expect(after.length).toBeGreaterThan(0);
    expect(new Set(after)).toEqual(new Set([SIM_READ_ONLY_SCOPE]));
    expect(service.stats.writes).toBe(0);
  });

  it("el plazo más largo que acepta el campo de la revisión cabe en el de la prueba, con un tercio de margen", () => {
    // The permissions check goes at the end of the test and has its own deadline, which comes from
    // a connection field. If that field admitted a value greater than the test deadline, with the
    // files API not responding the whole test would fail by deadline instead of saying `unknown`.
    // The connector does not know the app's deadline (it does not go in the contract): this test
    // ties the two.
    const field = ONLINE_SPREADSHEET_MANIFEST.config.fields.find(
      (one) => one.key === "writeCheckMaxSeconds",
    );
    const longest = field !== undefined && "max" in field ? field.max : undefined;
    expect(typeof longest).toBe("number");
    // At least a third of the test deadline is left to resolve, connect, introduce itself and read.
    expect(Number(longest) * 1000).toBeLessThanOrEqual((CONNECTION_TEST_TIMEOUT_MS * 2) / 3);
  });

  it("la auditoría solo anota el resultado: de las planillas que la cuenta ve no queda nada", async () => {
    const other = service.addSpreadsheet(
      [{ name: "HojaConNombreDistintivo", rows: [HEADER] }],
      [service.accounts.reader],
    );
    const report = await testAs(connectionId);
    const rows = await tested();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.after).toEqual({ ok: true });
    const text = [JSON.stringify(report), JSON.stringify(rows), JSON.stringify(logLines)].join(
      "\n",
    );
    for (const hidden of [other.id, planilla.id, "HojaConNombreDistintivo", "Planilla inventada"]) {
      expect(text).not.toContain(hidden);
    }
  });
});
