/**
 * Each file connection has its own tables in the store, with its schema and its role (ADR 0064),
 * and data access (ADR 0032) is decided per connection, as in a SQL one. Here it is checked that
 * nobody reads the table of a connection with a policy from another file connection: neither with
 * free SQL, nor with a dataset they publish, nor by moving one. It is no longer prevented by
 * measuring the connections together (that was before ADR 0064), but by the database itself: the
 * session of a connection does not find the tables of another, and with the schema name it has no
 * permission. The people, regions and sales are made up.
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
/** Owner: has the wildcard on the region. */
let ana: Actor;
/** Editor of the north region only. */
let beto: Actor;
let protectedConnection: string;
let plainConnection: string;
let protectedDataset: string;
/** The file that feeds the protected table. */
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
  // Beto administers connections (can upload files) and edits datasets, but only sees the north.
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
  // The read role of each connection belongs to the whole server: it is dropped at the end.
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
    // The connection next door has no datasets with a policy: Beto sees it whole and runs free SQL.
    // Before ADR 0064 that would have given them the protected table; now the database does not let
    // them see it.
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
    // With the schema name of the other connection, the database finds it and denies them
    // permission.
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
    // On the protected connection itself, as always, free SQL does not run for Beto.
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
    // They see it whole: they publish. What they publish does not read the table of the other
    // connection, for anyone.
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
    // On a SQL connection, which is measured alone and has no policies, Beto does publish.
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
    // Already published and without a policy, moving it to the protected connection would leave it
    // reading the protected table for everyone: moving asks to see both connections whole.
    const toProtected = await failure(
      updateDataset({ db }, beto, {
        workspaceId,
        datasetId: moving.id,
        connectionId: protectedConnection,
      }),
    );
    expect(toProtected.status).toBe(403);
    expect(toProtected.details.reason).toBe("data_access_restricted");
    // The one next door they can move (they see it whole), and there it does not read the protected
    // table.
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
    // They neither take the protected dataset out to the SQL connection nor delete it: it would
    // take its policy with it.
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
    // One without a policy of the connection next door is no longer measured with the protected
    // one: Beto deletes it.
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
    // Ana sees everything: receives the file rows.
    expect((await preview(ana)).rows).toHaveLength(3);
  });

  it("Beto no lleva el archivo protegido a una tabla que un dataset abierto deja leer", async () => {
    // On the same connection there is a table with nothing to protect, with its open dataset.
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

    // Beto administers connections: sees which file feeds the protected table.
    const overview = await listFiles(deps, beto, {
      workspaceId,
      connectionId: protectedConnection,
    });
    const fed = overview.tables.find((table) => table.table === "ventas_protegidas")?.upload?.id;
    expect(fed).toBe(protectedUpload);
    // And asks to load that same file on top of the open table.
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
    // The open dataset keeps delivering its own, not the sales of the south.
    expect((await readOpen()).rows).toEqual([[1, "pan"]]);
    // And the file keeps feeding the protected table.
    const after = await listFiles(deps, ana, { workspaceId, connectionId: protectedConnection });
    expect(after.tables.find((table) => table.table === "ventas_protegidas")?.upload?.id).toBe(
      protectedUpload,
    );
  });

  it("Beto no tantea los valores del archivo protegido cargándolo con tipos que no calzan", async () => {
    // With "norte" read as empty and the region as integer, the load fails on the first row that
    // does not say "norte": that row's number is a datum of a row Beto does not see.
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
    // Seeing everything does not change which connection the table belongs to.
    const error = await failure(
      runQuery(
        queryDeps,
        ana,
        workspaceId,
        adHoc(plainConnection, "select count(*) from ventas_protegidas"),
      ),
    );
    expect(error.details.reason).toBe("table_not_in_connection");
    // The one next door no longer carries its neighbor's policies.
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
