/**
 * Datasets guardados (F4 tarea 3, ADR 0269): elegir si un dataset se consulta en vivo o desde una
 * copia en el almacén, con qué límites y cada cuánto se espera que esté al día; refrescarla a mano;
 * y quitar del almacén las que ya no se usan.
 *
 * El cambio es de una vez. Cada refresco escribe una tabla nueva y, solo cuando está entera, la
 * pone como la copia del dataset en la misma transacción en que queda a la vista. Si falla en
 * cualquier punto antes de eso (la fuente, un límite, el proceso que se cae), nada cambió: la copia
 * de antes sigue siendo la que se lee, y el dataset queda con el motivo de la falla a la vista.
 *
 * Quien refresca es quien llegó primero: el turno (`load_id`) se toma al empezar y se vuelve a
 * comprobar al poner la copia. Un refresco al que se le pasó su turno no pisa al que siguió.
 *
 * Nada de aquí abre la fuente: eso lo hace el motor (`copyDataset` en `query-run.ts`), con su
 * permiso, sus límites y su historial.
 */
import { type ColumnInfo, sourceErrorClass } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  isAppError,
  isUuid,
  type Logger,
  materializationColumnsDocument,
  SAVED_DATASET_FALLBACKS,
  type SavedDatasetFallback,
  savedCopyInputsDocument,
  savedPositionColumn,
  upstreamOf,
  uuidv7,
} from "@mixto/core";
import {
  connection,
  type Database,
  type DatabaseExecutor,
  dataset,
  datasetCopy,
  datasetSaved,
  findActor,
  recordAudit,
  workspace,
} from "@mixto/db";
import type { MaterializationStore, ReplaceTableResult } from "@mixto/platform";
import { type ResultStream, rowsHeldBack } from "@mixto/query";
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import {
  assertFullConnectionAccess,
  datasetAccessDecision,
  datasetsWithRowPolicy,
  hasFullConnectionAccess,
} from "./data-access";
import {
  assertSeesSources,
  assertSeesWhole,
  type ChainDeps,
  fingerprintToday,
  type PublishedQuery,
  publishedDependencies,
  publishedQuery,
  sourcesSight,
} from "./dataset-chain";
import {
  type CopySource,
  copyDataset,
  isReadConfirmationRequired,
  type QueryRunDeps,
  SLOT_MARGIN_MS,
} from "./query-run";
import {
  type CopyBlockers,
  copyBlockers,
  copyTableOf,
  isLate,
  newCopyId,
  readCopyInputs,
  savedBlockedError,
  savedPlaceOf,
  sourcesState,
} from "./saved-copy";

/** Lo que la instalación deja guardar: ningún dataset pide más. */
export interface SavedCeilings {
  /** `SAVED_DATASET_MAX_ROWS` */
  readonly maxRows: number;
  /** `SAVED_DATASET_MAX_MB`, en bytes. */
  readonly maxBytes: number;
  /** `SAVED_DATASETS_WORKSPACE_MAX_MB`, en bytes: todas las copias de un espacio juntas. */
  readonly workspaceBytes: number;
}

export interface SavedDatasetDeps extends QueryRunDeps {
  store: MaterializationStore;
  ceilings: SavedCeilings;
  /** El plazo de un refresco entero. */
  refreshTimeoutMs: number;
}

interface Target {
  workspaceId: string;
  datasetId: string;
}

/** Lo que elige quien edita el dataset. */
export interface SavedSettings {
  readonly enabled: boolean;
  /** `null`: el tope de la instalación. */
  readonly maxRows: number | null;
  readonly maxBytes: number | null;
  /** `null`: no se declara, y nunca se marca atrasado. */
  readonly expectedSeconds: number | null;
  readonly fallback: SavedDatasetFallback;
}

export const DEFAULT_SAVED: SavedSettings = {
  enabled: false,
  maxRows: null,
  maxBytes: null,
  expectedSeconds: null,
  fallback: "source",
};

/** Por qué falló el último refresco, sin el mensaje de la fuente. */
export interface SavedFailure {
  readonly code: string;
  readonly reason: string | null;
  readonly errorClass: string | null;
  /** Qué límite del motor lo cortó (`time`, `bytes_read`), si fue uno. */
  readonly limit: string | null;
}

