/**
 * Cleanup of expired uploads, immutable chunks and absence of locks during I/O
 * (`apps/web/src/server/files.ts`, another pending item, ADR 0052):
 * 1. Previous analysis of a load and preview: an upload that expires while being read does not lose
 *    its chunks; concurrent reads protect each other; an expired mark does not block the
 *    cleanup; if the cleanup won before, the read fails cleanly with `not_found`.
 * 2. Immutable chunks and the chunk race: each `putPart` writes to a new key that is never
 *    overwritten; `completeUpload` closes only if the list in `file_upload_part` did not change; a late
 *    chunk with other bytes never alters the fingerprint or the data of a `stored` upload; a chunk in
 *    flight when the cleanup or the discard remove the upload leaves no remains; a process that fell
 *    between saving and noting is collected through `file_upload_gc`.
 * 3. Conversion of `stored` uploads prior to migration 0026: after migrating, `previewUpload` and
 *    `loadUpload` read their chunks from `file_upload_part`.
 * 4. No Postgres transactions or locks open during the work with the store:
 *    while `putPart`, `completeUpload` or `sweepStaleUploads` are stopped in `files`, another
 *    connection takes the same row with `SELECT ... FOR UPDATE NOWAIT` without error.
 * 5. Queue that does not advance: more than 200 expired uploads whose first ones always fail to
 *    delete
 *    do not hold back the following ones, with exponential wait and an `error` warning in the log.
 *
 * Everything runs against Postgres and the real disk file store, without simulating the order of
 * the calls.
 */
import { createHash, randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesConnector } from "@mixto/connector-files";
import { type ConnectorRegistry, createConnectorRegistry, SourceError } from "@mixto/connectors";
import { createTestContext } from "@mixto/connectors/testing";
import {
  type Actor,
  actorFromMember,
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  closeDatabase,
  createDatabase,
  type Database,
  fileUpload,
  fileUploadGc,
  fileUploadPart,
  listAudit,
  MIGRATIONS_DIR,
  materialization,
  runMigrations,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresMaterializationStore,
  type FileStore,
  MATERIALIZATION_MAX_LOAD_MS,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import {
  cleanupBackoffMs,
  completeUpload,
  discardUpload,
  type FileDeps,
  loadUpload,
  previewUpload,
  putPart,
  startUpload,
  sweepStaleUploads,
  UPLOAD_CLEANUP_BACKOFF_BASE_MS,
  UPLOAD_CLEANUP_BACKOFF_MAX_MS,
  UPLOAD_ORPHAN_GRACE_MS,
  UPLOAD_PART_BYTES,
  UPLOAD_STALE_MS,
  UPLOAD_SWEEP_BATCH,
  UPLOAD_SWEEP_CLAIM_MS,
} from "./files";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const HOUR = 60 * 60 * 1000;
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

interface Gate {
  entered: Promise<void>;
  release: () => void;
  enter: () => Promise<void>;
}

/** A simple gate to stop a real disk operation at an exact point. */
function createGate(): Gate {
  let markEntered = () => {};
  let release = () => {};
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    entered,
    release,
    async enter() {
      markEntered();
      await released;
    },
  };
}

/** Wraps the real disk store to slip a gate or a real failure into a method. */
function wrapStore(
  inner: FileStore,
  hooks: Partial<{
    put: (key: string, body: Uint8Array, next: () => Promise<void>) => Promise<void>;
    get: (
      key: string,
      next: () => Promise<Uint8Array | undefined>,
    ) => Promise<Uint8Array | undefined>;
    delete: (key: string, next: () => Promise<void>) => Promise<void>;
  }>,
): FileStore {
  return {
    put: (key, body) =>
      hooks.put ? hooks.put(key, body, () => inner.put(key, body)) : inner.put(key, body),
    get: (key) => (hooks.get ? hooks.get(key, () => inner.get(key)) : inner.get(key)),
    delete: (key) =>
      hooks.delete ? hooks.delete(key, () => inner.delete(key)) : inner.delete(key),
    list: (prefix) => inner.list(prefix),
    ...(inner.prune ? { prune: (before) => inner.prune?.(before) ?? Promise.resolve(0) } : {}),
  };
}

let t: TestDatabase;
let db: Database;
let otherDb: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
let registry: ConnectorRegistry;
let deps: FileDeps;
let queryDeps: QueryRunDeps;
let workspaceId: string;
let owner: Actor;
let connectionId: string;
const roles = new Set<string>();

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  // Independent connection to check that no operation keeps the row locked in Postgres while it
  // talks to the file store.
  otherDb = createDatabase(t.url, { poolMax: 1 });
  store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
  folder = await mkdtemp(join(tmpdir(), "mixto-sweep-"));
  files = createDiskFileStore(folder);
});

afterAll(async () => {
  await closeDatabase(otherDb);
  await store?.close();
  await t?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(folder, { recursive: true, force: true });
});

beforeEach(async () => {
  registry = createConnectorRegistry();
  registry.register(createFilesConnector());
  const logger = createLogger({ level: "error", sink: () => {} });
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
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  connectionId = (
    await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Archivos de prueba",
      connectorId: "files",
      config: {},
    })
  ).id;
  // The read role of each connection belongs to the whole server: it is dropped at the end.
  for (const id of [connectionId])
    roles.add((await store.placeOf({ workspaceId, connectionId: id })).role);
});

async function uploadCsv(text: string, customDeps = deps) {
  const bytes = new TextEncoder().encode(text);
  const target = { workspaceId, connectionId };
  const { upload } = await startUpload(customDeps, owner, {
    ...target,
    fileName: "datos.csv",
    size: bytes.byteLength,
  });
  for (let index = 0; index < upload.partCount; index += 1) {
    const from = index * upload.partSize;
    await putPart(customDeps, owner, {
      ...target,
      uploadId: upload.id,
      index,
      body: bytes.subarray(from, Math.min(bytes.byteLength, from + upload.partSize)),
    });
  }
  const { upload: stored } = await completeUpload(customDeps, owner, {
    ...target,
    uploadId: upload.id,
  });
  return stored;
}

