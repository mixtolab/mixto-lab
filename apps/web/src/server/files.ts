/**
 * Files a person uploads to query them with SQL (F1 task 17, ADR 0040), on the app side. A
 * connector of the file family reads the content; the app saves it, loads it into the
 * materialization store and keeps the count.
 *
 * The path of a file:
 * 1. `startUpload`: the name and size are announced. The app says in how many chunks it is
 *    uploaded.
 * 2. `putPart`: each chunk in its own request, at most of the stated size. There is never a whole
 *    file in memory, and that way it also serves where a request cannot be large.
 * 3. `completeUpload`: it is checked that all are there and that the size matches, and the
 *    fingerprint is calculated.
 * 4. `previewUpload`: the columns with the type the connector infers, the first rows and whatever
 *    needs correcting. It can be asked again with other options.
 * 5. `loadUpload`: the person confirms the table name, the options and the types, and the rows pass
 *    from the file to the store (`materialize`, ADR 0033), with their progress.
 *
 * Everything asks for `connection.manage`: whoever uploads a file to a connection administers it.
 * What is queried afterwards goes through the engine (`runQuery`) and its access decision. What
 * opens the content of a file (the preview, which returns rows, and the load, which copies them to
 * a table and says in which row it fails) also asks to see everything there is in the store
 * (`assertFullConnectionAccess`, ADR 0032): administering connections does not exempt from the
 * access policies.
 *
 * The chunks live in the installation's file store (`uploads/<workspace>/<upload>/`) and the count
 * in `file_upload`. An upload that was not finished or not loaded is deleted after 24 hours, on
 * uploading another file to the same connection.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  type AnyConnector,
  assertFieldValues,
  type CommonType,
  type ConnectorManifest,
  type ConnectorNetwork,
  type ConnectorRegistry,
  type ConnectorSession,
  type FieldValues,
  HeadCollector,
  hasControlCharacters,
  looksLikeText,
  type ResultCursor,
  type Row,
  readStoredResourceOptions,
  type UploadDeclaration,
  type UploadedContent,
  uploadExtensionOf,
  uploadKindOf,
} from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  FILE_UPLOAD_MAX_PARTS,
  FILE_UPLOAD_NAME_MAX_LENGTH,
  type FileLoad,
  fileLoadDocument,
  fileLoadV1Schema,
  isAppError,
  isUuid,
  type Logger,
  MATERIALIZATION_NAME_MAX_BYTES,
  type ResourceLoad,
  resourceLoadDocument,
  type SecretBox,
  uuidv7,
} from "@mixto/core";
import {
  connection,
  type Database,
  type DatabaseExecutor,
  fileUpload,
  fileUploadGc,
  fileUploadPart,
  findActor,
  materialization,
  recordAudit,
} from "@mixto/db";
import {
  type FileStore,
  MATERIALIZATION_MAX_LOAD_MS,
  type MaterializationStore,
  materialize,
  removeMaterialization,
} from "@mixto/platform";
import { CLOSE_GRACE_MS, closeWithin } from "@mixto/query";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { openConnectionSession } from "./connection-vault";
import { assertFullConnectionAccess } from "./data-access";
import { isConnectionDeleting } from "./db-errors";
import { deadlineOf, RESOURCE_PREVIEW_TIMEOUT_MS, untilCut } from "./read-deadline";

/** The size of each chunk a file is uploaded with. */
export const UPLOAD_PART_BYTES = 4 * 1024 * 1024;
/** How long an upload that was not finished or not loaded lives. */
export const UPLOAD_STALE_MS = 24 * 60 * 60 * 1000;
/** Grace period before collecting unnoted objects or checking a folder again. */
export const UPLOAD_ORPHAN_GRACE_MS = 15 * 60 * 1000;
/** Deadline of the temporary claim while the cleanup deletes objects outside a transaction. */
export const UPLOAD_SWEEP_CLAIM_MS = 10 * 60 * 1000;
/** Base wait after failing to delete the chunks of an expired upload (it doubles up to the cap). */
export const UPLOAD_CLEANUP_BACKOFF_BASE_MS = 2 * 60 * 60 * 1000;
/** Cap of the wait between cleanup retries of an upload that fails on deleting. */
export const UPLOAD_CLEANUP_BACKOFF_MAX_MS = 24 * 60 * 60 * 1000;
/** From how many failures in a row the cleanup goes from warning (`warn`) to error (`error`). */
export const UPLOAD_CLEANUP_ERROR_THRESHOLD = 3;
/** The rows the preview shows. */
export const PREVIEW_ROWS = 20;
/** The longest the preview shows of a text value. What follows is trimmed. */
export const PREVIEW_CELL_CHARS = 500;
/** Rows per batch on loading: what the store receives at once. */
export const LOAD_BATCH_ROWS = 5000;

export interface FileDeps {
  db: Database;
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  logger: Logger;
  files: FileStore;
  store: MaterializationStore;
  limits: {
    /** The largest file accepted, in bytes. */
    maxUploadBytes: number;
    /** The most rows a loaded table can have. */
    maxRows: number;
  };
  now?: () => Date;
  /** Tests only: the preview deadline and the clock that measures it. */
  timeouts?: { previewMs?: number; after?: (ms: number, fire: () => void) => () => void };
}

export type UploadRow = typeof fileUpload.$inferSelect;

interface Target {
  workspaceId: string;
  connectionId: string;
}

interface UploadTarget extends Target {
  uploadId: string;
}

// ── What comes out of here ────────────────────────────────────────────────────────────────

export interface UploadView {
  id: string;
  fileName: string;
  size: number;
  status: "uploading" | "stored";
  partSize: number;
  partCount: number;
  createdAt: Date;
}

export interface UploadStart {
  upload: UploadView;
}

export interface PreviewColumn {
  name: string;
  type: CommonType;
}

export interface Preview {
  upload: UploadView;
  /** The table name that is proposed, from the file name. */
  suggestedTable: string;
  columns: PreviewColumn[];
  rows: Row[];
  /** The options it was read with, with their default values. */
  options: FieldValues;
}

export interface LoadedTable {
  id: string;
  table: string;
  status: "loading" | "ready" | "failed";
  rowCount: number | null;
  columns: { name: string; type: CommonType; sourceType: string }[];
  refreshedAt: Date | null;
  /** The file it was loaded with, if it is still there. */
  upload: { id: string; fileName: string; size: number; load: FileLoad | null } | null;
  /**
   * How it was read from its source, if the table was loaded from a resource of the connector and
   * can be refreshed by hand (ADR 0091). The options are not secret: the connection secrets do not
   * travel here.
   */
  resource: ResourceLoad | null;
  /** Why the last load failed, if it failed. Only the code and the reason. */
  error: { code: string; reason: string | null; errorClass: string | null } | null;
}

export interface FilesOverview {
  tables: LoadedTable[];
  /** Uploaded files that have not been loaded into any table yet. */
  pending: UploadView[];
  limits: { maxUploadBytes: number; maxRows: number; partBytes: number };
}

export interface LoadProgress {
  /** `analyzing`: looking at the file to know of what type each column is. */
  phase: "analyzing" | "loading";
  /** What has been read of the file in this pass, and what it weighs. */
  bytes: number;
  total: number;
  /** The rows that already passed to the store. */
  rows: number;
}

// ── Small helpers ────────────────────────────────────────────────────────────────────

const notFound = () => new AppError("not_found", "Upload not found");

/**
 * The file already feeds another table: it is not loaded into a second one (ADR 0105, revision).
 */
const feedsOtherTable = (table: string) =>
  new AppError("conflict", "The file already feeds another table", {
    details: { reason: "in_use", table },
  });

function invalid(field: string, problem: string, reason = "invalid_fields"): AppError {
  return new AppError("validation_failed", "The request is not valid", {
    details: { reason, problems: [{ field, problem }] },
  });
}

const folderOf = (workspaceId: string, uploadId: string) => `uploads/${workspaceId}/${uploadId}/`;
/** New and immutable key for each chunk write: it never overwrites an already saved object. */
const newPartKey = (workspaceId: string, uploadId: string, index: number) =>
  `${folderOf(workspaceId, uploadId)}part-${String(index).padStart(6, "0")}-${randomBytes(8).toString("hex")}.bin`;

const viewOf = (row: UploadRow): UploadView => ({
  id: row.id,
  fileName: row.fileName,
  size: row.sizeBytes,
  status: row.status,
  partSize: row.partSize,
  partCount: row.partCount,
  createdAt: row.createdAt,
});

/** Reads again whoever asks and checks that they can administer connections. */
export async function assertManager(
  db: DatabaseExecutor,
  actor: Actor,
  target: Target,
): Promise<Actor> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "connection.manage", {
    type: "connection",
    workspaceId: target.workspaceId,
    id: target.connectionId,
  });
  if (current === null) throw new AppError("forbidden", "Not allowed: connection.manage");
  return current;
}

interface UploadSource {
  connectorId: string;
  /** What the connector declares of its uploads: extensions, and which are text (ADR 0100). */
  upload: UploadDeclaration;
  fields: Parameters<typeof assertFieldValues>[0];
}

/**
 * The workspace connection, if its connector copies its rows to the materialization store (every
 * connector that is not of the SQL family). One being removed (ADR 0056) does not exist for anyone.
 */
export async function storeSourceOf(
  deps: Pick<FileDeps, "db" | "registry">,
  target: Target,
): Promise<{ connectorId: string; manifest: ConnectorManifest }> {
  if (!isUuid(target.connectionId)) throw new AppError("not_found", "Connection not found");
  const [row] = await deps.db
    .select({ connectorId: connection.connectorId })
    .from(connection)
    .where(
      and(
        eq(connection.id, target.connectionId),
        eq(connection.workspaceId, target.workspaceId),
        // A connection being removed (ADR 0056) no longer receives files or loads.
        isNull(connection.deletingAt),
      ),
    );
  if (!row) throw new AppError("not_found", "Connection not found");
  const manifest = deps.registry.get(row.connectorId)?.manifest;
  if (!manifest || manifest.family === "sql") {
    throw new AppError("validation_failed", "This connection does not keep tables of its own", {
      details: { reason: "not_a_store_source" },
    });
  }
  return { connectorId: row.connectorId, manifest };
}

