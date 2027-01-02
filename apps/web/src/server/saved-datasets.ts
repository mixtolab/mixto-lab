/**
 * Saved datasets (F4 task 3, ADR 0269): choosing whether a dataset is queried live or from a copy
 * in the store, with which limits and how often it is expected to be up to date; refreshing it by
 * hand; and removing from the store those no longer used.
 *
 * The change is at once. Each refresh writes a new table and, only when it is whole, puts it as the
 * dataset copy in the same transaction in which it comes into view. If it fails at any point before
 * that (the source, a limit, the process crashing), nothing changed: the previous copy is still the
 * one read, and the dataset is left with the reason of the failure in view.
 *
 * One that declares itself a summary is also compared with its detail before that change
 * (`summary-check.ts`, ADR 0307): if it does not give the same, the refresh fails like any other.
 *
 * Whoever refreshes is whoever arrived first: the turn (`load_id`) is taken on starting and checked
 * again on putting the copy. A refresh whose turn was passed does not overwrite the one that
 * followed.
 *
 * Nothing here opens the source: the engine does that (`copyDataset` in `query-run.ts`), with its
 * permission, its limits and its history.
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
import { summaryCheckOf } from "./summary-check";

/** What the installation lets be saved: no dataset asks for more. */
export interface SavedCeilings {
  /** `SAVED_DATASET_MAX_ROWS` */
  readonly maxRows: number;
  /** `SAVED_DATASET_MAX_MB`, in bytes. */
  readonly maxBytes: number;
  /** `SAVED_DATASETS_WORKSPACE_MAX_MB`, in bytes: all the copies of a workspace together. */
  readonly workspaceBytes: number;
}

export interface SavedDatasetDeps extends QueryRunDeps {
  store: MaterializationStore;
  ceilings: SavedCeilings;
  /** The deadline of a whole refresh. */
  refreshTimeoutMs: number;
}

interface Target {
  workspaceId: string;
  datasetId: string;
}

/** What whoever edits the dataset chooses. */
export interface SavedSettings {
  readonly enabled: boolean;
  /** `null`: the installation cap. */
  readonly maxRows: number | null;
  readonly maxBytes: number | null;
  /** `null`: it is not declared, and it is never marked late. */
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

/** Why the last refresh failed, without the source message. */
export interface SavedFailure {
  readonly code: string;
  readonly reason: string | null;
  readonly errorClass: string | null;
  /** Which engine limit cut it (`time`, `bytes_read`), if it was one. */
  readonly limit: string | null;
}

export interface SavedDatasetView {
  readonly settings: SavedSettings;
  readonly ceilings: SavedCeilings;
  /**
   * What the copies in use of the workspace take up today, counting that of this dataset. `null` if
   * some has rows whoever asks does not receive: the total would say how much there is of what they
   * do not see.
   */
  readonly workspaceBytesUsed: number | null;
  /**
   * Whether whoever asks can change the mode and refresh: they have to see the whole connection.
   */
  readonly mayChange: boolean;
  /** Whether there is a published version: it is the only thing saved. */
  readonly published: boolean;
  /** What keeps the published version from being saved. */
  readonly blockers: CopyBlockers;
  readonly copy: {
    readonly version: number;
    readonly readAt: Date;
    /**
     * What the whole copy has, `null` for whoever does not receive all the rows of the dataset
     * (`rowsHeldBack`): `sizesWithheld` says so, so that nobody reads an empty as a zero.
     */
    readonly rowCount: number | null;
    readonly bytes: number | null;
    readonly sizesWithheld: boolean;
    /**
     * Why it no longer holds: another version was published (`version`) or the connection, its keys
     * or the workspace time zone changed (`source`). `null`: it is the one read.
     */
    readonly outdated: "version" | "source" | null;
    /** It went past its freshness, or that of something it came from. */
    readonly late: boolean;
    /** Some of the copies it came from already has a newer one. */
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

// ── What is going to be saved ─────────────────────────────────────────────────────────────

const blockersOf = (query: PublishedQuery): CopyBlockers =>
  copyBlockers(query.definition?.parameters ?? [], query.template ?? { contextVariables: [] });

const isBlocked = (blockers: CopyBlockers): boolean =>
  blockers.parameters.length > 0 || blockers.variables.length > 0;

/** What the copies in use of a workspace take up. The retired ones are already being removed. */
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

/**
 * The sources of what is published, if the dataset reads from others; `null` if it queries a
 * connection.
 */
const sourcesOf = (query: PublishedQuery) =>
  query.connectionId === null ? (query.definition?.references ?? []) : null;

/**
 * What changing how it is saved or refreshing asks for: seeing everything that is copied. In a
 * dataset of one connection, the whole connection; in one that reads from others, its origins and
 * itself whole, as for publishing or deleting it.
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

/**
 * The same as a question, to say on screen whether they can change it without it being a rejection.
 */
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
  const access = await datasetAccessDecision(db, actor, { ...target, columns: "published" });
  return access === null || (access.rows.kind === "all" && access.masked.length === 0);
}

/**
 * Whether whoever asks receives today fewer rows than the dataset has, or does not see whole the
 * origins of one that reads from others. If it cannot be known, yes.
 */
async function heldBack(
  deps: ChainDeps & { db: Database },
  actor: Actor,
  target: Target,
): Promise<boolean> {
  try {
    const access = await datasetAccessDecision(deps.db, actor, { ...target, columns: "published" });
    if (rowsHeldBack(access)) return true;
    const sources = sourcesOf(await publishedQuery(deps, deps.db, target));
    if (sources !== null) await assertSeesSources(deps.db, actor, target.workspaceId, sources);
    return false;
  } catch {
    return true;
  }
}

/** Whether some copy in use of the workspace has rows whoever asks does not receive. */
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
        // Those of a connection with a row policy, and those that read from others.
        or(inArray(datasetCopy.datasetId, restricted), isNull(dataset.connectionId)),
      ),
    );
  for (const { datasetId } of found) {
    if (datasetId !== null && (await heldBack(deps, actor, { workspaceId, datasetId })))
      return true;
  }
  return false;
}

