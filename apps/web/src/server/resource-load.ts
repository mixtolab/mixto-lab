/**
 * Loading into the store a resource of a connector that is neither SQL nor receives files (the API,
 * F1 task 28, ADR 0091), seeing it before loading it and refreshing it by hand. On the app side,
 * the same as `files.ts` does it with an uploaded file: the connector reads the rows, the app
 * passes them to the materialization store (`materialize`, ADR 0033) and keeps count. Nothing here
 * knows which connector the resource is from: what fields it has is said by its manifest, and what
 * is read, by its options.
 *
 * The path of a resource:
 * 1. `previewResource`: the columns with the type the connector infers and the first rows, with the
 *    options the person gave.
 * 2. `loadResource`: the person confirms the table name, the options and the types, and the rows
 *    pass from the source to the store. The count row notes how it was read
 *    (`materialization.resource_load`, `resource-load` document).
 * 3. `refreshResource`: the same with what was noted, by hand. A table that already exists is
 *    replaced at once (whoever queries sees the previous or the new one, never a half one) and, if
 *    the read fails at any point, the previous one stays whole, with its columns, its time and its
 *    origin.
 * 4. `listResourceTables`: the tables of the connection and how each one was read.
 *
 * Everything asks for `connection.manage` and, also, seeing everything there is in the store
 * (`assertFullConnectionAccess`, ADR 0032): managing connections does not exempt from access
 * policies. The preview returns rows; loading and refreshing copy them to a table a dataset with a
 * policy may be reading, and its error says what the source brought. What is queried later goes
 * through the engine (`runQuery`) and its access decision, with nothing of its own.
 *
 * Everything that goes to the source has its own deadline (`RESOURCE_PREVIEW_TIMEOUT_MS` the
 * preview, `MATERIALIZATION_MAX_LOAD_MS` a load, from when it opens the source). The deadline does
 * not depend on someone cutting the request or on the connector heeding the cancellation: when it
 * is up, waiting stops, and whatever the connector delivers late is closed (review, ADR 0091).
 */
import {
  assertFieldValues,
  type CommonType,
  type ConnectorNetwork,
  type ConnectorRegistry,
  type ConnectorSession,
  type FieldValues,
  type ResultCursor,
  type Row,
  readStoredResourceOptions,
} from "@mixto/connectors";
import {
  type Actor,
  AppError,
  isUuid,
  type Logger,
  type ResourceLoad,
  resourceLoadDocument,
  type SecretBox,
} from "@mixto/core";
import { type Database, materialization } from "@mixto/db";
import {
  MATERIALIZATION_MAX_LOAD_MS,
  type MaterializationStore,
  materialize,
} from "@mixto/platform";
import { CLOSE_GRACE_MS, closeWithin } from "@mixto/query";
import { and, eq } from "drizzle-orm";
import { openConnectionSession } from "./connection-vault";
import { readsByOptions } from "./connector-form";
import { assertFullConnectionAccess } from "./data-access";
import { isConnectionDeleting } from "./db-errors";
import {
  assertManager,
  checkFileTable,
  checkOverrides,
  clipForPreview,
  dropEmptyFailure,
  LOAD_BATCH_ROWS,
  type LoadedTable,
  type LoadProgress,
  loadTargetOf,
  PREVIEW_ROWS,
  storeSourceOf,
  tablesOf,
} from "./files";
import { deadlineOf, RESOURCE_PREVIEW_TIMEOUT_MS, untilCut } from "./read-deadline";

export { RESOURCE_PREVIEW_TIMEOUT_MS };

export interface ResourceDeps {
  db: Database;
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  logger: Logger;
  store: MaterializationStore;
  limits: {
    /** The most rows a loaded table can have (`MATERIALIZATION_MAX_ROWS`). */
    maxRows: number;
    /**
     * The most a load reads from the source, in bytes. It is the ceiling of a file
     * (`UPLOAD_MAX_MB`): a source that does not run queries does not charge per read, and what is
     * copied to the store weighs the same as a file with the same rows (ADR 0091).
     */
    maxBytesRead: number;
  };
  /** The deadlines of what goes to the source. Without them, the usual ones. For tests. */
  timeouts?: {
    /** Deadline of the preview. Without it, `RESOURCE_PREVIEW_TIMEOUT_MS`. */
    previewMs?: number;
    /**
     * Deadline of a whole load, from when it opens the source. Without it,
     * `MATERIALIZATION_MAX_LOAD_MS`.
     */
    loadMs?: number;
    /**
     * The clock of the deadline: it calls `fire` when `ms` pass and returns how to release it.
     * Without it, the system one. A test sets its own to expire the deadline at the moment it wants
     * to test, without competing against milliseconds.
     */
    after?: (ms: number, fire: () => void) => () => void;
  };
  now?: () => Date;
}