async function ageUpload(uploadId: string, ageMs: number, now = Date.now()) {
  await db
    .update(fileUpload)
    .set({ createdAt: new Date(now - ageMs) })
    .where(eq(fileUpload.id, uploadId));
}

async function appFailure(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error("expected AppError");
}

/** Recalculates the sha256 by reading exactly the current chunks of `file_upload_part`. */
async function recomputeStoredHash(uploadId: string, storeToRead = files): Promise<string> {
  const parts = await db
    .select({ storageKey: fileUploadPart.storageKey })
    .from(fileUploadPart)
    .where(eq(fileUploadPart.uploadId, uploadId))
    .orderBy(asc(fileUploadPart.partIndex));
  const hash = createHash("sha256");
  for (const part of parts) {
    const bytes = await storeToRead.get(part.storageKey);
    expect(bytes, part.storageKey).toBeDefined();
    hash.update(bytes ?? new Uint8Array());
  }
  return hash.digest("hex");
}

/**
 * Checks from another Postgres connection that the `file_upload` row has no lock open
 * (`SELECT ... FOR UPDATE NOWAIT` fails with 55P03 if another transaction holds it).
 */
async function assertRowUnlocked(uploadId: string) {
  const locked = await otherDb.transaction(async (tx) =>
    tx
      .select({
        id: fileUpload.id,
        discardingAt: fileUpload.discardingAt,
        status: fileUpload.status,
      })
      .from(fileUpload)
      .where(eq(fileUpload.id, uploadId))
      .for("update", { noWait: true }),
  );
  expect(locked).toHaveLength(1);
  return locked[0];
}

describe("caso 1: análisis previo de una carga y vista previa", () => {
  it("una subida en pleno análisis previo, con su plazo cumplido, no pierde sus trozos", async () => {
    const stored = await uploadCsv("id,region,monto\n1,norte,10\n2,sur,25\n");
    await ageUpload(stored.id, UPLOAD_STALE_MS + 60_000);

    const gate = createGate();
    let paused = false;
    const gatedFiles = wrapStore(files, {
      get: async (_key, next) => {
        if (!paused) {
          paused = true;
          await gate.enter();
        }
        return next();
      },
    });

    const loading = loadUpload({ ...deps, files: gatedFiles }, owner, {
      workspaceId,
      connectionId,
      uploadId: stored.id,
      table: "ventas",
      options: {},
      typeOverrides: {},
    });

    try {
      await gate.entered;
      // We are still in the previous analysis: there is no `materialization` row in `loading`.
      const mats = await db
        .select()
        .from(materialization)
        .where(eq(materialization.workspaceId, workspaceId));
      expect(mats).toEqual([]);

      const swept = await sweepStaleUploads({ db, files, logger: deps.logger });
      expect(swept).toEqual({ removed: 0, failed: 0 });
      expect(await files.list(`uploads/${workspaceId}/${stored.id}/`)).toHaveLength(1);

      // Nor can it be discarded by hand while it is being read.
      const discardErr = await appFailure(
        discardUpload(deps, owner, { workspaceId, connectionId, uploadId: stored.id }),
      );
      expect(discardErr.code).toBe("conflict");
      expect(discardErr.details.reason).toBe("loading");
    } finally {
      gate.release();
    }

    const table = await loading;
    expect(table).toMatchObject({ table: "ventas", status: "ready", rowCount: 2 });

    const result = await runQuery(queryDeps, owner, workspaceId, {
      target: {
        kind: "ad_hoc",
        connectionId,
        text: "select id, region, monto from ventas order by id",
        parameters: [],
      },
      params: {},
      origin: "editor",
    });
    expect(result.rows).toEqual([
      [1, "norte", 10],
      [2, "sur", 25],
    ]);
  });

  it("una subida en plena vista previa, con su plazo cumplido, tampoco pierde sus trozos", async () => {
    const stored = await uploadCsv("id,nota\n1,uno\n2,dos\n");
    await ageUpload(stored.id, UPLOAD_STALE_MS + 60_000);

    const gate = createGate();
    let paused = false;
    const gatedFiles = wrapStore(files, {
      get: async (_key, next) => {
        if (!paused) {
          paused = true;
          await gate.enter();
        }
        return next();
      },
    });

    const previewing = previewUpload({ ...deps, files: gatedFiles }, owner, {
      workspaceId,
      connectionId,
      uploadId: stored.id,
      options: {},
    });

    try {
      await gate.entered;
      expect(await sweepStaleUploads({ db, files, logger: deps.logger })).toEqual({
        removed: 0,
        failed: 0,
      });
      expect(await files.list(`uploads/${workspaceId}/${stored.id}/`)).toHaveLength(1);
    } finally {
      gate.release();
    }

    const preview = await previewing;
    expect(preview.rows).toEqual([
      [1, "uno"],
      [2, "dos"],
    ]);

    // When the preview ends, the expired upload can be cleaned again.
    expect(await sweepStaleUploads({ db, files, logger: deps.logger })).toEqual({
      removed: 1,
      failed: 0,
    });
    expect(await files.list(`uploads/${workspaceId}/${stored.id}/`)).toEqual([]);
  });

  it("dos lecturas a la vez (carga y vista previa) mantienen la protección hasta que termina la última", async () => {
    const stored = await uploadCsv("id,monto\n1,10\n2,20\n");
    await ageUpload(stored.id, UPLOAD_STALE_MS + 60_000);

    const loadGate = createGate();
    let loadPaused = false;
    const gatedLoadFiles = wrapStore(files, {
      get: async (_key, next) => {
        if (!loadPaused) {
          loadPaused = true;
          await loadGate.enter();
        }
        return next();
      },
    });

    const loading = loadUpload({ ...deps, files: gatedLoadFiles }, owner, {
      workspaceId,
      connectionId,
      uploadId: stored.id,
      table: "doble",
      options: {},
      typeOverrides: {},
    });

    try {
      await loadGate.entered;
      // While `loadUpload` is still paused in analysis, a preview gets in and finishes whole.
      const preview = await previewUpload(deps, owner, {
        workspaceId,
        connectionId,
        uploadId: stored.id,
        options: {},
      });
      expect(preview.rows).toHaveLength(2);

      // When the preview ends, `loadUpload` is still protected because its mark is still alive.
      expect(await sweepStaleUploads({ db, files, logger: deps.logger })).toEqual({
        removed: 0,
        failed: 0,
      });
      expect(await files.list(`uploads/${workspaceId}/${stored.id}/`)).toHaveLength(1);
    } finally {
      loadGate.release();
    }

    const table = await loading;
    expect(table).toMatchObject({ table: "doble", status: "ready", rowCount: 2 });
  });

  it("si una carga falla o su proceso cae y vence la marca, la limpieza entra; si la limpieza ganó antes, la lectura falla limpio", async () => {
    const stored = await uploadCsv("id,monto\n1,diez\n");
    await ageUpload(stored.id, UPLOAD_STALE_MS + 60_000);

    // Fails on type conversion: its `finally` releases the mark.
    const err = await loadUpload(deps, owner, {
      workspaceId,
      connectionId,
      uploadId: stored.id,
      table: "rota",
      options: {},
      typeOverrides: { id: "integer", monto: "integer" },
    }).catch((error: unknown) => error);
    expect(err).toBeInstanceOf(SourceError);

    const [afterFail] = await db.select().from(fileUpload).where(eq(fileUpload.id, stored.id));
    expect(afterFail?.leaseCount).toBe(0);
    expect(afterFail?.leaseUntil).toBeNull();

    // If the cleanup already marked `discarding_at`, preview and load fail cleanly with
    // `not_found`.
    const gate = createGate();
    const gatedSweepFiles = wrapStore(files, {
      delete: async (_key, next) => {
        await gate.enter();
        await next();
      },
    });
    const t0 = Date.now();
    await db
      .update(fileUpload)
      .set({ leaseCount: 1, leaseUntil: new Date(t0 + MATERIALIZATION_MAX_LOAD_MS) })
      .where(eq(fileUpload.id, stored.id));

    // Before expiry it is still protected.
    expect(
      await sweepStaleUploads({
        db,
        files,
        logger: deps.logger,
        now: () => new Date(t0 + MATERIALIZATION_MAX_LOAD_MS - 1000),
      }),
    ).toEqual({ removed: 0, failed: 0 });

    // Past `MATERIALIZATION_MAX_LOAD_MS`, the cleanup marks `discarding_at` and wins.
    const sweeping = sweepStaleUploads({
      db,
      files: gatedSweepFiles,
      logger: deps.logger,
      now: () => new Date(t0 + MATERIALIZATION_MAX_LOAD_MS + 1000),
    });
    try {
      await gate.entered;
      expect(
        (
          await appFailure(
            previewUpload(deps, owner, {
              workspaceId,
              connectionId,
              uploadId: stored.id,
              options: {},
            }),
          )
        ).code,
      ).toBe("not_found");
      expect(
        (
          await appFailure(
            loadUpload(deps, owner, {
              workspaceId,
              connectionId,
              uploadId: stored.id,
              table: "tarde",
              options: {},
              typeOverrides: {},
            }),
          )
        ).code,
      ).toBe("not_found");
    } finally {
      gate.release();
    }
    expect(await sweeping).toEqual({ removed: 1, failed: 0 });
    expect(await files.list(`uploads/${workspaceId}/${stored.id}/`)).toEqual([]);
  });
});

