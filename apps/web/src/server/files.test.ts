/**
 * Subir un archivo, cargarlo y consultarlo con SQL (tarea 17 de F1, ADR 0040), con la base y el
 * almacén de verdad. Las ventas, las regiones y las personas son inventadas.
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

// Las formas corren en un hilo: aquí arranca ya compilado (ADR 0263).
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
  // Los roles de lectura son de todo el servidor: se borran después de borrar la base.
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
  // El rol de lectura de cada conexión es del servidor entero: se borra al final.
  for (const id of [first, second])
    roles.add((await store.placeOf({ workspaceId, connectionId: id })).role);
});

// ── Datos de prueba ────────────────────────────────────────────────────────────────────

const REGIONS = ["norte", "sur", "centro", "oeste"];

/** Ventas inventadas: id, producto, región, unidades, precio y fecha. */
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

/** Sube un archivo entero, en los trozos que pida la app. */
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

/** Las filas de cuenta del espacio de la prueba (la base se comparte entre las pruebas). */
const materializations = () =>
  db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId));
const uploadRows = () =>
  db.select().from(fileUpload).where(eq(fileUpload.workspaceId, workspaceId));

const tables = (connectionId = first) => listFiles(deps, owner, { workspaceId, connectionId });

// ── De punta a punta ───────────────────────────────────────────────────────────────────