/** Closes without waiting what the connector delivered when nobody was waiting for it any more. */
const closeLate = (target: { close(): Promise<void> }) => {
  void closeWithin(target, CLOSE_GRACE_MS);
};

interface Target {
  workspaceId: string;
  connectionId: string;
}

export interface ResourcePreview {
  columns: { name: string; type: CommonType }[];
  rows: Row[];
  /** The options it was read with, with their default values. */
  options: FieldValues;
}

export interface ResourceOverview {
  tables: LoadedTable[];
  limits: { maxRows: number; maxBytesRead: number };
}

/**
 * The workspace connection, if its connector defines its resources with options (neither SQL, nor
 * files, nor catalog: `readsByOptions`).
 */
async function resourceSourceOf(deps: Pick<ResourceDeps, "db" | "registry">, target: Target) {
  const { connectorId, manifest } = await storeSourceOf(deps, target);
  if (manifest.family === "sql" || !readsByOptions(manifest)) {
    throw new AppError("validation_failed", "This connection does not load resources", {
      details: { reason: "not_a_resource_source" },
    });
  }
  return { connectorId, manifest, fields: manifest.resource.fields };
}

/**
 * Opens a session of the connector of the connection, without waiting beyond the caller's signal. A
 * session that arrives after the cut is closed.
 */
function openSource(deps: ResourceDeps, target: Target, signal: AbortSignal) {
  return untilCut(
    signal,
    () =>
      openConnectionSession(
        { ...deps, log: deps.logger },
        { workspaceId: target.workspaceId, connectionId: target.connectionId, signal },
      ),
    ({ session }) => closeLate(session),
  );
}

/**
 * What the connector reads from a resource, with the options already checked against its fields.
 * Opening the read asks for the first page: it is not waited for beyond the signal either, and a
 * result that arrives after the cut is closed.
 */
async function readOf(
  session: ConnectorSession,
  request: {
    options: FieldValues;
    typeOverrides: Readonly<Record<string, CommonType>>;
    maxRows: number;
    maxBatchRows: number;
    maxBytesRead: number;
    /** The deadline of the whole read, which the signal enforces. */
    timeoutMs: number;
    signal: AbortSignal;
  },
): Promise<ResultCursor> {
  return untilCut(
    request.signal,
    async () => {
      if (!session.read) {
        throw new AppError("internal", "The connector of this connection does not read resources");
      }
      return session.read(
        {
          options: request.options,
          typeOverrides: request.typeOverrides,
          limits: {
            maxRows: request.maxRows,
            maxBatchRows: request.maxBatchRows,
            maxBytesRead: request.maxBytesRead,
            timeoutMs: request.timeoutMs,
          },
        },
        { signal: request.signal },
      );
    },
    closeLate,
  );
}

// ── See before loading ────────────────────────────────────────────────────────────────

/**
 * What would come out on loading the resource with these options: the columns with their type and
 * the first rows, with very long values trimmed. It asks the source only once for what is needed
 * for the first page.
 */
export async function previewResource(
  deps: ResourceDeps,
  actor: Actor,
  input: Target & { options: unknown; signal?: AbortSignal },
): Promise<ResourcePreview> {
  const current = await assertManager(deps.db, actor, input);
  await assertFullConnectionAccess(deps.db, current, input);
  const source = await resourceSourceOf(deps, input);
  const options = assertFieldValues(source.fields, input.options ?? {});
  // A source that does not finish responding does not leave the preview waiting without end.
  const timeoutMs = deps.timeouts?.previewMs ?? RESOURCE_PREVIEW_TIMEOUT_MS;
  const { signal, stop } = deadlineOf(input.signal, timeoutMs, deps.timeouts?.after);
  let session: ConnectorSession | undefined;
  let cursor: ResultCursor | undefined;
  try {
    ({ session } = await openSource(deps, input, signal));
    cursor = await readOf(session, {
      options,
      typeOverrides: {},
      maxRows: PREVIEW_ROWS,
      maxBatchRows: PREVIEW_ROWS,
      maxBytesRead: deps.limits.maxBytesRead,
      timeoutMs,
      signal,
    });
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
      columns: cursor.columns.map((column) => ({ name: column.name, type: column.type })),
      rows: rows.slice(0, PREVIEW_ROWS),
      options,
    };
  } finally {
    stop();
    if (cursor) await closeWithin(cursor, CLOSE_GRACE_MS);
    if (session) await closeWithin(session, CLOSE_GRACE_MS);
  }
}

