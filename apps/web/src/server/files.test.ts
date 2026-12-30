/**
 * Upload a file, load it and query it with SQL (task 17 of F1, ADR 0040), with the real database
 * and store. The sales, regions and people are made up.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesConnector } from "@mixto/connector-files";
import { csvText } from "@mixto/connector-files/testing";
import { type ConnectorRegistry, createConnectorRegistry, SourceError } from "@mixto/connectors";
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
  auditLog,
  closeDatabase,
  createDatabase,
  type Database,
  type DatabaseExecutor,
  fileUpload,
  listAudit,
  materialization,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresMaterializationStore,
  type FileStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import type { ShapeRequest } from "@mixto/query";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseLoadEvent } from "@/lib/file-api";
import { createConnection, deleteConnection } from "./connections";
import { createDataset, saveVersion } from "./datasets";
import { loadAsStream } from "./file-load-stream";
import {
  checkFileTable,
  completeUpload,
  discardUpload,
  type FileDeps,
  LOAD_BATCH_ROWS,
  type LoadProgress,
  listFiles,
  loadUpload,
  PREVIEW_CELL_CHARS,
  previewUpload,
  putPart,
  removeTable,
  startUpload,
  suggestTableName,
  sweepStaleUploads,
  UPLOAD_PART_BYTES,
  UPLOAD_STALE_MS,
} from "./files";
import { fingerprintKey, type QueryRunDeps, type QueryRunRequest, runQuery } from "./query-run";
import { runShapedQuery } from "./query-shape";
import { RESOURCE_PREVIEW_TIMEOUT_MS } from "./read-deadline";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const CEILING = {
  maxRows: 100_000,
  timeoutMs: 60_000,
  maxResultBytes: 50 * 1024 * 1024,
  maxBytesRead: 10 ** 9,
};

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
let registry: ConnectorRegistry;
let deps: FileDeps;
let queryDeps: QueryRunDeps;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let first: string;
let second: string;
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
  folder = await mkdtemp(join(tmpdir(), "mixto-archivos-"));
  files = createDiskFileStore(folder);
});

afterAll(async () => {
  await store?.close();
  await t?.drop();
  // The read roles belong to the whole server: they are dropped after dropping the database.
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(folder, { recursive: true, force: true });
});

beforeEach(async () => {
  registry = createConnectorRegistry();
  registry.register(createFilesConnector());
  registry.register(createMemorySqlConnector([]));
  const logger = createLogger({ sink: () => {} });
  const network = createTestContext().network;
  deps = {
    db,
    box,
    registry,
    network,
    logger,
    files,
    store,
    limits: { maxUploadBytes: 50 * 1024 * 1024, maxRows: 1_000_000 },
  };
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
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const ana = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  const beto = await insertUser(db, `beto-${uuidv7()}@ejemplo.test`, "Beto");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  editor = await addMember(db, workspaceId, beto.id, "editor");
  const connect = async (name: string) =>
    (
      await createConnection(roomy(deps), owner, {
        workspaceId,
        name,
        connectorId: "files",
        config: {},
      })
    ).id;
  first = await connect("Archivos de ventas");
  second = await connect("Otros archivos");
  // The read role of each connection belongs to the whole server: it is dropped at the end.
  for (const id of [first, second])
    roles.add((await store.placeOf({ workspaceId, connectionId: id })).role);
});

// ── Test data ──────────────────────────────────────────────────────────────────────────

const REGIONS = ["norte", "sur", "centro", "oeste"];

/** Made-up sales: id, product, region, units, price and date. */
function salesCsv(rows: number): string {
  const body: (string | number)[][] = [];
  for (let i = 1; i <= rows; i += 1) {
    body.push([
      i,
      `producto ${i % 50}`,
      REGIONS[i % REGIONS.length] ?? "norte",
      (i % 9) + 1,
      `${(i % 97) + 1}.50`,
      `2031-0${(i % 9) + 1}-1${i % 9}`,
    ]);
  }
  return csvText(["id", "producto", "region", "unidades", "precio", "fecha"], body);
}

/** Uploads a whole file, in the chunks the app asks for. */
async function upload(
  text: string | Uint8Array,
  options: { connectionId?: string; fileName?: string; actor?: Actor } = {},
) {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  const target = {
    workspaceId,
    connectionId: options.connectionId ?? first,
  };
  const actor = options.actor ?? owner;
  const { upload: announced } = await startUpload(deps, actor, {
    ...target,
    fileName: options.fileName ?? "ventas.csv",
    size: bytes.byteLength,
  });
  for (let index = 0; index < announced.partCount; index += 1) {
    const from = index * announced.partSize;
    await putPart(deps, actor, {
      ...target,
      uploadId: announced.id,
      index,
      body: bytes.subarray(from, Math.min(bytes.byteLength, from + announced.partSize)),
    });
  }
  const { upload: stored } = await completeUpload(deps, actor, {
    ...target,
    uploadId: announced.id,
  });
  return stored;
}

function adHoc(text: string, connectionId = first): QueryRunRequest {
  return {
    target: { kind: "ad_hoc", connectionId, text, parameters: [] },
    params: {},
    origin: "editor",
  };
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    return error;
  }
  throw new Error("expected an error");
}

async function appFailure(run: Promise<unknown>) {
  const error = await failure(run);
  if (!isAppError(error)) throw error;
  return error;
}

/** The audit rows of the test workspace (the database is shared between the tests). */
const materializations = () =>
  db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId));
const uploadRows = () =>
  db.select().from(fileUpload).where(eq(fileUpload.workspaceId, workspaceId));

const tables = (connectionId = first) => listFiles(deps, owner, { workspaceId, connectionId });

// ── End to end ─────────────────────────────────────────────────────────────────────────

