/**
 * Loading and removing a materialization: the store keeps the rows and the `materialization` table
 * keeps the ledger of what there is (ADR 0033). The caller already decided they may do it: here
 * people's permissions are not checked, care is taken that the ledger and the store say the same.
 *
 * A load:
 * 1. Takes the name: the row is left `loading`, with the number of this load. If the name belongs to
 *    another connection, or there is another load in progress from less than an hour ago, it does
 *    not go on. Nor does it go on if the caller read the row before (`replaces`) and since then
 *    another load took it or it was removed, or if they asked for a new table (`onlyNew`) and there
 *    is already a loaded one with that name. What is going to be noted (`resourceLoad`) is checked
 *    before this step: an origin that cannot be stored does not get to change the table.
 * 2. Asks the store to load and swap the table in one go, and passes it what the ledger does with
 *    the load (`account`): leaving the row `ready` with the columns, the rows, the time and how it
 *    was read (`resourceLoad`). The store runs it in the same transaction in which it swaps the
 *    table (ADR 0069): both things are committed together or neither. The caller can add a step of
 *    their own (`onReady`) that runs right there, with the row already `ready`: what that step notes
 *    is committed or undone along with the table and its row (ADR 0105).
 * 3. If it went well, the row was already left `ready`; if not, `failed` with the error, and what
 *    was being queried before is still there, with its columns, its time and its earlier origin. If
 *    the process dies at any point, the row and the table say the same: the whole previous load or
 *    the whole new one.
 *
 * Removing takes the table and the row together, in one store transaction (ADR 0069).
 *
 * The audit log notes each finished load and each removed materialization, with names and counts,
 * never with values.
 */
import { SourceError, toSourceErrorData } from "@mixto/connectors";
import {
  AppError,
  isAppError,
  isUuid,
  MATERIALIZATION_FINGERPRINT_MAX_LENGTH,
  type MaterializationColumns,
  materializationColumnsDocument,
  type ResourceLoad,
  resourceLoadDocument,
} from "@mixto/core";
import { type Database, type DatabaseExecutor, materialization, recordAudit } from "@mixto/db";
import { and, eq, sql } from "drizzle-orm";
import { checkTableName } from "./names";
import type { LoadAccountStep, MaterializationStore, StoreColumn, StoreRows } from "./types";

/** A load that takes longer than this is given up as abandoned: another can take its place. */
export const MATERIALIZATION_STALE_LOAD_MS = 60 * 60 * 1000;
/**
 * The longest a load lasts: it cuts itself off before another can take its place, with a margin for
 * clocks that do not quite match between instances. That way a load that kept running never puts
 * its table on top of a newer one's.
 */
export const MATERIALIZATION_MAX_LOAD_MS = 50 * 60 * 1000;

export type MaterializationRecord = typeof materialization.$inferSelect;

/**
 * A step of the caller, inside the transaction in which the store swaps the table and the row is
 * left `ready` (ADR 0105). It receives the transaction and the row as it was left. If it fails, the
 * table and the row go back to how they were and the load fails with that error: never one without
 * the other.
 *
 * It runs inside the store transaction, so it must be short, touch only the app database (through
 * `tx`) and wait for nothing outside: what is slow (deleting files, talking to a network) goes
 * after `materialize` returns. It must be repeatable without harm.
 */
export type MaterializedStep = (
  tx: DatabaseExecutor,
  record: MaterializationRecord,
) => Promise<void>;