// ── Load and refresh ─────────────────────────────────────────────────────────────────

export interface LoadResourceRequest extends Target {
  table: unknown;
  options: unknown;
  /** The type the person confirmed for each column. Those not named are inferred. */
  typeOverrides: unknown;
  /**
   * The id of the table this load replaces ("Cambiar y cargar de nuevo", or what the person
   * confirmed when the name clashed). Without it the load is of a new table, and if the name is
   * already of a loaded table it does not go on (`loadTargetOf`).
   */
  replaces?: unknown;
  signal?: AbortSignal;
  onProgress?: (progress: LoadProgress) => void;
}

export interface RefreshResourceRequest extends Target {
  materializationId: string;
  signal?: AbortSignal;
  onProgress?: (progress: LoadProgress) => void;
}

/**
 * Loads the resource into the chosen table. A table that already existed is replaced only if the
 * request says which (`replaces`); if not, the load does not go on (`table_exists`) and nothing is
 * asked of the source. On replacing it it does so at once: whoever queries sees the previous or the
 * new one, never a half one. If the load fails, the previous one stays (also its origin: it can be
 * refreshed again as it was). Returns the table as it was left.
 */
export async function loadResource(
  deps: ResourceDeps,
  actor: Actor,
  input: LoadResourceRequest,
): Promise<LoadedTable> {
  const current = await assertManager(deps.db, actor, input);
  // Loading copies rows from the source to a table a dataset with a policy may be reading.
  await assertFullConnectionAccess(deps.db, current, input);
  const source = await resourceSourceOf(deps, input);
  const table = checkFileTable(input.table);
  const options = assertFieldValues(source.fields, input.options ?? {});
  const typeOverrides = checkOverrides(input.typeOverrides);
  // A table that already exists is not replaced for matching in name: the request says which.
  const claim = await loadTargetOf(
    deps,
    { workspaceId: input.workspaceId, connectionId: input.connectionId },
    table,
    input.replaces,
  );
  return await copyResource(deps, current, {
    target: input,
    table,
    options,
    typeOverrides,
    settingsVersion: source.manifest.settingsVersion,
    claim,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
  });
}

/**
 * Loads a table again with the options and types it was loaded with, by hand. It does not accept
 * new options: changing them is loading again (`loadResource`). If what was noted can no longer be
 * read (a version of the connector that does not understand it) or the table does not come from a
 * resource, nothing is asked of the source.
 */
export async function refreshResource(
  deps: ResourceDeps,
  actor: Actor,
  input: RefreshResourceRequest,
): Promise<LoadedTable> {
  const current = await assertManager(deps.db, actor, input);
  await assertFullConnectionAccess(deps.db, current, input);
  const source = await resourceSourceOf(deps, input);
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
  if (row.resourceLoad === null) {
    throw new AppError("validation_failed", "This table was not loaded from a resource", {
      details: { reason: "not_refreshable" },
    });
  }
  let stored: ResourceLoad;
  try {
    stored = resourceLoadDocument.parse(row.resourceLoad).value;
  } catch {
    throw new AppError("validation_failed", "How this table was loaded cannot be read", {
      details: { reason: "unreadable_resource_load" },
    });
  }
  const connector = deps.registry.get(source.connectorId);
  if (!connector) throw new AppError("internal", "The connector of this connection is missing");
  // The options are converted to today's version of the connector, or fail without touching
  // anything.
  const options = readStoredResourceOptions(connector, {
    settingsVersion: stored.settingsVersion,
    values: stored.options,
  });
  return await copyResource(deps, current, {
    target: input,
    table: row.tableName,
    options,
    typeOverrides: stored.typeOverrides,
    settingsVersion: source.manifest.settingsVersion,
    // The options came out of this row: the load only goes on if, on taking the name, the row is
    // the same and no other load took it since it was read. If not, a refresh that took long to
    // open the source would overwrite a "Cambiar y cargar de nuevo" that finished in between, or
    // would create again a table just removed (review).
    claim: { replaces: { id: row.id, loadId: row.loadId } },
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
  });
}