describe("subir, cargar y consultar", () => {
  it("un archivo de varios trozos se sube, se ve de antemano, se carga y se consulta con SQL", async () => {
    // More than eight megabytes: at least three chunks.
    const rows = 250_000;
    const text = salesCsv(rows);
    expect(text.length).toBeGreaterThan(2 * UPLOAD_PART_BYTES);
    const stored = await upload(text);
    expect(stored).toMatchObject({
      status: "stored",
      partCount: Math.ceil(text.length / UPLOAD_PART_BYTES),
    });
    expect(stored.partCount).toBeGreaterThanOrEqual(3);

    const preview = await previewUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      options: {},
    });
    expect(preview.suggestedTable).toBe("ventas");
    expect(preview.columns).toEqual([
      { name: "id", type: "integer" },
      { name: "producto", type: "text" },
      { name: "region", type: "text" },
      { name: "unidades", type: "integer" },
      { name: "precio", type: "decimal" },
      { name: "fecha", type: "date" },
    ]);
    expect(preview.rows).toHaveLength(20);
    expect(preview.rows[0]).toEqual([1, "producto 1", "sur", 2, "2.50", "2031-02-11"]);

    const progress: LoadProgress[] = [];
    const loaded = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "ventas",
      options: {},
      typeOverrides: Object.fromEntries(preview.columns.map((c) => [c.name, c.type])),
      onProgress: (p) => progress.push(p),
    });
    expect(loaded).toMatchObject({ table: "ventas", status: "ready", rowCount: rows });
    expect(loaded.columns.map((c) => c.sourceType)).toEqual([
      "bigint",
      "text",
      "text",
      "bigint",
      "numeric",
      "date",
    ]);
    // The progress counts rows and bytes, and ends with everything.
    expect(progress.at(-1)).toMatchObject({ phase: "loading", rows });
    expect(progress.every((p) => p.total === text.length)).toBe(true);
    expect(progress.map((p) => p.rows)).toEqual(
      [...progress.map((p) => p.rows)].sort((a, b) => a - b),
    );

    const result = await runQuery(
      queryDeps,
      owner,
      workspaceId,
      adHoc(
        "select region, count(*) as filas, sum(unidades)::bigint as unidades from ventas group by region order by region",
      ),
    );
    const expected = REGIONS.map((region) => {
      let count = 0;
      let units = 0;
      for (let i = 1; i <= rows; i += 1) {
        if (REGIONS[i % REGIONS.length] === region) {
          count += 1;
          units += (i % 9) + 1;
        }
      }
      return [region, count, units];
    }).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(result.rows).toEqual(expected);
    expect(result.truncated).toBe(false);

    // What is left in sight: the table with its file and its how it was read.
    const overview = await tables();
    expect(overview.pending).toEqual([]);
    expect(overview.tables).toHaveLength(1);
    expect(overview.tables[0]).toMatchObject({
      table: "ventas",
      status: "ready",
      upload: {
        fileName: "ventas.csv",
        size: text.length,
        load: { table: "ventas", settingsVersion: 5 },
      },
    });
    // Both actions stay in the audit, without a single row.
    const audit = await listAudit(db, { workspaceId });
    const actions = audit.rows.map((row) => row.action);
    expect(actions).toContain("file_upload.created");
    expect(actions).toContain("materialization.refreshed");
    expect(JSON.stringify(audit.rows)).not.toContain("producto 1");
  }, 120_000);

  it("la vista previa recorta los valores muy largos: es una muestra, no el archivo", async () => {
    // More than twenty rows of two values twenty times longer than what the preview shows: what is
    // tested is the trimming, not the size (with 300,000 characters per value it was 15 MB per
    // test, and with the machine loaded it passed 5 s).
    const long = "x".repeat(PREVIEW_CELL_CHARS * 20);
    const lines = ["corto,largo,otro"];
    for (let i = 0; i < 25; i += 1) lines.push(`${i},${long},${long}`);
    const stored = await upload(`${lines.join("\n")}\n`);
    const preview = await previewUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      options: {},
    });
    expect(preview.rows).toHaveLength(20);
    expect(preview.columns.map((column) => column.type)).toEqual(["integer", "text", "text"]);
    expect(preview.rows[0]?.[0]).toBe(0);
    expect(preview.rows[0]?.[1]).toBe(`${"x".repeat(PREVIEW_CELL_CHARS)}…`);
    expect(JSON.stringify(preview).length).toBeLessThan(100_000);
    // On loading nothing is trimmed.
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "largos",
      options: {},
      typeOverrides: {},
    });
    const result = await runQuery(
      queryDeps,
      owner,
      workspaceId,
      adHoc("select min(length(largo)), count(*) from largos"),
    );
    expect(result.rows).toEqual([[PREVIEW_CELL_CHARS * 20, 25]]);
  });

  it("la vista previa de un JSON recorta también sus columnas JSON", async () => {
    const items = Array.from({ length: PREVIEW_CELL_CHARS }, (_, id) => ({ id }));
    const stored = await upload(JSON.stringify([{ corto: [1], largo: items }]), {
      fileName: "anidado.json",
    });
    const preview = await previewUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      options: {},
    });
    expect(preview.columns.map((column) => column.type)).toEqual(["json", "json"]);
    expect(preview.rows[0]?.[0]).toEqual([1]);
    expect(preview.rows[0]?.[1]).toBe(`${JSON.stringify(items).slice(0, PREVIEW_CELL_CHARS)}…`);
  });

  it("lo que se propone al cargar de nuevo una carga antigua lee como se leyó (ADR 0238)", async () => {
    const one = await upload(csvText(["n"], [[1], [2]]), { fileName: "uno.csv" });
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: one.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    // As version 3 of the connector left it: «punto» set and no date order.
    const [stored] = await uploadRows();
    const old = { ...(stored?.load as Record<string, unknown>), settingsVersion: 3 };
    await db
      .update(fileUpload)
      .set({ load: { ...old, options: { delimiter: "comma", decimalSeparator: "point" } } })
      .where(eq(fileUpload.id, one.id));

    expect((await tables()).tables[0]?.upload?.load).toMatchObject({
      settingsVersion: 5,
      options: { delimiter: "comma", decimalSeparator: "plain", dateOrder: "iso" },
    });
  });

  it("cargar con el nombre de una tabla que ya existe no la reemplaza sin decirlo (revisión de la tarea 28)", async () => {
    const one = await upload(csvText(["n"], [[1], [2], [3]]), { fileName: "uno.csv" });
    const loaded = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: one.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    const before = await db.select().from(materialization);
    const two = await upload(csvText(["n"], [[10], [20]]), { fileName: "dos.csv" });
    const again = { workspaceId, connectionId: first, uploadId: two.id, options: {} };
    // Another file, the same table name, and the request does not say it replaces it: it does not
    // go on, and says which table is already there.
    const clash = await appFailure(
      loadUpload(deps, owner, { ...again, table: "cifras", typeOverrides: {} }),
    );
    expect(clash.code).toBe("conflict");
    expect(clash.details).toEqual({ reason: "table_exists", tableId: loaded.id });
    // The table, its audit row and the file that feeds it remain as they were.
    expect(await db.select().from(materialization)).toEqual(before);
    expect(
      (await runQuery(queryDeps, owner, workspaceId, adHoc("select n from cifras order by n")))
        .rows,
    ).toEqual([[1], [2], [3]]);
    const kept = await tables();
    expect(kept.tables[0]?.upload?.fileName).toBe("uno.csv");
    expect(kept.pending.map((item) => item.id)).toEqual([two.id]);
    expect((await files.list(`uploads/${workspaceId}/${one.id}/`)).length).toBeGreaterThan(0);
    // Saying it replaces another table, or one that does not exist, does not serve either.
    const other = await upload(csvText(["n"], [[7]]), { fileName: "tres.csv" });
    const otherTable = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: other.id,
      table: "otras",
      options: {},
      typeOverrides: {},
    });
    const wrong = await appFailure(
      loadUpload(deps, owner, {
        ...again,
        table: "cifras",
        typeOverrides: {},
        replaces: otherTable.id,
      }),
    );
    expect(wrong.code).toBe("validation_failed");
    expect(wrong.details.problems).toEqual([{ field: "replaces", problem: "other_table" }]);
    expect(
      (
        await appFailure(
          loadUpload(deps, owner, {
            ...again,
            table: "cifras",
            typeOverrides: {},
            replaces: uuidv7(),
          }),
        )
      ).code,
    ).toBe("not_found");
    expect(
      (
        await appFailure(
          loadUpload(deps, owner, {
            ...again,
            table: "cifras",
            typeOverrides: {},
            replaces: "cifras",
          }),
        )
      ).details.problems,
    ).toEqual([{ field: "replaces", problem: "invalid" }]);
    expect(
      (await runQuery(queryDeps, owner, workspaceId, adHoc("select n from cifras order by n")))
        .rows,
    ).toEqual([[1], [2], [3]]);
  });

  it("cargar de nuevo, diciendo qué tabla, la reemplaza de una vez y el archivo anterior se va", async () => {
    const one = await upload(csvText(["n"], [[1], [2], [3]]), { fileName: "uno.csv" });
    const loaded = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: one.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    const two = await upload(csvText(["n"], [[10], [20]]), { fileName: "dos.csv" });
    const again = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: two.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
      replaces: loaded.id,
    });
    expect(again.id).toBe(loaded.id);
    expect(again.rowCount).toBe(2);
    const result = await runQuery(
      queryDeps,
      owner,
      workspaceId,
      adHoc("select n from cifras order by n"),
    );
    expect(result.rows).toEqual([[10], [20]]);
    const overview = await tables();
    expect(overview.tables).toHaveLength(1);
    expect(overview.tables[0]?.upload?.fileName).toBe("dos.csv");
    // The first no longer exists: neither its count nor its chunks.
    expect(await db.select().from(fileUpload).where(eq(fileUpload.id, one.id))).toEqual([]);
    expect(await files.list(`uploads/${workspaceId}/${one.id}/`)).toEqual([]);
  });

  it("con otras opciones se lee otra cosa: separador, coma decimal y texto que es vacío", async () => {
    const stored = await upload("producto;precio;nota\nlápiz;1,5;NA\ncuaderno;12,25;ok\n");
    const common = { workspaceId, connectionId: first, uploadId: stored.id };
    const options = { delimiter: "semicolon", decimalSeparator: "comma", nullText: "NA" };
    const preview = await previewUpload(deps, owner, { ...common, options });
    expect(preview.columns.map((c) => c.type)).toEqual(["text", "decimal", "text"]);
    expect(preview.rows).toEqual([
      ["lápiz", "1.5", null],
      ["cuaderno", "12.25", "ok"],
    ]);
    await loadUpload(deps, owner, {
      ...common,
      table: "precios",
      options,
      typeOverrides: {},
    });
    const result = await runQuery(
      queryDeps,
      owner,
      workspaceId,
      adHoc("select sum(precio) from precios where nota is null"),
    );
    expect(result.rows).toEqual([["1.5"]]);
  });

  it("una tabla cargada que no cabe en el tope se agrupa en el almacén (ADR 0226)", async () => {
    const stored = await upload(salesCsv(3000));
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "ventas",
      options: {},
      typeOverrides: {},
    });
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: first,
      name: "Ventas cargadas",
      query: "select * from ventas order by id",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: created.id, publish: true });
    const runner = new ShapeRunner({
      ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
      workerOptions: COMPILED,
    });
    const shape: ShapeRequest = {
      shape: {
        groupBy: ["producto"],
        measures: [
          { name: "venta", agg: "sum", field: "precio" },
          { name: "media", agg: "avg", field: "unidades" },
        ],
        sort: [{ field: "venta", direction: "desc" }],
        limit: { count: 5, rest: true },
      },
      slots: { x: ["producto"], y: ["venta", "media"] },
    };
    const shaped = async (limits?: { maxRows: number }) => {
      const response = await runShapedQuery(queryDeps, owner, workspaceId, {
        datasetId: created.id,
        params: {},
        results: new Map([["r", shape]]),
        variables: {},
        runner,
        ...(limits === undefined ? {} : { limits }),
      });
      const outcome = response.results.get("r");
      if (outcome === undefined || !outcome.ok) throw outcome?.error ?? new Error("Sin forma");
      return { rows: outcome.result.rows, truncated: response.run.truncated };
    };
    try {
      const all = await shaped();
      const cut = await shaped({ maxRows: 30 });
      expect([all.truncated, cut.truncated]).toEqual([false, true]);
      expect(all.rows).toHaveLength(6);
      expect(cut.rows).toEqual(all.rows);
    } finally {
      await runner.close();
    }
  });

  it("un JSON se sube, se ve con sus columnas aplanadas, se carga y se consulta con SQL", async () => {
    const document = JSON.stringify({
      total: 2,
      datos: [
        { id: 1, cliente: { nombre: "Ana" }, etiquetas: ["a", "b"], dia: "2031-03-04" },
        { id: 2, cliente: { nombre: "Beto" }, etiquetas: [], dia: "2031-03-05", monto: 12.5 },
      ],
    });
    const stored = await upload(document, { fileName: "pedidos.json" });
    const common = { workspaceId, connectionId: first, uploadId: stored.id };
    // Without saying where the rows are, the error says what to write.
    const error = await failure(previewUpload(deps, owner, { ...common, options: {} }));
    expect((error as SourceError).sourceMessage).toContain('such as "datos"');

    const options = { recordsPath: "datos" };
    const preview = await previewUpload(deps, owner, { ...common, options });
    expect(preview.suggestedTable).toBe("pedidos");
    expect(preview.columns).toEqual([
      { name: "id", type: "integer" },
      { name: "cliente.nombre", type: "text" },
      { name: "etiquetas", type: "json" },
      { name: "dia", type: "date" },
      { name: "monto", type: "decimal" },
    ]);
    const loaded = await loadUpload(deps, owner, {
      ...common,
      table: "pedidos",
      options,
      typeOverrides: {},
    });
    expect(loaded).toMatchObject({ table: "pedidos", status: "ready", rowCount: 2 });
    const result = await runQuery(
      queryDeps,
      owner,
      workspaceId,
      adHoc('select "cliente.nombre", etiquetas ->> 0, monto, dia from pedidos order by id'),
    );
    expect(result.rows).toEqual([
      ["Ana", "a", null, "2031-03-04"],
      ["Beto", null, "12.5", "2031-03-05"],
    ]);
  });

  it("un JSON Lines se sube y se carga, y uno con una línea rota dice cuál", async () => {
    const good = await upload('{"id":1}\n{"id":2}\n', { fileName: "eventos.jsonl" });
    const loaded = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: good.id,
      table: "eventos",
      options: {},
      typeOverrides: {},
    });
    expect(loaded).toMatchObject({ table: "eventos", rowCount: 2 });

    const bad = await upload('{"id":1}\n{"id":}\n', { fileName: "roto.ndjson" });
    const error = await failure(
      previewUpload(deps, owner, {
        workspaceId,
        connectionId: first,
        uploadId: bad.id,
        options: {},
      }),
    );
    expect((error as SourceError).sourceMessage).toBe(
      'line 2, column 7: a value is missing before "}"',
    );
  });
});