export interface SavedDatasetView {
  readonly settings: SavedSettings;
  readonly ceilings: SavedCeilings;
  /**
   * Lo que ocupan hoy las copias en uso del espacio, contando la de este dataset. `null` si alguna
   * tiene filas que quien pide no recibe: el total diría cuánto hay de lo que no ve.
   */
  readonly workspaceBytesUsed: number | null;
  /** Si quien pide puede cambiar el modo y refrescar: tiene que ver toda la conexión. */
  readonly mayChange: boolean;
  /** Si hay una versión publicada: es lo único que se guarda. */
  readonly published: boolean;
  /** Lo que le impide guardarse a la versión publicada. */
  readonly blockers: CopyBlockers;
  readonly copy: {
    readonly version: number;
    readonly readAt: Date;
    /**
     * Lo que tiene la copia entera, `null` para quien no recibe todas las filas del dataset
     * (`rowsHeldBack`): `sizesWithheld` lo dice, para que nadie lea un vacío como un cero.
     */
    readonly rowCount: number | null;
    readonly bytes: number | null;
    readonly sizesWithheld: boolean;
    /**
     * Por qué ya no vale: se publicó otra versión (`version`) o cambió la conexión, sus claves o la
     * zona horaria del espacio (`source`). `null`: es la que se lee.
     */
    readonly outdated: "version" | "source" | null;
    /** Pasó de su frescura, o la de algo de lo que salió. */
    readonly late: boolean;
    /** Alguna de las copias de las que salió ya tiene una más nueva. */
    readonly behindSources: boolean;
  } | null;
  readonly refreshing: { readonly startedAt: Date } | null;
  readonly failure: (SavedFailure & { readonly failedAt: Date }) | null;
}

const notFound = () => new AppError("not_found", "Dataset not found");

async function assertEditor(db: DatabaseExecutor, actor: Actor, target: Target): Promise<Actor> {
  if (!isUuid(target.datasetId)) throw notFound();
  const { workspaceId } = target;
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "query.edit", { type: "query", workspaceId, id: target.datasetId });
  if (current === null) throw new AppError("forbidden", "Not allowed: query.edit");
  return current;
}

const settingsOf = (
  row: Pick<
    typeof datasetSaved.$inferSelect,
    "enabled" | "maxRows" | "maxBytes" | "expectedSeconds" | "fallback"
  > | null,
): SavedSettings =>
  row === null
    ? DEFAULT_SAVED
    : {
        enabled: row.enabled,
        maxRows: row.maxRows,
        maxBytes: row.maxBytes,
        expectedSeconds: row.expectedSeconds,
        fallback: row.fallback,
      };

// ── Lo que se va a guardar ─────────────────────────────────────────────────────────────

const blockersOf = (query: PublishedQuery): CopyBlockers =>
  copyBlockers(query.definition?.parameters ?? [], query.template ?? { contextVariables: [] });

const isBlocked = (blockers: CopyBlockers): boolean =>
  blockers.parameters.length > 0 || blockers.variables.length > 0;

/** Lo que ocupan las copias en uso de un espacio. Las retiradas ya se están quitando. */
async function bytesInUse(
  db: DatabaseExecutor,
  workspaceId: string,
  except: string | null,
): Promise<number> {
  const [row] = await db
    .select({ bytes: sql<string>`coalesce(sum(${datasetCopy.bytes}), 0)::text` })
    .from(datasetCopy)
    .where(
      and(
        eq(datasetCopy.workspaceId, workspaceId),
        isNull(datasetCopy.retiredAt),
        isNotNull(datasetCopy.datasetId),
        ...(except === null ? [] : [ne(datasetCopy.id, except)]),
      ),
    );
  return Number(row?.bytes ?? 0);
}

/** Las fuentes de lo publicado, si el dataset lee de otros; `null` si consulta una conexión. */
const sourcesOf = (query: PublishedQuery) =>
  query.connectionId === null ? (query.definition?.references ?? []) : null;

/**
 * Lo que pide cambiar cómo se guarda o refrescar: ver todo lo que se copia. En un dataset de una
 * conexión, la conexión entera; en uno que lee de otros, enteros sus orígenes y él mismo, como
 * para publicarlo o borrarlo.
 */
async function assertSeesAll(
  db: DatabaseExecutor,
  actor: Actor,
  target: Target,
  query: PublishedQuery,
): Promise<void> {
  const { workspaceId } = target;
  if (query.connectionId !== null) {
    await assertFullConnectionAccess(db, actor, {
      workspaceId,
      connectionId: query.connectionId,
    });
    return;
  }
  await assertSeesSources(db, actor, workspaceId, query.definition?.references ?? []);
  await assertSeesWhole(db, actor, target);
}