/** The workspace connection, if its connector reads uploaded files. */
async function uploadSourceOf(deps: FileDeps, target: Target): Promise<UploadSource> {
  const source = await storeSourceOf(deps, target).catch((error: unknown) => {
    // A SQL connection does not receive files: the reason is the usual one.
    if (isAppError(error) && error.details.reason === "not_a_store_source") {
      throw new AppError("validation_failed", "This connection does not take uploaded files", {
        details: { reason: "not_an_upload_source" },
      });
    }
    throw error;
  });
  const { manifest } = source;
  if (manifest.family === "sql" || manifest.resource.upload === undefined) {
    throw new AppError("validation_failed", "This connection does not take uploaded files", {
      details: { reason: "not_an_upload_source" },
    });
  }
  return {
    connectorId: source.connectorId,
    upload: manifest.resource.upload,
    fields: manifest.resource.fields,
  };
}

const nowOf = (deps: Pick<FileDeps, "now">) => deps.now?.() ?? new Date();

const hasActiveLease = (row: Pick<UploadRow, "leaseUntil">, now: Date) =>
  row.leaseUntil !== null && row.leaseUntil > now;

/** Progressive wait to retry an upload that failed on being cleaned (2h, 4h, 8h, 16h, 24h). */
export function cleanupBackoffMs(attempts: number): number {
  const step = Math.max(0, Math.min(attempts - 1, 10));
  return Math.min(UPLOAD_CLEANUP_BACKOFF_MAX_MS, UPLOAD_CLEANUP_BACKOFF_BASE_MS * 2 ** step);
}

async function findUpload(
  db: DatabaseExecutor,
  target: UploadTarget,
  lock = false,
): Promise<UploadRow> {
  if (!isUuid(target.uploadId) || !isUuid(target.connectionId)) throw notFound();
  const where = and(
    eq(fileUpload.id, target.uploadId),
    eq(fileUpload.workspaceId, target.workspaceId),
    eq(fileUpload.connectionId, target.connectionId),
  );
  const [row] = lock
    ? await db.select().from(fileUpload).where(where).for("update")
    : await db.select().from(fileUpload).where(where);
  if (!row) throw notFound();
  return row;
}

async function scheduleObjectGc(
  db: DatabaseExecutor,
  row: Pick<UploadRow, "id" | "workspaceId">,
  storageKey: string,
  runAfter: Date,
): Promise<void> {
  await db
    .insert(fileUploadGc)
    .values({
      workspaceId: row.workspaceId,
      uploadId: row.id,
      kind: "object",
      target: storageKey,
      runAfter,
    })
    .onConflictDoUpdate({
      target: [fileUploadGc.kind, fileUploadGc.target],
      set: { runAfter, claimId: null, claimUntil: null },
    });
}

async function scheduleFolderGc(
  db: DatabaseExecutor,
  row: Pick<UploadRow, "id" | "workspaceId">,
  runAfter: Date,
): Promise<void> {
  const target = folderOf(row.workspaceId, row.id);
  await db
    .insert(fileUploadGc)
    .values({
      workspaceId: row.workspaceId,
      uploadId: row.id,
      kind: "folder",
      target,
      runAfter,
    })
    .onConflictDoUpdate({
      target: [fileUploadGc.kind, fileUploadGc.target],
      set: { runAfter, claimId: null, claimUntil: null },
    });
}

/** Tries to delete a pending object immediately and remove its `file_upload_gc` entry. */
async function deleteGcObjectNow(
  deps: Pick<FileDeps, "db" | "files" | "logger">,
  storageKey: string,
): Promise<void> {
  try {
    await deps.files.delete(storageKey);
    await deps.db
      .delete(fileUploadGc)
      .where(and(eq(fileUploadGc.kind, "object"), eq(fileUploadGc.target, storageKey)));
  } catch (error) {
    // If it fails here, the entry stays in `file_upload_gc` so that the cleanup retries it.
    deps.logger.warn("file_upload.object_delete_deferred", { storageKey, error });
  }
}

/** Releases the temporary deletion claim of an upload if it still belongs to us. */
async function releaseSweepClaim(
  deps: Pick<FileDeps, "db" | "logger">,
  uploadId: string,
  claimId: string,
): Promise<void> {
  try {
    await deps.db
      .update(fileUpload)
      .set({ claimId: null, claimUntil: null })
      .where(and(eq(fileUpload.id, uploadId), eq(fileUpload.claimId, claimId)));
  } catch (error) {
    deps.logger.warn("file_upload.claim_release_failed", { uploadId, error });
  }
}

/** The name of a table that is written without quotes: lowercase, digits and underscore. */
const TABLE_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * Words SQL reserves: written without quotes in a query they do not name a table. Some give an
 * error (`order`, `select`) and others, worse, return something else without warning (`user`,
 * `current_date`). A test compares the list with those the store's database reserves.
 */
const RESERVED_WORDS: ReadonlySet<string> = new Set(
  (
    "all analyse analyze and any array as asc asymmetric authorization binary both case cast " +
    "check collate collation column concurrently constraint create cross current_catalog " +
    "current_date current_role current_schema current_time current_timestamp current_user " +
    "default deferrable desc distinct do else end except false fetch for foreign freeze from " +
    "full grant group having ilike in initially inner intersect into is isnull join lateral " +
    "leading left like limit localtime localtimestamp natural not notnull null offset on only " +
    "or order outer overlaps placing primary references returning right select session_user " +
    "similar some symmetric system_user table tablesample then to trailing true union unique " +
    "user using variadic verbose when where window with"
  ).split(" "),
);

/**
 * A name that is written without quotes but does not serve as is: SQL or the system reserves it.
 */
const needsPrefix = (name: string) =>
  /^[0-9]/.test(name) || name.startsWith("pg_") || RESERVED_WORDS.has(name);

/** A table name for the file `Ventas del mes.csv`: `ventas_del_mes`. */
export function suggestTableName(fileName: string): string {
  const withoutExtension = fileName.replace(/\.[^.]*$/, "");
  const plain = withoutExtension
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MATERIALIZATION_NAME_MAX_BYTES);
  if (plain === "") return "archivo";
  // A number at the start, the system catalog (it is searched before the connection's tables) or a
  // reserved word: with a prefix it serves. The length is trimmed after putting it.
  return needsPrefix(plain) ? `t_${plain}`.slice(0, MATERIALIZATION_NAME_MAX_BYTES) : plain;
}

/** Checks the name of the table that is written in a query. */
export function checkFileTable(table: unknown): string {
  if (
    typeof table !== "string" ||
    table.length === 0 ||
    Buffer.byteLength(table, "utf8") > MATERIALIZATION_NAME_MAX_BYTES
  ) {
    throw invalid("table", "invalid_name");
  }
  // `pg_`: the system catalog is searched before the connection's tables.
  if (!TABLE_NAME.test(table) || table.startsWith("pg_")) throw invalid("table", "invalid_name");
  if (RESERVED_WORDS.has(table)) throw invalid("table", "reserved_name");
  return table;
}

/**
 * Which table the request says it replaces, and what is then asked of `materialize`. Loading with
 * the name of a table that already exists does not replace it by coinciding: the request has to say
 * which one it replaces (`replaces`, its id). If not, the table and how it was loaded would go
 * without warning.
 *
 * - Without `replaces`, the load is of a new table. If the connection already has one loaded with
 *   that name, `conflict` with reason `table_exists` and which one it is (`tableId`): the screen
 *   offers to replace it or choose another name.
 * - With `replaces`, that table has to exist in the connection (`not_found`) and be named so: a
 *   load does not change a table's name.
 *
 * It is checked here, before reading anything from the source, and `materialize` checks it again on
 * taking the name, with the row locked: between the two things another load may have created the
 * table or removed it. The load of a file and that of a resource use it (ADR 0091, revision).
 */
export async function loadTargetOf(
  deps: Pick<FileDeps, "db">,
  owner: { workspaceId: string; connectionId: string },
  table: string,
  replaces: unknown,
): Promise<{ onlyNew: true } | { replaces: { id: string } }> {
  if (replaces === undefined || replaces === null) {
    const [named] = await deps.db
      .select({ id: materialization.id, refreshedAt: materialization.refreshedAt })
      .from(materialization)
      .where(
        and(
          eq(materialization.workspaceId, owner.workspaceId),
          eq(materialization.connectionId, owner.connectionId),
          eq(materialization.tableName, table),
        ),
      );
    // A row that never finished a load has no table to lose.
    if (named !== undefined && named.refreshedAt !== null) {
      throw new AppError("conflict", "A table with that name is already loaded", {
        details: { reason: "table_exists", tableId: named.id },
      });
    }
    return { onlyNew: true };
  }
  if (typeof replaces !== "string" || !isUuid(replaces)) throw invalid("replaces", "invalid");
  const [replaced] = await deps.db
    .select({ id: materialization.id, tableName: materialization.tableName })
    .from(materialization)
    .where(
      and(
        eq(materialization.id, replaces),
        eq(materialization.workspaceId, owner.workspaceId),
        eq(materialization.connectionId, owner.connectionId),
      ),
    );
  if (replaced === undefined) throw new AppError("not_found", "Table not found");
  if (replaced.tableName !== table) throw invalid("replaces", "other_table");
  return { replaces: { id: replaced.id } };
}

const unsupportedExtension = (extensions: readonly string[]) =>
  new AppError("validation_failed", "This kind of file is not accepted", {
    details: { reason: "unsupported_extension", extensions },
  });

function checkFileName(name: unknown, extensions: readonly string[]): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (
    trimmed === "" ||
    trimmed.length > FILE_UPLOAD_NAME_MAX_LENGTH ||
    hasControlCharacters(trimmed) ||
    /[\\/]/.test(trimmed)
  ) {
    throw invalid("name", "invalid_name");
  }
  if (!extensions.includes(uploadExtensionOf(trimmed))) throw unsupportedExtension(extensions);
  return trimmed;
}

// ── Upload ──────────────────────────────────────────────────────────────────────────────

/**
 * Deletes all the objects of an upload from the file store: those noted in `file_upload_part` and
 * any other that exists inside the `uploads/<workspace>/<upload>/` folder.
 */
async function deleteUploadObjects(
  deps: Pick<FileDeps, "files">,
  row: Pick<UploadRow, "id" | "workspaceId">,
  knownKeys: readonly string[] = [],
) {
  const keys = new Set(knownKeys);
  const listed = await deps.files.list(folderOf(row.workspaceId, row.id));
  for (const file of listed) keys.add(file.key);
  for (const key of keys) await deps.files.delete(key);
}