// ── Upload ─────────────────────────────────────────────────────────────────────────────

describe("the preview has a deadline", () => {
  it("past the deadline it fails like a slow source, returning no rows", async () => {
    const stored = await upload(salesCsv(3));
    const asked: number[] = [];
    const after = (ms: number, fire: () => void) => {
      asked.push(ms);
      fire();
      return () => {};
    };
    await expect(
      previewUpload({ ...deps, timeouts: { after } }, owner, {
        workspaceId,
        connectionId: first,
        uploadId: stored.id,
        options: {},
      }),
    ).rejects.toMatchObject({ errorClass: "timeout" });
    expect(asked).toEqual([RESOURCE_PREVIEW_TIMEOUT_MS]);
  });
});

describe("lo que se rechaza al subir", () => {
  const start = (size: unknown, fileName: unknown = "a.csv") =>
    startUpload(deps, owner, { workspaceId, connectionId: first, fileName, size });

  it("un archivo de un tipo que no se lee, sin nombre o con un nombre que sale de la carpeta", async () => {
    // A spreadsheet of the old format, which is not a zip of XML parts.
    expect((await appFailure(start(10, "a.xls"))).details).toMatchObject({
      reason: "unsupported_extension",
      extensions: ["csv", "tsv", "txt", "xlsx", "json", "jsonl", "ndjson"],
    });
    for (const name of ["", "   ", "../a.csv", "a/b.csv", "a\u0000.csv", "sin-extension"]) {
      const error = await appFailure(start(10, name));
      expect(error.code, name).toBe("validation_failed");
    }
    expect((await start(10, "  Ventas Mayo.CSV ")).upload.fileName).toBe("Ventas Mayo.CSV");
  });

  it("un tamaño que no sirve, o más que el tope de la instalación", async () => {
    for (const size of [0, -1, 1.5, "10", null, Number.NaN]) {
      expect((await appFailure(start(size))).code, String(size)).toBe("validation_failed");
    }
    const big = await appFailure(start(deps.limits.maxUploadBytes + 1));
    expect(big.details).toMatchObject({
      reason: "file_too_large",
      maxBytes: deps.limits.maxUploadBytes,
    });
  });

  it("un trozo que no pesa lo que toca, o que no existe", async () => {
    const { upload: announced } = await start(UPLOAD_PART_BYTES + 5);
    const target = { workspaceId, connectionId: first, uploadId: announced.id };
    expect(announced.partCount).toBe(2);
    for (const [index, size] of [
      [0, 10],
      [1, 6],
      [1, 4],
    ] as const) {
      const error = await appFailure(
        putPart(deps, owner, { ...target, index, body: new Uint8Array(size) }),
      );
      expect(error.details.reason, `${index}:${size}`).toBe("invalid_part");
    }
    // A chunk number that does not exist is rejected even if it weighs what a real chunk weighs.
    for (const [index, size] of [
      [-1, UPLOAD_PART_BYTES],
      [2, UPLOAD_PART_BYTES],
      [2, 5],
      [1.5, 5],
    ] as const) {
      const error = await appFailure(
        putPart(deps, owner, { ...target, index, body: new Uint8Array(size) }),
      );
      expect(error.details, `${index}:${size}`).toMatchObject({
        problems: [{ field: "index", problem: "out_of_range" }],
      });
    }
    expect(await files.list(`uploads/${workspaceId}/${announced.id}/`)).toEqual([]);
  });

  it("no se cierra una subida a la que le faltan trozos, y no se carga una sin cerrar", async () => {
    const { upload: announced } = await start(UPLOAD_PART_BYTES + 5);
    const target = { workspaceId, connectionId: first, uploadId: announced.id };
    // Real text: a chunk of zeros is a binary and no longer closes.
    await putPart(deps, owner, {
      ...target,
      index: 0,
      body: new Uint8Array(UPLOAD_PART_BYTES).fill(0x61),
    });
    const missing = await appFailure(completeUpload(deps, owner, target));
    expect(missing.details).toMatchObject({ reason: "parts_missing", missing: [1], count: 1 });
    const attempts = [
      () => previewUpload(deps, owner, { ...target, options: {} }),
      () => loadUpload(deps, owner, { ...target, table: "x", options: {}, typeOverrides: {} }),
    ];
    for (const attempt of attempts) {
      expect((await appFailure(attempt())).details.reason).toBe("upload_incomplete");
    }
    // On finishing the last chunk, it closes.
    await putPart(deps, owner, { ...target, index: 1, body: new Uint8Array(5).fill(0x61) });
    expect((await completeUpload(deps, owner, target)).upload.status).toBe("stored");
    // One more chunk after closing changes nothing.
    expect(
      (await appFailure(putPart(deps, owner, { ...target, index: 1, body: new Uint8Array(5) })))
        .details.reason,
    ).toBe("upload_complete");
  });

  it("una subida no sirve en otra conexión ni en otro espacio", async () => {
    const stored = await upload("n\n1\n");
    const elsewhere = { workspaceId, connectionId: second, uploadId: stored.id };
    expect((await appFailure(previewUpload(deps, owner, { ...elsewhere, options: {} }))).code).toBe(
      "not_found",
    );
    expect((await appFailure(discardUpload(deps, owner, elsewhere))).code).toBe("not_found");
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const stranger = await addMember(
      db,
      other,
      (await insertUser(db, `zoe-${uuidv7()}@ejemplo.test`)).id,
      OWNER_ROLE,
    );
    const error = await appFailure(
      previewUpload(deps, stranger, {
        workspaceId: other,
        connectionId: first,
        uploadId: stored.id,
        options: {},
      }),
    );
    expect(error.code).toBe("not_found");
    // Whoever administers another workspace also cannot put chunks on a half upload, or close it,
    // or discard it, or load it, even knowing the connection number and the upload number.
    const { upload: open } = await start(5);
    const foreign = { workspaceId: other, connectionId: first };
    const attempts = [
      () =>
        putPart(deps, stranger, {
          ...foreign,
          uploadId: open.id,
          index: 0,
          body: new Uint8Array(5),
        }),
      () => completeUpload(deps, stranger, { ...foreign, uploadId: open.id }),
      () => discardUpload(deps, stranger, { ...foreign, uploadId: open.id }),
      () => discardUpload(deps, stranger, { ...foreign, uploadId: stored.id }),
      () =>
        loadUpload(deps, stranger, {
          ...foreign,
          uploadId: stored.id,
          table: "ajena",
          options: {},
          typeOverrides: {},
        }),
    ];
    for (const attempt of attempts) expect((await appFailure(attempt())).code).toBe("not_found");
    expect(await files.list(`uploads/${workspaceId}/${open.id}/`)).toEqual([]);
    expect((await uploadRows()).map((row) => row.id).sort()).toEqual([stored.id, open.id].sort());
    expect(await materializations()).toEqual([]);
  });

  it("solo una conexión de archivos recibe archivos", async () => {
    const sql = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Tienda",
      connectorId: "memory-sql",
      config: { host: "tienda.ejemplo.test", port: 7000, user: "lectora", password: "clave-1234" },
    });
    const error = await appFailure(
      startUpload(deps, owner, {
        workspaceId,
        connectionId: sql.id,
        fileName: "a.csv",
        size: 10,
      }),
    );
    expect(error.details.reason).toBe("not_an_upload_source");
  });

  it("quien no administra conexiones no sube, ve, carga ni quita nada", async () => {
    const stored = await upload("n\n1\n");
    const target = { workspaceId, connectionId: first };
    const { upload: open } = await start(5);
    const loaded = await loadUpload(deps, owner, {
      ...target,
      uploadId: (await upload("n\n2\n")).id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    const attempts = [
      () => startUpload(deps, editor, { ...target, fileName: "a.csv", size: 10 }),
      () => listFiles(deps, editor, target),
      () => previewUpload(deps, editor, { ...target, uploadId: stored.id, options: {} }),
      () =>
        loadUpload(deps, editor, {
          ...target,
          uploadId: stored.id,
          table: "x",
          options: {},
          typeOverrides: {},
        }),
      () => discardUpload(deps, editor, { ...target, uploadId: stored.id }),
      () =>
        putPart(deps, editor, {
          ...target,
          uploadId: open.id,
          index: 0,
          body: new Uint8Array(5),
        }),
      () => completeUpload(deps, editor, { ...target, uploadId: open.id }),
      () => removeTable(deps, editor, { ...target, materializationId: loaded.id }),
    ];
    for (const attempt of attempts) expect((await appFailure(attempt())).code).toBe("forbidden");
    // Nothing changed: the chunk was not saved and the table remains.
    expect(await files.list(`uploads/${workspaceId}/${open.id}/`)).toEqual([]);
    expect((await tables()).tables.map((table) => table.table)).toEqual(["cifras"]);
  });

  it("las subidas que no se terminaron o no se cargaron se limpian a las 24 horas", async () => {
    const old = await upload("n\n1\n");
    await db
      .update(fileUpload)
      .set({ createdAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) })
      .where(eq(fileUpload.id, old.id));
    // One just as old that feeds a table stays: it is loaded again with it.
    const used = await upload("n\n3\n");
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: used.id,
      table: "viejas",
      options: {},
      typeOverrides: {},
    });
    await db
      .update(fileUpload)
      .set({ createdAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) })
      .where(eq(fileUpload.id, used.id));
    const fresh = await upload("n\n2\n");
    const overview = await tables();
    expect(overview.pending.map((item) => item.id)).toEqual([fresh.id]);
    expect(await files.list(`uploads/${workspaceId}/${old.id}/`)).toEqual([]);
    expect(overview.tables.map((table) => table.upload?.id)).toEqual([used.id]);
    expect(await files.list(`uploads/${workspaceId}/${used.id}/`)).toHaveLength(1);
  });

  it("descartar una subida borra sus trozos y lo anota", async () => {
    const stored = await upload("n\n1\n");
    await discardUpload(deps, owner, { workspaceId, connectionId: first, uploadId: stored.id });
    expect((await tables()).pending).toEqual([]);
    expect(await files.list(`uploads/${workspaceId}/${stored.id}/`)).toEqual([]);
    const audit = await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId));
    expect(audit.map((row) => row.action)).toContain("file_upload.deleted");
  });
});