describe("caso 2: trozos inmutables, carrera del trozo y recolección de huérfanos", () => {
  it("un trozo en vuelo cuando se cierra la subida: si entra antes del cierre, el cierre responde conflicto y nunca queda una huella que no calce", async () => {
    const target = { workspaceId, connectionId };
    const firstBody = new TextEncoder().encode("n\n1\n");
    const secondBody = new TextEncoder().encode("n\n9\n");
    const { upload } = await startUpload(deps, owner, {
      ...target,
      fileName: "cierre-carrera.csv",
      size: firstBody.byteLength,
    });
    await putPart(deps, owner, { ...target, uploadId: upload.id, index: 0, body: firstBody });

    const gate = createGate();
    const gatedCompleteFiles = wrapStore(files, {
      get: async (_key, next) => {
        const bytes = await next();
        await gate.enter();
        return bytes;
      },
    });

    const completing = completeUpload({ ...deps, files: gatedCompleteFiles }, owner, {
      ...target,
      uploadId: upload.id,
    });
    try {
      await gate.entered;
      // While `completeUpload` was calculating the fingerprint over the first chunk, a new write of
      // chunk 0 arrives on a new key and replaces `file_upload_part`.
      await putPart(deps, owner, { ...target, uploadId: upload.id, index: 0, body: secondBody });
    } finally {
      gate.release();
    }

    const err = await appFailure(completing);
    expect(err.code).toBe("conflict");
    expect(err.details.reason).toBe("upload_changed");

    // On retrying `completeUpload`, it closes with the new chunk and its fingerprint matches on
    // recalculating it.
    const retried = await completeUpload(deps, owner, { ...target, uploadId: upload.id });
    expect(retried.upload.status).toBe("stored");
    const [row] = await db.select().from(fileUpload).where(eq(fileUpload.id, upload.id));
    expect(row?.sha256).toBe(createHash("sha256").update(secondBody).digest("hex"));
    expect(await recomputeStoredHash(upload.id)).toBe(row?.sha256);
    // The replaced object was deleted: only the current chunk is left on disk.
    expect(await files.list(`uploads/${workspaceId}/${upload.id}/`)).toHaveLength(1);
  });

  it("un trozo del mismo tamaño y con otros bytes que llega después del cierre no altera el archivo ni la huella", async () => {
    const target = { workspaceId, connectionId };
    const initial = new TextEncoder().encode("n\n1\n");
    const lateOther = new TextEncoder().encode("n\n9\n");
    const { upload } = await startUpload(deps, owner, {
      ...target,
      fileName: "inmutable.csv",
      size: initial.byteLength,
    });
    await putPart(deps, owner, { ...target, uploadId: upload.id, index: 0, body: initial });

    // A slow `putPart` (of the same size, with other bytes) passes the initial check while the
    // upload is still open and is left stopped writing to the store.
    const gate = createGate();
    const slowPutFiles = wrapStore(files, {
      put: async (_key, _body, next) => {
        await gate.enter();
        await next();
      },
    });
    const latePut = appFailure(
      putPart({ ...deps, files: slowPutFiles }, owner, {
        ...target,
        uploadId: upload.id,
        index: 0,
        body: lateOther,
      }),
    );

    try {
      await gate.entered;
      // The upload closes with the initial bytes while the slow `putPart` is still in flight.
      const completed = await completeUpload(deps, owner, { ...target, uploadId: upload.id });
      expect(completed.upload.status).toBe("stored");
    } finally {
      gate.release();
    }

    // On finishing writing, the late `putPart` sees the upload already closed, deletes its own new
    // key and responds conflict.
    const err = await latePut;
    expect(err.code).toBe("conflict");
    expect(err.details.reason).toBe("upload_complete");

    // The saved fingerprint still matches exactly what is on disk, and the preview reads `1` (never
    // `9`).
    const [row] = await db.select().from(fileUpload).where(eq(fileUpload.id, upload.id));
    expect(row?.sha256).toBe(createHash("sha256").update(initial).digest("hex"));
    expect(await recomputeStoredHash(upload.id)).toBe(row?.sha256);
    expect(await files.list(`uploads/${workspaceId}/${upload.id}/`)).toHaveLength(1);

    const preview = await previewUpload(deps, owner, {
      ...target,
      uploadId: upload.id,
      options: {},
    });
    expect(preview.rows).toEqual([[1]]);
  });

  it("un trozo que llega mientras la limpieza descarta su subida no queda huérfano en el almacén (ambos órdenes)", async () => {
    const target = { workspaceId, connectionId };
    // Order 1: the cleanup marks `discarding_at` and is deleting objects when `putPart` arrives.
    const { upload: u1 } = await startUpload(deps, owner, {
      ...target,
      fileName: "dos-trozos-1.csv",
      size: UPLOAD_PART_BYTES + 10,
    });
    await putPart(deps, owner, {
      ...target,
      uploadId: u1.id,
      index: 0,
      body: new Uint8Array(UPLOAD_PART_BYTES),
    });
    await ageUpload(u1.id, UPLOAD_STALE_MS + 60_000);

    const sweepGate = createGate();
    const gatedSweepFiles = wrapStore(files, {
      delete: async (_key, next) => {
        await next();
        await sweepGate.enter();
      },
    });
    const sweeping1 = sweepStaleUploads({ db, files: gatedSweepFiles, logger: deps.logger });
    try {
      await sweepGate.entered;
      const err = await appFailure(
        putPart(deps, owner, {
          ...target,
          uploadId: u1.id,
          index: 1,
          body: new Uint8Array(10),
        }),
      );
      expect(err.code).toBe("not_found");
    } finally {
      sweepGate.release();
    }
    expect(await sweeping1).toEqual({ removed: 1, failed: 0 });
    expect(await db.select().from(fileUpload).where(eq(fileUpload.id, u1.id))).toEqual([]);
    expect(await files.list(`uploads/${workspaceId}/${u1.id}/`)).toEqual([]);

    // Order 2: `putPart` is in the middle of `files.put` when the cleanup discards and deletes the
    // upload.
    const { upload: u2 } = await startUpload(deps, owner, {
      ...target,
      fileName: "dos-trozos-2.csv",
      size: UPLOAD_PART_BYTES + 10,
    });
    await putPart(deps, owner, {
      ...target,
      uploadId: u2.id,
      index: 0,
      body: new Uint8Array(UPLOAD_PART_BYTES),
    });
    await ageUpload(u2.id, UPLOAD_STALE_MS + 60_000);

    const putGate = createGate();
    const gatedPutFiles = wrapStore(files, {
      put: async (_key, _body, next) => {
        await putGate.enter();
        await next();
      },
    });
    const putting2 = appFailure(
      putPart({ ...deps, files: gatedPutFiles }, owner, {
        ...target,
        uploadId: u2.id,
        index: 1,
        body: new Uint8Array(10),
      }),
    );
    try {
      await putGate.entered;
      // The cleanup discards and deletes the whole upload while `putPart` is still stopped in
      // `put`.
      expect(await sweepStaleUploads({ db, files, logger: deps.logger })).toEqual({
        removed: 1,
        failed: 0,
      });
    } finally {
      putGate.release();
    }

    // On finishing writing its new object, `putPart` sees the upload no longer exists, deletes its
    // own object and responds `not_found`: nothing is left in the store.
    expect((await putting2).code).toBe("not_found");
    expect(await db.select().from(fileUpload).where(eq(fileUpload.id, u2.id))).toEqual([]);
    expect(await files.list(`uploads/${workspaceId}/${u2.id}/`)).toEqual([]);
  });

  it("dos trozos de la misma subida pueden guardarse a la vez sin bloquearse entre sí", async () => {
    const target = { workspaceId, connectionId };
    const { upload } = await startUpload(deps, owner, {
      ...target,
      fileName: "paralelo.csv",
      size: UPLOAD_PART_BYTES + 10,
    });

    const gate = createGate();
    const gatedPutFiles = wrapStore(files, {
      put: async (key, _body, next) => {
        if (key.includes("part-000000-")) await gate.enter();
        await next();
      },
    });

    const firstPart = putPart({ ...deps, files: gatedPutFiles }, owner, {
      ...target,
      uploadId: upload.id,
      index: 0,
      body: new Uint8Array(UPLOAD_PART_BYTES),
    });
    try {
      await gate.entered;
      // While chunk 0 is still paused inside `putPart`, chunk 1 finishes without waiting.
      await putPart(deps, owner, {
        ...target,
        uploadId: upload.id,
        index: 1,
        body: new Uint8Array(10),
      });
      expect(await files.list(`uploads/${workspaceId}/${upload.id}/`)).toHaveLength(1);
    } finally {
      gate.release();
    }
    await firstPart;
    expect(await files.list(`uploads/${workspaceId}/${upload.id}/`)).toHaveLength(2);
  });

  it("un proceso que se cae entre guardar y anotar (objeto sin fila) se recoge por file_upload_gc", async () => {
    const t0 = Date.now();
    const nowDeps = { ...deps, now: () => new Date(t0) };
    const target = { workspaceId, connectionId };
    const body = new TextEncoder().encode("n\n1\n");
    const { upload } = await startUpload(nowDeps, owner, {
      ...target,
      fileName: "caida-put.csv",
      size: body.byteLength,
    });
    await putPart(nowDeps, owner, { ...target, uploadId: upload.id, index: 0, body });

    // Case A: an object left in the upload folder without a row in `file_upload_part` or in
    // `file_upload_gc` (simulates a process that fell between saving and noting).
    const strayKey = `uploads/${workspaceId}/${upload.id}/part-000000-huerfano01.bin`;
    await files.put(strayKey, new Uint8Array([7, 7, 7]));

    // Case B: an object noted in `file_upload_gc` (`kind = 'object'`) whose `putPart` died before
    // noting it in `file_upload_part`.
    const crashedKey = `uploads/${workspaceId}/${upload.id}/part-000000-caido02.bin`;
    await files.put(crashedKey, new Uint8Array([8, 8, 8]));
    await db.insert(fileUploadGc).values({
      workspaceId,
      uploadId: upload.id,
      kind: "object",
      target: crashedKey,
      runAfter: new Date(t0 + UPLOAD_ORPHAN_GRACE_MS),
    });

    // The upload closes with its good chunk: now it has 3 files on disk (1 current + 2 remains).
    await completeUpload(nowDeps, owner, { ...target, uploadId: upload.id });
    expect(await files.list(`uploads/${workspaceId}/${upload.id}/`)).toHaveLength(3);

    // Before the grace period expires, they are not collected yet.
    await sweepStaleUploads({
      db,
      files,
      logger: deps.logger,
      now: () => new Date(t0 + UPLOAD_ORPHAN_GRACE_MS - 1000),
    });
    expect(await files.list(`uploads/${workspaceId}/${upload.id}/`)).toHaveLength(3);

    // Past `UPLOAD_ORPHAN_GRACE_MS`, the cleanup processes `file_upload_gc` (both the pending
    // `object` and the one-off check of `folder` of this upload) and leaves only the current chunk.
    await sweepStaleUploads({
      db,
      files,
      logger: deps.logger,
      now: () => new Date(t0 + UPLOAD_ORPHAN_GRACE_MS + 1000),
    });
    expect(await files.get(strayKey)).toBeUndefined();
    expect(await files.get(crashedKey)).toBeUndefined();
    expect(await files.list(`uploads/${workspaceId}/${upload.id}/`)).toHaveLength(1);
    // The closed file is still intact and readable.
    const preview = await previewUpload(deps, owner, {
      ...target,
      uploadId: upload.id,
      options: {},
    });
    expect(preview.rows).toEqual([[1]]);
  });

  it("si un descarte o barrido se cae a medio borrar, la pasada siguiente sigue desde discarding_at", async () => {
    const t0 = Date.now();
    const target = { workspaceId, connectionId };
    const body = new TextEncoder().encode("n\n1\n");
    const { upload } = await startUpload(deps, owner, {
      ...target,
      fileName: "descarte-caido.csv",
      size: body.byteLength,
    });
    await putPart(deps, owner, { ...target, uploadId: upload.id, index: 0, body });
    // Extra object without a row in the folder: the cleanup must delete the whole folder.
    await files.put(`uploads/${workspaceId}/${upload.id}/part-000000-extra.bin`, body);

    // We simulate a `discardUpload` (or sweep) that marked `discarding_at` + `claim_until` and
    // died.
    await db
      .update(fileUpload)
      .set({
        discardingAt: new Date(t0),
        claimId: uuidv7(),
        claimUntil: new Date(t0 + UPLOAD_SWEEP_CLAIM_MS),
      })
      .where(eq(fileUpload.id, upload.id));

    // While the claim is still current, another pass does not overwrite it; on expiry, it takes it
    // up again even though the upload is not 24 hours old and deletes the whole folder and the row.
    expect(
      await sweepStaleUploads({
        db,
        files,
        logger: deps.logger,
        now: () => new Date(t0 + UPLOAD_SWEEP_CLAIM_MS - 1000),
      }),
    ).toEqual({ removed: 0, failed: 0 });

    expect(
      await sweepStaleUploads({
        db,
        files,
        logger: deps.logger,
        now: () => new Date(t0 + UPLOAD_SWEEP_CLAIM_MS + 1000),
      }),
    ).toEqual({ removed: 1, failed: 0 });
    expect(await db.select().from(fileUpload).where(eq(fileUpload.id, upload.id))).toEqual([]);
    expect(await files.list(`uploads/${workspaceId}/${upload.id}/`)).toEqual([]);
  });

  it("un trozo en vuelo cuando discardUpload descarta la subida no deja restos en el almacén", async () => {
    const target = { workspaceId, connectionId };
    const { upload } = await startUpload(deps, owner, {
      ...target,
      fileName: "descarte.csv",
      size: UPLOAD_PART_BYTES + 10,
    });
    await putPart(deps, owner, {
      ...target,
      uploadId: upload.id,
      index: 0,
      body: new Uint8Array(UPLOAD_PART_BYTES),
    });

    const putGate = createGate();
    const gatedPutFiles = wrapStore(files, {
      put: async (_key, _body, next) => {
        await putGate.enter();
        await next();
      },
    });
    const putting = appFailure(
      putPart({ ...deps, files: gatedPutFiles }, owner, {
        ...target,
        uploadId: upload.id,
        index: 1,
        body: new Uint8Array(10),
      }),
    );
    try {
      await putGate.entered;
      await discardUpload(deps, owner, { ...target, uploadId: upload.id });
    } finally {
      putGate.release();
    }

    expect((await putting).code).toBe("not_found");
    expect(await db.select().from(fileUpload).where(eq(fileUpload.id, upload.id))).toEqual([]);
    expect(await files.list(`uploads/${workspaceId}/${upload.id}/`)).toEqual([]);
  });
});