/** Lo mismo como pregunta, para decir en pantalla si puede cambiarlo sin que sea un rechazo. */
async function seesAll(
  db: DatabaseExecutor,
  actor: Actor,
  target: Target,
  query: PublishedQuery,
): Promise<boolean> {
  const { workspaceId } = target;
  if (query.connectionId !== null) {
    return hasFullConnectionAccess(db, actor, { workspaceId, connectionId: query.connectionId });
  }
  const references = query.definition?.references ?? [];
  if ((await sourcesSight(db, actor, workspaceId, references)).sees !== "all") return false;
  const access = await datasetAccessDecision(db, actor, target);
  return access === null || (access.rows.kind === "all" && access.masked.length === 0);
}

/**
 * Si quien pide recibe hoy menos filas que las que tiene el dataset, o no ve enteros los orígenes
 * de uno que lee de otros. Si no se puede saber, sí.
 */
async function heldBack(
  deps: ChainDeps & { db: Database },
  actor: Actor,
  target: Target,
): Promise<boolean> {
  try {
    if (rowsHeldBack(await datasetAccessDecision(deps.db, actor, target))) return true;
    const sources = sourcesOf(await publishedQuery(deps, deps.db, target));
    if (sources !== null) await assertSeesSources(deps.db, actor, target.workspaceId, sources);
    return false;
  } catch {
    return true;
  }
}

/** Si alguna copia en uso del espacio tiene filas que quien pide no recibe. */
async function someCopyHeldBack(
  deps: ChainDeps & { db: Database },
  actor: Actor,
  workspaceId: string,
): Promise<boolean> {
  const { db } = deps;
  const restricted = await datasetsWithRowPolicy(db, workspaceId);
  const found = await db
    .select({ datasetId: datasetCopy.datasetId })
    .from(datasetCopy)
    .innerJoin(dataset, eq(dataset.id, datasetCopy.datasetId))
    .where(
      and(
        eq(datasetCopy.workspaceId, workspaceId),
        isNull(datasetCopy.retiredAt),
        // Los de una conexión con política de filas, y los que leen de otros.
        or(inArray(datasetCopy.datasetId, restricted), isNull(dataset.connectionId)),
      ),
    );
  for (const { datasetId } of found) {
    if (datasetId !== null && (await heldBack(deps, actor, { workspaceId, datasetId })))
      return true;
  }
  return false;
}

// ── Leer y elegir ──────────────────────────────────────────────────────────────────────

/** El último error guardado, si se entiende: es un dato para mostrar, nunca un motivo para fallar. */
function readFailure(error: unknown): SavedFailure {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const found = (typeof error === "object" && error !== null ? error : {}) as Record<
    string,
    unknown
  >;
  return {
    code: text(found.code) ?? "internal",
    reason: text(found.reason),
    errorClass: text(found.errorClass),
    limit: text(found.limit),
  };
}

/** Cómo se guarda el dataset, la copia que tiene y cómo va su refresco. Pide `query.edit`. */
export async function getSavedDataset(
  deps: SavedDatasetDeps,
  actor: Actor,
  target: Target,
): Promise<SavedDatasetView> {
  const current = await assertEditor(deps.db, actor, target);
  const query = await publishedQuery(deps, deps.db, target);
  const [row] = await deps.db
    .select({
      saved: datasetSaved,
      copy: datasetCopy,
      loading: sql<boolean>`${datasetSaved.loadExpiresAt} is not null and ${datasetSaved.loadExpiresAt} > now()`,
    })
    .from(datasetSaved)
    .leftJoin(datasetCopy, eq(datasetCopy.id, datasetSaved.copyId))
    .where(eq(datasetSaved.datasetId, target.datasetId));
  const saved = row?.saved ?? null;
  const copy = row?.copy ?? null;
  let outdated: "version" | "source" | null = null;
  if (copy !== null) {
    if (query.versionId === null || copy.datasetVersion !== query.number) outdated = "version";
    else if (
      copy.fingerprint !==
      (await fingerprintToday(deps, deps.db, current, target.workspaceId, query))
    ) {
      outdated = "source";
    }
  }
  const held = copy !== null && (await heldBack(deps, current, target));
  const sources = await sourcesState(
    deps.db,
    target.workspaceId,
    readCopyInputs(copy?.inputs ?? null),
  );
  const settings = settingsOf(saved);
  return {
    settings,
    ceilings: deps.ceilings,
    workspaceBytesUsed: (await someCopyHeldBack(deps, current, target.workspaceId))
      ? null
      : await bytesInUse(deps.db, target.workspaceId, null),
    mayChange: await seesAll(deps.db, current, target, query),
    published: query.versionId !== null,
    blockers: blockersOf(query),
    copy:
      copy === null
        ? null
        : {
            version: copy.datasetVersion,
            readAt: copy.readAt,
            rowCount: held ? null : copy.rowCount,
            bytes: held ? null : copy.bytes,
            sizesWithheld: held,
            outdated,
            late: isLate(
              { readAt: copy.readAt, expectedSeconds: settings.expectedSeconds, sources },
              deps.now?.() ?? new Date(),
            ),
            behindSources: sources.behind,
          },
    refreshing:
      row?.loading === true && saved?.loadStartedAt ? { startedAt: saved.loadStartedAt } : null,
    failure:
      saved?.failedAt == null ? null : { ...readFailure(saved.error), failedAt: saved.failedAt },
  };
}

