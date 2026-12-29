/**
 * On completing an upload, the text check reads what the connector declares in `resource.upload`
 * (ADR 0100), with the real database and store. The connectors here are made up: the files one with
 * other extensions and other declared encodings. The files are made up too, and a "spreadsheet" is
 * only the beginning of a zip.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFilesConnector,
  FILES_MANIFEST,
  FILES_RESOURCE_FIELDS,
} from "@mixto/connector-files";
import {
  type ConnectorManifest,
  type ConnectorRegistry,
  checkConnector,
  createConnectorRegistry,
  type UploadDeclaration,
} from "@mixto/connectors";
import { createTestContext } from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { closeDatabase, createDatabase, type Database, fileUpload } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresMaterializationStore,
  type FileStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { completeUpload, type FileDeps, putPart, startUpload, UPLOAD_PART_BYTES } from "./files";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

/** The files connector with another name, other resource fields and another upload. */
function inventedConnector(id: string, upload: UploadDeclaration, withEncodingField = true) {
  const files = createFilesConnector();
  const fields = withEncodingField
    ? FILES_RESOURCE_FIELDS
    : FILES_RESOURCE_FIELDS.filter((field) => field.key !== "encoding");
  const manifest: ConnectorManifest = {
    ...FILES_MANIFEST,
    id,
    resource: { fields, upload },
  };
  return checkConnector({ manifest, test: files.test, open: files.open, upgrades: files.upgrades });
}

/**
 * Accepts CSV and spreadsheets, and declares as text only the CSV, in UTF-8. Its `encoding` field
 * (that of the files connector) offers windows-1252 all the same: the check does not read it.
 */
const BOOKS = "archivos-y-libros";
const BOOKS_UPLOAD: UploadDeclaration = {
  extensions: ["csv", "xlsx"],
  text: [{ extension: "csv", encodings: ["utf-8"] }],
};
/** Without an `encoding` field, and declares the CSV in windows-1252. */
const LATIN = "archivos-occidentales";
const LATIN_UPLOAD: UploadDeclaration = {
  extensions: ["csv"],
  text: [{ extension: "csv", encodings: ["windows-1252"] }],
};

/** The beginning of a zip, like that of a spreadsheet: it brings nulls and controls. */
const ZIP = Uint8Array.from([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0x00, 0x00, 0x21, 0x00, 0x62, 0xee,
]);
/** "México", in windows-1252: it is not valid UTF-8. */
const LATIN_TEXT = Uint8Array.from([0x6e, 0x0a, 0x4d, 0xe9, 0x78, 0x69, 0x63, 0x6f, 0x0a]);
/** "México", in UTF-8. */
const UTF8_TEXT = new TextEncoder().encode("n\nMéxico\n");

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
let registry: ConnectorRegistry;
let deps: FileDeps;
let workspaceId: string;
let owner: Actor;
let books: string;
let latin: string;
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
  folder = await mkdtemp(join(tmpdir(), "mixto-subidas-de-texto-"));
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
  registry.register(inventedConnector(BOOKS, BOOKS_UPLOAD));
  registry.register(inventedConnector(LATIN, LATIN_UPLOAD, false));
  deps = {
    db,
    box,
    registry,
    network: createTestContext().network,
    logger: createLogger({ sink: () => {} }),
    files,
    store,
    limits: { maxUploadBytes: 50 * 1024 * 1024, maxRows: 1_000_000 },
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const ana = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  const connect = async (connectorId: string) =>
    (
      await createConnection(roomy(deps), owner, {
        workspaceId,
        name: `Subidas de ${connectorId}`,
        connectorId,
        config: {},
      })
    ).id;
  books = await connect(BOOKS);
  latin = await connect(LATIN);
  for (const id of [books, latin])
    roles.add((await store.placeOf({ workspaceId, connectionId: id })).role);
});

const folderOf = (uploadId: string) => `uploads/${workspaceId}/${uploadId}/`;
const uploadRow = async (id: string) =>
  (await db.select().from(fileUpload).where(eq(fileUpload.id, id)))[0];

/** Announces and uploads all the chunks, without completing. */
async function stage(connectionId: string, fileName: string, bytes: Uint8Array) {
  const { upload } = await startUpload(deps, owner, {
    workspaceId,
    connectionId,
    fileName,
    size: bytes.byteLength,
  });
  for (let index = 0; index < upload.partCount; index += 1) {
    const from = index * upload.partSize;
    await putPart(deps, owner, {
      workspaceId,
      connectionId,
      uploadId: upload.id,
      index,
      body: bytes.subarray(from, Math.min(bytes.byteLength, from + upload.partSize)),
    });
  }
  return upload.id;
}

async function complete(connectionId: string, uploadId: string, using: FileDeps = deps) {
  return completeUpload(using, owner, { workspaceId, connectionId, uploadId });
}