describe("conversión de subidas guardadas antes de la migración 0026", () => {
  it("después de migrar, la vista previa y la carga leen los trozos de una subida stored previa", async () => {
    const migrationsFolder = mkdtempSync(join(tmpdir(), "mixto-mig-web-"));
    mkdirSync(join(migrationsFolder, "meta"));
    const journal: { entries: { idx: number; tag: string }[] } = JSON.parse(
      readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
    );
    // The migrations after 0026 are not applied either: it starts from a database without it.
    const cut = journal.entries.findIndex((entry) => entry.tag === "0026_file_upload_sweep");
    const before0026 = journal.entries.slice(0, cut);
    for (const entry of before0026) {
      cpSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), join(migrationsFolder, `${entry.tag}.sql`));
    }
    writeFileSync(
      join(migrationsFolder, "meta", "_journal.json"),
      JSON.stringify({ ...journal, entries: before0026 }),
    );

    const migDb = await createTestDatabase({ migrate: false });
    const migStore = createPostgresMaterializationStore({
      pool: migDb.db.$client,
      databaseUrl: migDb.url,
      roleSecret: new Uint8Array(randomBytes(32)),
      readerPoolMax: 2,
      logger: createLogger({ sink: () => {} }),
    });
    const migFilesDir = await mkdtemp(join(tmpdir(), "mixto-mig-files-"));
    const migFiles = createDiskFileStore(migFilesDir);
    let migRole: string | undefined;

    try {
      await runMigrations(migDb.db, migrationsFolder);

      // The workspace, the member and the connection are written by hand: today's functions use columns
      // of migrations after 0026, which this database does not have yet.
      const ws = uuidv7();
      await migDb.db.execute(sql`
        insert into workspace (id, slug, name, timezone, locale, currency, week_start)
        values (${ws}, ${`ws-mig-${uuidv7().slice(-6)}`}, 'Archivos previos', 'Etc/UTC', 'es', 'XTS', 1)`);
      const userRow = await insertUser(migDb.db, `mig-${uuidv7()}@ejemplo.test`, "Miga");
      await migDb.db.execute(sql`
        insert into member (id, workspace_id, user_id, role)
        values (${uuidv7()}, ${ws}, ${userRow.id}, ${OWNER_ROLE})`);
      const actor = actorFromMember({ workspaceId: ws, userId: userRow.id, role: OWNER_ROLE });
      const migDeps: FileDeps = {
        ...deps,
        db: migDb.db,
        files: migFiles,
        store: migStore,
      };
      const conn = uuidv7();
      await migDb.db.execute(sql`
        insert into connection (id, workspace_id, name, connector_id, settings_version, config, created_by)
        values (${conn}, ${ws}, 'Archivos previos', 'files', 1, '{}'::jsonb, ${actor.userId})`);
      migRole = (await migStore.placeOf({ workspaceId: ws, connectionId: conn })).role;

      // Upload of two chunks saved with the format prior to migration 0026 (`part-NNNNNN.bin`).
      const part0 = new TextEncoder().encode("id,nombre\n1,uno\n");
      const part1 = new TextEncoder().encode("2,dos\n3,tres\n");
      const full = new Uint8Array(part0.byteLength + part1.byteLength);
      full.set(part0, 0);
      full.set(part1, part0.byteLength);
      const uploadId = uuidv7();
      const sha256 = createHash("sha256").update(full).digest("hex");

      await migDb.db.execute(sql`
        insert into file_upload (id, workspace_id, connection_id, file_name, size_bytes, part_size, part_count, status, sha256, created_by)
        values (${uploadId}, ${ws}, ${conn}, 'historico.csv', ${full.byteLength}, ${part0.byteLength}, 2, 'stored', ${sha256}, ${actor.userId})`);
      await migFiles.put(`uploads/${ws}/${uploadId}/part-000000.bin`, part0);
      await migFiles.put(`uploads/${ws}/${uploadId}/part-000001.bin`, part1);

      // We apply migration 0026 on the database with already saved data.
      await runMigrations(migDb.db);

      // Preview and load read both chunks from `file_upload_part`.
      const preview = await previewUpload(migDeps, actor, {
        workspaceId: ws,
        connectionId: conn,
        uploadId,
        options: {},
      });
      expect(preview.rows).toEqual([
        [1, "uno"],
        [2, "dos"],
        [3, "tres"],
      ]);

      const loaded = await loadUpload(migDeps, actor, {
        workspaceId: ws,
        connectionId: conn,
        uploadId,
        table: "historico",
        options: {},
        typeOverrides: {},
      });
      expect(loaded).toMatchObject({ table: "historico", status: "ready", rowCount: 3 });

      const queryResult = await runQuery(
        { ...queryDeps, db: migDb.db, store: migStore },
        actor,
        ws,
        {
          target: {
            kind: "ad_hoc",
            connectionId: conn,
            text: "select id, nombre from historico order by id",
            parameters: [],
          },
          params: {},
          origin: "editor",
        },
      );
      expect(queryResult.rows).toEqual([
        [1, "uno"],
        [2, "dos"],
        [3, "tres"],
      ]);
    } finally {
      await migStore.close();
      await migDb.drop();
      if (migRole) {
        const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
        await admin.execute(sql.raw(`drop role if exists "${migRole}"`));
        await closeDatabase(admin);
      }
      await rm(migFilesDir, { recursive: true, force: true });
      rmSync(migrationsFolder, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("sin transacciones ni candados de base abiertos durante el trabajo con el almacén", () => {
  it("putPart no retiene ningún candado sobre file_upload mientras escribe en el almacén", async () => {
    const target = { workspaceId, connectionId };
    const body = new TextEncoder().encode("n\n1\n");
    const { upload } = await startUpload(deps, owner, {
      ...target,
      fileName: "sin-candado-put.csv",
      size: body.byteLength,
    });

    const gate = createGate();
    const gatedFiles = wrapStore(files, {
      put: async (_key, _bytes, next) => {
        await gate.enter();
        await next();
      },
    });

    const putting = putPart({ ...deps, files: gatedFiles }, owner, {
      ...target,
      uploadId: upload.id,
      index: 0,
      body,
    });
    try {
      await gate.entered;
      const row = await assertRowUnlocked(upload.id);
      expect(row?.status).toBe("uploading");
    } finally {
      gate.release();
    }
    await putting;
  });

  it("completeUpload no retiene ningún candado sobre file_upload mientras lee y calcula la huella", async () => {
    const target = { workspaceId, connectionId };
    const body = new TextEncoder().encode("n\n1\n");
    const { upload } = await startUpload(deps, owner, {
      ...target,
      fileName: "sin-candado-complete.csv",
      size: body.byteLength,
    });
    await putPart(deps, owner, { ...target, uploadId: upload.id, index: 0, body });

    const gate = createGate();
    const gatedFiles = wrapStore(files, {
      get: async (_key, next) => {
        const bytes = await next();
        await gate.enter();
        return bytes;
      },
    });

    const completing = completeUpload({ ...deps, files: gatedFiles }, owner, {
      ...target,
      uploadId: upload.id,
    });
    try {
      await gate.entered;
      const row = await assertRowUnlocked(upload.id);
      expect(row?.status).toBe("uploading");
    } finally {
      gate.release();
    }
    expect((await completing).upload.status).toBe("stored");
  });

  it("sweepStaleUploads no retiene ningún candado sobre file_upload mientras borra los trozos", async () => {
    const target = { workspaceId, connectionId };
    const body = new TextEncoder().encode("n\n1\n");
    const { upload } = await startUpload(deps, owner, {
      ...target,
      fileName: "sin-candado-sweep.csv",
      size: body.byteLength,
    });
    await putPart(deps, owner, { ...target, uploadId: upload.id, index: 0, body });
    await ageUpload(upload.id, UPLOAD_STALE_MS + 60_000);

    const gate = createGate();
    const gatedFiles = wrapStore(files, {
      delete: async (_key, next) => {
        await gate.enter();
        await next();
      },
    });

    const sweeping = sweepStaleUploads({ db, files: gatedFiles, logger: deps.logger });
    try {
      await gate.entered;
      const row = await assertRowUnlocked(upload.id);
      expect(row?.discardingAt).not.toBeNull();
    } finally {
      gate.release();
    }
    expect(await sweeping).toEqual({ removed: 1, failed: 0 });
  });
});

describe("caso 3: la cola que no avanza", () => {
  it("la espera progresiva duplica desde la base y se acota en el tope", () => {
    expect(cleanupBackoffMs(1)).toBe(UPLOAD_CLEANUP_BACKOFF_BASE_MS);
    expect(cleanupBackoffMs(2)).toBe(2 * UPLOAD_CLEANUP_BACKOFF_BASE_MS);
    expect(cleanupBackoffMs(3)).toBe(4 * UPLOAD_CLEANUP_BACKOFF_BASE_MS);
    expect(cleanupBackoffMs(4)).toBe(8 * UPLOAD_CLEANUP_BACKOFF_BASE_MS);
    expect(cleanupBackoffMs(5)).toBe(UPLOAD_CLEANUP_BACKOFF_MAX_MS);
    expect(cleanupBackoffMs(50)).toBe(UPLOAD_CLEANUP_BACKOFF_MAX_MS);
  });

  it("con más subidas vencidas que un lote, cuyas primeras fallan siempre al borrar, la limpieza llega a las siguientes", async () => {
    const baseNow = Date.now();
    // More expired than one batch, but with a small batch: what is tested is that the queue reaches
    // the following ones without being left behind those that always fail, and that does not depend
    // on the batch being 200 (with 200, each round was hundreds of round trips to the database and
    // the store, and with the machine loaded the test passed its 30 s; see ADR 0092).
    const batch = 5;
    const total = batch + 3;
    const rowsToInsert = Array.from({ length: total }, (_, index) => ({
      id: uuidv7(),
      workspaceId,
      connectionId,
      fileName: `archivo-${index}.csv`,
      sizeBytes: 3,
      partSize: UPLOAD_PART_BYTES,
      partCount: 1,
      status: "uploading" as const,
      // Clear order: the oldest (one batch) are the ones that will always fail.
      createdAt: new Date(baseNow - UPLOAD_STALE_MS - (total - index + 10) * 1000),
    }));
    await db.insert(fileUpload).values(rowsToInsert);
    await Promise.all(
      rowsToInsert.map((row) =>
        files.put(`uploads/${workspaceId}/${row.id}/part-000000.bin`, new Uint8Array([1, 2, 3])),
      ),
    );

    const failingIds = new Set(rowsToInsert.slice(0, batch).map((row) => row.id));
    const healthyIds = rowsToInsert.slice(batch).map((row) => row.id);

    const flakyFiles = wrapStore(files, {
      delete: async (key, next) => {
        const id = key.split("/")[2] ?? "";
        if (failingIds.has(id)) throw new Error("storage permission denied");
        await next();
      },
    });

    const entries: Record<string, unknown>[] = [];
    const logger = createLogger({
      level: "warn",
      sink: (line) => {
        entries.push(JSON.parse(line) as Record<string, unknown>);
      },
    });

    let currentNow = baseNow;
    const sweepAt = (ms: number) => {
      currentNow = ms;
      return sweepStaleUploads(
        {
          db,
          files: flakyFiles,
          logger,
          now: () => new Date(currentNow),
        },
        undefined,
        { batchSize: batch },
      );
    };

    // First round: it tries the oldest of a batch and all fail.
    expect(await sweepAt(baseNow)).toEqual({ removed: 0, failed: batch });

    // Next round (one hour later, as the queue runs): it reaches the 3 following ones and cleans
    // them.
    expect(await sweepAt(baseNow + HOUR)).toEqual({ removed: 3, failed: 0 });

    const remainingHealthy = await db
      .select({ id: fileUpload.id })
      .from(fileUpload)
      .where(inArray(fileUpload.id, healthyIds));
    expect(remainingHealthy).toEqual([]);
    for (const id of healthyIds) {
      expect(await files.list(`uploads/${workspaceId}/${id}/`)).toEqual([]);
    }

    const expiredAudit = await listAudit(db, { workspaceId, action: "file_upload.expired" });
    expect(expiredAudit.rows.map((row) => row.entityId).sort()).toEqual([...healthyIds].sort());

    // The repeated failures wait longer each time and are left in sight as `error` in the log.
    entries.length = 0;
    // At 2 hours the first wait expires: second failure (stays at warn, attempts: 2).
    expect(await sweepAt(baseNow + 2 * HOUR)).toEqual({ removed: 0, failed: batch });
    expect(
      entries.filter((e) => e.level === "warn" && e.msg === "file_upload.cleanup_failed"),
    ).toHaveLength(batch);
    expect(entries[0]).toMatchObject({ attempts: 2 });

    // At 4 hours they are still waiting (the second failure waited 4h, until t0 + 6h).
    expect(await sweepAt(baseNow + 4 * HOUR)).toEqual({ removed: 0, failed: 0 });

    // At 6 hours the second wait expires: third failure -> rises to `error` in the log.
    entries.length = 0;
    expect(await sweepAt(baseNow + 6 * HOUR)).toEqual({ removed: 0, failed: batch });
    const errors = entries.filter(
      (e) => e.level === "error" && e.msg === "file_upload.cleanup_failed_repeatedly",
    );
    expect(errors).toHaveLength(batch);
    expect(errors[0]).toMatchObject({ attempts: 3 });

    // Even when the wait of the failed ones has already expired (t0 + 14h), a new expired upload
    // that never failed goes in first and is cleaned without being left behind the broken ones.
    const lateFreshId = uuidv7();
    await db.insert(fileUpload).values({
      id: lateFreshId,
      workspaceId,
      connectionId,
      fileName: "nueva-vencida.csv",
      sizeBytes: 3,
      partSize: UPLOAD_PART_BYTES,
      partCount: 1,
      status: "uploading",
      createdAt: new Date(baseNow + 14 * HOUR - UPLOAD_STALE_MS - 1000),
    });
    await files.put(
      `uploads/${workspaceId}/${lateFreshId}/part-000000.bin`,
      new Uint8Array([9, 8, 7]),
    );

    expect(await sweepAt(baseNow + 14 * HOUR)).toEqual({
      removed: 1,
      failed: batch - 1,
    });
    expect(await files.list(`uploads/${workspaceId}/${lateFreshId}/`)).toEqual([]);
  }, 30_000);

  it("sin pedir otro lote, una vuelta toma a lo más UPLOAD_SWEEP_BATCH subidas: es el tope de producción", async () => {
    // The test above sets a small batch (`batchSize`), so it does not look at the real one: the one
    // used by the hourly queue and each new upload, which ask for none. Without this test, a
    // production round without a cap passed green. So as not to repeat the work of hundreds of
    // uploads (ADR 0092), the database answers the round query and, on claiming each upload, says
    // it is no longer there to take (the same as when another pass has it): it is counted how many
    // the round took without a single round trip for each. The cap is 200 (ADR 0043). Changing it
    // is a decision: this line forces saying it.
    expect(UPLOAD_SWEEP_BATCH).toBe(200);
    const baseNow = Date.now();
    const total = UPLOAD_SWEEP_BATCH + 1;
    await db.insert(fileUpload).values(
      Array.from({ length: total }, (_, index) => ({
        id: uuidv7(),
        workspaceId,
        connectionId,
        fileName: `archivo-${index}.csv`,
        sizeBytes: 3,
        partSize: UPLOAD_PART_BYTES,
        partCount: 1,
        status: "uploading" as const,
        createdAt: new Date(baseNow - UPLOAD_STALE_MS - (total - index + 10) * 1000),
      })),
    );

    let claims = 0;
    const taken = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "transaction") {
          return () => {
            claims += 1;
            return Promise.resolve(undefined);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });

    const swept = await sweepStaleUploads(
      {
        db: taken,
        files,
        logger: createLogger({ sink: () => {} }),
        now: () => new Date(baseNow),
      },
      { workspaceId, connectionId },
    );
    expect(swept).toEqual({ removed: 0, failed: 0 });
    expect(claims).toBe(UPLOAD_SWEEP_BATCH);
    // Nothing was touched: the expired are all still there, for the round that can take them.
    const left = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(fileUpload)
      .where(and(eq(fileUpload.workspaceId, workspaceId), eq(fileUpload.cleanupAttempts, 0)));
    expect(left[0]?.n).toBe(total);
  });
});