function checkSettings(input: SavedSettings, ceilings: SavedCeilings): SavedSettings {
  const whole = (field: keyof SavedSettings, value: number | null, max?: number) => {
    if (value === null) return;
    if (Number.isSafeInteger(value) && value >= 1 && (max === undefined || value <= max)) {
      return;
    }
    throw new AppError("validation_failed", "A limit of the saved copy is not valid", {
      details: { reason: "invalid_saved_limit", field, ...(max === undefined ? {} : { max }) },
    });
  };
  // Más que la instalación no se puede pedir: se dice ahora, no cuando falle un refresco.
  whole("maxRows", input.maxRows, ceilings.maxRows);
  whole("maxBytes", input.maxBytes, ceilings.maxBytes);
  // Cada cuánto se espera al día lo decide quien edita: no tiene tope.
  whole("expectedSeconds", input.expectedSeconds);
  if (!SAVED_DATASET_FALLBACKS.includes(input.fallback)) {
    throw new AppError("validation_failed", "The saved mode is not valid", {
      details: { reason: "invalid_saved_limit", field: "fallback" },
    });
  }
  return {
    enabled: input.enabled,
    maxRows: input.maxRows,
    maxBytes: input.maxBytes,
    expectedSeconds: input.expectedSeconds,
    fallback: input.fallback,
  };
}

/**
 * Cambia cómo se guarda el dataset. Pide `query.edit` y ver toda la conexión, como publicar o
 * borrar: cambia lo que reciben todos, y quien no puede refrescar no podría deshacerlo.
 *
 * Encenderlo con una consulta que no puede guardarse se rechaza (`saved_not_possible`). Publicar
 * después una que no puede no se bloquea: la copia deja de valer, la pantalla dice por qué y rige
 * lo que se eligió para cuando no hay copia. Apagarlo deja de usar la copia y corta el refresco en
 * curso; los límites elegidos quedan para la próxima vez.
 */
export async function setSavedDataset(
  deps: SavedDatasetDeps,
  actor: Actor,
  target: Target,
  input: SavedSettings,
): Promise<SavedDatasetView> {
  const settings = checkSettings(input, deps.ceilings);
  const retired = await deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, target);
    // Primero el dataset y después lo suyo: el mismo orden que quien pone una copia.
    const [row] = await tx
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)))
      .for("update");
    if (!row) throw notFound();
    await assertSeesAll(tx, current, target, await publishedQuery(deps, tx, target));
    const [saved] = await tx
      .select()
      .from(datasetSaved)
      .where(eq(datasetSaved.datasetId, row.id))
      .for("update");
    const before = settingsOf(saved ?? null);
    if (settings.enabled && !before.enabled) {
      const blockers = blockersOf(await publishedQuery(deps, tx, target));
      if (isBlocked(blockers)) throw savedBlockedError(blockers);
    }
    if (JSON.stringify(before) === JSON.stringify(settings)) return null;
    const off = !settings.enabled;
    const cleared = {
      copyId: null,
      loadId: null,
      loadStartedAt: null,
      loadExpiresAt: null,
      failedAt: null,
      error: null,
    };
    await tx
      .insert(datasetSaved)
      .values({ datasetId: row.id, workspaceId: target.workspaceId, ...settings })
      .onConflictDoUpdate({
        target: datasetSaved.datasetId,
        set: { ...settings, ...(off ? cleared : {}), updatedAt: new Date() },
      });
    const copyId = off ? (saved?.copyId ?? null) : null;
    if (copyId !== null) await retireCopy(tx, copyId);
    await recordAudit(tx, {
      workspaceId: target.workspaceId,
      actorId: actor.userId,
      action: "dataset.saved_changed",
      entityType: "dataset",
      entityId: row.id,
      before: { ...before },
      after: { ...settings },
    });
    return copyId;
  });
  if (retired !== null) await dropCopy(deps, { id: retired, workspaceId: target.workspaceId });
  return getSavedDataset(deps, actor, target);
}