// ── Read and choose ──────────────────────────────────────────────────────────────────────

/**
 * The last saved error, if it is understood: it is a piece of data to show, never a reason to fail.
 */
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

/**
 * How the dataset is saved, the copy it has and how its refresh is going. It asks for `query.edit`.
 */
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
  // More than the installation cannot be asked for: it is said now, not when a refresh fails.
  whole("maxRows", input.maxRows, ceilings.maxRows);
  whole("maxBytes", input.maxBytes, ceilings.maxBytes);
  // How often it is expected up to date is decided by whoever edits: it has no cap.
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
 * Changes how the dataset is saved. It asks for `query.edit` and seeing the whole connection, like
 * publishing or deleting: it changes what everyone receives, and whoever cannot refresh could not
 * undo it.
 *
 * Turning it on with a query that cannot be saved is rejected (`saved_not_possible`). Later
 * publishing one that cannot is not blocked: the copy stops holding, the screen says why and what
 * was chosen for when there is no copy applies. Turning it off stops using the copy and cuts the
 * refresh in progress; the chosen limits stay for next time.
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
    // First the dataset and then what is its own: the same order as whoever puts a copy.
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

// ── Refresh ──────────────────────────────────────────────────────────────────────────

export interface SavedProgress {
  /** `waiting`: nothing has arrived from the source yet. `copying`: it is being saved. */
  readonly phase: "waiting" | "copying";
  readonly rows: number;
}

export interface RefreshRequest extends Target {
  /** What whoever asks accepted to read, if the connection has a warning threshold (ADR 0090). */
  confirmRead?: { bytesRead: number | null } | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((progress: SavedProgress) => void) | undefined;
}

/**
 * The refresh lost its turn: saved mode was turned off, the dataset was deleted or another took it.
 */
const superseded = () =>
  new AppError("conflict", "Another change took over this refresh", {
    details: { reason: "refresh_superseded" },
  });

/** What was copied is no longer what would be run today: it changed while it was being copied. */
const outdatedRefresh = () =>
  new AppError("conflict", "What was being copied changed during the refresh", {
    details: { reason: "refresh_outdated" },
  });

/** The copies of the workspace do not fit in what the installation leaves them. */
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
 * Makes a new copy of the dataset and puts it in place of the previous one. It asks for
 * `query.edit` and seeing the whole connection: it copies all the rows, and its error may say what
 * the source brought.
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