/**
 * How many expired uploads the queue removes in one turn. What is left is taken by the next hour.
 */
export const UPLOAD_SWEEP_BATCH = 200;

function sweepEligibility(
  db: DatabaseExecutor,
  params: { now: Date; before: Date; loadingSince: Date; only: Target | undefined },
) {
  return and(
    sql`${fileUpload.tableName} is null`,
    or(isNull(fileUpload.cleanupNextAt), lte(fileUpload.cleanupNextAt, params.now)),
    or(isNull(fileUpload.claimUntil), lte(fileUpload.claimUntil, params.now)),
    or(
      // Already marked "being discarded" (for example a discard or sweep cut halfway): it is
      // resumed.
      isNotNull(fileUpload.discardingAt),
      and(
        lt(fileUpload.createdAt, params.before),
        or(isNull(fileUpload.leaseUntil), lte(fileUpload.leaseUntil, params.now)),
        notExists(
          db
            .select({ one: sql`1` })
            .from(materialization)
            .where(
              and(
                eq(materialization.workspaceId, fileUpload.workspaceId),
                eq(materialization.connectionId, fileUpload.connectionId),
                eq(materialization.status, "loading"),
                gt(materialization.loadStartedAt, params.loadingSince),
              ),
            ),
        ),
      ),
    ),
    params.only === undefined
      ? undefined
      : and(
          eq(fileUpload.workspaceId, params.only.workspaceId),
          eq(fileUpload.connectionId, params.only.connectionId),
        ),
  );
}

/**
 * Picks up the expired entries of `file_upload_gc` (orphan objects of crashed or replaced
 * `putPart`, and a one-off check of the folder of closed or deleted uploads) without ever listing
 * the `uploads/` root.
 */
async function sweepGcQueue(
  deps: Pick<FileDeps, "db" | "files" | "logger" | "now">,
  nowDate: Date,
  only: Target | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  const now = nowDate.getTime();
  const due = await deps.db
    .select()
    .from(fileUploadGc)
    .where(
      and(
        lte(fileUploadGc.runAfter, nowDate),
        or(isNull(fileUploadGc.claimUntil), lte(fileUploadGc.claimUntil, nowDate)),
        only === undefined ? undefined : eq(fileUploadGc.workspaceId, only.workspaceId),
      ),
    )
    .orderBy(asc(fileUploadGc.attempts), asc(fileUploadGc.runAfter), asc(fileUploadGc.id))
    .limit(UPLOAD_SWEEP_BATCH);

  for (const entry of due) {
    if (signal?.aborted) break;
    const claimId = uuidv7();
    const claimUntil = new Date(now + UPLOAD_SWEEP_CLAIM_MS);
    let claimed = false;
    try {
      const taken = await deps.db.transaction(async (tx) => {
        const [found] = await tx
          .select({ id: fileUploadGc.id })
          .from(fileUploadGc)
          .where(
            and(
              eq(fileUploadGc.id, entry.id),
              lte(fileUploadGc.runAfter, nowDate),
              or(isNull(fileUploadGc.claimUntil), lte(fileUploadGc.claimUntil, nowDate)),
            ),
          )
          .for("update", { skipLocked: true });
        if (!found) return false;
        await tx
          .update(fileUploadGc)
          .set({ claimId, claimUntil })
          .where(eq(fileUploadGc.id, found.id));
        return true;
      });
      if (!taken) continue;
      claimed = true;

      if (entry.kind === "object") {
        // It is only deleted if no `file_upload_part` row points to this key.
        const [referenced] = await deps.db
          .select({ storageKey: fileUploadPart.storageKey })
          .from(fileUploadPart)
          .where(eq(fileUploadPart.storageKey, entry.target));
        if (!referenced) {
          await deps.files.delete(entry.target);
        }
      } else {
        // One-off folder of an upload already closed (`stored`) or already deleted: everything not
        // current in `file_upload_part` is deleted.
        const committed = await deps.db
          .select({ storageKey: fileUploadPart.storageKey })
          .from(fileUploadPart)
          .where(eq(fileUploadPart.uploadId, entry.uploadId));
        const keep = new Set(committed.map((part) => part.storageKey));
        const listed = await deps.files.list(entry.target);
        for (const file of listed) {
          if (!keep.has(file.key)) await deps.files.delete(file.key);
        }
      }

      await deps.db
        .delete(fileUploadGc)
        .where(and(eq(fileUploadGc.id, entry.id), eq(fileUploadGc.claimId, claimId)));
    } catch (error) {
      const nextAttempts = entry.attempts + 1;
      const nextRunAt = new Date(now + cleanupBackoffMs(nextAttempts));
      await deps.db
        .update(fileUploadGc)
        .set({
          attempts: sql`${fileUploadGc.attempts} + 1`,
          runAfter: nextRunAt,
          claimId: null,
          claimUntil: null,
        })
        .where(
          claimed
            ? and(eq(fileUploadGc.id, entry.id), eq(fileUploadGc.claimId, claimId))
            : eq(fileUploadGc.id, entry.id),
        )
        .catch(() => {});
      const fields = {
        gcId: entry.id,
        uploadId: entry.uploadId,
        workspaceId: entry.workspaceId,
        kind: entry.kind,
        attempts: nextAttempts,
        nextAttemptAt: nextRunAt.toISOString(),
        error,
      };
      if (nextAttempts >= UPLOAD_CLEANUP_ERROR_THRESHOLD) {
        deps.logger.error("file_upload.gc_failed_repeatedly", fields);
      } else {
        deps.logger.warn("file_upload.gc_failed", fields);
      }
    }
  }
}

/**
 * Removes, in all workspaces, the uploads that were not finished or not loaded and already expired
 * (F1 task 19, ADR 0043; hardened in another pending item, ADR 0052): marks the upload "being
 * discarded" in a short transaction, deletes its whole folder outside a transaction, deletes the
 * rows in another short transaction and notes `file_upload.expired`. It also processes the expired
 * entries of `file_upload_gc`. `batchSize` changes how many uploads the turn takes (by default
 * `UPLOAD_SWEEP_BATCH`): tests use it to see what happens when there are more expired than a batch
 * without having to create hundreds.
 */
export async function sweepStaleUploads(
  deps: Pick<FileDeps, "db" | "files" | "logger" | "now">,
  only?: Target,
  options?: { signal?: AbortSignal; batchSize?: number },
): Promise<{ removed: number; failed: number }> {
  const nowDate = nowOf(deps);
  const now = nowDate.getTime();
  const before = new Date(now - UPLOAD_STALE_MS);
  const loadingSince = new Date(now - MATERIALIZATION_MAX_LOAD_MS);
  const stale = await deps.db
    .select({
      id: fileUpload.id,
      workspaceId: fileUpload.workspaceId,
      connectionId: fileUpload.connectionId,
      cleanupAttempts: fileUpload.cleanupAttempts,
    })
    .from(fileUpload)
    .where(sweepEligibility(deps.db, { now: nowDate, before, loadingSince, only }))
    .orderBy(
      sql`${fileUpload.cleanupNextAt} asc nulls first`,
      asc(fileUpload.createdAt),
      asc(fileUpload.id),
    )
    .limit(options?.batchSize ?? UPLOAD_SWEEP_BATCH);
  let removed = 0;
  let failed = 0;
  for (const row of stale) {
    if (options?.signal?.aborted) break;
    const claimId = uuidv7();
    const claimUntil = new Date(now + UPLOAD_SWEEP_CLAIM_MS);
    let claimed: { row: UploadRow; knownKeys: string[] } | undefined;
    try {
      claimed = await deps.db.transaction(async (tx) => {
        const [found] = await tx
          .select()
          .from(fileUpload)
          .where(
            and(
              eq(fileUpload.id, row.id),
              sweepEligibility(tx, { now: nowDate, before, loadingSince, only }),
            ),
          )
          .for("update", { skipLocked: true });
        if (!found) return undefined;
        const [updated] = await tx
          .update(fileUpload)
          .set({
            discardingAt: found.discardingAt ?? nowDate,
            claimId,
            claimUntil,
            leaseCount: 0,
            leaseUntil: null,
          })
          .where(eq(fileUpload.id, found.id))
          .returning();
        const parts = await tx
          .select({ storageKey: fileUploadPart.storageKey })
          .from(fileUploadPart)
          .where(eq(fileUploadPart.uploadId, found.id));
        return { row: updated ?? found, knownKeys: parts.map((part) => part.storageKey) };
      });
      if (!claimed) continue;

      // Deletes the known chunks and the whole folder outside any database transaction.
      await deleteUploadObjects(deps, claimed.row, claimed.knownKeys);

      const sweptRow = claimed.row;
      const swept = await deps.db.transaction(async (tx) => {
        const gone = await tx
          .delete(fileUpload)
          .where(and(eq(fileUpload.id, sweptRow.id), eq(fileUpload.claimId, claimId)))
          .returning({ id: fileUpload.id });
        if (gone.length === 0) return false;
        // Checks the folder once more after the grace period in case a late `putPart` died just
        // after writing.
        await scheduleFolderGc(tx, sweptRow, new Date(now + UPLOAD_ORPHAN_GRACE_MS));
        await recordAudit(tx, {
          workspaceId: sweptRow.workspaceId,
          actorId: null,
          action: "file_upload.expired",
          entityType: "file_upload",
          entityId: sweptRow.id,
          after: {
            connectionId: sweptRow.connectionId,
            status: sweptRow.status,
            sizeBytes: sweptRow.sizeBytes,
          },
        });
        return true;
      });
      if (swept) removed += 1;
    } catch (error) {
      failed += 1;
      const target = claimed?.row ?? row;
      const attempts = target.cleanupAttempts + 1;
      const nextAt = new Date(now + cleanupBackoffMs(attempts));
      const persisted = await deps.db
        .update(fileUpload)
        .set({
          cleanupAttempts: sql`${fileUpload.cleanupAttempts} + 1`,
          cleanupNextAt: nextAt,
          ...(claimed ? { claimId: null, claimUntil: null } : {}),
        })
        .where(
          claimed
            ? and(eq(fileUpload.id, target.id), eq(fileUpload.claimId, claimId))
            : and(eq(fileUpload.id, target.id), sql`${fileUpload.tableName} is null`),
        )
        .returning({ cleanupAttempts: fileUpload.cleanupAttempts })
        .catch(() => []);
      const finalAttempts = persisted[0]?.cleanupAttempts ?? attempts;
      const fields = {
        uploadId: target.id,
        workspaceId: target.workspaceId,
        connectionId: target.connectionId,
        attempts: finalAttempts,
        nextAttemptAt: nextAt.toISOString(),
        error,
      };
      if (finalAttempts >= UPLOAD_CLEANUP_ERROR_THRESHOLD) {
        deps.logger.error("file_upload.cleanup_failed_repeatedly", fields);
      } else {
        deps.logger.warn("file_upload.cleanup_failed", fields);
      }
    }
  }
  if (!options?.signal?.aborted) {
    await sweepGcQueue(deps, nowDate, only, options?.signal);
  }
  return { removed, failed };
}