function fail(): never {
  throw new AppError("internal", "The materialization row is missing");
}

/**
 * What `loadResource` and `refreshResource` share, once each one decided it can be done: open the
 * source, read with the installation caps and pass the rows to the store, which changes the table
 * at once and notes how it was read together with the columns.
 *
 * Nothing here is called without having gone through `assertFullConnectionAccess`.
 */
async function copyResource(
  deps: ResourceDeps,
  current: Actor,
  input: {
    target: Target;
    table: string;
    options: FieldValues;
    typeOverrides: Readonly<Record<string, CommonType>>;
    settingsVersion: number;
    /**
     * What is expected of the row of that name on taking it (`MaterializeRequest`): a new table, or
     * the one being replaced. A refresh also gives the load it read, because its options came out
     * of the row.
     */
    claim: { onlyNew: true } | { replaces: { id: string; loadId?: string | null } };
    signal?: AbortSignal;
    onProgress?: (progress: LoadProgress) => void;
  },
): Promise<LoadedTable> {
  const { target, table } = input;
  const resourceLoad: ResourceLoad = {
    settingsVersion: input.settingsVersion,
    options: { ...input.options },
    typeOverrides: { ...input.typeOverrides },
  };
  // What is going to be noted has to be able to be saved: it is known before asking the source for
  // anything (`materialize` checks it again before taking the name).
  resourceLoadDocument.serialize(resourceLoad);
  // The deadline of the whole load runs from here: opening the source and asking for the first page
  // happen before `materialize` sets its own, and a source that does not finish responding would
  // leave them waiting without end.
  const timeoutMs = Math.min(
    MATERIALIZATION_MAX_LOAD_MS,
    deps.timeouts?.loadMs ?? MATERIALIZATION_MAX_LOAD_MS,
  );
  const { signal, stop } = deadlineOf(input.signal, timeoutMs, deps.timeouts?.after);
  let session: ConnectorSession | undefined;
  let cursor: ResultCursor | undefined;
  try {
    let rows = 0;
    let bytes = 0;
    const report = () => input.onProgress?.({ phase: "loading", bytes, total: 0, rows });
    ({ session } = await openSource(deps, target, signal));
    report();
    cursor = await readOf(session, {
      options: input.options,
      typeOverrides: input.typeOverrides,
      // One row more than the cap: that way the store knows it went past, not that it just reached
      // it.
      maxRows: deps.limits.maxRows + 1,
      maxBatchRows: LOAD_BATCH_ROWS,
      maxBytesRead: deps.limits.maxBytesRead,
      timeoutMs,
      signal,
    });
    const reading = cursor;
    async function* batches() {
      for (let batch = await reading.next(); batch !== null; batch = await reading.next()) {
        rows += batch.length;
        bytes = reading.stats().bytesRead ?? bytes;
        report();
        yield batch;
      }
    }
    const record = await materialize(deps.db, deps.store, {
      workspaceId: target.workspaceId,
      connectionId: target.connectionId,
      table,
      columns: cursor.columns.map((column) => ({ name: column.name, type: column.type })),
      rows: batches(),
      resourceLoad,
      ...input.claim,
      maxRows: deps.limits.maxRows,
      signal,
      actorId: current.userId,
      ...(deps.now ? { now: deps.now } : {}),
    });
    return (await tablesOf(deps, target, { id: record.id }))[0] ?? fail();
  } catch (error) {
    await dropEmptyFailure(deps, target, table);
    // Removing the connection started while the resource was being read (ADR 0056): it no longer
    // exists.
    if (isConnectionDeleting(error)) throw new AppError("not_found", "Connection not found");
    throw error;
  } finally {
    stop();
    if (cursor) await closeWithin(cursor, CLOSE_GRACE_MS);
    if (session) await closeWithin(session, CLOSE_GRACE_MS);
  }
}

// ── What is loaded ─────────────────────────────────────────────────────────────────

/** The tables loaded from the connection, with how each one was read, and the load caps. */
export async function listResourceTables(
  deps: ResourceDeps,
  actor: Actor,
  target: Target,
): Promise<ResourceOverview> {
  await assertManager(deps.db, actor, target);
  await resourceSourceOf(deps, target);
  return {
    tables: await tablesOf(deps, target),
    limits: { maxRows: deps.limits.maxRows, maxBytesRead: deps.limits.maxBytesRead },
  };
}
