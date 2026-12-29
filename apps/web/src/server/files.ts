/**
 * Archivos que sube una persona para consultarlos con SQL (tarea 17 de F1, ADR 0040), del lado de
 * la app. Un conector de la familia de archivos lee el contenido; la app lo guarda, lo carga al
 * almacén de materialización y lleva la cuenta.
 *
 * El camino de un archivo:
 * 1. `startUpload`: se anuncia el nombre y el tamaño. La app dice en cuántos trozos se sube.
 * 2. `putPart`: cada trozo en su petición, a lo más del tamaño dicho. Nunca hay un archivo entero
 *    en memoria, y así también sirve donde una petición no puede ser grande.
 * 3. `completeUpload`: se comprueba que estén todos y que el tamaño calce, y se calcula la huella.
 * 4. `previewUpload`: las columnas con el tipo que infiere el conector, las primeras filas y lo
 *    que haya que corregir. Se puede pedir otra vez con otras opciones.
 * 5. `loadUpload`: la persona confirma el nombre de la tabla, las opciones y los tipos, y las
 *    filas pasan del archivo al almacén (`materialize`, ADR 0033), con su avance.
 *
 * Todo pide `connection.manage`: quien sube un archivo a una conexión la administra. Lo que se
 * consulta después pasa por el motor (`runQuery`) y su decisión de acceso. Lo que abre el
 * contenido de un archivo (la vista previa, que devuelve filas, y la carga, que las copia a una
 * tabla y dice en qué fila falla) pide además ver todo lo que hay en el almacén
 * (`assertFullConnectionAccess`, ADR 0032): administrar conexiones no exime de las políticas de
 * acceso.
 *
 * Los trozos viven en el almacén de archivos de la instalación (`uploads/<espacio>/<subida>/`) y
 * la cuenta en `file_upload`. Una subida que no se terminó o no se cargó se borra a las 24 horas,
 * al subir otro archivo a la misma conexión.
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

/** El tamaño de cada trozo con que se sube un archivo. */
export const UPLOAD_PART_BYTES = 4 * 1024 * 1024;
/** Cuánto vive una subida que no se terminó o no se cargó. */
export const UPLOAD_STALE_MS = 24 * 60 * 60 * 1000;
/** Plazo de gracia antes de recolectar objetos no anotados o volver a revisar una carpeta. */
export const UPLOAD_ORPHAN_GRACE_MS = 15 * 60 * 1000;
/** Plazo del reclamo temporal mientras la limpieza borra objetos fuera de transacción. */
export const UPLOAD_SWEEP_CLAIM_MS = 10 * 60 * 1000;
/** Espera base tras fallar al borrar los trozos de una subida vencida (duplica hasta el tope). */
export const UPLOAD_CLEANUP_BACKOFF_BASE_MS = 2 * 60 * 60 * 1000;
/** Tope de espera entre reintentos de limpieza de una subida que falla al borrar. */
export const UPLOAD_CLEANUP_BACKOFF_MAX_MS = 24 * 60 * 60 * 1000;
/** Desde cuántas fallas seguidas la limpieza pasa de aviso (`warn`) a error (`error`). */
export const UPLOAD_CLEANUP_ERROR_THRESHOLD = 3;
/** Las filas que muestra la vista previa. */
export const PREVIEW_ROWS = 20;
/** Lo más largo que la vista previa muestra de un valor de texto. Lo que sigue se recorta. */
export const PREVIEW_CELL_CHARS = 500;
/** Filas por lote al cargar: lo que el almacén recibe de una vez. */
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
    /** El archivo más grande que se acepta, en bytes. */
    maxUploadBytes: number;
    /** Las filas más que puede tener una tabla cargada. */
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

// ── Lo que sale de aquí ────────────────────────────────────────────────────────────────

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
  /** El nombre de tabla que se propone, a partir del nombre del archivo. */
  suggestedTable: string;
  columns: PreviewColumn[];
  rows: Row[];
  /** Las opciones con que se leyó, con sus valores por defecto. */
  options: FieldValues;
}

