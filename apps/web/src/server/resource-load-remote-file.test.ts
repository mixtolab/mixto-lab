/**
 * Un archivo remoto (tarea 22 de F1, ADR 0108) cargado por el camino de la tarea 28 (ADR 0091) y
 * comparado con el mismo archivo subido (tarea 17, ADR 0040), con la base y el almacén de verdad y
 * las fuentes simuladas del conector. Las ventas, las regiones y las personas son inventadas.
 *
 * Lo que se prueba:
 * - Los mismos bytes, subidos o leídos desde un enlace, un almacén de objetos o una carpeta en la
 *   nube, dan la misma tabla: mismas columnas con el mismo tipo y mismas filas, consultadas con
 *   SQL. Con un CSV y con un libro de Excel.
 * - Los mismos bytes que no son texto se rechazan por los dos caminos.
 * - Si el archivo cambia entre las dos descargas de una carga, la carga falla y la tabla anterior
 *   queda entera, también cuando la segunda descarga ya había entregado filas.
 * - Ni el enlace, ni las llaves, ni la ficha de la carpeta en la nube llegan a lo que devuelve la
 *   app, al registro ni a la auditoría.
 *
 * La app no nombra ningún proveedor: las conexiones las arman las ayudas de prueba del conector.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesConnector } from "@mixto/connector-files";
import { csvText, type WorkbookCell, workbookBytes } from "@mixto/connector-files/testing";
import { createRemoteFileConnector, REMOTE_FILE_MANIFEST } from "@mixto/connector-remote-file";
import {
  driveConfig,
  linkConfig,
  type SimDriveAccount,
  type SimDriveFile,
  type SimulatedDrive,
  type SimulatedLinks,
  type SimulatedStore,
  STORE_BUCKET,
  STORE_PREFIX,
  STORE_REGION,
  startSimulatedDrive,
  startSimulatedLinks,
  startSimulatedStore,
  storeConfig,
} from "@mixto/connector-remote-file/testing";
import { type ConnectorRegistry, createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import {
  type Actor,
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { auditLog, closeDatabase, createDatabase, type Database, materialization } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresMaterializationStore,
  type FileStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createConnection,
  getConnection,
  listConnections,
  testConnection,
  testConnectionDraft,
} from "./connections";
import { readsByOptions } from "./connector-form";
import {
  completeUpload,
  type FileDeps,
  LOAD_BATCH_ROWS,
  loadUpload,
  putPart,
  startUpload,
} from "./files";
import { fingerprintKey, type QueryRunDeps, type QueryRunRequest, runQuery } from "./query-run";
import {
  listResourceTables,
  loadResource,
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
  maxRows: 100_000,
  timeoutMs: 60_000,
  maxResultBytes: 50 * 1024 * 1024,
  maxBytesRead: 10 ** 9,
};

// ── Datos inventados ───────────────────────────────────────────────────────────────────

const REGIONS = ["norte", "sur", "centro", "oeste"];

/** Ventas inventadas, con números, decimales, fechas, textos con comas y comillas, y vacíos. */
function salesCsv(rows: number, change: (index: number) => string = () => ""): string {
  const body: (string | number | null)[][] = [];
  for (let i = 1; i <= rows; i += 1) {
    body.push([
      i,
      `producto ${i % 50}${change(i)}`,
      i % 17 === 0 ? null : (REGIONS[i % REGIONS.length] ?? "norte"),
      (i % 9) + 1,
      `${(i % 97) + 1}.50`,
      `2031-0${(i % 9) + 1}-1${i % 9}`,
      i % 23 === 0 ? 'con "comillas", y comas' : "sin nota",
      i % 2 === 0 ? "true" : "false",
    ]);
  }
  return csvText(
    ["id", "producto", "region", "unidades", "precio", "fecha", "nota", "activo"],
    body,
  );
}

