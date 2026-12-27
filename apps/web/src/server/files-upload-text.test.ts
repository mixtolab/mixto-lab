/**
 * Al completar una subida, la revisión de texto lee lo que el conector declara en
 * `resource.upload` (ADR 0100), con la base y el almacén de verdad. Los conectores de
 * aquí son inventados: el de archivos con otras extensiones y otras codificaciones declaradas. Los
 * archivos también son inventados, y un "libro de cálculo" es solo el comienzo de un zip.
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

/** El conector de archivos con otro nombre, otros campos del recurso y otra subida. */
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
 * Acepta CSV y libros de cálculo, y declara texto solo el CSV, en UTF-8. Su campo `encoding`
 * (el del conector de archivos) ofrece igual windows-1252: la revisión no lo lee.
 */
const BOOKS = "archivos-y-libros";
const BOOKS_UPLOAD: UploadDeclaration = {
  extensions: ["csv", "xlsx"],
  text: [{ extension: "csv", encodings: ["utf-8"] }],
};
/** Sin campo `encoding`, y declara el CSV en windows-1252. */
const LATIN = "archivos-occidentales";
const LATIN_UPLOAD: UploadDeclaration = {
  extensions: ["csv"],
  text: [{ extension: "csv", encodings: ["windows-1252"] }],
};

/** El comienzo de un zip, como el de un libro de cálculo: trae nulos y controles. */
const ZIP = Uint8Array.from([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0x00, 0x00, 0x21, 0x00, 0x62, 0xee,
]);
/** "México", en windows-1252: no es UTF-8 válido. */
const LATIN_TEXT = Uint8Array.from([0x6e, 0x0a, 0x4d, 0xe9, 0x78, 0x69, 0x63, 0x6f, 0x0a]);
/** "México", en UTF-8. */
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
  // Los roles de lectura son de todo el servidor: se borran después de borrar la base.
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

/** Anuncia y sube todos los trozos, sin completar. */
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

/** El error con que se rechaza, y que la subida ya no está: ni su fila ni sus trozos. */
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
    // El campo `encoding` del recurso de este conector ofrece windows-1252.
    const encoding = FILES_RESOURCE_FIELDS.find((field) => field.key === "encoding");
    expect(encoding?.options.map((option) => option.value)).toContain("windows-1252");
    const error = await rejected(books, await stage(books, "ventas.csv", LATIN_TEXT));
    expect(error.details).toMatchObject({ reason: "not_text" });
    // En UTF-8 pasa.
    const { upload } = await complete(books, await stage(books, "ventas.csv", UTF8_TEXT));
    expect(upload.status).toBe("stored");
  });

  it("sin campo encoding, lo declarado en windows-1252 pasa", async () => {
    const { upload } = await complete(latin, await stage(latin, "ventas.csv", LATIN_TEXT));
    expect(upload.status).toBe("stored");
    // Y lo que no es texto en windows-1252 tampoco pasa aquí.
    const error = await rejected(latin, await stage(latin, "ventas.csv", ZIP));
    expect(error.details).toMatchObject({ reason: "not_text" });
  });
});

describe("una extensión que el conector ya no acepta al completar", () => {
  it("se quita con unsupported_extension, sin leer su contenido como texto", async () => {
    // La subida empezó con el conector que aceptaba libros de cálculo; al completarla, la
    // versión instalada ya no los acepta (otra versión del conector, en otro registro).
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
    // Al revés: empezó como CSV de texto y la versión instalada al completar lo declara no texto.
    const id = await stage(books, "ventas.csv", ZIP);
    const updated = createConnectorRegistry();
    updated.register(inventedConnector(BOOKS, { extensions: ["csv"], text: [] }));
    const { upload } = await complete(books, id, { ...deps, registry: updated });
    expect(upload.status).toBe("stored");
  });
});