// ── Load ───────────────────────────────────────────────────────────────────────────────

describe("lo que pasa cuando la carga no sale", () => {
  const load = (
    uploadId: string,
    table: string,
    typeOverrides: Record<string, string> = {},
    replaces?: string,
  ) =>
    loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId,
      table,
      options: {},
      typeOverrides,
      ...(replaces === undefined ? {} : { replaces }),
    });

  it("un valor que no cabe en su tipo dice la fila y la columna, y no deja una tabla vacía", async () => {
    const stored = await upload("id,monto\n1,10\n2,mucho\n3,5\n");
    const error = await failure(load(stored.id, "pagos", { id: "integer", monto: "integer" }));
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).errorClass).toBe("configuration");
    expect((error as SourceError).sourceMessage).toBe(
      'row 3, column "monto" cannot be read as integer',
    );
    expect((await tables()).tables).toEqual([]);
    expect(await materializations()).toEqual([]);
    // The file is still there to try again with another type.
    expect((await tables()).pending.map((item) => item.id)).toEqual([stored.id]);
    const retried = await load(stored.id, "pagos", { id: "integer", monto: "text" });
    expect(retried.rowCount).toBe(3);
  });

  it("si la tabla ya tenía datos, una carga que falla los deja y lo dice", async () => {
    const good = await upload("n\n1\n2\n3\n");
    const cifras = await load(good.id, "cifras");
    const bad = await upload("n\n1\ncuatro\n");
    const error = await failure(load(bad.id, "cifras", { n: "integer" }, cifras.id));
    expect((error as SourceError).sourceMessage).toBe(
      'row 3, column "n" cannot be read as integer',
    );
    const result = await runQuery(
      queryDeps,
      owner,
      workspaceId,
      adHoc("select count(*) from cifras"),
    );
    expect(result.rows).toEqual([[3]]);
    const [table] = (await tables()).tables;
    expect(table).toMatchObject({
      table: "cifras",
      status: "failed",
      rowCount: 3,
      error: { code: "source_error", errorClass: "configuration" },
    });
    // The table is still fed by the good file.
    expect(table?.upload?.fileName).toBe("ventas.csv");
  });

  it("un archivo que no es texto de esa codificación falla antes de crear nada", async () => {
    const bytes = Uint8Array.from([0x6e, 0x0a, 0x4d, 0xe9, 0x78, 0x69, 0x63, 0x6f, 0x0a]);
    const stored = await upload(bytes);
    const error = await failure(load(stored.id, "lugares"));
    expect((error as SourceError).sourceMessage).toContain("encoding");
    expect(await materializations()).toEqual([]);
    const loaded = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "lugares",
      options: { encoding: "windows-1252" },
      typeOverrides: {},
    });
    expect(loaded.rowCount).toBe(1);
    const result = await runQuery(queryDeps, owner, workspaceId, adHoc("select n from lugares"));
    expect(result.rows).toEqual([["México"]]);
  });

  it("más filas que el tope de la instalación se cortan sin dejar nada", async () => {
    const stored = await upload(
      csvText(
        ["n"],
        Array.from({ length: 11 }, (_, i) => [i]),
      ),
    );
    const small = { ...deps, limits: { ...deps.limits, maxRows: 10 } };
    const error = await failure(
      loadUpload(small, owner, {
        workspaceId,
        connectionId: first,
        uploadId: stored.id,
        table: "cifras",
        options: {},
        typeOverrides: {},
      }),
    );
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).errorClass).toBe("limit_exceeded");
    expect(await materializations()).toEqual([]);
  });

  it("un nombre de columna que el almacén no admite, o un nombre de tabla que no sirve", async () => {
    const stored = await upload("id,xmin\n1,2\n");
    const error = await appFailure(load(stored.id, "cifras"));
    expect(error.details).toMatchObject({ reason: "invalid_columns", problem: "reserved" });
    expect(await materializations()).toEqual([]);
    for (const name of [
      "",
      "Ventas",
      "con espacio",
      "1cifras",
      "pg_cifras",
      "a".repeat(64),
      "ñu",
    ]) {
      const bad = await appFailure(load(stored.id, name));
      expect(bad.details, name).toMatchObject({ problems: [{ field: "table" }] });
    }
  });

  it("el nombre que se propone para la tabla siempre sirve", () => {
    for (const fileName of [
      "Ventas de mayo.csv",
      "2031 ventas.csv",
      // Starts with a number and already takes the whole length: the prefix cannot take it past the
      // cap.
      `${"9".repeat(63)}.csv`,
      `${"a".repeat(80)}.csv`,
      `pg_${"a".repeat(62)}.csv`,
      "pg_stat.csv",
      "ÑANDÚ.csv",
      "....csv",
      // Words SQL reserves: without quotes they do not name a table.
      "user.csv",
      "Order.csv",
      "select.txt",
    ]) {
      const suggested = suggestTableName(fileName);
      expect(checkFileTable(suggested), fileName).toBe(suggested);
    }
    expect(suggestTableName("Ventas de mayo.csv")).toBe("ventas_de_mayo");
    expect(suggestTableName("user.csv")).toBe("t_user");
  });

  it("una palabra que SQL reserva no sirve de nombre de tabla: sin comillas se leería otra cosa", async () => {
    const stored = await upload("n\n41\n");
    for (const name of ["user", "order", "select", "current_date", "limit", "left", "table"]) {
      const bad = await appFailure(load(stored.id, name));
      expect(bad.details, name).toMatchObject({
        problems: [{ field: "table", problem: "reserved_name" }],
      });
    }
    // All those the store database reserves are covered.
    const reserved = await db.execute<{ word: string }>(
      sql`select word from pg_get_keywords() where catcode in ('R', 'T') order by word`,
    );
    expect(reserved.rows.length).toBeGreaterThan(90);
    const accepted = reserved.rows
      .map((row) => row.word)
      .filter((word) => {
        try {
          checkFileTable(word);
          return true;
        } catch {
          return false;
        }
      });
    expect(accepted).toEqual([]);
    expect(await materializations()).toEqual([]);
  });

  it("una opción que el conector no conoce se rechaza con su campo", async () => {
    const stored = await upload("n\n1\n");
    const error = await appFailure(
      loadUpload(deps, owner, {
        workspaceId,
        connectionId: first,
        uploadId: stored.id,
        table: "cifras",
        options: { delimiter: "dos puntos" },
        typeOverrides: {},
      }),
    );
    expect(error.details).toMatchObject({ problems: [{ field: "delimiter" }] });
  });

  it("el nombre de una tabla de otra conexión no se pisa", async () => {
    const mine = await upload("n\n1\n");
    await load(mine.id, "cifras");
    const theirs = await upload("n\n2\n", { connectionId: second });
    const error = await appFailure(
      loadUpload(deps, owner, {
        workspaceId,
        connectionId: second,
        uploadId: theirs.id,
        table: "cifras",
        options: {},
        typeOverrides: {},
      }),
    );
    expect(error.details.reason).toBe("table_taken");
    const result = await runQuery(queryDeps, owner, workspaceId, adHoc("select n from cifras"));
    expect(result.rows).toEqual([[1]]);
  });

  it("cancelar la carga deja la tabla anterior como estaba", async () => {
    const good = await upload("n\n1\n2\n");
    await load(good.id, "cifras");
    const next = await upload(
      csvText(
        ["n"],
        Array.from({ length: 50_000 }, (_, i) => [i]),
      ),
    );
    const controller = new AbortController();
    const running = loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: next.id,
      table: "cifras",
      options: {},
      typeOverrides: { n: "integer" },
      signal: controller.signal,
      onProgress: (p) => {
        if (p.rows > 0) controller.abort(new Error("cancelado"));
      },
    });
    await failure(running);
    const result = await runQuery(
      queryDeps,
      owner,
      workspaceId,
      adHoc("select count(*) from cifras"),
    );
    expect(result.rows).toEqual([[2]]);
  });
});