export interface LoadedTable {
  id: string;
  table: string;
  status: "loading" | "ready" | "failed";
  rowCount: number | null;
  columns: { name: string; type: CommonType; sourceType: string }[];
  refreshedAt: Date | null;
  /** El archivo con que se cargó, si todavía está. */
  upload: { id: string; fileName: string; size: number; load: FileLoad | null } | null;
  /**
   * Cómo se leyó de su fuente, si la tabla se cargó desde un recurso del conector y se puede
   * refrescar a mano (ADR 0091). Las opciones no son secretas: los secretos de la conexión no
   * viajan aquí.
   */
  resource: ResourceLoad | null;
  /** Por qué falló la última carga, si falló. Solo el código y el motivo. */
  error: { code: string; reason: string | null; errorClass: string | null } | null;
}

export interface FilesOverview {
  tables: LoadedTable[];
  /** Archivos subidos que todavía no se cargaron en ninguna tabla. */
  pending: UploadView[];
  limits: { maxUploadBytes: number; maxRows: number; partBytes: number };
}

export interface LoadProgress {
  /** `analyzing`: mirando el archivo para saber de qué tipo es cada columna. */
  phase: "analyzing" | "loading";
  /** Lo que se ha leído del archivo en esta pasada, y lo que pesa. */
  bytes: number;
  total: number;
  /** Las filas que ya pasaron al almacén. */
  rows: number;
}

// ── Pequeñas ayudas ────────────────────────────────────────────────────────────────────

const notFound = () => new AppError("not_found", "Upload not found");

/** El archivo ya alimenta otra tabla: no se carga en una segunda (ADR 0105, revisión). */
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
/** Clave nueva e inmutable para cada escritura de trozo: nunca pisa un objeto ya guardado. */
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

/** Vuelve a leer a quien pide y comprueba que puede administrar conexiones. */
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
  /** Lo que el conector declara de sus subidas: extensiones, y cuáles son texto (ADR 0100). */
  upload: UploadDeclaration;
  fields: Parameters<typeof assertFieldValues>[0];
}

/**
 * La conexión del espacio, si su conector copia sus filas al almacén de materialización (todo
 * conector que no es de la familia SQL). Una que se está quitando (ADR 0056) no existe para nadie.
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
        // Una conexión que se está quitando (ADR 0056) ya no recibe archivos ni cargas.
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

/** La conexión del espacio, si su conector lee archivos que se suben. */
async function uploadSourceOf(deps: FileDeps, target: Target): Promise<UploadSource> {
  const source = await storeSourceOf(deps, target).catch((error: unknown) => {
    // Una conexión de SQL no recibe archivos: el motivo es el de siempre.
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

/** Espera progresiva para reintentar una subida que falló al limpiarse (2h, 4h, 8h, 16h, 24h). */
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

/** Intenta borrar de inmediato un objeto pendiente y quitar su entrada de `file_upload_gc`. */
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
    // Si falla aquí, la entrada sigue en `file_upload_gc` para que la limpieza lo reintente.
    deps.logger.warn("file_upload.object_delete_deferred", { storageKey, error });
  }
}

/** Suelta el reclamo temporal de borrado de una subida si todavía nos pertenece. */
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

/** El nombre de una tabla que se escribe sin comillas: minúsculas, dígitos y guion bajo. */
const TABLE_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * Palabras que SQL reserva: escritas sin comillas en una consulta no nombran una tabla. Unas dan
 * un error (`order`, `select`) y otras, peor, devuelven otra cosa sin avisar (`user`,
 * `current_date`). Una prueba compara la lista con las que reserva la base del almacén.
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

/** Un nombre que se escribe sin comillas pero no sirve tal cual: lo reserva SQL o el sistema. */
const needsPrefix = (name: string) =>
  /^[0-9]/.test(name) || name.startsWith("pg_") || RESERVED_WORDS.has(name);

/** Un nombre de tabla para el archivo `Ventas del mes.csv`: `ventas_del_mes`. */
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
  // Un número al comienzo, el catálogo del sistema (se busca antes que las tablas de la conexión)
  // o una palabra reservada: con un prefijo sirve. El largo se recorta después de ponerlo.
  return needsPrefix(plain) ? `t_${plain}`.slice(0, MATERIALIZATION_NAME_MAX_BYTES) : plain;
}

/** Revisa el nombre de la tabla que se escribe en una consulta. */
export function checkFileTable(table: unknown): string {
  if (
    typeof table !== "string" ||
    table.length === 0 ||
    Buffer.byteLength(table, "utf8") > MATERIALIZATION_NAME_MAX_BYTES
  ) {
    throw invalid("table", "invalid_name");
  }
  // `pg_`: el catálogo del sistema se busca antes que las tablas de la conexión.
  if (!TABLE_NAME.test(table) || table.startsWith("pg_")) throw invalid("table", "invalid_name");
  if (RESERVED_WORDS.has(table)) throw invalid("table", "reserved_name");
  return table;
}