/**
 * The error it is rejected with, and that the upload is no longer there: neither its row nor its
 * chunks.
 */
async function rejected(connectionId: string, uploadId: string, using: FileDeps = deps) {
  let error: unknown;
  try {
    await complete(connectionId, uploadId, using);
  } catch (caught) {
    error = caught;
  }
  if (!isAppError(error)) throw new Error(`expected an app error, got ${String(error)}`);
  expect(await uploadRow(uploadId)).toBeUndefined();
  expect(await files.list(folderOf(uploadId))).toEqual([]);
  return error;
}

describe("una extensión que el conector no declara texto", () => {
  it("un libro de cálculo, que no es texto, se guarda: queda a cargo del conector", async () => {
    const id = await stage(books, "ventas.xlsx", ZIP);
    const { upload } = await complete(books, id);
    expect(upload.status).toBe("stored");
    expect((await uploadRow(id))?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await files.list(folderOf(id))).length).toBe(1);
  });

  it("los mismos bytes con una extensión declarada texto se rechazan con not_text", async () => {
    const id = await stage(books, "ventas.csv", ZIP);
    const error = await rejected(books, id);
    expect(error.code).toBe("validation_failed");
    expect(error.details).toMatchObject({ reason: "not_text" });
  });

  it("un libro de varios trozos también se guarda entero, con su huella", async () => {
    const bytes = new Uint8Array(UPLOAD_PART_BYTES + 100);
    bytes.set(ZIP);
    const id = await stage(books, "grande.XLSX", bytes);
    const { upload } = await complete(books, id);
    expect(upload.status).toBe("stored");
    expect((await files.list(folderOf(id))).length).toBe(2);
  });
});

describe("las codificaciones salen de la declaración, no del campo encoding", () => {
  it("con solo UTF-8 declarado, un CSV en windows-1252 se rechaza aunque el campo lo ofrezca", async () => {
    // The `encoding` field of this connector's resource offers windows-1252.
    const encoding = FILES_RESOURCE_FIELDS.find((field) => field.key === "encoding");
    expect(encoding?.options.map((option) => option.value)).toContain("windows-1252");
    const error = await rejected(books, await stage(books, "ventas.csv", LATIN_TEXT));
    expect(error.details).toMatchObject({ reason: "not_text" });
    // In UTF-8 it passes.
    const { upload } = await complete(books, await stage(books, "ventas.csv", UTF8_TEXT));
    expect(upload.status).toBe("stored");
  });

  it("sin campo encoding, lo declarado en windows-1252 pasa", async () => {
    const { upload } = await complete(latin, await stage(latin, "ventas.csv", LATIN_TEXT));
    expect(upload.status).toBe("stored");
    // And what is not text in windows-1252 does not pass here either.
    const error = await rejected(latin, await stage(latin, "ventas.csv", ZIP));
    expect(error.details).toMatchObject({ reason: "not_text" });
  });
});

describe("una extensión que el conector ya no acepta al completar", () => {
  it("se quita con unsupported_extension, sin leer su contenido como texto", async () => {
    // The upload started with the connector that accepted spreadsheets; on completing it, the
    // installed version no longer accepts them (another version of the connector, in another
    // registry).
    const id = await stage(books, "ventas.xlsx", ZIP);
    const updated = createConnectorRegistry();
    updated.register(
      inventedConnector(BOOKS, {
        extensions: ["csv"],
        text: [{ extension: "csv", encodings: ["utf-8"] }],
      }),
    );
    const error = await rejected(books, id, { ...deps, registry: updated });
    expect(error.code).toBe("validation_failed");
    expect(error.details).toEqual({ reason: "unsupported_extension", extensions: ["csv"] });
  });

  it("una subida ya guardada se devuelve tal cual, sin mirar su extensión otra vez", async () => {
    const id = await stage(books, "ventas.xlsx", ZIP);
    const { upload: stored } = await complete(books, id);
    const updated = createConnectorRegistry();
    updated.register(
      inventedConnector(BOOKS, {
        extensions: ["csv"],
        text: [{ extension: "csv", encodings: ["utf-8"] }],
      }),
    );
    const { upload: again } = await complete(books, id, { ...deps, registry: updated });
    expect(again).toEqual(stored);
    expect((await uploadRow(id))?.status).toBe("stored");
    expect((await files.list(folderOf(id))).length).toBe(1);
  });

  it("si la versión nueva la acepta y no la declara texto, se guarda", async () => {
    // The other way around: it started as text CSV and the version installed on completing declares
    // it not text.
    const id = await stage(books, "ventas.csv", ZIP);
    const updated = createConnectorRegistry();
    updated.register(inventedConnector(BOOKS, { extensions: ["csv"], text: [] }));
    const { upload } = await complete(books, id, { ...deps, registry: updated });
    expect(upload.status).toBe("stored");
  });
});
