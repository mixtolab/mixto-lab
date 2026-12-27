/**
 * La condición de la tarea 17 de F1: un archivo de un millón de filas se carga y se consulta con
 * SQL. El archivo es un CSV inventado de cinco columnas (unos 55 megabytes) que pasa por el camino
 * de verdad: se sube por trozos, se mira de antemano, se carga al almacén de materialización con
 * su rol aislado y se consulta con el motor, con sus límites y su decisión de acceso.
 *
 * La prueba afirma cuentas, no tiempos: los tiempos de cada paso se imprimen (prefijo `[millón]`)
 * y van a la bitácora y al PR.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesConnector } from "@mixto/connector-files";
import { createConnectorRegistry } from "@mixto/connectors";
import { createTestContext } from "@mixto/connectors/testing";
import { createLogger, createSecretBox, OWNER_ROLE, secretKeyringFrom, uuidv7 } from "@mixto/core";
import { closeDatabase, createDatabase } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresMaterializationStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import {
  completeUpload,
  type FileDeps,
  type LoadProgress,
  loadUpload,
  previewUpload,
  putPart,
  startUpload,
} from "./files";
import { fingerprintKey, type QueryRunDeps, type QueryRunRequest, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const ROWS = 1_000_000;
const REGIONS = 12;

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
let store: PostgresMaterializationStore;
let folder: string;
let role: string;

beforeAll(async () => {
  t = await createTestDatabase();
  store = createPostgresMaterializationStore({
    pool: t.db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
  folder = await mkdtemp(join(tmpdir(), "mixto-millon-"));
});

afterAll(async () => {
  await store?.close();
  await t?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  if (role) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(folder, { recursive: true, force: true });
});

const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(2);
const say = (line: string) => console.info(`[millón] ${line}`);

/** Cents como se escribe un decimal de dos cifras: `12345.60`. */
const money = (cents: number) =>
  `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

describe("un archivo de un millón de filas", () => {
  it("se sube, se carga y se consulta con SQL", async () => {
    // El archivo: id, cliente, región, monto y fecha, con lo que saldrá de cada consulta
    // calculado a la vez, por fuera de la base.
    const made = performance.now();
    const lines: string[] = ["id,cliente,region,monto,fecha"];
    const centsByRegion = new Array<number>(REGIONS).fill(0);
    const rowsByRegion = new Array<number>(REGIONS).fill(0);
    let lateRows = 0;
    for (let i = 1; i <= ROWS; i += 1) {
      const region = i % REGIONS;
      const cents = ((i % 977) + 1) * 100 + (i % 100);
      centsByRegion[region] = (centsByRegion[region] ?? 0) + cents;
      rowsByRegion[region] = (rowsByRegion[region] ?? 0) + 1;
      const month = (i % 9) + 1;
      if (month >= 5) lateRows += 1;
      lines.push(
        `${i},cliente ${i % 5000},zona ${String(region).padStart(2, "0")},${money(cents)},2031-0${month}-${String((i % 28) + 1).padStart(2, "0")}`,
      );
    }
    const bytes = new TextEncoder().encode(`${lines.join("\n")}\n`);
    lines.length = 0;
    say(
      `archivo armado: ${ROWS} filas, ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB (${seconds(made)} s, no cuenta)`,
    );

    const registry = createConnectorRegistry();
    registry.register(createFilesConnector());
    const logger = createLogger({ sink: () => {} });
    const network = createTestContext().network;
    const deps: FileDeps = {
      db: t.db,
      box,
      registry,
      network,
      logger,
      files: createDiskFileStore(folder),
      store,
      // Los techos de la instalación por defecto.
      limits: { maxUploadBytes: 200 * 1024 * 1024, maxRows: 5_000_000 },
    };
    const queryDeps: QueryRunDeps = {
      db: t.db,
      box,
      registry,
      network,
      logger,
      store,
      limits: {
        maxRows: 100_000,
        timeoutMs: 60_000,
        maxResultBytes: 50 * 1024 * 1024,
        maxBytesRead: 10 ** 10,
      },
      fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
      concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    };
    const workspaceId = await insertWorkspace(t.db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const owner = await addMember(
      t.db,
      workspaceId,
      (await insertUser(t.db, `ana-${uuidv7()}@ejemplo.test`)).id,
      OWNER_ROLE,
    );
    const connectionId = (
      await createConnection(roomy(deps), owner, {
        workspaceId,
        name: "Ventas del millón",
        connectorId: "files",
        config: {},
      })
    ).id;
    const target = { workspaceId, connectionId };
    role = (await store.placeOf(target)).role;

    // 1. Subir, por trozos, como lo hace la pantalla.
    let started = performance.now();
    const { upload: announced } = await startUpload(deps, owner, {
      ...target,
      fileName: "ventas.csv",
      size: bytes.byteLength,
    });
    for (let index = 0; index < announced.partCount; index += 1) {
      const from = index * announced.partSize;
      await putPart(deps, owner, {
        ...target,
        uploadId: announced.id,
        index,
        body: bytes.subarray(from, Math.min(bytes.byteLength, from + announced.partSize)),
      });
    }
    const { upload } = await completeUpload(deps, owner, { ...target, uploadId: announced.id });
    expect(upload.status).toBe("stored");
    say(
      `subir: ${announced.partCount} trozos de ${announced.partSize / 1024 / 1024} MB en ${seconds(started)} s`,
    );

    // 2. La vista previa: mira las cinco columnas en todo el archivo para saber su tipo.
    started = performance.now();
    const preview = await previewUpload(deps, owner, {
      ...target,
      uploadId: upload.id,
      options: {},
    });
    say(`vista previa (tipos de todo el archivo): ${seconds(started)} s`);
    expect(preview.columns).toEqual([
      { name: "id", type: "integer" },
      { name: "cliente", type: "text" },
      { name: "region", type: "text" },
      { name: "monto", type: "decimal" },
      { name: "fecha", type: "date" },
    ]);
    expect(preview.rows).toHaveLength(20);

    // 3. Cargar al almacén, con los tipos que se confirmaron.
    started = performance.now();
    const progress: LoadProgress[] = [];
    const loaded = await loadUpload(deps, owner, {
      ...target,
      uploadId: upload.id,
      table: "ventas",
      options: {},
      typeOverrides: Object.fromEntries(preview.columns.map((c) => [c.name, c.type])),
      onProgress: (p) => progress.push(p),
    });
    const loadSeconds = (performance.now() - started) / 1000;
    say(
      `cargar al almacén: ${loadSeconds.toFixed(2)} s (${Math.round(ROWS / loadSeconds)} filas por segundo)`,
    );
    expect(loaded).toMatchObject({ table: "ventas", status: "ready", rowCount: ROWS });
    expect(progress.at(-1)).toMatchObject({ phase: "loading", rows: ROWS });

    // 4. Consultar con SQL por el motor.
    const adHoc = (text: string): QueryRunRequest => ({
      target: { kind: "ad_hoc", connectionId, text, parameters: [] },
      params: {},
      origin: "editor",
    });
    const timed = async (label: string, text: string) => {
      const run = performance.now();
      const result = await runQuery(queryDeps, owner, workspaceId, adHoc(text));
      say(`consulta «${label}»: ${seconds(run)} s, ${result.rows.length} filas devueltas`);
      return result;
    };

    expect((await timed("contar todo", "select count(*) from ventas")).rows).toEqual([[ROWS]]);

    const grouped = await timed(
      "agrupar por región",
      "select region, count(*) as filas, sum(monto) as monto from ventas group by region order by region",
    );
    expect(grouped.rows).toEqual(
      Array.from({ length: REGIONS }, (_, region) => region)
        .map((region) => [
          `zona ${String(region).padStart(2, "0")}`,
          rowsByRegion[region] ?? 0,
          money(centsByRegion[region] ?? 0),
        ])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );

    expect(
      (
        await timed(
          "filtrar por fecha",
          "select count(*) from ventas where fecha >= date '2031-05-01'",
        )
      ).rows,
    ).toEqual([[lateRows]]);

    const one = await timed("una fila por id", "select * from ventas where id = 777777");
    const id = 777_777;
    expect(one.rows).toEqual([
      [
        id,
        `cliente ${id % 5000}`,
        `zona ${String(id % REGIONS).padStart(2, "0")}`,
        money(((id % 977) + 1) * 100 + (id % 100)),
        `2031-0${(id % 9) + 1}-${String((id % 28) + 1).padStart(2, "0")}`,
      ],
    ]);

    // El tope de filas de la instalación corta una consulta que devuelve de más.
    const wide = await timed("todo el archivo, con el tope de filas", "select * from ventas");
    expect(wide.truncated).toBe(true);
    expect(wide.truncatedBy).toBe("rows");
    expect(wide.rows).toHaveLength(100_000);
  }, 300_000);
});