/** Announces a file that is going to be uploaded. Says in how many chunks and of what size. */
export async function startUpload(
  deps: FileDeps,
  actor: Actor,
  input: Target & { fileName: unknown; size: unknown },
): Promise<UploadStart> {
  const current = await assertManager(deps.db, actor, input);
  const source = await uploadSourceOf(deps, input);
  const fileName = checkFileName(input.fileName, source.upload.extensions);
  const { size } = input;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) {
    throw invalid("size", "invalid_size");
  }
  if (size > deps.limits.maxUploadBytes) {
    throw new AppError("validation_failed", "The file is bigger than allowed", {
      details: { reason: "file_too_large", maxBytes: deps.limits.maxUploadBytes },
    });
  }
  const partCount = Math.ceil(size / UPLOAD_PART_BYTES);
  if (partCount > FILE_UPLOAD_MAX_PARTS) throw invalid("size", "invalid_size");
  await sweepStaleUploads(deps, input);
  const created = await deps.db
    .transaction(async (tx) => {
      const [row] = await tx
        .insert(fileUpload)
        .values({
          workspaceId: input.workspaceId,
          connectionId: input.connectionId,
          fileName,
          sizeBytes: size,
          partSize: UPLOAD_PART_BYTES,
          partCount,
          status: "uploading",
          createdBy: current.userId,
        })
        .returning();
      if (!row) throw new AppError("internal", "The upload was not saved");
      return row;
    })
    .catch((error: unknown) => {
      // Someone started removing the connection just after checking it (ADR 0056).
      if (isConnectionDeleting(error)) throw new AppError("not_found", "Connection not found");
      throw error;
    });
  return { upload: viewOf(created) };
}

/** The size chunk `index` of an upload has to have. */
function partSizeOf(row: UploadRow, index: number): number {
  return index === row.partCount - 1
    ? row.sizeBytes - row.partSize * (row.partCount - 1)
    : row.partSize;
}

/** Saves a chunk in a new and immutable key and notes it in `file_upload_part`. */
export async function putPart(
  deps: FileDeps,
  actor: Actor,
  input: UploadTarget & { index: number; body: Uint8Array },
): Promise<void> {
  await assertManager(deps.db, actor, input);
  const now = nowOf(deps);
  // 1. Prior check without locks and record in `file_upload_gc`: if the process dies after
  //    `files.put` and before noting the chunk, the collection queue deletes it.
  const row = await findUpload(deps.db, input);
  if (row.discardingAt !== null) throw notFound();
  if (row.status !== "uploading") {
    throw new AppError("conflict", "The upload is already complete", {
      details: { reason: "upload_complete" },
    });
  }
  const { index } = input;
  if (!Number.isInteger(index) || index < 0 || index >= row.partCount) {
    throw invalid("index", "out_of_range");
  }
  if (input.body.byteLength !== partSizeOf(row, index)) {
    throw invalid("body", "wrong_size", "invalid_part");
  }
  const key = newPartKey(row.workspaceId, row.id, index);
  await scheduleObjectGc(deps.db, row, key, new Date(now.getTime() + UPLOAD_ORPHAN_GRACE_MS));

  // 2. Write to the file store outside any transaction, to a key that is never overwritten.
  try {
    await deps.files.put(key, input.body);
  } catch (error) {
    await deleteGcObjectNow(deps, key);
    throw error;
  }

  // 3. Short transaction: takes the upload row, checks that it is still open and that our
  //    reservation in `file_upload_gc` is still free (it did not expire or was claimed by the
  //    collection), and notes the current key in `file_upload_part`.
  const commitNow = nowOf(deps);
  const outcome = await deps.db.transaction(
    async (
      tx,
    ): Promise<
      | { ok: true; replacedKey: string | null }
      | { ok: false; reason: "not_found" | "upload_complete" | "expired" }
    > => {
      const [current] = await tx
        .select()
        .from(fileUpload)
        .where(
          and(
            eq(fileUpload.id, row.id),
            eq(fileUpload.workspaceId, row.workspaceId),
            eq(fileUpload.connectionId, row.connectionId),
          ),
        )
        .for("update");
      if (!current || current.discardingAt !== null) {
        await scheduleObjectGc(tx, row, key, commitNow);
        return { ok: false, reason: "not_found" };
      }
      if (current.status !== "uploading") {
        await scheduleObjectGc(tx, row, key, commitNow);
        return { ok: false, reason: "upload_complete" };
      }
      const consumed = await tx
        .delete(fileUploadGc)
        .where(
          and(
            eq(fileUploadGc.kind, "object"),
            eq(fileUploadGc.target, key),
            isNull(fileUploadGc.claimId),
          ),
        )
        .returning({ id: fileUploadGc.id });
      if (consumed.length === 0) {
        await scheduleObjectGc(tx, row, key, commitNow);
        return { ok: false, reason: "expired" };
      }
      const [previous] = await tx
        .select({ storageKey: fileUploadPart.storageKey })
        .from(fileUploadPart)
        .where(and(eq(fileUploadPart.uploadId, row.id), eq(fileUploadPart.partIndex, index)));
      await tx
        .insert(fileUploadPart)
        .values({
          workspaceId: row.workspaceId,
          uploadId: row.id,
          partIndex: index,
          storageKey: key,
          sizeBytes: input.body.byteLength,
        })
        .onConflictDoUpdate({
          target: [fileUploadPart.uploadId, fileUploadPart.partIndex],
          set: {
            storageKey: key,
            sizeBytes: input.body.byteLength,
            createdAt: commitNow,
          },
        });
      if (previous && previous.storageKey !== key) {
        await scheduleObjectGc(tx, row, previous.storageKey, commitNow);
        return { ok: true, replacedKey: previous.storageKey };
      }
      return { ok: true, replacedKey: null };
    },
  );

  // 4. Immediate deletion outside a transaction (own object if it was rejected, or the old one if
  //    it was replaced). If it fails or the process dies, the entry in `file_upload_gc` picks it up
  //    later.
  if (!outcome.ok) {
    await deleteGcObjectNow(deps, key);
    if (outcome.reason === "not_found") throw notFound();
    if (outcome.reason === "upload_complete") {
      throw new AppError("conflict", "The upload is already complete", {
        details: { reason: "upload_complete" },
      });
    }
    throw new AppError("conflict", "The part upload expired before committing", {
      details: { reason: "part_expired" },
    });
  }
  if (outcome.replacedKey !== null) {
    await deleteGcObjectNow(deps, outcome.replacedKey);
  }
}

const changedWhileCompleting = () =>
  new AppError("conflict", "Upload parts changed while completing", {
    details: { reason: "upload_changed" },
  });

const notText = () =>
  new AppError("validation_failed", "The file is not text", {
    details: { reason: "not_text" },
  });

/**
 * Removes an upload that cannot be completed and answers with the reason (`reason`): its start is
 * not text, or its connector no longer accepts its extension. It only removes it if it is still
 * open and with the same chunks that were looked at: a `putPart` that changed them in between is a
 * conflict, not a discard. If the object store does not respond, the upload is left marked "being
 * discarded" (never as valid) and the cleanup finishes the deletion; the reason is answered all the
 * same.
 */
async function rejectUpload(
  deps: FileDeps,
  actorId: string,
  row: UploadRow,
  parts: readonly { partIndex: number; storageKey: string; sizeBytes: number }[],
  reason: AppError,
): Promise<never> {
  try {
    await deleteUpload(deps, actorId, row, async (tx, found) => {
      if (found.status !== "uploading" || found.discardingAt !== null) {
        throw changedWhileCompleting();
      }
      const current = await tx
        .select({
          partIndex: fileUploadPart.partIndex,
          storageKey: fileUploadPart.storageKey,
          sizeBytes: fileUploadPart.sizeBytes,
        })
        .from(fileUploadPart)
        .where(eq(fileUploadPart.uploadId, found.id))
        .orderBy(asc(fileUploadPart.partIndex));
      const same =
        current.length === parts.length &&
        current.every((part, i) => {
          const prev = parts[i];
          return (
            prev !== undefined &&
            part.partIndex === prev.partIndex &&
            part.storageKey === prev.storageKey &&
            part.sizeBytes === prev.sizeBytes
          );
        });
      if (!same) throw changedWhileCompleting();
    });
  } catch (error) {
    if (isAppError(error) && error.code === "conflict") throw error;
    deps.logger.warn("file_upload.reject_cleanup_deferred", { uploadId: row.id, error });
  }
  throw reason;
}