/** Las mismas ventas en un libro de Excel, con las fechas como fechas de la planilla. */
function salesWorkbook(rows: number): Uint8Array {
  const serialOf = (year: number, month: number, day: number) =>
    (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86_400_000;
  const sheet: WorkbookCell[][] = [
    ["id", "producto", "region", "unidades", "precio", "fecha", "nota", "activo"],
  ];
  for (let i = 1; i <= rows; i += 1) {
    sheet.push([
      i,
      `producto ${i % 50}`,
      i % 17 === 0 ? null : (REGIONS[i % REGIONS.length] ?? "norte"),
      (i % 9) + 1,
      (i % 97) + 1.5,
      { number: serialOf(2031, (i % 9) + 1, 10 + (i % 9)), format: "dd/mm/yyyy" },
      i % 23 === 0 ? 'con "comillas", y comas' : "sin nota",
      i % 2 === 0,
    ]);
  }
  return workbookBytes([
    { name: "Borrador", rows: [["no se carga"]], hidden: true },
    { name: "Ventas", rows: sheet },
  ]);
}

/** El comienzo de un libro comprimido: no es texto aunque se llame `.csv`. */
const NOT_TEXT = new Uint8Array([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0x00, 0x00, 0x21, 0x00, 0xff, 0x00,
]);

// ── La instalación de la prueba ────────────────────────────────────────────────────────

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
let registry: ConnectorRegistry;
let fileDeps: FileDeps;
let deps: ResourceDeps;
let queryDeps: QueryRunDeps;
let workspaceId: string;
let owner: Actor;
let uploads: string;
let links: SimulatedLinks;
let objects: SimulatedStore;
let cloud: SimulatedDrive;
let cloudFolder: SimDriveFile;
let cloudReader: SimDriveAccount;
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
  folder = await mkdtemp(join(tmpdir(), "mixto-remotos-"));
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
  links = await startSimulatedLinks();
  objects = await startSimulatedStore({ bucket: STORE_BUCKET, region: STORE_REGION });
  cloud = await startSimulatedDrive();
  cloudFolder = cloud.addFolder("Ventas");
  cloudReader = cloud.addAccount("lectora");
  cloud.share(cloudFolder, cloudReader, "reader");
  registry = createConnectorRegistry();
  registry.register(createFilesConnector());
  registry.register(createRemoteFileConnector());
  logLines = [];
  const logger = createLogger({ sink: (line) => logLines.push(line) });
  const network = createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY, timeoutMs: 5_000 });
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
  deps = {
    db,
    box,
    registry,
    network,
    logger,
    store,
    limits: { maxRows: 1_000_000, maxBytesRead: 50 * 1024 * 1024 },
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
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  uploads = await connect("Archivos subidos", "files", {});
});

afterEach(async () => {
  await links.close();
  await objects.close();
  await cloud.close();
});

async function connect(name: string, connectorId: string, config: Record<string, unknown>) {
  const created = await createConnection(roomy(fileDeps), owner, {
    workspaceId,
    name,
    connectorId,
    config,
  });
  roles.add((await store.placeOf({ workspaceId, connectionId: created.id })).role);
  return created.id;
}

/**
 * Una conexión a la carpeta del enlace. Prueba con un archivo propio: cada sesión lo pide, y así sus
 * descargas no se cuentan con las del archivo que se lee.
 */
function linkConnection(name = "Carpeta compartida") {
  links.put("muestra.csv", "id\n1\n");
  return connect(name, REMOTE_FILE_MANIFEST.id, { ...linkConfig(links), testFile: "muestra.csv" });
}

/** Una conexión a la carpeta en la nube, compartida con una cuenta lectora. */
function cloudConnection(name = "Carpeta en la nube") {
  cloud.addFile(cloudFolder.id, "muestra.csv", "id\n1\n");
  return connect(name, REMOTE_FILE_MANIFEST.id, {
    ...driveConfig(cloud, cloudFolder, cloudReader),
    testFile: "muestra.csv",
  });
}