/**
 * Qué tabla dice la petición que reemplaza, y qué se le pide entonces a `materialize`. Cargar con
 * el nombre de una tabla que ya existe no la reemplaza por coincidir: la petición tiene que decir
 * cuál reemplaza (`replaces`, su id). Si no, la tabla y cómo se cargó se irían sin aviso.
 *
 * - Sin `replaces`, la carga es de una tabla nueva. Si la conexión ya tiene una cargada con ese
 *   nombre, `conflict` con motivo `table_exists` y cuál es (`tableId`): la pantalla ofrece
 *   reemplazarla o elegir otro nombre.
 * - Con `replaces`, esa tabla tiene que existir en la conexión (`not_found`) y llamarse así: una
 *   carga no le cambia el nombre a una tabla.
 *
 * Se revisa aquí, antes de leer nada de la fuente, y `materialize` lo vuelve a comprobar al tomar
 * el nombre, con la fila bloqueada: entre las dos cosas otra carga pudo crear la tabla o quitarla.
 * Lo usan la carga de un archivo y la de un recurso (ADR 0091, revisión).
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
    // Una fila que nunca terminó una carga no tiene tabla que perder.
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

// ── Subir ──────────────────────────────────────────────────────────────────────────────

/**
 * Borra todos los objetos de una subida del almacén de archivos: los anotados en `file_upload_part`
 * y cualquier otro que exista dentro de la carpeta `uploads/<espacio>/<subida>/`.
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

/** Cuántas subidas vencidas quita la cola en una vuelta. Lo que quede, lo toma la hora siguiente. */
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
      // Ya marcada "en descarte" (por ejemplo un descarte o barrido cortado a mitad): se retoma.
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
 * Recoge las entradas vencidas de `file_upload_gc` (objetos huérfanos de `putPart` caídos o
 * reemplazados, y revisión puntual de la carpeta de subidas cerradas o borradas) sin listar nunca
 * la raíz `uploads/`.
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
        // Solo se borra si ninguna fila de `file_upload_part` apunta a esta clave.
        const [referenced] = await deps.db
          .select({ storageKey: fileUploadPart.storageKey })
          .from(fileUploadPart)
          .where(eq(fileUploadPart.storageKey, entry.target));
        if (!referenced) {
          await deps.files.delete(entry.target);
        }
      } else {
        // Carpeta puntual de una subida ya cerrada (`stored`) o ya borrada: se borra todo lo que
        // no esté vigente en `file_upload_part`.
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
 * Quita, en todos los espacios, las subidas que no se terminaron o no se cargaron y ya vencieron
 * (tarea 19 de F1, ADR 0043; endurecido en otro pendiente, ADR 0052): marca la subida como "en
 * descarte" en una transacción corta, borra toda su carpeta fuera de transacción, borra las filas
 * en otra transacción corta y anota `file_upload.expired`. También procesa las entradas vencidas
 * de `file_upload_gc`. `batchSize` cambia cuántas subidas toma la vuelta (por defecto
 * `UPLOAD_SWEEP_BATCH`): lo usan las pruebas para ver qué pasa cuando hay más vencidas que un
 * lote sin tener que crear cientos.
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

      // Borra los trozos conocidos y toda la carpeta fuera de toda transacción de la base.
      await deleteUploadObjects(deps, claimed.row, claimed.knownKeys);

      const sweptRow = claimed.row;
      const swept = await deps.db.transaction(async (tx) => {
        const gone = await tx
          .delete(fileUpload)
          .where(and(eq(fileUpload.id, sweptRow.id), eq(fileUpload.claimId, claimId)))
          .returning({ id: fileUpload.id });
        if (gone.length === 0) return false;
        // Revisa la carpeta una vez más pasado el plazo de gracia por si un `putPart` tardío
        // murió justo después de escribir.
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

/** Anuncia un archivo que se va a subir. Dice en cuántos trozos y de qué tamaño. */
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
      // Empezaron a quitar la conexión justo después de comprobarla (ADR 0056).
      if (isConnectionDeleting(error)) throw new AppError("not_found", "Connection not found");
      throw error;
    });
  return { upload: viewOf(created) };
}