/** Closes the upload: all chunks are there, the size matches and the fingerprint is calculated. */
export async function completeUpload(
  deps: FileDeps,
  actor: Actor,
  input: UploadTarget,
): Promise<UploadStart> {
  const current = await assertManager(deps.db, actor, input);
  const source = await uploadSourceOf(deps, input);
  // 1. Short transaction: reads the upload and the current list of chunks in `file_upload_part`.
  const snapshot = await deps.db.transaction(
    async (
      tx,
    ): Promise<
      | { alreadyStored: UploadRow }
      | {
          row: UploadRow;
          parts: { partIndex: number; storageKey: string; sizeBytes: number }[];
        }
    > => {
      const row = await findUpload(tx, input);
      if (row.discardingAt !== null) throw notFound();
      if (row.status === "stored") return { alreadyStored: row };
      const parts = await tx
        .select({
          partIndex: fileUploadPart.partIndex,
          storageKey: fileUploadPart.storageKey,
          sizeBytes: fileUploadPart.sizeBytes,
        })
        .from(fileUploadPart)
        .where(eq(fileUploadPart.uploadId, row.id))
        .orderBy(asc(fileUploadPart.partIndex));
      return { row, parts };
    },
  );
  if ("alreadyStored" in snapshot) return { upload: viewOf(snapshot.alreadyStored) };
  const { row, parts } = snapshot;

  // What the file is for its connector, according to what it declares today (ADR 0100). The upload
  // may have started with another version of the connector: if today's no longer accepts its
  // extension, nobody is going to be able to read it, and it is removed like one that is not text.
  const uploadKind = uploadKindOf(source.upload, row.fileName);
  if (uploadKind === undefined) {
    return rejectUpload(
      deps,
      current.userId,
      row,
      parts,
      unsupportedExtension(source.upload.extensions),
    );
  }

  const byIndex = new Map(parts.map((part) => [part.partIndex, part]));
  const missing: number[] = [];
  for (let index = 0; index < row.partCount; index += 1) {
    const part = byIndex.get(index);
    if (!part || part.sizeBytes !== partSizeOf(row, index)) missing.push(index);
  }
  if (missing.length > 0) {
    throw new AppError("validation_failed", "Some parts of the upload are missing", {
      details: { reason: "parts_missing", missing: missing.slice(0, 50), count: missing.length },
    });
  }

  // 2. Calculation of the fingerprint outside any transaction, reading exactly those immutable
  //    keys.
  const hash = createHash("sha256");
  const head = new HeadCollector();
  for (let index = 0; index < row.partCount; index += 1) {
    const part = byIndex.get(index);
    if (!part) throw invalid("parts", "missing", "parts_missing");
    const bytes = await deps.files.get(part.storageKey);
    if (bytes === undefined) {
      // A concurrent `putPart` may have replaced this chunk and deleted the old object, or the
      // cleanup discarded the upload: we check which was the case.
      const latest = await deps.db.transaction(async (tx) => {
        const [u] = await tx.select().from(fileUpload).where(eq(fileUpload.id, row.id));
        if (!u || u.discardingAt !== null) return { kind: "gone" as const };
        if (u.status === "stored") return { kind: "stored" as const, row: u };
        const [latestPart] = await tx
          .select({ storageKey: fileUploadPart.storageKey })
          .from(fileUploadPart)
          .where(and(eq(fileUploadPart.uploadId, row.id), eq(fileUploadPart.partIndex, index)));
        return { kind: "open" as const, changed: latestPart?.storageKey !== part.storageKey };
      });
      if (latest.kind === "gone") throw notFound();
      if (latest.kind === "stored") return { upload: viewOf(latest.row) };
      if (latest.changed) {
        throw new AppError("conflict", "Upload parts changed while completing", {
          details: { reason: "upload_changed" },
        });
      }
      throw invalid("parts", "missing", "parts_missing");
    }
    if (bytes.byteLength !== partSizeOf(row, index)) {
      throw invalid("parts", "missing", "parts_missing");
    }
    hash.update(bytes);
    head.add(bytes);
  }
  const sha256 = hash.digest("hex");

  // If the connector declares its extension text, the start has to be text in some of the encodings
  // it declares (ADR 0079 and 0100). If not, the whole upload is removed, with its chunks, and
  // whoever did it receives the reason. What does not declare text (a spreadsheet) is not checked
  // here: it is left to the connector, on reading it.
  if (uploadKind.text && !looksLikeText(head.head(), uploadKind.encodings)) {
    return rejectUpload(deps, current.userId, row, parts, notText());
  }

  // 3. Short transaction: closes the upload only if it is still open and the list of chunks did not
  //    change.
  const now = nowOf(deps);
  const stored = await deps.db.transaction(async (tx) => {
    const currentRow = await findUpload(tx, input, true);
    if (currentRow.discardingAt !== null) throw notFound();
    if (currentRow.status === "stored") return currentRow;
    const currentParts = await tx
      .select({
        partIndex: fileUploadPart.partIndex,
        storageKey: fileUploadPart.storageKey,
        sizeBytes: fileUploadPart.sizeBytes,
      })
      .from(fileUploadPart)
      .where(eq(fileUploadPart.uploadId, row.id))
      .orderBy(asc(fileUploadPart.partIndex));
    const unchanged =
      currentParts.length === parts.length &&
      currentParts.every((part, i) => {
        const prev = parts[i];
        return (
          prev !== undefined &&
          part.partIndex === prev.partIndex &&
          part.storageKey === prev.storageKey &&
          part.sizeBytes === prev.sizeBytes
        );
      });
    if (!unchanged) {
      throw new AppError("conflict", "Upload parts changed while completing", {
        details: { reason: "upload_changed" },
      });
    }
    const [updated] = await tx
      .update(fileUpload)
      .set({ status: "stored", sha256 })
      .where(
        and(
          eq(fileUpload.id, row.id),
          eq(fileUpload.status, "uploading"),
          isNull(fileUpload.discardingAt),
        ),
      )
      .returning();
    if (!updated) throw notFound();
    // Schedules a one-off check of the folder to pick up any unnoted object left by a process that
    // crashed between `files.put` and its noting transaction.
    await scheduleFolderGc(tx, updated, new Date(now.getTime() + UPLOAD_ORPHAN_GRACE_MS));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: current.userId,
      action: "file_upload.created",
      entityType: "file_upload",
      entityId: row.id,
      after: { connectionId: row.connectionId, fileName: row.fileName, size: row.sizeBytes },
    });
    return updated;
  });
  return { upload: viewOf(stored) };
}

// ── Reading what was uploaded
// ─────────────────────────────────────────────────────────────────────

interface StoredPartRef {
  partIndex: number;
  storageKey: string;
}

/** What was uploaded as a connector reads it, by chunks from `file_upload_part`. */
function contentOf(
  deps: FileDeps,
  row: UploadRow,
  parts: readonly StoredPartRef[],
  onBytes?: (bytes: number, pass: number) => void,
  onPartRead?: () => Promise<void>,
): UploadedContent {
  let passes = 0;
  return {
    name: row.fileName,
    size: row.sizeBytes,
    async *stream() {
      passes += 1;
      const pass = passes;
      for (const part of parts) {
        if (onPartRead) await onPartRead();
        const bytes = await deps.files.get(part.storageKey);
        if (bytes === undefined) {
          throw new AppError("internal", "A part of an uploaded file is missing", {
            details: { reason: "upload_part_missing" },
          });
        }
        onBytes?.(bytes.byteLength, pass);
        yield bytes;
      }
    },
  };
}

/**
 * Takes an already closed upload (`stored`) in a short transaction, leaves a shared mark with
 * expiry (`lease_until`) and reads its current chunks from `file_upload_part`. If the cleanup or
 * the discard already marked `discarding_at`, it fails cleanly with `not_found`.
 */
async function holdStoredUpload(
  deps: Pick<FileDeps, "db" | "now">,
  input: UploadTarget,
): Promise<{ row: UploadRow; parts: StoredPartRef[]; until: Date }> {
  const now = nowOf(deps);
  const until = new Date(now.getTime() + MATERIALIZATION_MAX_LOAD_MS);
  const { row, parts } = await deps.db.transaction(async (tx) => {
    const found = await findUpload(tx, input, true);
    if (found.discardingAt !== null) throw notFound();
    if (found.status !== "stored") {
      throw new AppError("conflict", "The upload is not complete", {
        details: { reason: "upload_incomplete" },
      });
    }
    const active = hasActiveLease(found, now);
    const nextCount = active ? found.leaseCount + 1 : 1;
    const nextUntil =
      active && found.leaseUntil !== null && found.leaseUntil > until ? found.leaseUntil : until;
    const [updated] = await tx
      .update(fileUpload)
      .set({ leaseCount: nextCount, leaseUntil: nextUntil })
      .where(eq(fileUpload.id, found.id))
      .returning();
    const storedParts = await tx
      .select({ partIndex: fileUploadPart.partIndex, storageKey: fileUploadPart.storageKey })
      .from(fileUploadPart)
      .where(eq(fileUploadPart.uploadId, found.id))
      .orderBy(asc(fileUploadPart.partIndex));
    if (storedParts.length !== found.partCount) {
      throw new AppError("internal", "A part of an uploaded file is missing", {
        details: { reason: "upload_part_missing" },
      });
    }
    return { row: updated ?? found, parts: storedParts };
  });
  return { row, parts, until };
}

/** Renews `lease_until` if a long read approaches half the term. */
async function renewUploadHold(
  deps: Pick<FileDeps, "db" | "now">,
  uploadId: string,
  state: { until: Date },
): Promise<void> {
  const now = nowOf(deps);
  if (state.until.getTime() - now.getTime() > MATERIALIZATION_MAX_LOAD_MS / 2) return;
  const nextUntil = new Date(now.getTime() + MATERIALIZATION_MAX_LOAD_MS);
  await deps.db
    .update(fileUpload)
    .set({
      leaseUntil: sql`greatest(coalesce(${fileUpload.leaseUntil}, ${nextUntil.toISOString()}::timestamptz), ${nextUntil.toISOString()}::timestamptz)`,
    })
    .where(and(eq(fileUpload.id, uploadId), gt(fileUpload.leaseCount, 0)));
  state.until = nextUntil;
}

/**
 * Releases a shared mark taken by `putPart`, `previewUpload` or `loadUpload`. If the mark already
 * expired it does not decrement, so as not to subtract from the counter of a new operation that has
 * restarted the term after the expiry.
 */
async function releaseUploadHold(
  deps: Pick<FileDeps, "db" | "logger" | "now">,
  uploadId: string,
  until: Date,
): Promise<void> {
  const now = nowOf(deps);
  if (now >= until) return;
  try {
    await deps.db.transaction(async (tx) => {
      const [found] = await tx
        .select({
          id: fileUpload.id,
          leaseCount: fileUpload.leaseCount,
          leaseUntil: fileUpload.leaseUntil,
        })
        .from(fileUpload)
        .where(eq(fileUpload.id, uploadId))
        .for("update");
      if (!found || found.leaseCount <= 0 || !hasActiveLease(found, now)) return;
      const nextCount = found.leaseCount - 1;
      await tx
        .update(fileUpload)
        .set({
          leaseCount: nextCount,
          ...(nextCount === 0 ? { leaseUntil: null } : {}),
        })
        .where(eq(fileUpload.id, found.id));
    });
  } catch (error) {
    // If the database fails on releasing, the mark expires on its own when `lease_until` is
    // reached.
    deps.logger.warn("file_upload.lease_release_failed", { uploadId, error });
  }
}