// ── Refrescar ──────────────────────────────────────────────────────────────────────────

export interface SavedProgress {
  /** `waiting`: todavía no llega nada de la fuente. `copying`: se está guardando. */
  readonly phase: "waiting" | "copying";
  readonly rows: number;
}

export interface RefreshRequest extends Target {
  /** Lo que quien pide aceptó leer, si la conexión tiene umbral de aviso (ADR 0090). */
  confirmRead?: { bytesRead: number | null } | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((progress: SavedProgress) => void) | undefined;
}

/** El refresco perdió su turno: apagaron el modo guardado, borraron el dataset u otro lo tomó. */
const superseded = () =>
  new AppError("conflict", "Another change took over this refresh", {
    details: { reason: "refresh_superseded" },
  });

/** Lo que se copió ya no es lo que se correría hoy: cambió mientras se copiaba. */
const outdatedRefresh = () =>
  new AppError("conflict", "What was being copied changed during the refresh", {
    details: { reason: "refresh_outdated" },
  });

/** Las copias del espacio no caben en lo que la instalación les deja. */
const workspaceFull = (maxBytes: number) =>
  new AppError(
    "validation_failed",
    "The saved datasets of this workspace are using all their space",
    {
      details: { reason: "saved_space_full", maxBytes },
    },
  );

const hasReason = (error: unknown, reason: string): boolean =>
  isAppError(error) && error.details.reason === reason;

/**
 * Hace una copia nueva del dataset y la pone en lugar de la anterior. Pide `query.edit` y ver toda
 * la conexión: copia todas las filas, y su error puede decir qué trajo la fuente.
 */
export async function refreshSavedDataset(
  deps: SavedDatasetDeps,
  actor: Actor,
  request: RefreshRequest,
): Promise<SavedDatasetView> {
  const target = { workspaceId: request.workspaceId, datasetId: request.datasetId };
  const current = await assertEditor(deps.db, actor, target);
  const query = await publishedQuery(deps, deps.db, target);
  await assertSeesAll(deps.db, current, target, query);
  if (query.versionId === null) {
    throw new AppError("not_found", "The dataset has no published version", {
      details: { reason: "not_published" },
    });
  }
  const blockers = blockersOf(query);
  if (isBlocked(blockers)) throw savedBlockedError(blockers);

  const { loadId, settings } = await claimRefresh(deps, target);
  request.onProgress?.({ phase: "waiting", rows: 0 });
  let previous: string | null;
  try {
    const copied = await copyDataset(
      deps,
      current,
      target.workspaceId,
      {
        datasetId: target.datasetId,
        confirmRead: request.confirmRead,
        maxRows: Math.min(settings.maxRows ?? deps.ceilings.maxRows, deps.ceilings.maxRows),
        timeoutMs: deps.refreshTimeoutMs,
        signal: request.signal,
      },
      (stream, source) =>
        writeCopy(deps, current, target, { loadId, settings, stream, source, request }),
    );
    previous = copied.value;
  } catch (error) {
    await releaseRefresh(deps, target, loadId, error);
    throw error;
  }
  if (previous !== null) await dropCopy(deps, { id: previous, workspaceId: target.workspaceId });
  return getSavedDataset(deps, actor, target);
}