/** Takes the turn. If there is a live refresh, another is not made on top. */
async function claimRefresh(
  deps: SavedDatasetDeps,
  target: Target,
): Promise<{ loadId: string; settings: SavedSettings }> {
  // A refresh that crashed without warning does not leave the dataset unable to refresh forever.
  // The deadline only decides when another can start: if the first was still alive, on finishing it
  // sees it lost its turn and puts nothing.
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

/** Releases the turn, if it is still of this refresh, and leaves noted why it failed. */
async function releaseRefresh(
  deps: SavedDatasetDeps,
  target: Target,
  loadId: string,
  error: unknown,
): Promise<void> {
  // The read confirmation is missing, or the person cut it: it is not a failure that has to be
  // looked at.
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
    // The turn expires on its own; the previous copy stays in place.
    deps.logger.error("dataset.saved.release_failed", {
      datasetId: target.datasetId,
      error: releaseError,
    });
  }
}

/**
 * Writes the table of the copy and puts it, all or nothing. Returns the copy that was left out, to
 * remove it from the store.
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
  // What remains in the workspace without counting the copy this one replaces. It is looked at now
  // so as not to write gigabytes that are not going to fit, and again on putting the copy, which is
  // where it is decided.
  const [mine] = await deps.db
    .select({ copyId: datasetSaved.copyId })
    .from(datasetSaved)
    .where(eq(datasetSaved.datasetId, datasetId));
  const room = workspaceBytes - (await bytesInUse(deps.db, workspaceId, mine?.copyId ?? null));
  if (room < 1) throw workspaceFull(workspaceBytes);

  const check = await summaryCheckOf(deps, target, source);
  let summaryChecked = false;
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
      ...(check === null
        ? {}
        : {
            check: {
              timeoutMs: deps.refreshTimeoutMs,
              run: async (loaded) => {
                summaryChecked = await check(loaded);
              },
            },
          }),
      account: async (tx, loaded) => {
        previous = await putCopy(deps, tx, actor, target, {
          id,
          loadId,
          positionColumn,
          source,
          loaded,
          summaryChecked,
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
 * The change: it runs in the transaction in which the new table comes into view, with the lock of
 * the workspace slot. The two things are committed together or neither.
 *
 * Before putting it the fingerprint is built again: if while it was being copied another version was
 * published or the connection or the workspace changed, this copy no longer holds and the previous
 * one may hold. One is not changed for the other: the refresh fails and says so.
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
    /** It summarizes a detail and gives the same as it. */
    summaryChecked: boolean;
  },
): Promise<string | null> {
  const { workspaceId, datasetId } = target;
  // What enters the fingerprint is taken, so that none of that changes until committing. From the
  // outside in, the same order in which a workspace or a connection is deleted.
  await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .for("share");
  // In a dataset that reads from others, those above and their connections: what enters the
  // fingerprint.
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
      copy.source.inputs === null
        ? null
        : savedCopyInputsDocument.serialize({
            ...copy.source.inputs,
            summaryChecked: copy.summaryChecked,
          }),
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
    // Without how many rows or how much it takes up: the audit is also read by whoever does not
    // receive them all.
    after: { version: copy.source.version },
  });
  return saved.copyId;
}

// ── Remove what is no longer used ─────────────────────────────────────────────────────────

const retireCopy = (tx: DatabaseExecutor, copyId: string) =>
  tx.update(datasetCopy).set({ retiredAt: sql`now()` }).where(eq(datasetCopy.id, copyId));

type CleanupDeps = Pick<SavedDatasetDeps, "db" | "store" | "logger">;

/**
 * Removes from the store a retired copy, and its row with it. If someone is reading it, it does not
 * wait for them (the store says `table_busy`): the cleanup tries again. It never throws: the new
 * copy is already in place, and that the old one goes on taking up space is not a failure of
 * whoever refreshed.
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

/** How many copies one pass of the cleanup removes. */
const SWEEP_LIMIT = 200;

/**
 * The cleanup: the retired copies nobody managed to remove and those of deleted datasets. It takes
 * them at random: that way some that cannot be removed do not leave the others without a turn.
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
 * The credentials with which a chained dataset is read (ADR 0275): those of deleted datasets and
 * those that no longer read anything. `false`: it could not be done, and it is tried on the next
 * pass.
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