// ── Remove ─────────────────────────────────────────────────────────────────────────────

describe("quitar lo cargado", () => {
  it("quitar una tabla borra sus filas, su archivo y lo anota", async () => {
    const stored = await upload("n\n1\n");
    const table = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    await removeTable(deps, owner, {
      workspaceId,
      connectionId: first,
      materializationId: table.id,
    });
    expect((await tables()).tables).toEqual([]);
    expect(await files.list(`uploads/${workspaceId}/${stored.id}/`)).toEqual([]);
    const error = await appFailure(
      runQuery(queryDeps, owner, workspaceId, adHoc("select n from cifras")),
    );
    expect(error.code).toBe("source_error");
    const actions = (await listAudit(db, { workspaceId })).rows.map((row) => row.action);
    expect(actions).toContain("materialization.deleted");
    expect(actions).toContain("file_upload.deleted");
  });

  it("cargar o quitar una tabla solo suelta los archivos de su conexión, no el de otra con el mismo nombre", async () => {
    // A file of the second connection that says it feeds "cifras" (left by a table of its own with
    // that name that is no longer there). The tables belong to each connection (ADR 0064): what the
    // first does with its "cifras" does not touch it.
    const theirs = await upload("n\n9\n", { connectionId: second });
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: second,
      uploadId: theirs.id,
      table: "otras_cifras",
      options: {},
      typeOverrides: {},
    });
    await db.update(fileUpload).set({ tableName: "cifras" }).where(eq(fileUpload.id, theirs.id));
    const theirKeys = await files.list(`uploads/${workspaceId}/${theirs.id}/`);
    expect(theirKeys.length).toBeGreaterThan(0);

    const first1 = await upload("n\n1\n");
    const cifras = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: first1.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    // Reloading "cifras" with another file releases the first one's previous file, not the
    // second's.
    const first2 = await upload("n\n2\n");
    const table = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: first2.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
      replaces: cifras.id,
    });
    const left = async () =>
      (await uploadRows()).map((row) => row.id).filter((id) => id !== first2.id);
    expect(await left()).toEqual([theirs.id]);
    // Removing the table takes its file, and leaves the second connection's.
    await removeTable(deps, owner, {
      workspaceId,
      connectionId: first,
      materializationId: table.id,
    });
    expect((await uploadRows()).map((row) => row.id)).toEqual([theirs.id]);
    expect(await files.list(`uploads/${workspaceId}/${theirs.id}/`)).toEqual(theirKeys);
  });

  it("otra conexión no quita una tabla de esta, ni por su id ni por su nombre", async () => {
    const stored = await upload("n\n1\n2\n");
    const table = await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    const keys = await files.list(`uploads/${workspaceId}/${stored.id}/`);
    // Through the second connection, with the id of the first one's table: it does not find it.
    const error = await appFailure(
      removeTable(deps, owner, {
        workspaceId,
        connectionId: second,
        materializationId: table.id,
      }),
    );
    expect(error.code).toBe("not_found");
    // The store, asked by the second connection with the same name, removes in its own place.
    await store.dropTable({ workspaceId, connectionId: second }, "cifras");
    // The first one's remains whole: its row, its file and its rows.
    expect((await materializations()).map((row) => [row.id, row.connectionId])).toEqual([
      [table.id, first],
    ]);
    expect((await uploadRows()).map((row) => row.id)).toEqual([stored.id]);
    expect(await files.list(`uploads/${workspaceId}/${stored.id}/`)).toEqual(keys);
    const result = await runQuery(queryDeps, owner, workspaceId, adHoc("select n from cifras"));
    expect(result.rows).toEqual([[1], [2]]);
  });

  it("cada conexión lista solo sus tablas, y la sesión del almacén solo ve esas", async () => {
    const mine = await upload("n\n1\n");
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: mine.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    const theirs = await upload("n\n2\n", { connectionId: second });
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: second,
      uploadId: theirs.id,
      table: "metas",
      options: {},
      typeOverrides: {},
    });
    // What the files screen of each connection shows.
    expect((await tables(first)).tables.map((table) => table.table)).toEqual(["cifras"]);
    expect((await tables(second)).tables.map((table) => table.table)).toEqual(["metas"]);
    // And what the store lists as each one's catalog.
    for (const [connectionId, expected] of [
      [first, [["cifras"]]],
      [second, [["metas"]]],
    ] as const) {
      const session = await store.openSession({ workspaceId, connectionId });
      try {
        const catalog = await session.introspect(
          { maxResources: 10 },
          { signal: new AbortController().signal },
        );
        expect(catalog.resources.map((resource) => resource.path)).toEqual(expected);
      } finally {
        await session.close();
      }
    }
  });

  it("borrar la conexión quita antes sus tablas y sus archivos", async () => {
    const stored = await upload("n\n1\n");
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    const pending = await upload("n\n2\n");
    await deleteConnection(deps, owner, { workspaceId, connectionId: first });
    expect(await materializations()).toEqual([]);
    expect(await uploadRows()).toEqual([]);
    expect(await files.list(`uploads/${workspaceId}/`)).toEqual([]);
    expect(pending.id).toBeTruthy();
  });

  it("con una tabla cargándose la conexión no se borra, y no se quita nada", async () => {
    // Three tables; the middle one is loading. Tables are removed in name order: without checking
    // first, the first would get removed.
    const loaded: { id: string; uploadId: string }[] = [];
    for (const table of ["a_fallida", "m_cargando", "z_lista"]) {
      const stored = await upload("n\n1\n");
      const record = await loadUpload(deps, owner, {
        workspaceId,
        connectionId: first,
        uploadId: stored.id,
        table,
        options: {},
        typeOverrides: {},
      });
      loaded.push({ id: record.id, uploadId: stored.id });
    }
    // The first is left failed, with its previous data.
    const bad = await upload("n\nuno\n");
    await failure(
      loadUpload(deps, owner, {
        workspaceId,
        connectionId: first,
        uploadId: bad.id,
        table: "a_fallida",
        options: {},
        typeOverrides: { n: "integer" },
        ...(loaded[0] ? { replaces: loaded[0].id } : {}),
      }),
    );
    await db
      .update(materialization)
      .set({ status: "loading", loadId: uuidv7(), loadStartedAt: new Date() })
      .where(eq(materialization.id, loaded[1]?.id ?? ""));
    expect(
      (await materializations()).map((row) => `${row.tableName}:${row.status}`).sort(),
    ).toEqual(["a_fallida:failed", "m_cargando:loading", "z_lista:ready"]);
    const error = await appFailure(
      deleteConnection(deps, owner, { workspaceId, connectionId: first }),
    );
    expect(error.code).toBe("conflict");
    expect(error.details.reason).toBe("loading");
    // The tables that were not loading were not removed either, nor their files.
    expect((await materializations()).map((row) => row.tableName).sort()).toEqual([
      "a_fallida",
      "m_cargando",
      "z_lista",
    ]);
    for (const { uploadId } of loaded) {
      expect(await files.list(`uploads/${workspaceId}/${uploadId}/`)).toHaveLength(1);
    }
    const result = await runQuery(
      queryDeps,
      owner,
      workspaceId,
      adHoc("select (select count(*) from a_fallida) + (select count(*) from z_lista)"),
    );
    expect(result.rows).toEqual([[2]]);
  });

  it("si un dataset usa la conexión, no se quita nada", async () => {
    const stored = await upload("n\n1\n");
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    await createDataset({ db }, owner, {
      workspaceId,
      connectionId: first,
      name: "Cifras",
      query: "select n from cifras",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const error = await appFailure(
      deleteConnection(deps, owner, { workspaceId, connectionId: first }),
    );
    expect(error.details.reason).toBe("in_use");
    expect((await tables()).tables).toHaveLength(1);
    const result = await runQuery(queryDeps, owner, workspaceId, adHoc("select n from cifras"));
    expect(result.rows).toEqual([[1]]);
  });

  it("una conexión sin dónde guardar sus archivos no se borra a medias", async () => {
    const stored = await upload("n\n1\n");
    await loadUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "cifras",
      options: {},
      typeOverrides: {},
    });
    const error = await appFailure(
      deleteConnection({ db, registry: deps.registry, logger: deps.logger }, owner, {
        workspaceId,
        connectionId: first,
      }),
    );
    expect(error.code).toBe("internal");
    expect((await tables()).tables).toHaveLength(1);
  });
});