async function storeConnection(name = "Almacén de ventas") {
  const reader = objects.addKey({
    accessKeyId: "LLAVELECTORA0001",
    secretAccessKey: "secreto-inventado-lectora-0123456789",
    read: [`${STORE_PREFIX}/`],
    list: [`${STORE_PREFIX}/`],
  });
  return {
    id: await connect(name, REMOTE_FILE_MANIFEST.id, {
      ...storeConfig(objects, reader),
      testFile: "ventas.csv",
    }),
    reader,
  };
}

/** Sube un archivo entero por el conector de archivos y lo carga con los tipos inferidos. */
async function uploadAndLoad(
  bytes: Uint8Array,
  table: string,
  fileName = "ventas.csv",
  options: Record<string, unknown> = {},
) {
  const target = { workspaceId, connectionId: uploads };
  const { upload: announced } = await startUpload(fileDeps, owner, {
    ...target,
    fileName,
    size: bytes.byteLength,
  });
  for (let index = 0; index < announced.partCount; index += 1) {
    const from = index * announced.partSize;
    await putPart(fileDeps, owner, {
      ...target,
      uploadId: announced.id,
      index,
      body: bytes.subarray(from, Math.min(bytes.byteLength, from + announced.partSize)),
    });
  }
  await completeUpload(fileDeps, owner, { ...target, uploadId: announced.id });
  return loadUpload(fileDeps, owner, {
    ...target,
    uploadId: announced.id,
    table,
    options,
    typeOverrides: {},
  });
}

const loadRemote = (connectionId: string, table: string, options: Record<string, unknown>) =>
  loadResource(deps, owner, { workspaceId, connectionId, table, options, typeOverrides: {} });

function adHoc(text: string, connectionId: string): QueryRunRequest {
  return {
    target: { kind: "ad_hoc", connectionId, text, parameters: [] },
    params: {},
    origin: "editor",
  };
}

const select = async (connectionId: string, query: string) =>
  (await runQuery(queryDeps, owner, workspaceId, adHoc(query, connectionId))).rows;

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

/** Los tipos de las columnas guardadas de una tabla (el documento `materialization-columns`). */
function typesIn(stored: unknown): unknown[] {
  if (typeof stored !== "object" || stored === null || !("columns" in stored)) return [];
  const { columns } = stored;
  if (!Array.isArray(columns)) return [];
  return columns.map((column: unknown) =>
    typeof column === "object" && column !== null && "type" in column ? column.type : null,
  );
}

const columnsOf = async (id: string) => {
  const [row] = await db.select().from(materialization).where(eq(materialization.id, id));
  if (!row) throw new Error("The table is missing");
  return row.columns;
};

// ── El camino de la tarea 28 ───────────────────────────────────────────────────────────

describe("el archivo remoto entra por el camino de la tarea 28", () => {
  it("define lo que lee con opciones y no declara catálogo", () => {
    expect(readsByOptions(REMOTE_FILE_MANIFEST)).toBe(true);
  });
});

// ── La misma tabla ─────────────────────────────────────────────────────────────────────