/** Toma el turno. Si hay un refresco vivo, no se hace otro encima. */
async function claimRefresh(
  deps: SavedDatasetDeps,
  target: Target,
): Promise<{ loadId: string; settings: SavedSettings }> {
  // Un refresco que se cayó sin avisar no deja al dataset sin poder refrescarse para siempre. El
  // plazo solo decide cuándo se puede empezar otro: si el primero seguía vivo, al terminar ve que
  // perdió su turno y no pone nada.
  const seconds = Math.ceil(
    (deps.refreshTimeoutMs + deps.concurrency.maxWaitMs + SLOT_MARGIN_MS) / 1000 + 60,
  );
  return deps.db.transaction(async (tx) => {
    const [saved] = await tx
      .select({
        row: datasetSaved,
        busy: sql<boolean>`${datasetSaved.loadExpiresAt} is not null and ${datasetSaved.loadExpiresAt} > now()`,
      })
      .from(datasetSaved)
      .where(
        and(
          eq(datasetSaved.datasetId, target.datasetId),
          eq(datasetSaved.workspaceId, target.workspaceId),
        ),
      )
      .for("update");
    if (saved === undefined || !saved.row.enabled) {
      throw new AppError("validation_failed", "This dataset is not in saved mode", {
        details: { reason: "not_saved" },
      });
    }
    if (saved.busy) {
      throw new AppError("conflict", "This dataset is already being refreshed", {
        details: { reason: "refresh_running" },
      });
    }
    const loadId = uuidv7();
    await tx
      .update(datasetSaved)
      .set({
        loadId,
        loadStartedAt: sql`now()`,
        loadExpiresAt: sql`now() + make_interval(secs => ${seconds})`,
      })
      .where(eq(datasetSaved.datasetId, target.datasetId));
    return { loadId, settings: settingsOf(saved.row) };
  });
}

/** Suelta el turno, si todavía es de este refresco, y deja anotado por qué falló. */
async function releaseRefresh(
  deps: SavedDatasetDeps,
  target: Target,
  loadId: string,
  error: unknown,
): Promise<void> {
  // Falta confirmar la lectura, o la persona lo cortó: no es una falla que haya que revisar.
  const quiet = isReadConfirmationRequired(error) || hasReason(error, "cancelled");
  const { reason, limit } = isAppError(error) ? error.details : {};
  const failure: SavedFailure = {
    code: isAppError(error) ? error.code : "internal",
    reason: typeof reason === "string" ? reason : null,
    errorClass: sourceErrorClass(error),
    limit: typeof limit === "string" ? limit : null,
  };
  try {
    await deps.db
      .update(datasetSaved)
      .set({
        loadId: null,
        loadStartedAt: null,
        loadExpiresAt: null,
        ...(quiet ? {} : { failedAt: sql`now()`, error: failure }),
      })
      .where(and(eq(datasetSaved.datasetId, target.datasetId), eq(datasetSaved.loadId, loadId)));
  } catch (releaseError) {
    // El turno vence solo; la copia de antes sigue puesta.
    deps.logger.error("dataset.saved.release_failed", {
      datasetId: target.datasetId,
      error: releaseError,
    });
  }
}

/**
 * Escribe la tabla de la copia y la pone, todo o nada. Devuelve la copia que quedó fuera, para
 * quitarla del almacén.
 */
async function writeCopy(
  deps: SavedDatasetDeps,
  actor: Actor,
  target: Target,
  input: {
    loadId: string;
    settings: SavedSettings;
    stream: ResultStream;
    source: CopySource;
    request: RefreshRequest;
  },
): Promise<string | null> {
  const { loadId, settings, stream, source, request } = input;
  const { workspaceId, datasetId } = target;
  const { workspaceBytes } = deps.ceilings;
  const own = Math.min(settings.maxBytes ?? deps.ceilings.maxBytes, deps.ceilings.maxBytes);
  // Lo que queda en el espacio sin contar la copia que esta reemplaza. Se mira ahora para no
  // escribir gigabytes que no van a caber, y otra vez al poner la copia, que es donde se decide.
  const [mine] = await deps.db
    .select({ copyId: datasetSaved.copyId })
    .from(datasetSaved)
    .where(eq(datasetSaved.datasetId, datasetId));
  const room = workspaceBytes - (await bytesInUse(deps.db, workspaceId, mine?.copyId ?? null));
  if (room < 1) throw workspaceFull(workspaceBytes);

  const id = newCopyId();
  const names = stream.columns.map((column) => column.name);
  const positionColumn = savedPositionColumn(names);
  let previous: string | null = null;
  let rows = 0;
  async function* counted() {
    for await (const batch of stream.batches) {
      rows += batch.length;
      request.onProgress?.({ phase: "copying", rows });
      yield batch;
    }
  }
  try {
    await deps.store.replaceTable({
      ...savedPlaceOf(workspaceId),
      table: copyTableOf(id),
      columns: stream.columns.map(({ name, type }: ColumnInfo) => ({ name, type })),
      rows: counted(),
      positionColumn,
      maxBytes: Math.min(own, room),
      signal: stream.signal,
      account: async (tx, loaded) => {
        previous = await putCopy(deps, tx, actor, target, {
          id,
          loadId,
          positionColumn,
          source,
          loaded,
        });
      },
    });
  } catch (error) {
    if (hasReason(error, "table_too_large")) {
      if (room < own) throw workspaceFull(workspaceBytes);
      throw new AppError("validation_failed", "The copy takes more space than allowed", {
        details: { reason: "saved_too_large", maxBytes: own },
      });
    }
    throw error;
  }
  return previous;
}