// ── The load as a response that reports its progress ───────────────────────────────────

describe("la carga como respuesta con avance", () => {
  const linesOf = async (response: Response) =>
    (await response.text())
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => parseLoadEvent(line));

  it("cuenta el avance, una línea por vez, y termina con la tabla", async () => {
    // Three batches: enough to see the count advance.
    const rows = 2 * LOAD_BATCH_ROWS + 1;
    const stored = await upload(salesCsv(rows));
    const response = await loadAsStream(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "ventas",
      options: {},
      typeOverrides: {},
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const events = await linesOf(response);
    expect(events.every((event) => event !== null)).toBe(true);
    expect(events[0]).toMatchObject({ type: "progress", phase: "analyzing" });
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "done", table: { table: "ventas", rowCount: rows } });
    expect(events.filter((event) => event?.type === "done")).toHaveLength(1);
  });

  it("lo que falla antes de empezar sale como un error de la ruta, no como una línea", async () => {
    const stored = await upload("n\n1\n");
    const error = await appFailure(
      loadAsStream(deps, editor, {
        workspaceId,
        connectionId: first,
        uploadId: stored.id,
        table: "cifras",
        options: {},
        typeOverrides: {},
      }),
    );
    expect(error.code).toBe("forbidden");
    const bad = await appFailure(
      loadAsStream(deps, owner, {
        workspaceId,
        connectionId: first,
        uploadId: stored.id,
        table: "Cifras",
        options: {},
        typeOverrides: {},
      }),
    );
    expect(bad.code).toBe("validation_failed");
  });

  it("lo que falla a mitad de la carga sale como la última línea, con el detalle de la fuente", async () => {
    const stored = await upload("id,monto\n1,10\n2,mucho\n");
    const response = await loadAsStream(deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId: stored.id,
      table: "pagos",
      options: {},
      typeOverrides: { id: "integer", monto: "integer" },
    }).catch((error: unknown) => error);
    // The types of all columns are already chosen: the connector fails on reading the rows, and
    // that happens inside the load, after it started.
    if (!(response instanceof Response)) throw response;
    const events = await linesOf(response);
    const last = events.at(-1);
    expect(last).toMatchObject({
      type: "error",
      error: { code: "source_error" },
      source: {
        errorClass: "configuration",
        sourceMessage: 'row 3, column "monto" cannot be read as integer',
      },
    });
  });
});

describe("al completar, el comienzo tiene que ser texto", () => {
  const target = (uploadId: string) => ({ workspaceId, connectionId: first, uploadId });
  const folderOf = (uploadId: string) => `uploads/${workspaceId}/${uploadId}/`;

  /** Announces and uploads all the chunks of `bytes`, without completing. */
  async function stage(bytes: Uint8Array, source: FileStore = files) {
    const { upload: announced } = await startUpload(deps, owner, {
      workspaceId,
      connectionId: first,
      fileName: "datos.csv",
      size: bytes.byteLength,
    });
    for (let index = 0; index < announced.partCount; index += 1) {
      const from = index * announced.partSize;
      await putPart({ ...deps, files: source }, owner, {
        ...target(announced.id),
        index,
        body: bytes.subarray(from, Math.min(bytes.byteLength, from + announced.partSize)),
      });
    }
    return announced.id;
  }

  const rejected = async (bytes: Uint8Array) => {
    const id = await stage(bytes);
    expect(await files.list(folderOf(id))).not.toEqual([]);
    const error = await appFailure(completeUpload(deps, owner, target(id)));
    expect(error.code).toBe("validation_failed");
    expect(error.details).toMatchObject({ reason: "not_text" });
    // No chunks on disk and no row or chunks noted.
    expect(await files.list(folderOf(id))).toEqual([]);
    expect((await uploadRows()).filter((row) => row.id === id)).toEqual([]);
    return id;
  };

  it("bytes nulos: se rechaza y se borran los trozos", async () => {
    await rejected(Uint8Array.from([0x61, 0x2c, 0x62, 0x0a, 0x00, 0x00, 0x01, 0x02]));
  });

  it("un binario con el nombre .csv, de dos trozos, se rechaza y se borran los dos", async () => {
    const bytes = new Uint8Array(UPLOAD_PART_BYTES + 100);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const id = await stage(bytes);
    expect((await files.list(folderOf(id))).length).toBe(2);
    await appFailure(completeUpload(deps, owner, target(id)));
    expect(await files.list(folderOf(id))).toEqual([]);
  });

  it("un nulo después del comienzo que se mira no cambia el veredicto", async () => {
    const bytes = new Uint8Array(20_000).fill(0x61);
    bytes[15_000] = 0;
    const stored = await upload(bytes);
    expect(stored.status).toBe("stored");
  });

  it("UTF-8 válido y windows-1252 con tildes pasan", async () => {
    expect((await upload("n\nMéxico\n")).status).toBe("stored");
    const latin = Uint8Array.from([0x6e, 0x0a, 0x4d, 0xe9, 0x78, 0x69, 0x63, 0x6f, 0x0a]);
    expect((await upload(latin)).status).toBe("stored");
  });

  it("un carácter de varios bytes partido justo donde termina lo que se mira pasa", async () => {
    // The euro (3 bytes) starts at the last byte of the window and goes on after.
    const bytes = new Uint8Array(12_000).fill(0x61);
    bytes.set(new TextEncoder().encode("€"), 8 * 1024 - 1);
    expect((await upload(bytes)).status).toBe("stored");
    // And with two bytes inside and one outside.
    const other = new Uint8Array(12_000).fill(0x61);
    other.set(new TextEncoder().encode("€"), 8 * 1024 - 2);
    expect((await upload(other)).status).toBe("stored");
  });

  it("si el almacén no responde al borrar, no queda como válida y la limpieza la termina", async () => {
    const down: FileStore = {
      ...files,
      put: files.put.bind(files),
      get: files.get.bind(files),
      list: files.list.bind(files),
      delete: async () => {
        throw new Error("el almacén no responde");
      },
    };
    const id = await stage(Uint8Array.from([0x61, 0x00, 0x62]));
    const error = await appFailure(completeUpload({ ...deps, files: down }, owner, target(id)));
    expect(error.details).toMatchObject({ reason: "not_text" });
    const [row] = (await uploadRows()).filter((r) => r.id === id);
    expect(row?.status).toBe("uploading");
    expect(row?.sha256).toBeNull();
    expect(row?.discardingAt).not.toBeNull();
    expect(row?.claimId).toBeNull();
    // It cannot be closed or used.
    expect((await appFailure(completeUpload(deps, owner, target(id)))).code).toBe("not_found");
    expect((await files.list(folderOf(id))).length).toBeGreaterThan(0);
    // The cleanup, without guessing anything, finishes the deletion.
    const swept = await sweepStaleUploads(deps, { workspaceId, connectionId: first });
    expect(swept.failed).toBe(0);
    expect(await files.list(folderOf(id))).toEqual([]);
    expect((await uploadRows()).filter((r) => r.id === id)).toEqual([]);
  });
});

// ── The file of a table is noted with its load (ADR 0105) ────────────────────────