describe("los mismos bytes dan la misma tabla, subidos o remotos", () => {
  it.each(["enlace", "almacén", "carpeta en la nube"] as const)(
    "por %s: mismas columnas, mismos tipos y mismas filas con SQL",
    async (way) => {
      const text = salesCsv(3000);
      const bytes = new TextEncoder().encode(text);
      // El nombre de una tabla es único en el espacio: cada camino deja la suya.
      const uploaded = await uploadAndLoad(bytes, "ventas_subidas");

      let remote: string;
      if (way === "enlace") {
        links.put("ventas.csv", text);
        remote = await linkConnection();
      } else if (way === "almacén") {
        objects.put(`${STORE_PREFIX}/ventas.csv`, text);
        remote = (await storeConnection()).id;
      } else {
        cloud.addFile(cloudFolder.id, "ventas.csv", text);
        remote = await cloudConnection();
      }
      const loaded = await loadRemote(remote, "ventas_remotas", { file: "ventas.csv" });
      expect(loaded).toMatchObject({ table: "ventas_remotas", status: "ready", rowCount: 3000 });

      expect(await columnsOf(loaded.id)).toEqual(await columnsOf(uploaded.id));
      const all = (table: string) => `select * from ${table} order by id`;
      const fromUpload = await select(uploads, all("ventas_subidas"));
      expect(fromUpload).toHaveLength(3000);
      expect(await select(remote, all("ventas_remotas"))).toEqual(fromUpload);
      const summary = (table: string) =>
        `select region, count(*)::bigint, sum(unidades)::bigint, sum(precio)::text from ${table} group by region order by region nulls first`;
      expect(await select(remote, summary("ventas_remotas"))).toEqual(
        await select(uploads, summary("ventas_subidas")),
      );
    },
  );

  it.each(["enlace", "almacén", "carpeta en la nube"] as const)(
    "un libro de Excel por %s: mismas columnas, mismos tipos y mismas filas con SQL",
    async (way) => {
      // Mil filas pasan por todos los valores: el ciclo más largo es de 97.
      const rows = 1000;
      const bytes = salesWorkbook(rows);
      const uploaded = await uploadAndLoad(bytes, "libro_subido", "ventas.xlsx");
      expect(uploaded).toMatchObject({ status: "ready", rowCount: rows });

      let remote: string;
      if (way === "enlace") {
        links.put("ventas.xlsx", { bytes });
        remote = await linkConnection();
      } else if (way === "almacén") {
        objects.put(`${STORE_PREFIX}/ventas.xlsx`, { bytes });
        remote = (await storeConnection()).id;
      } else {
        cloud.addFile(cloudFolder.id, "ventas.xlsx", bytes);
        remote = await cloudConnection();
      }
      const loaded = await loadRemote(remote, "libro_remoto", { file: "ventas.xlsx" });
      expect(loaded).toMatchObject({ status: "ready", rowCount: rows });

      const columns = await columnsOf(loaded.id);
      expect(columns).toEqual(await columnsOf(uploaded.id));
      expect(typesIn(columns)).toEqual([
        "integer",
        "text",
        "text",
        "integer",
        "decimal",
        "date",
        "text",
        "boolean",
      ]);
      const all = (table: string) => `select * from ${table} order by id`;
      const fromUpload = await select(uploads, all("libro_subido"));
      expect(fromUpload).toHaveLength(rows);
      expect(await select(remote, all("libro_remoto"))).toEqual(fromUpload);
    },
  );

  // Revisión de la tarea 22. Los datos de las pruebas de arriba son todos ASCII, donde las dos
  // codificaciones dan lo mismo: leer el archivo remoto con otra codificación no las ponía rojas.
  it("un archivo con tildes da la misma tabla, o el mismo error, en UTF-8 y en windows-1252", async () => {
    const text =
      "id,cliente,ciudad,nota\n1,Peña,Ñuñoa,café con leche\n2,Muñoz,Concepción,región sur\n3,Núñez,Viña,\n";
    const expected = [
      [1, "Peña", "Ñuñoa", "café con leche"],
      [2, "Muñoz", "Concepción", "región sur"],
      [3, "Núñez", "Viña", null],
    ];
    const utf8 = new TextEncoder().encode(text);
    // Las mismas letras, un byte cada una: en windows-1252 y en latin1 estas se escriben igual.
    const western = new Uint8Array(Buffer.from(text, "latin1"));
    expect(western.byteLength).toBeLessThan(utf8.byteLength);
    const remote = await linkConnection();

    for (const [name, bytes, options] of [
      ["utf8", utf8, {}],
      ["occidental", western, { encoding: "windows-1252" }],
    ] as const) {
      const file = `tildes-${name}.csv`;
      const uploaded = await uploadAndLoad(bytes, `tildes_subidas_${name}`, file, options);
      links.put(file, { bytes });
      const loaded = await loadRemote(remote, `tildes_remotas_${name}`, { file, ...options });
      expect(await columnsOf(loaded.id), name).toEqual(await columnsOf(uploaded.id));
      const fromUpload = await select(uploads, `select * from tildes_subidas_${name} order by id`);
      expect(fromUpload, name).toEqual(expected);
      expect(
        await select(remote, `select * from tildes_remotas_${name} order by id`),
        name,
      ).toEqual(fromUpload);
    }

    // Los mismos bytes leídos con la codificación que no es: el mismo error por los dos caminos.
    const file = "tildes-mal-leido.csv";
    links.put(file, { bytes: western });
    const fromUpload = await appFailure(uploadAndLoad(western, "tildes_mal_subidas", file));
    const fromRemote = await appFailure(loadRemote(remote, "tildes_mal_remotas", { file }));
    expect(fromUpload.message).toBe("The file is not valid text in this encoding");
    expect({ code: fromRemote.code, message: fromRemote.message }).toEqual({
      code: fromUpload.code,
      message: fromUpload.message,
    });
  });

  it("los mismos bytes que no son texto se rechazan por los dos caminos", async () => {
    const target = { workspaceId, connectionId: uploads };
    const { upload: announced } = await startUpload(fileDeps, owner, {
      ...target,
      fileName: "ventas.csv",
      size: NOT_TEXT.byteLength,
    });
    await putPart(fileDeps, owner, { ...target, uploadId: announced.id, index: 0, body: NOT_TEXT });
    const onUpload = await appFailure(
      completeUpload(fileDeps, owner, { ...target, uploadId: announced.id }),
    );
    expect(onUpload).toMatchObject({
      message: "The file is not text",
      details: { reason: "not_text" },
    });

    links.put("ventas.csv", { bytes: NOT_TEXT });
    const remote = await linkConnection();
    const onRemote = await appFailure(loadRemote(remote, "ventas", { file: "ventas.csv" }));
    expect(onRemote).toMatchObject({
      message: "The file is not text",
      details: { errorClass: "configuration" },
    });
    expect(
      (await listResourceTables(deps, owner, { workspaceId, connectionId: remote })).tables,
    ).toEqual([]);
  });
});