describe("subir, cargar y consultar", () => {
  it("un archivo de varios trozos se sube, se ve de antemano, se carga y se consulta con SQL", async () => {
    // Más de ocho megabytes: al menos tres trozos.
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
    // El avance cuenta filas y bytes, y termina con todo.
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

    // Lo que queda a la vista: la tabla con su archivo y su cómo se leyó.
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
    // Las dos acciones quedan en la auditoría, sin una sola fila.
    const audit = await listAudit(db, { workspaceId });
    const actions = audit.rows.map((row) => row.action);
    expect(actions).toContain("file_upload.created");
    expect(actions).toContain("materialization.refreshed");
    expect(JSON.stringify(audit.rows)).not.toContain("producto 1");
  }, 120_000);

  it("la vista previa recorta los valores muy largos: es una muestra, no el archivo", async () => {
    // Más de veinte filas de dos valores veinte veces más largos que lo que muestra la vista
    // previa: lo que se prueba es el recorte, no el tamaño (con 300.000 caracteres por valor eran
    // 15 MB por prueba, y con la máquina cargada pasaba de los 5 s).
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
    // Al cargar no se recorta nada.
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
    // Como lo dejaba la versión 3 del conector: «punto» puesto y sin orden de fechas.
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
    // Otro archivo, el mismo nombre de tabla, y la petición no dice que la reemplaza: no sigue,
    // y dice cuál es la tabla que ya está.
    const clash = await appFailure(
      loadUpload(deps, owner, { ...again, table: "cifras", typeOverrides: {} }),
    );
    expect(clash.code).toBe("conflict");
    expect(clash.details).toEqual({ reason: "table_exists", tableId: loaded.id });
    // La tabla, su fila de cuenta y el archivo que la alimenta siguen como estaban.
    expect(await db.select().from(materialization)).toEqual(before);
    expect(
      (await runQuery(queryDeps, owner, workspaceId, adHoc("select n from cifras order by n")))
        .rows,
    ).toEqual([[1], [2], [3]]);
    const kept = await tables();
    expect(kept.tables[0]?.upload?.fileName).toBe("uno.csv");
    expect(kept.pending.map((item) => item.id)).toEqual([two.id]);
    expect((await files.list(`uploads/${workspaceId}/${one.id}/`)).length).toBeGreaterThan(0);
    // Decir que reemplaza otra tabla, o una que no existe, tampoco sirve.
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
    // El primero ya no existe: ni su cuenta ni sus trozos.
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
    // Sin decir dónde están las filas, el error dice qué escribir.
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

// ── Subir ──────────────────────────────────────────────────────────────────────────────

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
    // Un libro del formato viejo, que no es un zip de partes XML.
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
    // Un número de trozo que no existe se rechaza aunque pese lo que pesa un trozo de verdad.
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
    // Texto de verdad: un trozo de ceros es un binario y ya no se cierra.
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
    // Al terminar el último trozo, cierra.
    await putPart(deps, owner, { ...target, index: 1, body: new Uint8Array(5).fill(0x61) });
    expect((await completeUpload(deps, owner, target)).upload.status).toBe("stored");
    // Un trozo más después de cerrar no cambia nada.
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
    // Quien administra otro espacio tampoco le pone trozos a una subida a medias, ni la cierra,
    // ni la descarta, ni la carga, aunque conozca el número de la conexión y el de la subida.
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
    // Nada cambió: el trozo no se guardó y la tabla sigue.
    expect(await files.list(`uploads/${workspaceId}/${open.id}/`)).toEqual([]);
    expect((await tables()).tables.map((table) => table.table)).toEqual(["cifras"]);
  });

  it("las subidas que no se terminaron o no se cargaron se limpian a las 24 horas", async () => {
    const old = await upload("n\n1\n");
    await db
      .update(fileUpload)
      .set({ createdAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) })
      .where(eq(fileUpload.id, old.id));
    // Uno igual de viejo que alimenta una tabla se queda: con él se carga de nuevo.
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

// ── Cargar ─────────────────────────────────────────────────────────────────────────────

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
    // El archivo sigue ahí para volver a intentarlo con otro tipo.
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
    // La tabla sigue alimentada por el archivo bueno.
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
      // Empieza con un número y ya ocupa todo el largo: el prefijo no lo puede pasar del tope.
      `${"9".repeat(63)}.csv`,
      `${"a".repeat(80)}.csv`,
      `pg_${"a".repeat(62)}.csv`,
      "pg_stat.csv",
      "ÑANDÚ.csv",
      "....csv",
      // Palabras que SQL reserva: sin comillas no nombran una tabla.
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
    // Todas las que la base del almacén reserva están cubiertas.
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

// ── Quitar ─────────────────────────────────────────────────────────────────────────────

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
    // Un archivo de la segunda conexión que dice alimentar "cifras" (lo dejó una tabla suya con
    // ese nombre que ya no está). Las tablas son de cada conexión (ADR 0064): lo que haga la
    // primera con su "cifras" no lo toca.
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
    // Recargar "cifras" con otro archivo suelta el anterior de la primera, no el de la segunda.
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
    // Quitar la tabla se lleva su archivo, y deja el de la segunda conexión.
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
    // Por la segunda conexión, con el id de la tabla de la primera: no la encuentra.
    const error = await appFailure(
      removeTable(deps, owner, {
        workspaceId,
        connectionId: second,
        materializationId: table.id,
      }),
    );
    expect(error.code).toBe("not_found");
    // El almacén, pedido por la segunda conexión con el mismo nombre, quita en su propio lugar.
    await store.dropTable({ workspaceId, connectionId: second }, "cifras");
    // La de la primera sigue entera: su fila, su archivo y sus filas.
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
    // Lo que muestra la pantalla de archivos de cada conexión.
    expect((await tables(first)).tables.map((table) => table.table)).toEqual(["cifras"]);
    expect((await tables(second)).tables.map((table) => table.table)).toEqual(["metas"]);
    // Y lo que el almacén lista como catálogo de cada una.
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
    // Tres tablas; la del medio se está cargando. Las tablas se quitan en orden de nombre: sin
    // comprobar antes, la primera se alcanzaría a quitar.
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
    // La primera queda fallida, con sus datos de antes.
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
    // Tampoco se quitaron las tablas que no se estaban cargando, ni sus archivos.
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

// ── La carga como respuesta que cuenta su avance ───────────────────────────────────────

describe("la carga como respuesta con avance", () => {
  const linesOf = async (response: Response) =>
    (await response.text())
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => parseLoadEvent(line));

  it("cuenta el avance, una línea por vez, y termina con la tabla", async () => {
    // Tres lotes: alcanza para ver avanzar la cuenta.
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
    // Los tipos de todas las columnas ya están elegidos: el conector falla al leer las filas, y
    // eso pasa dentro de la carga, después de que empezó.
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

  /** Anuncia y sube todos los trozos de `bytes`, sin completar. */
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
    // Sin trozos en el disco y sin fila ni trozos anotados.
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
    // El euro (3 bytes) empieza en el último byte de la ventana y sigue después.
    const bytes = new Uint8Array(12_000).fill(0x61);
    bytes.set(new TextEncoder().encode("€"), 8 * 1024 - 1);
    expect((await upload(bytes)).status).toBe("stored");
    // Y con dos bytes dentro y uno fuera.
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
    // No se puede cerrar ni usar.
    expect((await appFailure(completeUpload(deps, owner, target(id)))).code).toBe("not_found");
    expect((await files.list(folderOf(id))).length).toBeGreaterThan(0);
    // La limpieza, sin adivinar nada, termina el borrado.
    const swept = await sweepStaleUploads(deps, { workspaceId, connectionId: first });
    expect(swept.failed).toBe(0);
    expect(await files.list(folderOf(id))).toEqual([]);
    expect((await uploadRows()).filter((r) => r.id === id)).toEqual([]);
  });
});

// ── El archivo de una tabla se anota con su carga (ADR 0105) ─────────────────────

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

  /** `pedidos` cargada desde `a.csv`, y `b.csv` subido y esperando. */
  const setUp = async () => {
    const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
    const table = await load(a.id);
    const b = await upload(PEDIDOS_B, { fileName: "b.csv" });
    return { a, b, table };
  };

  const pedidos = async () =>
    (await runQuery(queryDeps, owner, workspaceId, adHoc("select * from pedidos order by 1"))).rows;

  /**
   * El proceso muere en cuanto la fila queda `ready` con la carga nueva (la de dos filas): desde
   * ahí, toda transacción nueva de la app falla. Con el código de antes, el archivo se anotaba en
   * una transacción aparte, y era esa la que no llegaba.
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
   * Un almacén igual al de la prueba que corre `then` justo después del paso de la cuenta, dentro
   * de la transacción en que cambia la tabla: lo que muere ahí, muere antes de confirmar.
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

  /** El almacén de archivos no responde al borrar: lo que se suelta queda para la cola. */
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
    // Muere o no (con el código de antes la carga falla; ahora ya no queda nada que pueda fallar
    // después de confirmar), lo que importa es lo que queda.
    await load(b.id, { deps: diesOnceReady(), replaces: table.id }).catch((error) => {
      if (error !== died) throw error;
    });
    // La tabla es la de b.csv, y la pantalla dice lo mismo.
    expect(await pedidos()).toEqual([
      ["Termo", 1],
      ["Yerba", 2],
    ]);
    const overview = await tables();
    expect(overview.tables).toHaveLength(1);
    expect(overview.tables[0]).toMatchObject({ rowCount: 2, status: "ready" });
    expect(overview.tables[0]?.upload).toMatchObject({ id: b.id, fileName: "b.csv" });
    // b.csv no espera: alimenta una tabla que existe.
    expect(overview.pending).toEqual([]);
    // a.csv se soltó, con la misma carga.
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
    // Y con su archivo todavía ahí, la tabla se puede volver a cargar de él.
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
    // Lo que hace la pantalla: el archivo que dice la tabla, sus opciones y la tabla que reemplaza.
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
    // La muerte cae dentro de la transacción del almacén, después del paso de la cuenta (la fila
    // `ready` y el archivo ya anotados): todo se deshace junto.
    const dying = dyingAfterAccount(async (tx) => {
      // Lo anotado es visible desde adentro...
      const [linked] = await tx.select().from(fileUpload).where(eq(fileUpload.id, b.id));
      expect(linked?.tableName).toBe("pedidos");
      throw died;
    });
    await expect(load(b.id, { deps: dying, replaces: table.id })).rejects.toBe(died);
    // ...y desde afuera no queda nada: la tabla es la de a.csv, y la pantalla dice lo mismo.
    expect(await pedidos()).toEqual([["Mate"]]);
    const overview = await tables();
    expect(overview.tables[0]?.upload).toMatchObject({ id: a.id, fileName: "a.csv" });
    expect(overview.tables[0]?.rowCount).toBe(1);
    // b.csv sigue siendo un archivo que espera (no alimenta ninguna tabla), y a.csv no se tocó.
    expect(overview.pending.map((item) => item.id)).toEqual([b.id]);
    expect((await files.list(folderOf(a.id))).length).toBeGreaterThan(0);
    const [stillB] = (await uploadRows()).filter((row) => row.id === b.id);
    expect(stillB).toMatchObject({ tableName: null, load: null });
    // Se puede volver a cargar en seguida, sin esperar la hora de una carga tomada.
    const again = await load(b.id, { replaces: table.id });
    expect(again.rowCount).toBe(2);
    expect((await tables()).tables[0]?.upload?.id).toBe(b.id);
  });

  it("si el archivo ya no se puede anotar, la carga no cambia la tabla", async () => {
    const { a, b, table } = await setUp();
    // Alguien empezó a descartar b.csv mientras se leía (la subida estaba tomada: no debería
    // pasar). Anotarlo ya no es posible, y la tabla no puede cambiar sin su archivo.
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
    // La fila de a.csv ya no está, pero sus trozos siguen: la cola los tiene anotados.
    expect((await uploadRows()).map((row) => row.id)).toEqual([b.id]);
    expect((await files.list(folderOf(a.id))).length).toBeGreaterThan(0);
    const swept = await sweepStaleUploads(deps, { workspaceId, connectionId: first });
    expect(swept.failed).toBe(0);
    expect(await files.list(folderOf(a.id))).toEqual([]);
    expect((await files.list(folderOf(b.id))).length).toBeGreaterThan(0);
  });

  it("un archivo que otra carga acaba de pasar a otra tabla no se borra con esta: se espera a esa y ya no cuenta como de la tabla", async () => {
    const { a, b, table } = await setUp();
    // Una transacción de afuera pasa a.csv a otra tabla justo cuando esta carga va a soltarlo.
    // Esta se queda esperando su candado hasta que aquella confirma (se mira en `pg_stat_activity`,
    // no por el tiempo).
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
    // a.csv ya era de otra tabla: sigue ahí, con sus trozos, y b.csv alimenta `pedidos`.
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
    // Ni tabla ni anotación: el archivo sigue esperando, y la tabla que falló no queda a la vista.
    const overview = await tables();
    expect(overview.tables).toEqual([]);
    expect(overview.pending.map((item) => item.id)).toEqual([a.id]);
    const ok = await load(a.id);
    expect((await tables()).tables[0]?.upload).toMatchObject({ id: a.id, fileName: "a.csv" });
    expect(ok.rowCount).toBe(1);
  });

  // ── De la revisión: lo que el PR dejó en "Queda abierto" ───────────────────────────────

  describe("un archivo que ya alimenta una tabla no pasa a otra (revisión)", () => {
    it("cargarlo con otro nombre se rechaza, y la primera tabla sigue con su archivo", async () => {
      const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
      const table = await load(a.id);
      // Lo que manda la pantalla con "Cargar de nuevo" si la persona cambia el nombre: el mismo
      // archivo, otra tabla y sin `replaces`. Antes el archivo pasaba a la tabla nueva, `pedidos`
      // quedaba sin el suyo, y al quitar o reemplazar la nueva se borraba el archivo de una tabla
      // que existe (ADR 0040).
      const error = await appFailure(load(a.id, { table: "otra" }));
      expect(error.code).toBe("conflict");
      expect(error.details).toMatchObject({ reason: "in_use", table: "pedidos" });
      const overview = await tables();
      expect(overview.tables.map((item) => item.table)).toEqual(["pedidos"]);
      expect(overview.tables[0]?.upload).toMatchObject({ id: a.id, fileName: "a.csv" });
      expect((await files.list(folderOf(a.id))).length).toBeGreaterThan(0);
      // En su tabla se sigue pudiendo cargar de nuevo.
      const again = await load(a.id, { replaces: table.id });
      expect(again).toMatchObject({ id: table.id, rowCount: 1, status: "ready" });
    });

    it("si otra carga lo anota mientras esta lo lee, esta no se lo lleva: se decide dentro de la transacción", async () => {
      const a = await upload(PEDIDOS_A, { fileName: "a.csv" });
      // Esta carga ya pasó la revisión de entrada: el archivo no alimentaba nada. Antes de que
      // cambie su tabla, otra termina de cargar el mismo archivo en `pedidos`.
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
      // `otra` no quedó a la vista, y `pedidos` sigue con su archivo.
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
     * El proceso muere en cuanto la baja se confirma: desde ahí, toda transacción nueva de la app
     * falla. Antes, los archivos de la tabla se buscaban y se borraban después, en otro tiempo.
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

    /** Lo que queda de un archivo cuya tabla se quitó sin llegar a borrarlo: en descarte, sin tabla. */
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
      // Antes quedaba anotado a una tabla que ya no existe: ni la pantalla lo mostraba, ni se
      // podía descartar, ni la limpieza lo recogía nunca.
      await expectReleased(a.id);
      // La limpieza lo termina en su vuelta siguiente, sin esperar las 24 horas.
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
      // La tabla y su fila ya no están (confirmado) y el archivo todavía no se borró. Otra
      // petición carga el mismo archivo como tabla nueva. Antes lo lograba, y la baja seguía y
      // borraba el archivo de esa tabla nueva.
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
      // La muerte cae dentro de la transacción de la baja, después del paso de la cuenta (la fila
      // quitada y el archivo ya suelto): todo se deshace junto.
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
                // Lo soltado es visible desde adentro...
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
      // ...y desde afuera no cambió nada: la tabla se consulta y su archivo la sigue alimentando.
      expect(await pedidos()).toEqual([["Mate"]]);
      const overview = await tables();
      expect(overview.tables[0]?.upload).toMatchObject({ id: a.id, fileName: "a.csv" });
      const [still] = await uploadRows();
      expect(still).toMatchObject({ id: a.id, tableName: "pedidos", discardingAt: null });
      expect(still?.load).not.toBeNull();
      // Se puede cargar de nuevo, y quitar.
      expect((await load(a.id, { replaces: table.id })).rowCount).toBe(1);
      await remove(table.id);
      expect(await uploadRows()).toEqual([]);
      expect(await files.list(folderOf(a.id))).toEqual([]);
    });
  });
});