describe("el archivo que alimenta la tabla se anota en la transacción de la carga", () => {
  const died = new Error("el proceso murió");
  const folderOf = (uploadId: string) => `uploads/${workspaceId}/${uploadId}/`;
  const PEDIDOS_A = "producto\nMate\n";
  const PEDIDOS_B = "articulo,unidades\nTermo,1\nYerba,2\n";

  const load = (
    uploadId: string,
    options: {
      deps?: FileDeps;
      replaces?: string;
      options?: unknown;
      types?: unknown;
      table?: string;
    } = {},
  ) =>
    loadUpload(options.deps ?? deps, owner, {
      workspaceId,
      connectionId: first,
      uploadId,
      table: options.table ?? "pedidos",
      options: options.options ?? {},
      typeOverrides: options.types ?? {},
      ...(options.replaces === undefined ? {} : { replaces: options.replaces }),
    });

  /** `pedidos` loaded from `a.csv`, and `b.csv` uploaded and waiting. */
  const setUp = async () => {
    const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
    const table = await load(a.id);
    const b = await upload(PEDIDOS_B, { fileName: "b.csv" });
    return { a, b, table };
  };

  const pedidos = async () =>
    (await runQuery(queryDeps, owner, workspaceId, adHoc("select * from pedidos order by 1"))).rows;

  /**
   * The process dies as soon as the row is `ready` with the new load (the two-row one): from there
   * on, every new transaction of the app fails. With the previous code, the file was noted in a
   * separate transaction, and that was the one that did not arrive.
   */
  const diesOnceReady = (): FileDeps => {
    const dying = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "transaction") {
          return async (...args: unknown[]) => {
            const [row] = await target
              .select()
              .from(materialization)
              .where(
                and(
                  eq(materialization.workspaceId, workspaceId),
                  eq(materialization.tableName, "pedidos"),
                ),
              );
            if (row?.status === "ready" && row.rowCount === 2) throw died;
            return Reflect.apply(Reflect.get(target, property, receiver), target, args);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    return { ...deps, db: dying };
  };

  /**
   * A store like the test one that runs `then` right after the audit step, inside the transaction
   * in which the table changes: what dies there, dies before committing.
   */
  const dyingAfterAccount = (then: (tx: DatabaseExecutor) => Promise<void>): FileDeps => ({
    ...deps,
    store: {
      ...store,
      replaceTable: (request) => {
        const { account } = request;
        if (account === undefined) return store.replaceTable(request);
        return store.replaceTable({
          ...request,
          account: async (tx, loaded) => {
            await account(tx, loaded);
            await then(tx);
          },
        });
      },
    },
  });

  /** The file store does not respond on deleting: what is released is left for the queue. */
  const downOnDelete = (): FileStore => ({
    ...files,
    put: files.put.bind(files),
    get: files.get.bind(files),
    list: files.list.bind(files),
    delete: async () => {
      throw new Error("el almacén no responde");
    },
  });

  it("la tabla de la carga nueva viene del archivo nuevo aunque el proceso muera justo después de dejarla lista", async () => {
    const { a, b, table } = await setUp();
    // Dies or not (with the previous code the load fails; now there is nothing left that can fail
    // after committing), what matters is what is left.
    await load(b.id, { deps: diesOnceReady(), replaces: table.id }).catch((error) => {
      if (error !== died) throw error;
    });
    // The table is that of b.csv, and the screen says the same.
    expect(await pedidos()).toEqual([
      ["Termo", 1],
      ["Yerba", 2],
    ]);
    const overview = await tables();
    expect(overview.tables).toHaveLength(1);
    expect(overview.tables[0]).toMatchObject({ rowCount: 2, status: "ready" });
    expect(overview.tables[0]?.upload).toMatchObject({ id: b.id, fileName: "b.csv" });
    // b.csv does not wait: it feeds a table that exists.
    expect(overview.pending).toEqual([]);
    // a.csv was released, with the same load.
    expect((await uploadRows()).map((row) => row.id)).toEqual([b.id]);
    expect(await files.list(folderOf(a.id))).toEqual([]);
  });

  it("la limpieza no borra b.csv pasadas las 24 horas, y la tabla se puede seguir cargando de él", async () => {
    const { b, table } = await setUp();
    await load(b.id, { deps: diesOnceReady(), replaces: table.id }).catch((error) => {
      if (error !== died) throw error;
    });
    const later = { ...deps, now: () => new Date(Date.now() + 2 * UPLOAD_STALE_MS) };
    await db
      .update(fileUpload)
      .set({ createdAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) })
      .where(eq(fileUpload.id, b.id));
    const swept = await sweepStaleUploads(later, { workspaceId, connectionId: first });
    expect(swept).toEqual({ removed: 0, failed: 0 });
    expect((await uploadRows()).map((row) => row.id)).toEqual([b.id]);
    expect((await files.list(folderOf(b.id))).length).toBeGreaterThan(0);
    // And with its file still there, the table can be loaded again from it.
    const shown = (await tables()).tables[0];
    const again = await load(shown?.upload?.id ?? "", { replaces: shown?.id ?? "" });
    expect(again).toMatchObject({ id: table.id, rowCount: 2 });
  });

  it("cargar de nuevo con lo que muestra la pantalla carga b.csv, no a.csv", async () => {
    const { b, table } = await setUp();
    await load(b.id, {
      deps: diesOnceReady(),
      replaces: table.id,
      types: { unidades: "integer" },
    }).catch((error) => {
      if (error !== died) throw error;
    });
    const shown = (await tables()).tables[0];
    expect(shown?.upload?.load).toMatchObject({
      table: "pedidos",
      typeOverrides: { unidades: "integer" },
    });
    // What the screen does: the file the table says, its options and the table it replaces.
    const again = await load(shown?.upload?.id ?? "", {
      replaces: shown?.id ?? "",
      options: shown?.upload?.load?.options,
      types: shown?.upload?.load?.typeOverrides,
    });
    expect(again).toMatchObject({ id: table.id, rowCount: 2, status: "ready" });
    expect(await pedidos()).toEqual([
      ["Termo", 1],
      ["Yerba", 2],
    ]);
  });

  it("si el proceso muere con el archivo ya anotado y antes de confirmar, la tabla, su fila y su archivo son los de antes", async () => {
    const { a, b, table } = await setUp();
    // The death falls inside the store transaction, after the audit step (the row `ready` and the
    // file already noted): everything is undone together.
    const dying = dyingAfterAccount(async (tx) => {
      // What was noted is visible from inside...
      const [linked] = await tx.select().from(fileUpload).where(eq(fileUpload.id, b.id));
      expect(linked?.tableName).toBe("pedidos");
      throw died;
    });
    await expect(load(b.id, { deps: dying, replaces: table.id })).rejects.toBe(died);
    // ...and from outside nothing is left: the table is that of a.csv, and the screen says the
    // same.
    expect(await pedidos()).toEqual([["Mate"]]);
    const overview = await tables();
    expect(overview.tables[0]?.upload).toMatchObject({ id: a.id, fileName: "a.csv" });
    expect(overview.tables[0]?.rowCount).toBe(1);
    // b.csv is still a waiting file (it feeds no table), and a.csv was not touched.
    expect(overview.pending.map((item) => item.id)).toEqual([b.id]);
    expect((await files.list(folderOf(a.id))).length).toBeGreaterThan(0);
    const [stillB] = (await uploadRows()).filter((row) => row.id === b.id);
    expect(stillB).toMatchObject({ tableName: null, load: null });
    // It can be loaded again right away, without waiting the hour of a taken load.
    const again = await load(b.id, { replaces: table.id });
    expect(again.rowCount).toBe(2);
    expect((await tables()).tables[0]?.upload?.id).toBe(b.id);
  });

  it("si el archivo ya no se puede anotar, la carga no cambia la tabla", async () => {
    const { a, b, table } = await setUp();
    // Someone started discarding b.csv while it was being read (the upload was taken: it should not
    // happen). Noting it is no longer possible, and the table cannot change without its file.
    const discarding: FileDeps = {
      ...deps,
      store: {
        ...store,
        replaceTable: async (request) => {
          await db
            .update(fileUpload)
            .set({ discardingAt: new Date() })
            .where(eq(fileUpload.id, b.id));
          return store.replaceTable(request);
        },
      },
    };
    const error = await appFailure(load(b.id, { deps: discarding, replaces: table.id }));
    expect(error.code).toBe("not_found");
    expect(await pedidos()).toEqual([["Mate"]]);
    expect((await tables()).tables[0]?.upload).toMatchObject({ id: a.id });
  });

  it("si el almacén de archivos no responde al soltar a.csv, la carga termina y la cola lo borra después", async () => {
    const { a, b, table } = await setUp();
    const loaded = await load(b.id, {
      deps: { ...deps, files: downOnDelete() },
      replaces: table.id,
    });
    expect(loaded.rowCount).toBe(2);
    expect((await tables()).tables[0]?.upload).toMatchObject({ id: b.id });
    // The row of a.csv is gone, but its chunks remain: the queue has them noted.
    expect((await uploadRows()).map((row) => row.id)).toEqual([b.id]);
    expect((await files.list(folderOf(a.id))).length).toBeGreaterThan(0);
    const swept = await sweepStaleUploads(deps, { workspaceId, connectionId: first });
    expect(swept.failed).toBe(0);
    expect(await files.list(folderOf(a.id))).toEqual([]);
    expect((await files.list(folderOf(b.id))).length).toBeGreaterThan(0);
  });

  it("un archivo que otra carga acaba de pasar a otra tabla no se borra con esta: se espera a esa y ya no cuenta como de la tabla", async () => {
    const { a, b, table } = await setUp();
    // An outside transaction passes a.csv to another table just when this load is going to release
    // it. This one is left waiting for its lock until that one commits (it is looked at in
    // `pg_stat_activity`, not by time).
    const racing: FileDeps = {
      ...deps,
      store: {
        ...store,
        replaceTable: (request) => {
          const { account } = request;
          if (account === undefined) return store.replaceTable(request);
          return store.replaceTable({
            ...request,
            account: async (tx, loaded) => {
              const pid = Number(
                (await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0]
                  ?.pid,
              );
              const other = await db.$client.connect();
              try {
                await other.query("begin");
                await other.query("update file_upload set table_name = 'otra' where id = $1", [
                  a.id,
                ]);
                const running = account(tx, loaded);
                for (;;) {
                  const waiting = await other.query(
                    "select 1 from pg_stat_activity where pid = $1 and wait_event_type = 'Lock'",
                    [pid],
                  );
                  if (waiting.rowCount === 1) break;
                  await new Promise((resolve) => setImmediate(resolve));
                }
                await other.query("commit");
                await running;
              } catch (error) {
                await other.query("rollback").catch(() => undefined);
                throw error;
              } finally {
                other.release();
              }
            },
          });
        },
      },
    };
    const loaded = await load(b.id, { deps: racing, replaces: table.id });
    expect(loaded.rowCount).toBe(2);
    // a.csv already belonged to another table: it is still there, with its chunks, and b.csv feeds
    // `pedidos`.
    const rows = await uploadRows();
    expect(rows.find((row) => row.id === a.id)).toMatchObject({ tableName: "otra" });
    expect(rows.find((row) => row.id === b.id)).toMatchObject({ tableName: "pedidos" });
    expect((await files.list(folderOf(a.id))).length).toBeGreaterThan(0);
  });

  it("la primera carga de una tabla también anota su archivo con ella", async () => {
    const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
    const dying = dyingAfterAccount(async () => {
      throw died;
    });
    await expect(load(a.id, { deps: dying })).rejects.toBe(died);
    // Neither table nor note: the file is still waiting, and the table that failed is not left in
    // sight.
    const overview = await tables();
    expect(overview.tables).toEqual([]);
    expect(overview.pending.map((item) => item.id)).toEqual([a.id]);
    const ok = await load(a.id);
    expect((await tables()).tables[0]?.upload).toMatchObject({ id: a.id, fileName: "a.csv" });
    expect(ok.rowCount).toBe(1);
  });

  // ── From the review: what the PR left in "Queda abierto" ───────────────────────────────

  describe("un archivo que ya alimenta una tabla no pasa a otra (revisión)", () => {
    it("cargarlo con otro nombre se rechaza, y la primera tabla sigue con su archivo", async () => {
      const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
      const table = await load(a.id);
      // What the screen sends with "Cargar de nuevo" if the person changes the name: the same file,
      // another table and without `replaces`. Before, the file passed to the new table, `pedidos`
      // was left without its own, and on removing or replacing the new one the file of an existing
      // table was deleted (ADR 0040).
      const error = await appFailure(load(a.id, { table: "otra" }));
      expect(error.code).toBe("conflict");
      expect(error.details).toMatchObject({ reason: "in_use", table: "pedidos" });
      const overview = await tables();
      expect(overview.tables.map((item) => item.table)).toEqual(["pedidos"]);
      expect(overview.tables[0]?.upload).toMatchObject({ id: a.id, fileName: "a.csv" });
      expect((await files.list(folderOf(a.id))).length).toBeGreaterThan(0);
      // On its table it can still be loaded again.
      const again = await load(a.id, { replaces: table.id });
      expect(again).toMatchObject({ id: table.id, rowCount: 1, status: "ready" });
    });

    it("si otra carga lo anota mientras esta lo lee, esta no se lo lleva: se decide dentro de la transacción", async () => {
      const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
      // This load already passed the entry check: the file fed nothing. Before its table changes,
      // another finishes loading the same file into `pedidos`.
      const racing: FileDeps = {
        ...deps,
        store: {
          ...store,
          replaceTable: async (request) => {
            if (request.table === "otra") await load(a.id);
            return store.replaceTable(request);
          },
        },
      };
      const error = await appFailure(load(a.id, { deps: racing, table: "otra" }));
      expect(error.code).toBe("conflict");
      expect(error.details).toMatchObject({ reason: "in_use", table: "pedidos" });
      // `otra` was not left in sight, and `pedidos` keeps its file.
      const overview = await tables();
      expect(overview.tables.map((item) => item.table)).toEqual(["pedidos"]);
      expect(overview.tables[0]?.upload).toMatchObject({ id: a.id });
      expect(
        (await appFailure(runQuery(queryDeps, owner, workspaceId, adHoc("select * from otra"))))
          .code,
      ).toBe("source_error");
      expect((await uploadRows()).map((row) => row.tableName)).toEqual(["pedidos"]);
    });
  });

  describe("quitar una tabla suelta su archivo en la misma transacción (revisión)", () => {
    const remove = (materializationId: string, from: FileDeps = deps) =>
      removeTable(from, owner, { workspaceId, connectionId: first, materializationId });

    /**
     * The process dies as soon as the drop commits: from there on, every new transaction of the app
     * fails. Before, the table files were looked up and deleted afterwards, at another time.
     */
    const diesOnceRemoved = (): FileDeps => {
      let removed = false;
      const dying = new Proxy(db, {
        get(target, property, receiver) {
          if (property === "transaction" && removed) {
            return async () => {
              throw died;
            };
          }
          return Reflect.get(target, property, receiver);
        },
      });
      return {
        ...deps,
        db: dying,
        store: {
          ...store,
          dropTable: async (...args) => {
            await store.dropTable(...args);
            removed = true;
          },
        },
      };
    };

    /**
     * What is left of a file whose table was removed without getting to delete it: being discarded,
     * without a table.
     */
    const expectReleased = async (uploadId: string) => {
      const overview = await tables();
      expect(overview.tables).toEqual([]);
      expect(overview.pending).toEqual([]);
      const rows = await uploadRows();
      expect(rows.map((row) => row.id)).toEqual([uploadId]);
      expect(rows[0]).toMatchObject({ tableName: null, load: null, leaseCount: 0 });
      expect(rows[0]?.discardingAt).not.toBeNull();
      expect((await files.list(folderOf(uploadId))).length).toBeGreaterThan(0);
    };

    it("si el proceso muere justo después de quitar la tabla, su archivo ya quedó en descarte y la limpieza lo borra", async () => {
      const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
      const table = await load(a.id);
      await expect(remove(table.id, diesOnceRemoved())).rejects.toBe(died);
      // Before, it was left noted to a table that no longer exists: neither did the screen show it,
      // nor could it be discarded, nor did the cleanup ever collect it.
      await expectReleased(a.id);
      // The cleanup finishes it on its next round, without waiting the 24 hours.
      const swept = await sweepStaleUploads(deps, { workspaceId, connectionId: first });
      expect(swept).toEqual({ removed: 1, failed: 0 });
      expect(await uploadRows()).toEqual([]);
      expect(await files.list(folderOf(a.id))).toEqual([]);
    });

    it("si el almacén de archivos no responde al quitar la tabla, el archivo queda en descarte y la limpieza lo borra después", async () => {
      const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
      const table = await load(a.id);
      await expect(remove(table.id, { ...deps, files: downOnDelete() })).rejects.toThrow(
        "el almacén no responde",
      );
      await expectReleased(a.id);
      const swept = await sweepStaleUploads(deps, { workspaceId, connectionId: first });
      expect(swept).toEqual({ removed: 1, failed: 0 });
      expect(await uploadRows()).toEqual([]);
      expect(await files.list(folderOf(a.id))).toEqual([]);
    });

    it("una carga del mismo archivo entre la baja y el borrado no deja una tabla sin su archivo", async () => {
      const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
      const table = await load(a.id);
      let raced: Awaited<ReturnType<typeof appFailure>> | undefined;
      // The table and its row are gone (committed) and the file has not yet been deleted. Another
      // request loads the same file as a new table. Before it managed to, and the drop went on and
      // deleted the file of that new table.
      const racing: FileDeps = {
        ...deps,
        store: {
          ...store,
          dropTable: async (...args) => {
            await store.dropTable(...args);
            raced = await appFailure(load(a.id));
          },
        },
      };
      await remove(table.id, racing);
      expect(raced?.code).toBe("not_found");
      expect((await tables()).tables).toEqual([]);
      expect(await uploadRows()).toEqual([]);
      expect(await files.list(folderOf(a.id))).toEqual([]);
    });

    it("si la baja se deshace después de soltar el archivo, la tabla y su archivo siguen como estaban", async () => {
      const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
      const table = await load(a.id);
      // The death falls inside the drop transaction, after the audit step (the row removed and the
      // file already released): everything is undone together.
      const dying: FileDeps = {
        ...deps,
        store: {
          ...store,
          dropTable: (from, name, options) => {
            const account = options?.account;
            if (account === undefined) return store.dropTable(from, name, options);
            return store.dropTable(from, name, {
              ...options,
              account: async (tx) => {
                await account(tx);
                // What was released is visible from inside...
                const [released] = await tx
                  .select()
                  .from(fileUpload)
                  .where(eq(fileUpload.id, a.id));
                expect(released?.tableName).toBeNull();
                expect(released?.discardingAt).not.toBeNull();
                throw died;
              },
            });
          },
        },
      };
      await expect(remove(table.id, dying)).rejects.toBe(died);
      // ...and from outside nothing changed: the table is queried and its file keeps feeding it.
      expect(await pedidos()).toEqual([["Mate"]]);
      const overview = await tables();
      expect(overview.tables[0]?.upload).toMatchObject({ id: a.id, fileName: "a.csv" });
      const [still] = await uploadRows();
      expect(still).toMatchObject({ id: a.id, tableName: "pedidos", discardingAt: null });
      expect(still?.load).not.toBeNull();
      // It can be loaded again, and removed.
      expect((await load(a.id, { replaces: table.id })).rowCount).toBe(1);
      await remove(table.id);
      expect(await uploadRows()).toEqual([]);
      expect(await files.list(folderOf(a.id))).toEqual([]);
    });
  });
});