/**
 * El cambio: corre en la transacción en que la tabla nueva queda a la vista, con el candado del
 * lugar del espacio. Las dos cosas se confirman juntas o ninguna.
 *
 * Antes de ponerla se vuelve a armar la huella: si mientras se copiaba publicaron otra versión o
 * cambió la conexión o el espacio, esta copia ya no vale y la de antes puede valer. No se cambia una
 * por la otra: el refresco falla y lo dice.
 */
async function putCopy(
  deps: Pick<SavedDatasetDeps, "ceilings" | "registry" | "store" | "now">,
  tx: DatabaseExecutor,
  actor: Actor,
  target: Target,
  copy: {
    id: string;
    loadId: string;
    positionColumn: string;
    source: CopySource;
    loaded: ReplaceTableResult;
  },
): Promise<string | null> {
  const { workspaceId, datasetId } = target;
  // Se toma lo que entra en la huella, para que nada de eso cambie hasta confirmar. De afuera hacia
  // adentro, el mismo orden en que se borra un espacio o una conexión.
  await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .for("share");
  // En un dataset que lee de otros, los de arriba y sus conexiones: lo que entra en la huella.
  const upstream =
    copy.source.connectionId === null
      ? upstreamOf(await publishedDependencies(tx, workspaceId), datasetId)
      : [];
  const connections =
    copy.source.connectionId === null
      ? upstream.length === 0
        ? []
        : (
            await tx
              .select({ id: dataset.connectionId })
              .from(dataset)
              .where(and(eq(dataset.workspaceId, workspaceId), inArray(dataset.id, upstream)))
          ).flatMap((found) => (found.id === null ? [] : [found.id]))
      : [copy.source.connectionId];
  if (connections.length > 0) {
    await tx
      .select({ id: connection.id })
      .from(connection)
      .where(inArray(connection.id, connections))
      .orderBy(connection.id)
      .for("share");
  }
  const [row] = await tx
    .select({ id: dataset.id })
    .from(dataset)
    .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, workspaceId)))
    .for("share");
  const [saved] = await tx
    .select()
    .from(datasetSaved)
    .where(eq(datasetSaved.datasetId, datasetId))
    .for("update");
  if (!row || !saved?.enabled || saved.loadId !== copy.loadId) throw superseded();
  if (upstream.length > 0) {
    await tx
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), inArray(dataset.id, upstream)))
      .orderBy(dataset.id)
      .for("share");
  }
  const query = await publishedQuery(deps, tx, target);
  if ((await fingerprintToday(deps, tx, actor, workspaceId, query)) !== copy.source.fingerprint) {
    throw outdatedRefresh();
  }
  const bytes = copy.loaded.bytes ?? 0;
  const { workspaceBytes } = deps.ceilings;
  if ((await bytesInUse(tx, workspaceId, saved.copyId)) + bytes > workspaceBytes) {
    throw workspaceFull(workspaceBytes);
  }
  await tx.insert(datasetCopy).values({
    id: copy.id,
    workspaceId,
    datasetId,
    datasetVersion: copy.source.version,
    fingerprint: copy.source.fingerprint,
    columns: materializationColumnsDocument.serialize({
      columns: copy.loaded.columns.map(({ name, type, sourceType }) => ({
        name,
        type,
        sourceType,
      })),
    }),
    positionColumn: copy.positionColumn,
    rowCount: copy.loaded.rowCount,
    bytes,
    readAt: copy.source.readAt,
    inputs:
      copy.source.inputs === null ? null : savedCopyInputsDocument.serialize(copy.source.inputs),
    createdBy: actor.userId,
  });
  if (saved.copyId !== null) await retireCopy(tx, saved.copyId);
  await tx
    .update(datasetSaved)
    .set({
      copyId: copy.id,
      loadId: null,
      loadStartedAt: null,
      loadExpiresAt: null,
      failedAt: null,
      error: null,
    })
    .where(eq(datasetSaved.datasetId, datasetId));
  await recordAudit(tx, {
    workspaceId,
    actorId: actor.userId,
    action: "dataset.saved_refreshed",
    entityType: "dataset",
    entityId: datasetId,
    // Sin cuántas filas ni cuánto ocupa: la auditoría la lee también quien no las recibe todas.
    after: { version: copy.source.version },
  });
  return saved.copyId;
}