/** Opens a session of the connection's connector, with the caller's deadline. */
async function openSource(deps: FileDeps, target: Target, signal: AbortSignal) {
  return openConnectionSession(
    { ...deps, log: deps.logger },
    { workspaceId: target.workspaceId, connectionId: target.connectionId, signal },
  );
}

/** What the connector reads from a file, with the options already checked against its fields. */
async function readUpload(
  session: ConnectorSession,
  request: {
    upload: UploadedContent;
    options: FieldValues;
    typeOverrides: Readonly<Record<string, CommonType>>;
    maxRows: number;
    maxBatchRows: number;
    signal: AbortSignal;
  },
): Promise<ResultCursor> {
  if (!session.read) {
    throw new AppError("internal", "The connector of this connection does not read files");
  }
  return session.read(
    {
      options: request.options,
      upload: request.upload,
      typeOverrides: request.typeOverrides,
      limits: {
        maxRows: request.maxRows,
        maxBatchRows: request.maxBatchRows,
        timeoutMs: MATERIALIZATION_MAX_LOAD_MS,
      },
    },
    { signal: request.signal },
  );
}

/**
 * A preview value: a text longer than the cap is cut and says so with `…`. An object or a list (a
 * JSON column) is measured by its text, and if it goes over the cap it travels as that cut text.
 */
export function clipForPreview(value: Row[number]): Row[number] {
  const text = typeof value === "object" && value !== null ? JSON.stringify(value) : value;
  return typeof text === "string" && text.length > PREVIEW_CELL_CHARS
    ? `${text.slice(0, PREVIEW_CELL_CHARS)}…`
    : value;
}

/**
 * What would come out on loading the file with these options: the columns with their type (inferred
 * looking at the whole file) and the first rows, with the very long values trimmed.
 */
export async function previewUpload(
  deps: FileDeps,
  actor: Actor,
  input: UploadTarget & { options: unknown; signal?: AbortSignal },
): Promise<Preview> {
  const current = await assertManager(deps.db, actor, input);
  // The preview shows rows of the file. A table loaded from another file may have an access policy
  // (ADR 0032), and whoever administers connections is not exempt from it: seeing everything there
  // is in the store is asked for, the same as for free SQL.
  await assertFullConnectionAccess(deps.db, current, input);
  const source = await uploadSourceOf(deps, input);
  const { row, parts, until } = await holdStoredUpload(deps, input);
  const holdState = { until };
  let session: ConnectorSession | undefined;
  let cursor: ResultCursor | undefined;
  // Someone is waiting on screen: a file that never finishes reading must not keep the request open.
  // Same deadline as the preview of a source.
  const { signal, stop } = deadlineOf(
    input.signal,
    deps.timeouts?.previewMs ?? RESOURCE_PREVIEW_TIMEOUT_MS,
    deps.timeouts?.after,
  );
  try {
    const options = assertFieldValues(source.fields, input.options ?? {});
    const opened = (await openSource(deps, input, signal)).session;
    session = opened;
    cursor = await untilCut(
      signal,
      () =>
        readUpload(opened, {
          upload: contentOf(deps, row, parts, undefined, () =>
            renewUploadHold(deps, row.id, holdState),
          ),
          options,
          typeOverrides: {},
          maxRows: PREVIEW_ROWS,
          maxBatchRows: PREVIEW_ROWS,
          signal,
        }),
      (late) => void closeWithin(late, CLOSE_GRACE_MS),
    );
    const reading = cursor;
    const nextBatch = () =>
      untilCut(
        signal,
        () => reading.next(),
        () => {},
      );
    const rows: Row[] = [];
    for (
      let batch = await nextBatch();
      batch !== null && rows.length < PREVIEW_ROWS;
      batch = await nextBatch()
    ) {
      // It is a sample: a one-mega value is trimmed, it does not travel whole to the browser.
      for (const values of batch) rows.push(values.map(clipForPreview));
    }
    return {
      upload: viewOf(row),
      suggestedTable: suggestTableName(row.fileName),
      columns: cursor.columns.map((column) => ({ name: column.name, type: column.type })),
      rows: rows.slice(0, PREVIEW_ROWS),
      options,
    };
  } finally {
    stop();
    if (cursor) await closeWithin(cursor, CLOSE_GRACE_MS);
    if (session) await closeWithin(session, CLOSE_GRACE_MS);
    await releaseUploadHold(deps, row.id, holdState.until);
  }
}

// ── Load ─────────────────────────────────────────────────────────────────────────────

export interface LoadRequest extends UploadTarget {
  table: unknown;
  options: unknown;
  /** The type the person confirmed for each column. Those not named are inferred. */
  typeOverrides: unknown;
  /**
   * The id of the table this load replaces. Without it the load is of a new table, and if the name
   * already belongs to a loaded table it does not go on (`loadTargetOf`).
   */
  replaces?: unknown;
  signal?: AbortSignal;
  onProgress?: (progress: LoadProgress) => void;
}

export function checkOverrides(value: unknown): Record<string, CommonType> {
  const out: Record<string, CommonType> = {};
  if (value === undefined || value === null) return out;
  if (typeof value !== "object" || Array.isArray(value)) throw invalid("typeOverrides", "invalid");
  const parsed = fileLoadV1Schema.shape.typeOverrides.safeParse(value);
  if (!parsed.success) throw invalid("typeOverrides", "invalid");
  return parsed.data;
}

/**
 * Loads the file into the chosen table. A table that already existed is replaced only if the
 * request says which one (`replaces`); if not, the load does not go on (`table_exists`). On
 * replacing it it does so at once: whoever queries sees the previous one or the new one, never a
 * half one. If the load fails, the previous one stays. Returns the table as it was left.
 */
export async function loadUpload(
  deps: FileDeps,
  actor: Actor,
  input: LoadRequest,
): Promise<LoadedTable> {
  const current = await assertManager(deps.db, actor, input);
  // Loading also asks to see everything there is in the store, the same as the preview. A saved
  // file is a copy of the rows of its table: whoever loaded it on top of another table would read
  // it through an open dataset, and the type they choose for each column says, by the row in which
  // it fails, what values it brings. It goes before opening the file.
  await assertFullConnectionAccess(deps.db, current, input);
  const source = await uploadSourceOf(deps, input);
  const { row, parts, until } = await holdStoredUpload(deps, input);
  const holdState = { until };
  let session: ConnectorSession | undefined;
  let cursor: ResultCursor | undefined;
  let table: string | undefined;
  try {
    table = checkFileTable(input.table);
    const options = assertFieldValues(source.fields, input.options ?? {});
    const typeOverrides = checkOverrides(input.typeOverrides);
    // A file feeds a single table (`file_upload.table_name`). If it already feeds one, it is only
    // loaded again into that one: passing it to another would leave the first without its file, and
    // on removing or replacing the second the file of a table that exists would be deleted (ADR
    // 0040; ADR 0105, revision). Here it is said before reading anything; what decides is the
    // condition of `linkUpload`, inside the load transaction.
    if (row.tableName !== null && row.tableName !== table) throw feedsOtherTable(row.tableName);
    // Before reading the file: a table that already exists is not replaced without saying so.
    const claim = await loadTargetOf(deps, row, table, input.replaces);
    const signal = input.signal ?? new AbortController().signal;
    const settings = deps.registry.get(source.connectorId)?.manifest.settingsVersion ?? 1;

    // One pass over the file is a byte count that starts from zero. With the types already chosen
    // there is only one; if they have to be found out, the first is the analysis.
    let phase: LoadProgress["phase"] = "analyzing";
    let bytes = 0;
    let rows = 0;
    let lastPass = 0;
    const report = () =>
      input.onProgress?.({
        phase,
        bytes: Math.min(bytes, row.sizeBytes),
        total: row.sizeBytes,
        rows,
      });
    const content = contentOf(
      deps,
      row,
      parts,
      (count, pass) => {
        if (pass !== lastPass) {
          lastPass = pass;
          bytes = 0;
        }
        bytes += count;
        report();
      },
      () => renewUploadHold(deps, row.id, holdState),
    );

    ({ session } = await openSource(deps, input, signal));
    report();
    cursor = await readUpload(session, {
      upload: content,
      options,
      typeOverrides,
      // One row more than the cap: that way the store knows it went over, not that it just arrived.
      maxRows: deps.limits.maxRows + 1,
      maxBatchRows: LOAD_BATCH_ROWS,
      signal,
    });
    const reading = cursor;
    phase = "loading";
    async function* batches() {
      for (let batch = await reading.next(); batch !== null; batch = await reading.next()) {
        rows += batch.length;
        report();
        yield batch;
      }
    }
    const load = fileLoadDocument.serialize({
      table,
      settingsVersion: settings,
      options: { ...options },
      typeOverrides,
    });
    // The file is noted in the same transaction in which the table changes and its row is left
    // `ready` (ADR 0105): if the process dies at any point, the table, its row and the file that
    // feeds it say the same, and the cleanup does not see as orphan the file of a table that exists.
    const intoTable = table;
    let replaced: ReplacedUpload[] = [];
    const record = await materialize(deps.db, deps.store, {
      workspaceId: row.workspaceId,
      connectionId: row.connectionId,
      table,
      columns: cursor.columns.map((column) => ({ name: column.name, type: column.type })),
      rows: batches(),
      sourceFingerprint: row.sha256,
      ...claim,
      maxRows: deps.limits.maxRows,
      signal,
      actorId: current.userId,
      ...(deps.now ? { now: deps.now } : {}),
      onReady: async (tx) => {
        replaced = await linkUpload(tx, nowOf(deps), row, intoTable, load);
      },
    });
    // The slow part, with everything already committed: if it fails or the process crashes, the
    // `file_upload_gc` queue, already noted in the same transaction, picks it up.
    await deleteReplacedUploads(deps, replaced);
    return (await tablesOf(deps, row, { id: record.id }))[0] ?? fail();
  } catch (error) {
    if (table !== undefined) await dropEmptyFailure(deps, row, table);
    // Someone started removing the connection while the file was being read (ADR 0056): it no
    // longer exists.
    if (isConnectionDeleting(error)) throw new AppError("not_found", "Connection not found");
    throw error;
  } finally {
    if (cursor) await closeWithin(cursor, CLOSE_GRACE_MS);
    if (session) await closeWithin(session, CLOSE_GRACE_MS);
    await releaseUploadHold(deps, row.id, holdState.until);
  }
}

