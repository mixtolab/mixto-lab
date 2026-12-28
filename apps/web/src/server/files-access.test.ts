/**
 * Cada conexión de archivos tiene sus propias tablas en el almacén, con su esquema y su rol
 * (ADR 0064), y el acceso a datos (ADR 0032) se decide por conexión, como en una de SQL. Aquí se
 * comprueba que nadie lee la tabla de una conexión con política desde otra conexión de archivos:
 * ni con SQL libre, ni con un dataset que publica, ni mudando uno. Ya no lo impide medir juntas
 * las conexiones (así era antes del ADR 0064), sino la base misma: la sesión de una conexión no
 * encuentra las tablas de otra, y con el nombre del esquema no tiene permiso. Las personas, las
 * regiones y las ventas son inventadas.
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
  createPostgresMaterializationStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import {
  assertFullConnectionAccess,
  createUserAttribute,
  hasFullConnectionAccess,
  setAttributeGrant,
  setDatasetAccess,
} from "./data-access";
import { createDataset, deleteDataset, saveVersion, updateDataset } from "./datasets";
import {
  completeUpload,
  type FileDeps,
  listFiles,
  loadUpload,
  previewUpload,
  putPart,
  startUpload,
} from "./files";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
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

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let deps: FileDeps;
let queryDeps: QueryRunDeps;
let workspaceId: string;
/** Propietaria: tiene el comodín en la región. */
let ana: Actor;
/** Editor de la región norte nada más. */
let beto: Actor;
let protectedConnection: string;
let plainConnection: string;
let protectedDataset: string;
/** El archivo que alimenta la tabla protegida. */
let protectedUpload: string;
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
  folder = await mkdtemp(join(tmpdir(), "mixto-acceso-"));
});

afterAll(async () => {
  await store?.close();
  await t?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(folder, { recursive: true, force: true });
});

async function load(
  connectionId: string,
  table: string,
  text: string,
  actor: Actor,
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
  });
  return upload.id;
}

beforeEach(async () => {
  const registry = createConnectorRegistry();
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
    files: createDiskFileStore(folder),
    store,
    limits: { maxUploadBytes: 1024 * 1024, maxRows: 1000 },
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
  ana = await addMember(
    db,
    workspaceId,
    (await insertUser(db, `ana-${uuidv7()}@ejemplo.test`)).id,
    OWNER_ROLE,
  );
  // Beto administra conexiones (puede subir archivos) y edita datasets, pero solo ve el norte.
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
  protectedConnection = await connect("Ventas protegidas");
  plainConnection = await connect("Archivos sueltos");
  // El rol de lectura de cada conexión es del servidor entero: se borra al final.
  for (const id of [protectedConnection, plainConnection])
    roles.add((await store.placeOf({ workspaceId, connectionId: id })).role);

  protectedUpload = await load(
    protectedConnection,
    "ventas_protegidas",
    csvText(
      ["id", "region", "monto"],
      [
        [1, "norte", 100],
        [2, "sur", 200],
        [3, "sur", 300],
      ],
    ),
    ana,
  );
  protectedDataset = (
    await createDataset({ db }, ana, {
      workspaceId,
      connectionId: protectedConnection,
      name: "Ventas por región",
      query: "select * from ventas_protegidas",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    })
  ).id;
  await saveVersion({ db }, ana, { workspaceId, datasetId: protectedDataset, publish: true });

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
    datasetId: protectedDataset,
    rows: [{ column: "region", attributeId: region.id }],
    columns: [],
  });
});

const adHoc = (connectionId: string, text: string) => ({
  target: { kind: "ad_hoc" as const, connectionId, text, parameters: [] },
  params: {},
  origin: "editor" as const,
});

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error("expected an error");
}