export interface MaterializeRequest {
  readonly workspaceId: string;
  readonly connectionId: string;
  /** The name it is written with in the query. */
  readonly table: string;
  readonly columns: readonly StoreColumn[];
  readonly rows: StoreRows;
  /** The fingerprint of the origin, to know later whether it changed. */
  readonly sourceFingerprint?: string | null;
  /**
   * How what is loaded was read from its source, to read it again the same way (ADR 0091). It is
   * noted along with the columns, in the transaction in which the store swaps the table (ADR 0069),
   * and a load that fails does not change it: it always describes the data being queried. Without
   * it, the table is left without an origin to refresh.
   */
  readonly resourceLoad?: ResourceLoad | null;
  /**
   * The table this load comes to replace: the row the caller saw before asking for it. On taking
   * the name it is checked, with the row already locked, that the row of that name is still that
   * one. If it no longer exists (it was removed, or the name now belongs to another row),
   * `not_found`. A load with `replaces` never creates the row.
   *
   * With `loadId`, also that no load has taken it since it was read (every load changes its number
   * on taking it); if another took it, `conflict` with reason `changed`. It is given by whoever
   * loads with something they took from the row: a refresh reads the source again with the options
   * noted in it. Without this, a whole load fits between reading the row and taking the name: the
   * refresh would overwrite with the earlier options a change that finished in between, or would
   * create again a just removed table. Whoever brings their own options (loading again from the
   * form) does not give it: they say which table they replace, not in what state they saw it (task
   * 28 review, ADR 0091).
   */
  readonly replaces?: { readonly id: string; readonly loadId?: string | null };
  /**
   * The load is of a new table: if with that name there is already a loaded table (a row that
   * finished some load), it does not go on: `conflict` with reason `table_exists` and which it is
   * (`tableId`). Replacing a table is asked for by saying which one (`replaces`), never by matching
   * the name: otherwise, loading with a name already in use takes the table and its origin without
   * warning. A row that never finished a load (a first one that failed or was abandoned) has
   * nothing to lose, and is taken. It does not go along with `replaces`.
   */
  readonly onlyNew?: boolean;
  /**
   * What the caller notes along with the load, in the same transaction (ADR 0105). Optional:
   * without it, the load is the usual one. A load that fails does not run it, and one that runs it
   * and fails is undone whole.
   */
  readonly onReady?: MaterializedStep;
  readonly maxRows?: number;
  /** The longest this load can last. Never more than `MATERIALIZATION_MAX_LOAD_MS`. */
  readonly maxLoadMs?: number;
  readonly signal?: AbortSignal;
  /** Who asked for the load. Empty if a task asked for it. */
  readonly actorId: string | null;
  /** The clock. For tests. */
  readonly now?: () => Date;
}

function conflict(
  reason: "table_taken" | "loading" | "changed" | "table_exists",
  more: Record<string, unknown> = {},
): AppError {
  return new AppError("conflict", "The materialization cannot be changed now", {
    details: { reason, ...more },
  });
}

/** The error as it is stored in the row: the source one complete, or the code and the reason. */
function storedError(error: unknown): Record<string, unknown> {
  const source = toSourceErrorData(error);
  if (source !== null) return { code: "source_error", source };
  if (!isAppError(error)) return { code: "internal" };
  const reason = typeof error.details.reason === "string" ? error.details.reason : null;
  return { code: error.code, reason };
}

function checkRequest(request: MaterializeRequest): void {
  if (!isUuid(request.workspaceId) || !isUuid(request.connectionId)) {
    throw new AppError("validation_failed", "The materialization request is not valid", {
      details: { reason: "invalid_reference" },
    });
  }
  checkTableName(request.table);
  const expected = request.replaces;
  if (
    expected !== undefined &&
    (!isUuid(expected.id) ||
      (expected.loadId !== undefined && expected.loadId !== null && !isUuid(expected.loadId)) ||
      request.onlyNew === true)
  ) {
    throw new AppError("validation_failed", "The materialization request is not valid", {
      details: { reason: "invalid_reference" },
    });
  }
  const print = request.sourceFingerprint;
  if (
    print !== undefined &&
    print !== null &&
    (print.length === 0 || print.length > MATERIALIZATION_FINGERPRINT_MAX_LENGTH)
  ) {
    throw new AppError("validation_failed", "The source fingerprint is not valid", {
      details: { reason: "invalid_fingerprint" },
    });
  }
}

/**
 * Loads a table of a connection from its source and leaves the ledger up to date. The name is still
 * unique in the workspace (one connection does not take another's), but the table lives in the
 * connection's place (ADR 0064). Returns the row as it was left. If the load fails, the row is left
 * `failed` and the error goes on its way.
 */