function fail(): never {
  throw new AppError("internal", "The materialization row is missing");
}

/** An earlier file of the table that stopped feeding it, with the objects it has left to delete. */
interface ReplacedUpload {
  readonly other: UploadRow;
  readonly knownKeys: string[];
}

/**
 * Notes which file feeds the table and releases the previous file of that same table: it can no
 * longer be loaded again with it, and there is no point in keeping its content. The table belongs
 * to the connection (ADR 0064): only the files of this connection are released, never that of
 * another that used the same name.
 *
 * It runs inside the transaction in which the load leaves the row `ready` (`onReady` of
 * `materialize`, ADR 0105), so it only touches the database: the objects of the released files are
 * deleted afterwards, with `deleteReplacedUploads`, and meanwhile their folder is noted in
 * `file_upload_gc`.
 *
 * If the file is no longer there or started being discarded (the upload was taken by this load, so
 * it should not happen), it fails: the whole load is undone, table included. Before, it was skipped
 * and the table was left without its file.
 *
 * A file that already feeds another table is not noted either (`conflict`, `in_use`): the condition
 * goes in the same `update`, with the row taken, so it also holds if another load noted it while
 * this one was reading (ADR 0105, revision). Without it, the other table was left without its file.
 */
async function linkUpload(
  tx: DatabaseExecutor,
  now: Date,
  row: UploadRow,
  table: string,
  load: Record<string, unknown>,
): Promise<ReplacedUpload[]> {
  const others = await tx
    .select()
    .from(fileUpload)
    .where(
      and(
        eq(fileUpload.workspaceId, row.workspaceId),
        eq(fileUpload.connectionId, row.connectionId),
        eq(fileUpload.tableName, table),
        sql`${fileUpload.id} <> ${row.id}`,
      ),
    )
    // With a lock: if another load has just moved one of these files to another table, it waits for
    // it to finish and, with the row read again, it stops counting as this one's (the file of a
    // table that exists is no longer deleted).
    .orderBy(asc(fileUpload.id))
    .for("update");
  const keysByUpload = new Map<string, string[]>();
  if (others.length > 0) {
    const ids = others.map((other) => other.id);
    const otherParts = await tx
      .select({ uploadId: fileUploadPart.uploadId, storageKey: fileUploadPart.storageKey })
      .from(fileUploadPart)
      .where(inArray(fileUploadPart.uploadId, ids));
    for (const part of otherParts) {
      const list = keysByUpload.get(part.uploadId);
      if (list) list.push(part.storageKey);
      else keysByUpload.set(part.uploadId, [part.storageKey]);
    }
    for (const other of others) {
      // If the immediate deletion fails or the process crashes, the queue will pick it up all the
      // same.
      await scheduleFolderGc(tx, other, now);
    }
    await tx.delete(fileUpload).where(inArray(fileUpload.id, ids));
  }
  const [linked] = await tx
    .update(fileUpload)
    .set({ load, tableName: table, cleanupAttempts: 0, cleanupNextAt: null })
    .where(
      and(
        eq(fileUpload.id, row.id),
        isNull(fileUpload.discardingAt),
        or(isNull(fileUpload.tableName), eq(fileUpload.tableName, table)),
      ),
    )
    .returning({ id: fileUpload.id });
  if (linked === undefined) {
    // The `update` already waited for whoever had the row: what is read now is what was left.
    const [found] = await tx
      .select({ tableName: fileUpload.tableName, discardingAt: fileUpload.discardingAt })
      .from(fileUpload)
      .where(eq(fileUpload.id, row.id));
    if (found !== undefined && found.discardingAt === null && found.tableName !== null) {
      throw feedsOtherTable(found.tableName);
    }
    throw notFound();
  }
  return others.map((other) => ({ other, knownKeys: keysByUpload.get(other.id) ?? [] }));
}

/** Deletes the objects of the files the load released, already committed. */
async function deleteReplacedUploads(
  deps: FileDeps,
  replaced: readonly ReplacedUpload[],
): Promise<void> {
  for (const { other, knownKeys } of replaced) {
    try {
      await deleteUploadObjects(deps, other, knownKeys);
      await deps.db
        .delete(fileUploadGc)
        .where(
          and(
            eq(fileUploadGc.kind, "folder"),
            eq(fileUploadGc.target, folderOf(other.workspaceId, other.id)),
          ),
        );
    } catch (error) {
      deps.logger.warn("file_upload.cleanup_failed", { uploadId: other.id, error });
    }
  }
}

/**
 * A first load that failed does not leave an empty table in sight: the error already reached
 * whoever loaded. If the table had data from before, it stays as it is, with its error.
 */
export async function dropEmptyFailure(
  deps: Pick<FileDeps, "db" | "store" | "logger">,
  owner: { workspaceId: string; connectionId: string },
  table: string,
): Promise<void> {
  try {
    const [stub] = await deps.db
      .select()
      .from(materialization)
      .where(
        and(
          eq(materialization.workspaceId, owner.workspaceId),
          eq(materialization.connectionId, owner.connectionId),
          eq(materialization.tableName, table),
          eq(materialization.status, "failed"),
          sql`${materialization.columns} is null`,
        ),
      );
    if (!stub) return;
    await removeMaterialization(deps.db, deps.store, {
      workspaceId: owner.workspaceId,
      materializationId: stub.id,
      actorId: null,
    });
  } catch (error) {
    deps.logger.warn("materialization.cleanup_failed", { table, error });
  }
}

// ── What is loaded ─────────────────────────────────────────────────────────────────

function loadOf(raw: unknown): FileLoad | null {
  if (raw === null || raw === undefined) return null;
  try {
    return fileLoadDocument.parse(raw).value;
  } catch {
    return null;
  }
}

function resourceOf(raw: unknown): ResourceLoad | null {
  if (raw === null || raw === undefined) return null;
  try {
    return resourceLoadDocument.parse(raw).value;
  } catch {
    return null;
  }
}

function errorOf(raw: unknown): LoadedTable["error"] {
  if (raw === null || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const source =
    value.source !== null && typeof value.source === "object"
      ? (value.source as Record<string, unknown>)
      : null;
  return {
    code: typeof value.code === "string" ? value.code : "internal",
    reason: typeof value.reason === "string" ? value.reason : null,
    errorClass: typeof source?.errorClass === "string" ? source.errorClass : null,
  };
}

/**
 * The options of a saved load, as today's connector understands them. The screen proposes them on
 * loading again and sends them again: without converting them, what was saved before would be read
 * with the new rules (ADR 0238). If they cannot be converted, they are not proposed.
 */
function loadForToday<T extends { settingsVersion: number; options: Record<string, unknown> }>(
  connector: AnyConnector | undefined,
  load: T | null,
): T | null {
  if (load === null || connector === undefined) return null;
  try {
    const options = readStoredResourceOptions(connector, {
      settingsVersion: load.settingsVersion,
      values: load.options,
    });
    return {
      ...load,
      settingsVersion: connector.manifest.settingsVersion,
      options: { ...options },
    };
  } catch {
    return null;
  }
}

export async function tablesOf(
  deps: Pick<FileDeps, "db" | "registry">,
  target: Target,
  filter: { id?: string } = {},
): Promise<LoadedTable[]> {
  const rows = await deps.db
    .select()
    .from(materialization)
    .where(
      and(
        eq(materialization.workspaceId, target.workspaceId),
        eq(materialization.connectionId, target.connectionId),
        ...(filter.id === undefined ? [] : [eq(materialization.id, filter.id)]),
      ),
    )
    .orderBy(asc(sql`lower(${materialization.tableName})`), asc(materialization.id));
  const uploads = await deps.db
    .select()
    .from(fileUpload)
    .where(
      and(
        eq(fileUpload.workspaceId, target.workspaceId),
        eq(fileUpload.connectionId, target.connectionId),
      ),
    );
  const byTable = new Map(uploads.flatMap((u) => (u.tableName === null ? [] : [[u.tableName, u]])));
  const [source] = await deps.db
    .select({ connectorId: connection.connectorId })
    .from(connection)
    .where(
      and(eq(connection.workspaceId, target.workspaceId), eq(connection.id, target.connectionId)),
    )
    .limit(1);
  const connector = source === undefined ? undefined : deps.registry.get(source.connectorId);
  return rows.map((row) => {
    const upload = byTable.get(row.tableName);
    const stored = row.columns as { columns?: LoadedTable["columns"] } | null;
    return {
      id: row.id,
      table: row.tableName,
      status: row.status,
      rowCount: row.rowCount,
      columns: stored?.columns ?? [],
      refreshedAt: row.refreshedAt,
      resource: loadForToday(connector, resourceOf(row.resourceLoad)),
      upload: upload
        ? {
            id: upload.id,
            fileName: upload.fileName,
            size: upload.sizeBytes,
            load: loadForToday(connector, loadOf(upload.load)),
          }
        : null,
      error: row.status === "failed" ? errorOf(row.error) : null,
    };
  });
}

/** The tables loaded from the connection and the files that are waiting. */
export async function listFiles(
  deps: FileDeps,
  actor: Actor,
  target: Target,
): Promise<FilesOverview> {
  await assertManager(deps.db, actor, target);
  await uploadSourceOf(deps, target);
  const tables = await tablesOf(deps, target);
  const pending = await deps.db
    .select()
    .from(fileUpload)
    .where(
      and(
        eq(fileUpload.workspaceId, target.workspaceId),
        eq(fileUpload.connectionId, target.connectionId),
        sql`${fileUpload.tableName} is null`,
        isNull(fileUpload.discardingAt),
      ),
    )
    .orderBy(desc(fileUpload.createdAt));
  return {
    tables,
    pending: pending.map(viewOf),
    limits: {
      maxUploadBytes: deps.limits.maxUploadBytes,
      maxRows: deps.limits.maxRows,
      partBytes: UPLOAD_PART_BYTES,
    },
  };
}

// ── Remove ─────────────────────────────────────────────────────────────────────────────

/** Discards an uploaded file that was not loaded. One that feeds a table goes with it. */
export async function discardUpload(
  deps: FileDeps,
  actor: Actor,
  input: UploadTarget,
): Promise<void> {
  const current = await assertManager(deps.db, actor, input);
  const now = nowOf(deps);
  const claimId = uuidv7();
  const claimUntil = new Date(now.getTime() + UPLOAD_SWEEP_CLAIM_MS);
  // Short transaction 1: marks the row "being discarded" so that no new operation enters.
  const { row, knownKeys } = await deps.db.transaction(async (tx) => {
    const found = await findUpload(tx, input, true);
    if (found.discardingAt !== null) throw notFound();
    if (found.tableName !== null) {
      throw new AppError("conflict", "The file feeds a table: remove the table instead", {
        details: { reason: "in_use", table: found.tableName },
      });
    }
    if (hasActiveLease(found, now)) {
      throw new AppError("conflict", "The file is currently in use", {
        details: { reason: "loading" },
      });
    }
    const [updated] = await tx
      .update(fileUpload)
      .set({
        discardingAt: now,
        claimId,
        claimUntil,
        leaseCount: 0,
        leaseUntil: null,
      })
      .where(eq(fileUpload.id, found.id))
      .returning();
    const parts = await tx
      .select({ storageKey: fileUploadPart.storageKey })
      .from(fileUploadPart)
      .where(eq(fileUploadPart.uploadId, found.id));
    return { row: updated ?? found, knownKeys: parts.map((part) => part.storageKey) };
  });

  // Deletes all the chunks and the whole folder outside a transaction. If it fails, it releases
  // only the claim: the `discarding_at` mark stays so that the cleanup finishes the deletion.
  try {
    await deleteUploadObjects(deps, row, knownKeys);
  } catch (error) {
    await releaseSweepClaim(deps, row.id, claimId);
    throw error;
  }

  // Short transaction 2: deletes the row (cascade to `file_upload_part`), schedules the late check
  // of the folder and leaves the audit.
  await deps.db.transaction(async (tx) => {
    const gone = await tx
      .delete(fileUpload)
      .where(and(eq(fileUpload.id, row.id), eq(fileUpload.claimId, claimId)))
      .returning({ id: fileUpload.id });
    if (gone.length === 0) return;
    await scheduleFolderGc(tx, row, new Date(now.getTime() + UPLOAD_ORPHAN_GRACE_MS));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: current.userId,
      action: "file_upload.deleted",
      entityType: "file_upload",
      entityId: row.id,
      before: { connectionId: row.connectionId, fileName: row.fileName, size: row.sizeBytes },
    });
  });
}