/** El tamaño que tiene que tener el trozo `index` de una subida. */
function partSizeOf(row: UploadRow, index: number): number {
  return index === row.partCount - 1
    ? row.sizeBytes - row.partSize * (row.partCount - 1)
    : row.partSize;
}

/** Guarda un trozo en una clave nueva e inmutable y la anota en `file_upload_part`. */
export async function putPart(
  deps: FileDeps,
  actor: Actor,
  input: UploadTarget & { index: number; body: Uint8Array },
): Promise<void> {
  await assertManager(deps.db, actor, input);
  const now = nowOf(deps);
  // 1. Comprobación previa sin candados y registro en `file_upload_gc`: si el proceso muere
  //    después de `files.put` y antes de anotar el trozo, la cola de recolección lo borra.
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

  // 2. Escritura al almacén de archivos fuera de toda transacción, a una clave que nunca se pisa.
  try {
    await deps.files.put(key, input.body);
  } catch (error) {
    await deleteGcObjectNow(deps, key);
    throw error;
  }

  // 3. Transacción corta: toma la fila de la subida, comprueba que sigue abierta y que nuestra
  //    reserva en `file_upload_gc` sigue libre (no venció ni fue reclamada por la recolección), y
  //    anota la clave vigente en `file_upload_part`.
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

  // 4. Borrado inmediato fuera de transacción (objeto propio si se rechazó, o el viejo si se
  //    reemplazó). Si falla o el proceso muere, la entrada en `file_upload_gc` lo recoge después.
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
 * Quita una subida que no se puede completar y responde con el motivo (`reason`): su comienzo no
 * es texto, o su conector ya no acepta su extensión. Solo la quita si sigue abierta y con los
 * mismos trozos que se miraron: un `putPart` que los cambió entre medio es un conflicto, no un
 * descarte. Si el almacén de objetos no responde, la subida queda marcada "en descarte" (nunca
 * como válida) y la limpieza termina el borrado; el motivo se responde igual.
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

/** Cierra la subida: están todos los trozos, el tamaño calza y se calcula la huella. */
export async function completeUpload(
  deps: FileDeps,
  actor: Actor,
  input: UploadTarget,
): Promise<UploadStart> {
  const current = await assertManager(deps.db, actor, input);
  const source = await uploadSourceOf(deps, input);
  // 1. Transacción corta: lee la subida y la lista vigente de trozos en `file_upload_part`.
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

  // Qué es el archivo para su conector, según lo que declara hoy (ADR 0100). La subida pudo
  // empezar con otra versión del conector: si la de hoy ya no acepta su extensión, nadie la va a
  // poder leer, y se quita como una que no es texto.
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

  // 2. Cálculo de la huella fuera de toda transacción, leyendo exactamente esas claves inmutables.
  const hash = createHash("sha256");
  const head = new HeadCollector();
  for (let index = 0; index < row.partCount; index += 1) {
    const part = byIndex.get(index);
    if (!part) throw invalid("parts", "missing", "parts_missing");
    const bytes = await deps.files.get(part.storageKey);
    if (bytes === undefined) {
      // Un `putPart` concurrente pudo reemplazar este trozo y borrar el objeto viejo, o la
      // limpieza descartó la subida: comprobamos cuál fue el caso.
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

  // Si el conector declara texto su extensión, el comienzo tiene que ser texto en alguna de las
  // codificaciones que declara (ADR 0079 y 0100). Si no, la subida se quita entera,
  // con sus trozos, y quien la hizo recibe el motivo. Lo que no declara texto (un libro de
  // cálculo) no se revisa aquí: queda a cargo del conector, al leerlo.
  if (uploadKind.text && !looksLikeText(head.head(), uploadKind.encodings)) {
    return rejectUpload(deps, current.userId, row, parts, notText());
  }

  // 3. Transacción corta: cierra la subida solo si sigue abierta y la lista de trozos no cambió.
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
    // Programa una revisión puntual de la carpeta para recoger cualquier objeto no anotado que
    // haya dejado un proceso caído entre `files.put` y su transacción de anotación.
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

// ── Leer lo subido ─────────────────────────────────────────────────────────────────────

interface StoredPartRef {
  partIndex: number;
  storageKey: string;
}

/** Lo subido como lo lee un conector, por trozos desde `file_upload_part`. */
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
 * Toma una subida ya cerrada (`stored`) en una transacción corta, deja una marca compartida con
 * vencimiento (`lease_until`) y lee sus trozos vigentes de `file_upload_part`. Si la limpieza o
 * el descarte ya marcaron `discarding_at`, falla limpio con `not_found`.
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

/** Renueva `lease_until` si una lectura larga se acerca a la mitad del plazo. */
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
 * Suelta una marca compartida tomada por `putPart`, `previewUpload` o `loadUpload`. Si la marca
 * ya venció no descuenta, para no restar del contador de una operación nueva que haya reiniciado
 * el plazo tras el vencimiento.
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
    // Si la base falla al soltar, la marca vence sola al cumplirse `lease_until`.
    deps.logger.warn("file_upload.lease_release_failed", { uploadId, error });
  }
}

/** Abre una sesión del conector de la conexión, con el plazo de quien llama. */
async function openSource(deps: FileDeps, target: Target, signal: AbortSignal) {
  return openConnectionSession(
    { ...deps, log: deps.logger },
    { workspaceId: target.workspaceId, connectionId: target.connectionId, signal },
  );
}

/** Lo que el conector lee de un archivo, con las opciones ya revisadas contra sus campos. */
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
 * Un valor de la vista previa: un texto más largo que el tope se corta y lo dice con `…`. Un objeto
 * o una lista (una columna JSON) se mide por su texto, y si pasa el tope viaja como ese texto
 * cortado.
 */
export function clipForPreview(value: Row[number]): Row[number] {
  const text = typeof value === "object" && value !== null ? JSON.stringify(value) : value;
  return typeof text === "string" && text.length > PREVIEW_CELL_CHARS
    ? `${text.slice(0, PREVIEW_CELL_CHARS)}…`
    : value;
}

/**
 * Lo que saldría al cargar el archivo con estas opciones: las columnas con su tipo (inferido
 * mirando todo el archivo) y las primeras filas, con los valores muy largos recortados.
 */
export async function previewUpload(
  deps: FileDeps,
  actor: Actor,
  input: UploadTarget & { options: unknown; signal?: AbortSignal },
): Promise<Preview> {
  const current = await assertManager(deps.db, actor, input);
  // La vista previa muestra filas del archivo. Una tabla cargada de otro archivo puede tener una
  // política de acceso (ADR 0032), y quien administra conexiones no está exento de ella: se pide
  // ver todo lo que hay en el almacén, igual que para el SQL libre.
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
      // Es una muestra: un valor de un mega se recorta, no viaja entero al navegador.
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

// ── Cargar ─────────────────────────────────────────────────────────────────────────────

export interface LoadRequest extends UploadTarget {
  table: unknown;
  options: unknown;
  /** El tipo que la persona confirmó para cada columna. Las que no se nombran se infieren. */
  typeOverrides: unknown;
  /**
   * El id de la tabla que esta carga reemplaza. Sin él la carga es de una tabla nueva, y si el
   * nombre ya es de una tabla cargada no sigue (`loadTargetOf`).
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
 * Carga el archivo en la tabla que se eligió. Una tabla que ya existía se reemplaza solo si la
 * petición dice cuál (`replaces`); si no, la carga no sigue (`table_exists`). Al reemplazarla lo
 * hace de una vez: quien consulta ve la anterior o la nueva, nunca una a medias. Si la carga
 * falla, la anterior queda. Devuelve la tabla como quedó.
 */
export async function loadUpload(
  deps: FileDeps,
  actor: Actor,
  input: LoadRequest,
): Promise<LoadedTable> {
  const current = await assertManager(deps.db, actor, input);
  // Cargar también pide ver todo lo que hay en el almacén, igual que la vista previa. Un archivo
  // guardado es una copia de las filas de su tabla: quien lo cargara encima de otra tabla lo
  // leería por un dataset abierto, y el tipo que elige para cada columna dice, por la fila en
  // que falla, qué valores trae. Va antes de abrir el archivo.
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
    // Un archivo alimenta una sola tabla (`file_upload.table_name`). Si ya alimenta una, solo se
    // vuelve a cargar en esa: pasarlo a otra dejaría a la primera sin su archivo, y al quitar o
    // reemplazar la segunda se borraría el archivo de una tabla que existe (ADR 0040; ADR 0105,
    // revisión). Aquí se dice antes de leer nada; lo que decide es la condición de `linkUpload`,
    // dentro de la transacción de la carga.
    if (row.tableName !== null && row.tableName !== table) throw feedsOtherTable(row.tableName);
    // Antes de leer el archivo: una tabla que ya existe no se reemplaza sin decirlo.
    const claim = await loadTargetOf(deps, row, table, input.replaces);
    const signal = input.signal ?? new AbortController().signal;
    const settings = deps.registry.get(source.connectorId)?.manifest.settingsVersion ?? 1;

    // Una pasada por el archivo es una cuenta de bytes que parte de cero. Con los tipos ya
    // elegidos hay una sola; si hay que averiguarlos, la primera es el análisis.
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
      // Una fila más que el tope: así el almacén sabe que se pasó, no que justo llegó.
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
    // El archivo se anota en la misma transacción en que la tabla cambia y su fila queda `ready`
    // (ADR 0105): si el proceso muere en cualquier punto, la tabla, su fila y el archivo que la
    // alimenta dicen lo mismo, y la limpieza no ve como huérfano al archivo de una tabla que existe.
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
    // Lo lento, ya con todo confirmado: si falla o el proceso cae, la cola de `file_upload_gc`,
    // que ya quedó anotada en la misma transacción, lo recoge.
    await deleteReplacedUploads(deps, replaced);
    return (await tablesOf(deps, row, { id: record.id }))[0] ?? fail();
  } catch (error) {
    if (table !== undefined) await dropEmptyFailure(deps, row, table);
    // Empezaron a quitar la conexión mientras se leía el archivo (ADR 0056): ya no existe.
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

/** Un archivo anterior de la tabla que dejó de alimentarla, con los objetos que le quedan por borrar. */
interface ReplacedUpload {
  readonly other: UploadRow;
  readonly knownKeys: string[];
}

/**
 * Anota qué archivo alimenta la tabla y suelta el archivo anterior de esa misma tabla: ya no se
 * puede volver a cargar con él, y no tiene sentido guardar su contenido. La tabla es de la
 * conexión (ADR 0064): solo se sueltan los archivos de esta conexión, nunca el de otra que haya
 * usado el mismo nombre.
 *
 * Corre dentro de la transacción en que la carga deja la fila `ready` (`onReady` de `materialize`,
 * ADR 0105), así que solo toca la base: los objetos de los archivos sueltos se borran después, con
 * `deleteReplacedUploads`, y mientras tanto su carpeta queda anotada en `file_upload_gc`.
 *
 * Si el archivo ya no está o se empezó a descartar (la subida estaba tomada por esta carga, así
 * que no debería pasar), falla: la carga se deshace entera, tabla incluida. Antes se salteaba y la
 * tabla quedaba sin su archivo.
 *
 * Tampoco se anota un archivo que ya alimenta otra tabla (`conflict`, `in_use`): la condición va
 * en el mismo `update`, con la fila tomada, así que vale también si otra carga lo anotó mientras
 * esta leía (ADR 0105, revisión). Sin ella, la otra tabla quedaba sin su archivo.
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
    // Con candado: si otra carga acaba de pasar uno de estos archivos a otra tabla, se espera a que
    // termine y, ya con la fila vuelta a leer, deja de contar como de esta (ya no se borra el
    // archivo de una tabla que existe).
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
      // Si el borrado inmediato falla o el proceso cae, la cola lo recogerá igual.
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
    // El `update` ya esperó a quien tuviera la fila: lo que se lee ahora es lo que quedó.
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

/** Borra los objetos de los archivos que la carga soltó, ya confirmada. */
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
 * Una primera carga que falló no deja una tabla vacía a la vista: el error ya le llegó a quien
 * cargó. Si la tabla tenía datos de antes, se queda como está, con su error.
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

// ── Lo que hay cargado ─────────────────────────────────────────────────────────────────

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
 * Las opciones de una carga guardada, como las entiende el conector de hoy. La pantalla las propone
 * al cargar de nuevo y las vuelve a mandar: sin convertirlas, lo guardado antes se leería con las
 * reglas nuevas (ADR 0238). Si no se pueden convertir, no se proponen.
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

/** Las tablas cargadas desde la conexión y los archivos que esperan. */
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

// ── Quitar ─────────────────────────────────────────────────────────────────────────────

/** Descarta un archivo subido que no se cargó. Uno que alimenta una tabla se va con ella. */
export async function discardUpload(
  deps: FileDeps,
  actor: Actor,
  input: UploadTarget,
): Promise<void> {
  const current = await assertManager(deps.db, actor, input);
  const now = nowOf(deps);
  const claimId = uuidv7();
  const claimUntil = new Date(now.getTime() + UPLOAD_SWEEP_CLAIM_MS);
  // Transacción corta 1: marca la fila como "en descarte" para que ninguna operación nueva entre.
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

  // Borra todos los trozos y toda la carpeta fuera de transacción. Si falla, suelta solo el
  // reclamo: la marca `discarding_at` queda para que la limpieza termine el borrado.
  try {
    await deleteUploadObjects(deps, row, knownKeys);
  } catch (error) {
    await releaseSweepClaim(deps, row.id, claimId);
    throw error;
  }

  // Transacción corta 2: borra la fila (cascada a `file_upload_part`), programa la revisión
  // tardía de la carpeta y deja la auditoría.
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
 * Quita una subida: la marca "en descarte", borra sus objetos fuera de transacción y después su
 * fila. Se puede repetir: si algo se corta, lo que queda sigue marcado y el intento siguiente lo
 * termina. `actorId` es quien la pidió, o `null` si la termina la cola.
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
    // Una condición de quien llama, mirada con la fila ya tomada: si falla, no se marca nada.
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

/** Quita una tabla cargada del almacén, con el archivo que la alimentó si lo hay. */
export async function removeTable(
  deps: FileDeps,
  actor: Actor,
  input: Target & { materializationId: string },
): Promise<void> {
  const current = await assertManager(deps.db, actor, input);
  // Una conexión que se está quitando (ADR 0056) ya no muestra ni quita tablas por su cuenta.
  // Sirve a toda conexión que guarda tablas en el almacén, no solo a las de archivos (ADR 0091).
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
    // En la misma transacción en que se van la tabla y su fila (ADR 0105, revisión): si el
    // proceso muere en cualquier punto, o no se quitó nada, o la tabla ya no está y sus archivos
    // ya están en descarte, donde la limpieza los termina.
    onRemoved: async (tx) => {
      fed = await releaseTableUploads(tx, nowOf(deps), input, tableName);
    },
  });
  // Lo lento, ya con todo confirmado. Si falla o el proceso cae, la limpieza lo retoma.
  for (const upload of fed) await deleteUpload(deps, current.userId, upload);
}

/**
 * Suelta los archivos que alimentaban una tabla que se quita: dejan de nombrarla y quedan "en
 * descarte". Corre dentro de la transacción de la baja (`onRemoved` de `removeMaterialization`,
 * ADR 0105, revisión), así que solo toca la base. Desde que se confirma, ninguna vista previa ni
 * carga los toma, y la limpieza (`sweepStaleUploads`) termina de borrarlos si quien quitó la tabla
 * no llega a hacerlo. Antes se buscaban después de la baja, en otro tiempo: si el proceso moría en
 * medio, o el almacén de archivos no respondía, quedaban con el nombre de una tabla que ya no
 * existe, sin que nadie los mostrara ni los recogiera.
 *
 * Son los de esta conexión: el de otra con el mismo nombre de tabla no se toca (ADR 0064).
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
 * Lo que una conexión de archivos deja en la instalación: sus tablas en el almacén y sus archivos
 * subidos. Lo llama el borrado de la conexión (ADR 0056) cuando ella ya está marcada "en borrado":
 * desde ahí nada nuevo puede colgarle una tabla, una subida ni un dataset, y esto corre fuera de
 * toda transacción.
 *
 * Se puede repetir sin error, a medias o entero: una tabla ya quitada se salta, quitar una tabla
 * que no existe en el almacén no falla, y cada subida pasa por el mismo camino del descarte
 * (marca, objetos, fila) que retoma desde donde se cortó. Dos pasadas a la vez tampoco se
 * estorban: cada paso es idempotente y el reclamo de una subida lo gana la última que llega.
 */
export async function removeConnectionFiles(
  deps: Pick<FileDeps, "db" | "files" | "store" | "logger" | "now">,
  target: Target & { actorId: string | null },
): Promise<void> {
  // En orden de nombre: si algo corta el recorrido, lo que alcanzó a quitarse es siempre lo mismo.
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
      // Otra pasada ya la quitó (a esa le tocó "no encontrada", y a esta, si alcanzó a quitar la
      // tabla pero no la fila, "cargando"): lo que se quería ya está hecho.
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