export async function materialize(
  db: Database,
  store: MaterializationStore,
  request: MaterializeRequest,
): Promise<MaterializationRecord> {
  checkRequest(request);
  const now = request.now ?? (() => new Date());
  const { workspaceId, connectionId, table } = request;
  const loadId = crypto.randomUUID();
  // What is going to be noted is checked before touching anything. If it cannot be stored (a value
  // the document does not admit), it is known here and not after the store swapped the table: there
  // the row would be left `loading` for an hour, describing a table that is no longer its own
  // (review).
  const resourceLoad =
    request.resourceLoad === undefined || request.resourceLoad === null
      ? null
      : resourceLoadDocument.serialize(request.resourceLoad);
  const expected = request.replaces;

  // 1. Take the name.
  const claimed = await db.transaction(async (tx) => {
    const startedAt = now();
    // Whoever comes to replace a row they read does not create it: if it is no longer there, it was
    // removed.
    if (expected === undefined) {
      await tx
        .insert(materialization)
        .values({
          workspaceId,
          connectionId,
          tableName: table,
          status: "loading",
          loadId,
          loadStartedAt: startedAt,
          createdBy: request.actorId,
        })
        .onConflictDoNothing();
    }
    const [row] = await tx
      .select()
      .from(materialization)
      .where(
        and(eq(materialization.workspaceId, workspaceId), eq(materialization.tableName, table)),
      )
      .for("update");
    if (expected !== undefined) {
      // The row that was read is no longer there (it was removed, or the name now belongs to
      // another row).
      if (row === undefined || row.id !== expected.id) {
        throw new AppError("not_found", "The materialization does not exist");
      }
      // Another load took it since it was read: what was read from it no longer counts.
      if (expected.loadId !== undefined && row.loadId !== expected.loadId) {
        throw conflict("changed");
      }
    }
    if (row === undefined) throw new AppError("internal", "The materialization row is missing");
    if (row.loadId === loadId) return row;
    if (row.connectionId !== connectionId) throw conflict("table_taken");
    const busy =
      row.status === "loading" &&
      row.loadStartedAt !== null &&
      startedAt.getTime() - row.loadStartedAt.getTime() < MATERIALIZATION_STALE_LOAD_MS;
    if (busy) throw conflict("loading");
    // A new table was asked for and there is already a loaded one with that name: it is not
    // replaced without saying so.
    if (request.onlyNew === true && row.refreshedAt !== null) {
      throw conflict("table_exists", { tableId: row.id });
    }
    const [taken] = await tx
      .update(materialization)
      .set({
        status: "loading",
        loadId,
        loadStartedAt: startedAt,
        error: null,
        updatedAt: startedAt,
      })
      .where(eq(materialization.id, row.id))
      .returning();
    if (taken === undefined) throw new AppError("internal", "The materialization row is missing");
    return taken;
  });

  // 2. Load, with its deadline (`MATERIALIZATION_MAX_LOAD_MS`).
  const maxLoadMs = Math.min(
    MATERIALIZATION_MAX_LOAD_MS,
    Math.max(1, Math.floor(request.maxLoadMs ?? MATERIALIZATION_MAX_LOAD_MS)),
  );
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort(new SourceError("timeout", "The load took longer than allowed"));
  }, maxLoadMs);
  timer.unref();
  const signal =
    request.signal === undefined
      ? deadline.signal
      : AbortSignal.any([request.signal, deadline.signal]);
  // 3. Leave the ledger up to date: the store does it inside the transaction in which it swaps the
  //    table (ADR 0069), with what was left loaded. All or nothing is committed.
  let done: MaterializationRecord | undefined;
  const account: LoadAccountStep = async (tx, loaded) => {
    const columns: MaterializationColumns = {
      columns: loaded.columns.map((column) => ({ ...column })),
    };
    const document = materializationColumnsDocument.serialize(columns);
    const finishedAt = now();
    const [ready] = await tx
      .update(materialization)
      .set({
        status: "ready",
        columns: document,
        rowCount: loaded.rowCount,
        sourceFingerprint: request.sourceFingerprint ?? null,
        resourceLoad,
        refreshedAt: finishedAt,
        error: null,
        updatedAt: finishedAt,
      })
      .where(and(eq(materialization.id, claimed.id), eq(materialization.loadId, loadId)))
      .returning();
    // Another load took the name while this one was running (this one went past an hour), or the
    // row was removed: the table swap is undone and the other rules.
    if (ready === undefined) throw conflict("loading");
    await recordAudit(tx, {
      workspaceId,
      actorId: request.actorId,
      action: "materialization.refreshed",
      entityType: "materialization",
      entityId: ready.id,
      after: {
        table,
        connectionId,
        rowCount: loaded.rowCount,
        columnCount: loaded.columns.length,
      },
    });
    // The caller's step, in the same transaction: if it fails, the row and the table are undone too
    // (ADR 0105).
    if (request.onReady !== undefined) await request.onReady(tx, ready);
    done = ready;
  };
  try {
    await store.replaceTable({
      workspaceId,
      connectionId,
      table,
      loadId,
      columns: request.columns,
      rows: request.rows,
      account,
      signal,
      ...(request.maxRows === undefined ? {} : { maxRows: request.maxRows }),
    });
  } catch (error) {
    // Only what is still `loading` with the number of this load moves to `failed`. If the store
    // committed the swap and the response was lost (the connection dropped on committing), the row
    // was already left `ready` with the new table and is not touched: that load finished (the
    // review).
    const [failed] = await db
      .update(materialization)
      .set({ status: "failed", error: storedError(error), updatedAt: now() })
      .where(
        and(
          eq(materialization.id, claimed.id),
          eq(materialization.loadId, loadId),
          eq(materialization.status, "loading"),
        ),
      )
      .returning({ id: materialization.id });
    if (failed === undefined) {
      const [landed] = await db
        .select()
        .from(materialization)
        .where(
          and(
            eq(materialization.id, claimed.id),
            eq(materialization.loadId, loadId),
            eq(materialization.status, "ready"),
          ),
        );
      if (landed !== undefined) return landed;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  // A store that swapped the table without running the ledger step left the row without its load:
  // it is a store failure, and it is said.
  if (done === undefined) {
    throw new AppError("internal", "The store changed the table without its materialization row");
  }
  return done;
}

/**
 * A step of the caller, inside the transaction in which the store removes the table and its row is
 * deleted (ADR 0105, review): the mirror of `MaterializedStep`. It receives the transaction and the
 * row that was removed. If it fails, the table and the row come back and the removal fails with
 * that error.
 *
 * The same holds as for the other step: short, only the app database (through `tx`), waiting for
 * nothing outside, and it can be repeated without harm.
 */
export type RemovedStep = (tx: DatabaseExecutor, record: MaterializationRecord) => Promise<void>;

export interface RemoveMaterializationRequest {
  readonly workspaceId: string;
  readonly materializationId: string;
  readonly actorId: string | null;
  /**
   * What the caller notes along with the removal, in the same transaction (ADR 0105, review).
   * Optional: without it, the removal is the usual one. A removal that removes nothing (`conflict`)
   * does not run it, and one that runs it and fails is undone whole.
   */
  readonly onRemoved?: RemovedStep;
  readonly now?: () => Date;
}

/**
 * Removes a materialization: its store table and its row, in one go (ADR 0069). The store removes
 * the table and, in the same transaction and with the lock a load puts its own with, runs the
 * ledger step: removing the row if it still names the load that was read, and noting it.
 *
 * - If a load took the name since the row was read (it put its table or not yet), the row already
 *   names another load: nothing is removed, the table comes back and it answers `conflict`. That
 *   load rules.
 * - If the row still names a load given up as abandoned that is in fact still alive, the row and
 *   the table go together, and that load, on getting to put its table, no longer finds its row and
 *   puts nothing. It does not depend on how long it takes.
 *
 * A table that can be queried and that the app no longer shows is never left, nor a ready row
 * without its table.
 *
 * The caller can add a step of their own (`onRemoved`) that runs right there, with the row already
 * removed: what it notes is committed or undone along with the removal (ADR 0105, review).
 */
export async function removeMaterialization(
  db: Database,
  store: MaterializationStore,
  request: RemoveMaterializationRequest,
): Promise<void> {
  const { workspaceId, materializationId } = request;
  const now = request.now ?? (() => new Date());
  if (!isUuid(workspaceId) || !isUuid(materializationId)) {
    throw new AppError("not_found", "The materialization does not exist");
  }
  const [row] = await db
    .select()
    .from(materialization)
    .where(
      and(eq(materialization.workspaceId, workspaceId), eq(materialization.id, materializationId)),
    );
  if (row === undefined) throw new AppError("not_found", "The materialization does not exist");
  const loading =
    row.status === "loading" &&
    row.loadStartedAt !== null &&
    now().getTime() - row.loadStartedAt.getTime() < MATERIALIZATION_STALE_LOAD_MS;
  if (loading) throw conflict("loading");

  let removed = false;
  // The table belongs to the connection that loaded it (ADR 0064): it is removed from its place,
  // and from no other.
  await store.dropTable({ workspaceId, connectionId: row.connectionId }, row.tableName, {
    account: async (tx) => {
      const [gone] = await tx
        .delete(materialization)
        .where(
          and(
            eq(materialization.id, row.id),
            eq(materialization.connectionId, row.connectionId),
            eq(materialization.tableName, row.tableName),
            row.loadId === null
              ? sql`${materialization.loadId} is null`
              : eq(materialization.loadId, row.loadId),
          ),
        )
        .returning();
      // A load took the name since the row was read: the removal is undone whole.
      if (gone === undefined) throw conflict("loading");
      await recordAudit(tx, {
        workspaceId,
        actorId: request.actorId,
        action: "materialization.deleted",
        entityType: "materialization",
        entityId: gone.id,
        before: { table: gone.tableName, connectionId: gone.connectionId, rowCount: gone.rowCount },
      });
      // The caller's step, in the same transaction: if it fails, the table and the row come back
      // (ADR 0105, review).
      if (request.onRemoved !== undefined) await request.onRemoved(tx, gone);
      removed = true;
    },
  });
  // A store that removed the table without running the ledger step left the row without its table:
  // it is a store failure, and it is said.
  if (!removed) {
    throw new AppError("internal", "The store removed the table without its materialization row");
  }
}