/**
 * Removes an upload: marks it "being discarded", deletes its objects outside a transaction and then
 * its row. It can be repeated: if something is cut, what is left stays marked and the next attempt
 * finishes it. `actorId` is whoever asked for it, or `null` if the queue finishes it.
 */
async function deleteUpload(
  deps: Pick<FileDeps, "db" | "files" | "logger" | "now">,
  actorId: string | null,
  row: Pick<UploadRow, "id">,
  guard?: (tx: DatabaseExecutor, found: UploadRow) => Promise<void>,
): Promise<void> {
  const now = nowOf(deps);
  const claimId = uuidv7();
  const claimUntil = new Date(now.getTime() + UPLOAD_SWEEP_CLAIM_MS);
  const claimed = await deps.db.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(fileUpload)
      .where(eq(fileUpload.id, row.id))
      .for("update");
    if (!found) return undefined;
    // A condition of the caller, looked at with the row already taken: if it fails, nothing is
    // marked.
    if (guard) await guard(tx, found);
    const [updated] = await tx
      .update(fileUpload)
      .set({
        discardingAt: found.discardingAt ?? now,
        claimId,
        claimUntil,
        leaseCount: 0,
        leaseUntil: null,
      })
      .where(eq(fileUpload.id, found.id))
      .returning();
    const parts = await tx
      .select({ storageKey: fileUploadPart.storageKey })
      .from(fileUploadPart)
      .where(eq(fileUploadPart.uploadId, found.id));
    return { row: updated ?? found, knownKeys: parts.map((part) => part.storageKey) };
  });
  if (!claimed) return;
  try {
    await deleteUploadObjects(deps, claimed.row, claimed.knownKeys);
  } catch (error) {
    await releaseSweepClaim(deps, claimed.row.id, claimId);
    throw error;
  }
  await deps.db.transaction(async (tx) => {
    const gone = await tx
      .delete(fileUpload)
      .where(and(eq(fileUpload.id, claimed.row.id), eq(fileUpload.claimId, claimId)))
      .returning({ id: fileUpload.id });
    if (gone.length === 0) return;
    await scheduleFolderGc(tx, claimed.row, new Date(now.getTime() + UPLOAD_ORPHAN_GRACE_MS));
    await recordAudit(tx, {
      workspaceId: claimed.row.workspaceId,
      actorId,
      action: "file_upload.deleted",
      entityType: "file_upload",
      entityId: claimed.row.id,
      before: {
        connectionId: claimed.row.connectionId,
        fileName: claimed.row.fileName,
        size: claimed.row.sizeBytes,
      },
    });
  });
}

/** Removes a loaded table from the store, with the file that fed it if there is one. */
export async function removeTable(
  deps: FileDeps,
  actor: Actor,
  input: Target & { materializationId: string },
): Promise<void> {
  const current = await assertManager(deps.db, actor, input);
  // A connection being removed (ADR 0056) no longer shows or removes tables on its own. It serves
  // every connection that keeps tables in the store, not only file ones (ADR 0091).
  await storeSourceOf(deps, input);
  if (!isUuid(input.materializationId)) throw new AppError("not_found", "Table not found");
  const [row] = await deps.db
    .select()
    .from(materialization)
    .where(
      and(
        eq(materialization.id, input.materializationId),
        eq(materialization.workspaceId, input.workspaceId),
        eq(materialization.connectionId, input.connectionId),
      ),
    );
  if (!row) throw new AppError("not_found", "Table not found");
  const tableName = row.tableName;
  let fed: UploadRow[] = [];
  await removeMaterialization(deps.db, deps.store, {
    workspaceId: input.workspaceId,
    materializationId: row.id,
    actorId: current.userId,
    ...(deps.now ? { now: deps.now } : {}),
    // In the same transaction in which the table and its row go (ADR 0105, revision): if the
    // process dies at any point, either nothing was removed, or the table is no longer there and
    // its files are already being discarded, where the cleanup finishes them.
    onRemoved: async (tx) => {
      fed = await releaseTableUploads(tx, nowOf(deps), input, tableName);
    },
  });
  // The slow part, with everything already committed. If it fails or the process crashes, the
  // cleanup resumes it.
  for (const upload of fed) await deleteUpload(deps, current.userId, upload);
}

/**
 * Releases the files that fed a table being removed: they stop naming it and are left "being
 * discarded". It runs inside the removal transaction (`onRemoved` of `removeMaterialization`, ADR
 * 0105, revision), so it only touches the database. From the moment it is committed, no preview or
 * load takes them, and the cleanup (`sweepStaleUploads`) finishes deleting them if whoever removed
 * the table does not get to do it. Before, they were looked for after the removal, at another time:
 * if the process died in between, or the file store did not respond, they were left with the name
 * of a table that no longer exists, with nobody showing or collecting them.
 *
 * They are those of this connection: that of another with the same table name is not touched (ADR
 * 0064).
 */
async function releaseTableUploads(
  tx: DatabaseExecutor,
  now: Date,
  target: Target,
  table: string,
): Promise<UploadRow[]> {
  return tx
    .update(fileUpload)
    .set({
      tableName: null,
      load: null,
      discardingAt: sql`coalesce(${fileUpload.discardingAt}, ${now.toISOString()}::timestamptz)`,
      leaseCount: 0,
      leaseUntil: null,
    })
    .where(
      and(
        eq(fileUpload.workspaceId, target.workspaceId),
        eq(fileUpload.connectionId, target.connectionId),
        eq(fileUpload.tableName, table),
      ),
    )
    .returning();
}

/**
 * What a file connection leaves in the installation: its tables in the store and its uploaded
 * files. The deletion of the connection calls it (ADR 0056) when it is already marked "being
 * deleted": from there nothing new can hang a table, an upload or a dataset on it, and this runs
 * outside any transaction.
 *
 * It can be repeated without error, halfway or whole: an already removed table is skipped, removing
 * a table that does not exist in the store does not fail, and each upload goes through the same
 * discard path (mark, objects, row) that resumes from where it was cut. Two passes at once do not
 * get in each other's way either: each step is idempotent and the claim of an upload is won by the
 * last one to arrive.
 */
export async function removeConnectionFiles(
  deps: Pick<FileDeps, "db" | "files" | "store" | "logger" | "now">,
  target: Target & { actorId: string | null },
): Promise<void> {
  // In name order: if something cuts the walk, what got to be removed is always the same.
  const tables = await deps.db
    .select({ id: materialization.id })
    .from(materialization)
    .where(
      and(
        eq(materialization.workspaceId, target.workspaceId),
        eq(materialization.connectionId, target.connectionId),
      ),
    )
    .orderBy(asc(materialization.tableName));
  for (const table of tables) {
    try {
      await removeMaterialization(deps.db, deps.store, {
        workspaceId: target.workspaceId,
        materializationId: table.id,
        actorId: target.actorId,
      });
    } catch (error) {
      // Another pass already removed it (that one got "not found", and this one, if it got to
      // remove the table but not the row, "loading"): what was wanted is already done.
      if (isAppError(error) && ["not_found", "conflict"].includes(error.code)) {
        const [left] = await deps.db
          .select({ id: materialization.id })
          .from(materialization)
          .where(eq(materialization.id, table.id));
        if (left === undefined) continue;
      }
      throw error;
    }
  }
  const uploads = await deps.db
    .select({ id: fileUpload.id })
    .from(fileUpload)
    .where(
      and(
        eq(fileUpload.workspaceId, target.workspaceId),
        eq(fileUpload.connectionId, target.connectionId),
      ),
    )
    .orderBy(asc(fileUpload.id));
  for (const upload of uploads) await deleteUpload(deps, target.actorId, upload);
}