// ── Quitar lo que ya no se usa ─────────────────────────────────────────────────────────

const retireCopy = (tx: DatabaseExecutor, copyId: string) =>
  tx.update(datasetCopy).set({ retiredAt: sql`now()` }).where(eq(datasetCopy.id, copyId));

type CleanupDeps = Pick<SavedDatasetDeps, "db" | "store" | "logger">;

/**
 * Quita del almacén una copia retirada, y su fila con ella. Si alguien la está leyendo no la
 * espera (el almacén dice `table_busy`): la limpieza la vuelve a intentar. Nunca lanza: la copia
 * nueva ya está puesta, y que la vieja siga ocupando lugar no es una falla de quien refrescó.
 */
async function dropCopy(
  deps: CleanupDeps,
  copy: { id: string; workspaceId: string },
): Promise<boolean> {
  try {
    await deps.store.dropTable(savedPlaceOf(copy.workspaceId), copyTableOf(copy.id), {
      account: async (tx) => {
        await tx.delete(datasetCopy).where(eq(datasetCopy.id, copy.id));
      },
    });
    return true;
  } catch (error) {
    const context = { workspaceId: copy.workspaceId, copyId: copy.id };
    if (hasReason(error, "table_busy")) deps.logger.info("dataset.saved.drop_postponed", context);
    else deps.logger.warn("dataset.saved.drop_failed", { ...context, error });
    return false;
  }
}

/** Cuántas copias quita una pasada de la limpieza. */
const SWEEP_LIMIT = 200;

/**
 * La limpieza: las copias retiradas que nadie alcanzó a quitar y las de datasets borrados. Las toma
 * al azar: así unas que no se pueden quitar no dejan sin turno a las demás.
 */
export async function sweepSavedCopies(
  deps: { db: Database; store: MaterializationStore; logger: Logger },
  options: { signal?: AbortSignal | undefined; limit?: number } = {},
): Promise<{ removed: number; failed: number }> {
  const found = await deps.db
    .select({ id: datasetCopy.id, workspaceId: datasetCopy.workspaceId })
    .from(datasetCopy)
    .where(or(isNotNull(datasetCopy.retiredAt), isNull(datasetCopy.datasetId)))
    .orderBy(sql`random()`)
    .limit(options.limit ?? SWEEP_LIMIT);
  let removed = 0;
  let failed = 0;
  for (const copy of found) {
    if (options.signal?.aborted) break;
    if (await dropCopy(deps, copy)) removed += 1;
    else failed += 1;
  }
  if (!options.signal?.aborted && !(await sweepReadings(deps))) failed += 1;
  return { removed, failed };
}

/**
 * Las credenciales con que se lee un dataset encadenado (ADR 0275): las de datasets borrados y las
 * que ya no leen nada. `false`: no se pudo, y se intenta en la pasada siguiente.
 */
async function sweepReadings(deps: {
  db: Database;
  store: MaterializationStore;
  logger: Logger;
}): Promise<boolean> {
  try {
    const readings = await deps.store.listReading();
    if (readings.length > 0) {
      const rows = await deps.db
        .select({ id: dataset.id })
        .from(dataset)
        .where(
          inArray(
            dataset.id,
            readings.map((reading) => reading.datasetId),
          ),
        );
      const alive = new Set(rows.map((row) => row.id));
      for (const reading of readings) {
        if (!alive.has(reading.datasetId)) await deps.store.dropReading(reading);
      }
      await deps.store.dropIdleReadings();
    }
    return true;
  } catch (error) {
    deps.logger.warn("dataset.saved.readings_not_swept", { error });
    return false;
  }
}