// ── El archivo cambia a mitad de la carga ──────────────────────────────────────────────

describe("si el archivo cambia entre las dos descargas", () => {
  it("la carga falla y la tabla anterior queda entera, aunque ya se hubieran entregado filas", async () => {
    // La tabla anterior es chica y distinta: lo que se mira de ella es que quede igual.
    links.put("ventas.csv", salesCsv(20));
    const remote = await linkConnection();
    const first = await loadRemote(remote, "ventas", { file: "ventas.csv" });
    expect(first.rowCount).toBe(20);
    const all = "select * from ventas order by id";
    const previous = await select(remote, all);
    expect(previous).toHaveLength(20);

    // El que cambia sí es grande: varios bloques de la huella, y el cambio en el último. Los que no
    // cambian llenan de sobra un lote de la carga (se comprueba abajo, en `delivered`).
    const rows = 2 * LOAD_BATCH_ROWS + 1000;
    const before = salesCsv(rows);
    const after = salesCsv(rows, (index) => (index === rows ? " cambiado" : ""));
    links.put("ventas.csv", before);
    // La próxima carga baja el archivo dos veces: entre una y otra, cambia la última fila.
    const seen = links.stats.downloads.get("ventas.csv") ?? 0;
    links.onDownload = (name, delivered) => {
      if (name === "ventas.csv" && delivered === seen + 1) links.put("ventas.csv", after);
    };
    let delivered = 0;
    const failed = await appFailure(
      refreshResource(deps, owner, {
        workspaceId,
        connectionId: remote,
        materializationId: first.id,
        onProgress: (progress) => {
          delivered = progress.rows;
        },
      }),
    );
    expect(failed).toMatchObject({
      message: "The file changed while it was being read",
      details: { errorClass: "unavailable" },
    });
    expect(links.stats.downloads.get("ventas.csv")).toBe(seen + 2);
    // Ya había filas camino a la tabla cuando se notó el cambio.
    expect(delivered).toBeGreaterThan(0);
    expect(delivered).toBeLessThan(rows);

    // La tabla sigue con lo de la primera carga.
    expect(await select(remote, all)).toEqual(previous);

    // Con el archivo quieto, refrescar lo trae entero, con el cambio.
    links.onDownload = null;
    await refreshResource(deps, owner, {
      workspaceId,
      connectionId: remote,
      materializationId: first.id,
    });
    expect(await select(remote, "select count(*)::bigint from ventas")).toEqual([[rows]]);
    expect(await select(remote, `select producto from ventas where id = ${rows}`)).toEqual([
      ["producto 0 cambiado"],
    ]);
  });
});