describe("archivos de una conexión con política", () => {
  it("el dataset protegido le da a Beto solo el norte", async () => {
    const result = await runQuery(queryDeps, beto, workspaceId, {
      target: { kind: "dataset", datasetId: protectedDataset, source: "published" },
      params: {},
      origin: "editor",
    });
    expect(result.rows).toEqual([[1, "norte", 100]]);
  });

  it("Beto no lee la tabla protegida con SQL libre sobre la conexión de al lado", async () => {
    // La conexión de al lado no tiene datasets con política: Beto la ve entera y corre SQL libre.
    // Antes del ADR 0064 eso le habría dado la tabla protegida; ahora la base no se la deja ver.
    expect(
      await hasFullConnectionAccess(db, beto, { workspaceId, connectionId: plainConnection }),
    ).toBe(true);
    const loose = await failure(
      runQuery(
        queryDeps,
        beto,
        workspaceId,
        adHoc(plainConnection, "select * from ventas_protegidas"),
      ),
    );
    expect(loose.details.reason).toBe("table_not_in_connection");
    // Con el nombre del esquema de la otra conexión, la base la encuentra y le niega el permiso.
    const { schema } = await store.placeOf({ workspaceId, connectionId: protectedConnection });
    const qualified = await failure(
      runQuery(
        queryDeps,
        beto,
        workspaceId,
        adHoc(plainConnection, `select * from "${schema}".ventas_protegidas`),
      ),
    );
    expect(qualified.code).toBe("source_error");
    expect(qualified.details.errorClass).toBe("permission");
    // En la propia conexión protegida, como siempre, el SQL libre no corre para Beto.
    const own = await failure(
      runQuery(
        queryDeps,
        beto,
        workspaceId,
        adHoc(protectedConnection, "select * from ventas_protegidas"),
      ),
    );
    expect(own.details.reason).toBe("data_access_restricted");
  });

  it("Beto publica en la conexión de al lado una consulta que nombra la tabla protegida, y no le da nada a nadie", async () => {
    const draft = await createDataset({ db }, beto, {
      workspaceId,
      connectionId: plainConnection,
      name: "Una vista cualquiera",
      query: "select * from ventas_protegidas",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    // La ve entera: publica. Lo que publica no lee la tabla de la otra conexión, para nadie.
    const saved = await saveVersion({ db }, beto, {
      workspaceId,
      datasetId: draft.id,
      publish: true,
    });
    expect(saved.published).toBe(true);
    for (const actor of [beto, ana]) {
      const error = await failure(
        runQuery(queryDeps, actor, workspaceId, {
          target: { kind: "dataset", datasetId: draft.id, source: "published" },
          params: {},
          origin: "editor",
        }),
      );
      expect(error.details.reason).toBe("table_not_in_connection");
    }
  });

  it("Beto no trae un dataset publicado a la conexión protegida, ni saca ni borra el protegido", async () => {
    // En una conexión de SQL, que se mide sola y no tiene políticas, Beto sí publica.
    const sqlConnection = (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name: "Tienda",
        connectorId: "memory-sql",
        config: {
          host: "tienda.ejemplo.test",
          port: 7000,
          user: "lectora",
          password: "clave-1234",
        },
      })
    ).id;
    const moving = await createDataset({ db }, beto, {
      workspaceId,
      connectionId: sqlConnection,
      name: "Una consulta que se muda",
      query: "select * from ventas_protegidas",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const published = await saveVersion({ db }, beto, {
      workspaceId,
      datasetId: moving.id,
      publish: true,
    });
    expect(published.published).toBe(true);
    // Ya publicada y sin política, mudarla a la conexión protegida la dejaría leyendo la tabla
    // protegida para todos: mover pide ver las dos conexiones enteras.
    const toProtected = await failure(
      updateDataset({ db }, beto, {
        workspaceId,
        datasetId: moving.id,
        connectionId: protectedConnection,
      }),
    );
    expect(toProtected.status).toBe(403);
    expect(toProtected.details.reason).toBe("data_access_restricted");
    // A la de al lado sí la muda (la ve entera), y ahí no lee la tabla protegida.
    const moved = await updateDataset({ db }, beto, {
      workspaceId,
      datasetId: moving.id,
      connectionId: plainConnection,
    });
    expect(moved.connectionId).toBe(plainConnection);
    const read = await failure(
      runQuery(queryDeps, ana, workspaceId, {
        target: { kind: "dataset", datasetId: moving.id, source: "published" },
        params: {},
        origin: "editor",
      }),
    );
    expect(read.details.reason).toBe("table_not_in_connection");
    // El dataset protegido no lo saca hacia la conexión de SQL ni lo borra: se llevaría su
    // política.
    const out = await failure(
      updateDataset({ db }, beto, {
        workspaceId,
        datasetId: protectedDataset,
        connectionId: sqlConnection,
      }),
    );
    expect(out.details.reason).toBe("data_access_restricted");
    const deleted = await failure(
      deleteDataset({ db }, beto, { workspaceId, datasetId: protectedDataset, confirm: true }),
    );
    expect(deleted.details.reason).toBe("data_access_restricted");
    // Uno sin política de la conexión de al lado ya no se mide con la protegida: Beto lo borra.
    const plain = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: plainConnection,
      name: "Sin nada que proteger",
      query: "select 1 as uno",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await deleteDataset({ db }, beto, { workspaceId, datasetId: plain.id, confirm: true });
  });

  it("la vista previa de un archivo no muestra filas a quien no ve todo, aunque administre conexiones", async () => {
    const preview = (actor: Actor) =>
      previewUpload(deps, actor, {
        workspaceId,
        connectionId: protectedConnection,
        uploadId: protectedUpload,
        options: {},
      });
    const error = await failure(preview(beto));
    expect(error.status).toBe(403);
    expect(error.details.reason).toBe("data_access_restricted");
    // Ana ve todo: recibe las filas del archivo.
    expect((await preview(ana)).rows).toHaveLength(3);
  });

  it("Beto no lleva el archivo protegido a una tabla que un dataset abierto deja leer", async () => {
    // En la misma conexión hay una tabla sin nada que proteger, con su dataset abierto.
    await load(protectedConnection, "productos", csvText(["id", "nombre"], [[1, "pan"]]), ana);
    const open = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: protectedConnection,
      name: "Productos",
      query: "select * from productos",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: open.id, publish: true });
    const readOpen = () =>
      runQuery(queryDeps, beto, workspaceId, {
        target: { kind: "dataset", datasetId: open.id, source: "published" },
        params: {},
        origin: "editor",
      });
    expect((await readOpen()).rows).toEqual([[1, "pan"]]);

    // Beto administra conexiones: ve qué archivo alimenta la tabla protegida.
    const overview = await listFiles(deps, beto, {
      workspaceId,
      connectionId: protectedConnection,
    });
    const fed = overview.tables.find((table) => table.table === "ventas_protegidas")?.upload?.id;
    expect(fed).toBe(protectedUpload);
    // Y pide cargar ese mismo archivo encima de la tabla abierta.
    const error = await failure(
      loadUpload(deps, beto, {
        workspaceId,
        connectionId: protectedConnection,
        uploadId: protectedUpload,
        table: "productos",
        options: {},
        typeOverrides: {},
      }),
    );
    expect(error.status).toBe(403);
    expect(error.details.reason).toBe("data_access_restricted");
    // El dataset abierto sigue entregando lo suyo, no las ventas del sur.
    expect((await readOpen()).rows).toEqual([[1, "pan"]]);
    // Y el archivo sigue alimentando la tabla protegida.
    const after = await listFiles(deps, ana, { workspaceId, connectionId: protectedConnection });
    expect(after.tables.find((table) => table.table === "ventas_protegidas")?.upload?.id).toBe(
      protectedUpload,
    );
  });

  it("Beto no tantea los valores del archivo protegido cargándolo con tipos que no calzan", async () => {
    // Con "norte" leído como vacío y la región como entero, la carga falla en la primera fila
    // que no dice "norte": el número de esa fila es un dato de una fila que Beto no ve.
    const error = await failure(
      loadUpload(deps, beto, {
        workspaceId,
        connectionId: protectedConnection,
        uploadId: protectedUpload,
        table: "tanteo",
        options: { nullText: "norte" },
        typeOverrides: { id: "integer", region: "integer", monto: "integer" },
      }),
    );
    expect(error.status).toBe(403);
    expect(error.details.reason).toBe("data_access_restricted");
    expect(JSON.stringify(error)).not.toMatch(/row \d/);
  });

  it("Ana, que ve todo, lee la tabla protegida desde su conexión y no desde la de al lado", async () => {
    const result = await runQuery(
      queryDeps,
      ana,
      workspaceId,
      adHoc(protectedConnection, "select count(*) from ventas_protegidas"),
    );
    expect(result.rows).toEqual([[3]]);
    // Ver todo no cambia de qué conexión es la tabla.
    const error = await failure(
      runQuery(
        queryDeps,
        ana,
        workspaceId,
        adHoc(plainConnection, "select count(*) from ventas_protegidas"),
      ),
    );
    expect(error.details.reason).toBe("table_not_in_connection");
    // La de al lado ya no carga con las políticas de su vecina.
    await expect(
      assertFullConnectionAccess(db, ana, { workspaceId, connectionId: plainConnection }),
    ).resolves.toMatchObject({ governed: false, full: true });
    await expect(
      assertFullConnectionAccess(db, ana, { workspaceId, connectionId: protectedConnection }),
    ).resolves.toMatchObject({ governed: true, full: true });
  });

  it("cada conexión se mide por sí sola, sea de archivos o no", async () => {
    const sqlConnection = (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name: "Tienda",
        connectorId: "memory-sql",
        config: {
          host: "tienda.ejemplo.test",
          port: 7000,
          user: "lectora",
          password: "clave-1234",
        },
      })
    ).id;
    for (const connectionId of [sqlConnection, plainConnection]) {
      expect(await hasFullConnectionAccess(db, beto, { workspaceId, connectionId })).toBe(true);
    }
    expect(
      await hasFullConnectionAccess(db, beto, { workspaceId, connectionId: protectedConnection }),
    ).toBe(false);
  });
});