// ── Los secretos ───────────────────────────────────────────────────────────────────────

describe("el enlace y las llaves no salen", () => {
  it("ni en lo que devuelve la app, ni en el registro, ni en la auditoría", async () => {
    links.put("ventas.csv", salesCsv(10));
    objects.put(`${STORE_PREFIX}/ventas.csv`, salesCsv(10));
    cloud.addFile(cloudFolder.id, "ventas.csv", salesCsv(10));
    const link = await linkConnection();
    const { id: bucket, reader } = await storeConnection();
    const folderInCloud = await cloudConnection();
    const outputs: unknown[] = [];
    for (const [connectionId, table] of [
      [link, "ventas_enlace"],
      [bucket, "ventas_almacen"],
      [folderInCloud, "ventas_nube"],
    ] as const) {
      const target = { workspaceId, connectionId };
      outputs.push(await getConnection(fileDeps, owner, target));
      outputs.push(await loadRemote(connectionId, table, { file: "ventas.csv" }));
      outputs.push(await listResourceTables(deps, owner, target));
      outputs.push(
        await appFailure(loadRemote(connectionId, `${table}_falta`, { file: "no-esta.csv" })).then(
          (e) => ({
            message: e.message,
            details: e.details,
          }),
        ),
      );
    }
    outputs.push(await listConnections(fileDeps, owner, workspaceId));
    for (const connectionId of [link, bucket, folderInCloud]) {
      outputs.push(
        await testConnection({ ...fileDeps, testGuard: roomyTestGuard(db) }, owner, {
          workspaceId,
          connectionId,
        }),
      );
    }
    // Un borrador con un archivo de prueba que no está: el error tampoco repite el enlace.
    outputs.push(
      await testConnectionDraft({ ...fileDeps, testGuard: roomyTestGuard(db) }, owner, {
        workspaceId,
        connectorId: REMOTE_FILE_MANIFEST.id,
        config: { ...linkConfig(links), testFile: "no-esta.csv" },
      }),
    );
    const audit = await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId));
    const texts = [JSON.stringify(outputs), JSON.stringify(audit), logLines.join("\n")];
    const privateKey = String(
      (JSON.parse(cloudReader.credentials) as { private_key: unknown }).private_key,
    );
    expect(cloud.stats.tokens.length).toBeGreaterThan(0);
    for (const text of texts) {
      expect(text).not.toContain(links.key);
      expect(text).not.toContain(reader.secretAccessKey);
      expect(text).not.toContain(reader.accessKeyId);
      expect(text).not.toContain(privateKey.slice(40, 120));
      for (const token of cloud.stats.tokens) expect(text).not.toContain(token);
      for (const assertion of cloud.stats.assertions) {
        expect(text).not.toContain(assertion.split(".")[2] ?? assertion);
      }
    }
  });
});
