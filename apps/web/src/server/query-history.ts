/**
 * The run history (F1 task 30, ADR 0090): a single way of listing `query_run`, with filters and by
 * pages. The "Ejecuciones" tab of the editor uses it and, later, the agent: both enter through
 * `GET /api/w/[slug]/queries/runs` with the person's actor.
 *
 * Who sees what:
 *
 * - `audit.view` ("see audit and usage") sees the runs of all the workspace people.
 * - `query.edit` sees their own. Asking for another person's is a rejection (`forbidden`), not an
 *   empty list: that way "nobody ran" is not confused with "you cannot see it".
 * - Without either of the two, nothing.
 * - Everything goes bounded to the workspace of whoever asks; nothing that arrives through the
 *   address reaches the SQL without validation.
 *
 * What comes out is a closed list of fields (`lib/run-history-api.ts`): neither the fingerprint of
 * the values, nor the saved `error` as is. The `error` field is decided here, on reading and not
 * only on saving, because a row written before a policy existed brings the whole message:
 *
 * - The code, the class and the fixed message of the connector are seen by whoever lists.
 * - The original message of the source (`sourceMessage`) may repeat a value of a row or that of a
 *   parameter another person wrote (ADR 0031): only whoever ran that run sees it, if today they can
 *   edit queries and see the whole connection (the same rule with which it was shown to them on
 *   running). If it cannot be known, it is not shown. It goes written without credentials and
 *   trimmed.
 * - Nothing else of the saved `error` comes out: neither the columns a policy names, nor whatever
 *   it brings extra.
 *
 * The figures of what the source read are decided the same way, on reading. What a run read
 * (`bytesRead`) is from before the row filter: to whoever today does not receive all the rows of
 * that dataset it would tell how much there is of what they do not see, and by choosing the values
 * they run with they probe it (ADR 0090, revision). So:
 *
 * - `bytesRead` is not delivered to whoever has a row restriction on the dataset of the run,
 *   whether it is theirs or another person's.
 * - Of another person's run `rowCount`, `resultBytes` and `truncatedBy` are not delivered to them
 *   either: they are the rows that other person received, which may be those they do not see. Of
 *   their own yes: it is what they themselves received.
 * - Without a dataset (a loose query, or it was deleted), the connection decides: they are
 *   delivered to whoever sees it whole today. Without a connection it cannot be known, and they are
 *   not delivered.
 * - The row says so with `sizesWithheld`, so that nobody reads an empty as a zero.
 *
 * The order is by the database time (`created_at`) and, at equal time, by `id`, from the newest to
 * the oldest, like the audit (ADR 0077). The same cursor is used, with microseconds.
 */
import { type Actor, AppError, assertCan, can, scrub } from "@mixto/core";
import {
  type AuditCursor,
  type Database,
  encodeAuditCursor,
  parseAuditCursor,
  queryRun,
  user,
} from "@mixto/db";
import { rowsHeldBack } from "@mixto/query";
import { and, desc, eq, gte, inArray, isNotNull, lt, type SQL, sql } from "drizzle-orm";
import {
  RUN_HISTORY_DEFAULT_PAGE,
  RUN_HISTORY_MAX_PAGE,
  type RunErrorDto,
  type RunHistoryDto,
  type RunHistoryItemDto,
  type RunHistoryQuery,
} from "@/lib/run-history-api";
import { connectionAccess, datasetAccessDecision } from "./data-access";

/** The longest that comes out of an error message, in characters. */
export const RUN_ERROR_TEXT_MAX = 300;

type RunRow = typeof queryRun.$inferSelect;

/** A cursor of the list: the same as that of the audit (`{ at, id }` with microseconds). */
export type RunCursor = AuditCursor;

/** What is asked of the service: that of the route, with the dates already as instants. */
export type RunHistoryFilter = Omit<RunHistoryQuery, "after" | "from" | "to"> & {
  from?: Date;
  to?: Date;
  after?: RunCursor;
};

/** Cuts a text to `max` characters (without splitting a character), and says whether it cut. */
function clip(text: string, max: number): { text: string; truncated: boolean } {
  const chars = Array.from(text);
  return chars.length <= max
    ? { text, truncated: false }
    : { text: `${chars.slice(0, max).join("")}…`, truncated: true };
}

/** A short single-line text with letters, numbers and underscore; the rest does not come out. */
function token(value: unknown): string | null {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,59}$/.test(value) ? value : null;
}

/**
 * The error of a row as it comes out to whoever lists. `readSource` says whether whoever lists can
 * read the original message of the source. Every text passes through `scrub` and through the trim,
 * and of what was saved only the known fields are taken.
 */
export function publicRunError(row: RunRow, readSource: boolean): RunErrorDto | null {
  if (row.errorCode === null) return null;
  const stored: Record<string, unknown> =
    typeof row.error === "object" && row.error !== null && !Array.isArray(row.error)
      ? (row.error as Record<string, unknown>)
      : {};
  const message =
    typeof stored.message === "string"
      ? clip(scrub(stored.message), RUN_ERROR_TEXT_MAX).text
      : null;
  const original = typeof stored.sourceMessage === "string" ? stored.sourceMessage : null;
  const source = readSource && original !== null ? clip(scrub(original), RUN_ERROR_TEXT_MAX) : null;
  return {
    code: row.errorCode,
    errorClass: token(row.errorClass),
    reason: token(stored.reason),
    limit: token(stored.limit),
    message,
    sourceMessage: source?.text ?? null,
    sourceMessageTruncated: source?.truncated ?? false,
  };
}

/** Lists the runs whoever asks can see, with the given filters, one page at a time. */
export async function listQueryRuns(
  deps: { db: Database },
  actor: Actor,
  workspaceId: string,
  filter: RunHistoryFilter,
): Promise<RunHistoryDto> {
  const workspace = { type: "workspace" as const, workspaceId };
  const queries = { type: "query" as const, workspaceId };
  const seesAll = can(actor, "audit.view", workspace);
  // Without `audit.view`, they only see their own, and for that they have to be able to edit
  // queries.
  if (!seesAll) assertCan(actor, "query.edit", queries);
  if (!seesAll && filter.userId !== undefined && filter.userId !== actor.userId) {
    throw new AppError("forbidden", "Not allowed: other people's query runs", {
      details: { reason: "history_other_people" },
    });
  }
  const owner = seesAll ? filter.userId : actor.userId;

  const limit = Math.min(
    Math.max(filter.limit ?? RUN_HISTORY_DEFAULT_PAGE, 1),
    RUN_HISTORY_MAX_PAGE,
  );
  const conditions: (SQL | undefined)[] = [eq(queryRun.workspaceId, workspaceId)];
  if (owner !== undefined) conditions.push(eq(queryRun.userId, owner));
  if (filter.datasetId !== undefined) conditions.push(eq(queryRun.datasetId, filter.datasetId));
  if (filter.connectionId !== undefined) {
    conditions.push(eq(queryRun.connectionId, filter.connectionId));
  }
  if (filter.status !== undefined) conditions.push(eq(queryRun.status, filter.status));
  if (filter.origin !== undefined) conditions.push(eq(queryRun.origin, filter.origin));
  if (filter.from !== undefined) conditions.push(gte(queryRun.createdAt, filter.from));
  if (filter.to !== undefined) conditions.push(lt(queryRun.createdAt, filter.to));
  if (filter.after !== undefined) {
    // Row comparison: it follows the order of the list and does not lose those that tie on the
    // time. The cursor text enters with its microseconds, without passing through a `Date`.
    conditions.push(
      sql`(${queryRun.createdAt}, ${queryRun.id}) < (${filter.after.at}::timestamptz, ${filter.after.id}::uuid)`,
    );
  }

  const found = await deps.db
    .select({
      run: queryRun,
      cursorAt: sql<string>`to_char(${queryRun.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      userName: user.name,
    })
    .from(queryRun)
    .leftJoin(user, eq(user.id, queryRun.userId))
    .where(and(...conditions))
    .orderBy(desc(queryRun.createdAt), desc(queryRun.id))
    .limit(limit + 1);
  const shown = found.slice(0, limit);
  const last = shown[shown.length - 1];

  // The original message of the source: only that of one's own runs, and for each connection it is
  // asked once whether it is seen whole today.
  const mayEdit = can(actor, "query.edit", queries);
  const whole = new Map<string, Promise<boolean>>();
  const seesWhole = (connectionId: string): Promise<boolean> => {
    let known = whole.get(connectionId);
    if (known === undefined) {
      known = connectionAccess(deps.db, actor, { workspaceId, connectionId }).then(
        (found) => !found.governed || found.full,
        // If it cannot be known, it is not shown.
        () => false,
      );
      whole.set(connectionId, known);
    }
    return known;
  };

  // The figures of what the source read: for each dataset (or, without a dataset, for each
  // connection) it is asked once whether whoever lists receives all the rows today. If it cannot be
  // known, no.
  const heldOn = new Map<string, Promise<boolean>>();
  const rowsHeld = (run: RunRow): Promise<boolean> => {
    const { datasetId, connectionId } = run;
    if (datasetId !== null) {
      let known = heldOn.get(datasetId);
      if (known === undefined) {
        const target = { workspaceId, datasetId, columns: "published" } as const;
        known = datasetAccessDecision(deps.db, actor, target).then(rowsHeldBack, () => true);
        heldOn.set(datasetId, known);
      }
      return known;
    }
    if (connectionId === null) return Promise.resolve(true);
    return seesWhole(connectionId).then((sees) => !sees);
  };

  const runs: RunHistoryItemDto[] = [];
  for (const { run, userName } of shown) {
    const readSource =
      run.error !== null &&
      mayEdit &&
      run.userId === actor.userId &&
      run.connectionId !== null &&
      (await seesWhole(run.connectionId));
    const own = run.userId === actor.userId;
    // It is only asked if the row brings some figure that has to be decided.
    const read = run.bytesRead !== null;
    const received =
      !own && (run.rowCount !== null || run.resultBytes !== null || run.truncatedBy !== null);
    const held = (read || received) && (await rowsHeld(run));
    const theirs = held && !own;
    runs.push({
      id: run.id,
      at: run.createdAt.toISOString(),
      user:
        run.userId === null
          ? null
          : { id: run.userId, name: seesAll || run.userId === actor.userId ? userName : null },
      origin: run.origin,
      status: run.status,
      fromCache: run.fromCache,
      connectionId: run.connectionId,
      datasetId: run.datasetId,
      datasetVersion: run.datasetVersion,
      durationMs: run.durationMs,
      rowCount: theirs ? null : run.rowCount,
      truncatedBy: theirs ? null : run.truncatedBy,
      resultBytes: theirs ? null : run.resultBytes,
      bytesRead: held ? null : run.bytesRead,
      sizesWithheld: held,
      readUnconfirmed: run.readUnconfirmed,
      error: publicRunError(run, readSource),
    });
  }
  const cursor =
    found.length > limit && last !== undefined ? { at: last.cursorAt, id: last.run.id } : null;
  return {
    runs,
    next: cursor === null ? null : encodeAuditCursor(cursor),
    scope: seesAll ? "all" : "own",
  };
}

/** The cursor of an address. A badly formed, cut or invented one is a validation error. */
export function readRunCursor(text: string): RunCursor {
  const cursor = parseAuditCursor(text);
  if (cursor === null) {
    throw new AppError("validation_failed", "The request is not valid", {
      details: { reason: "invalid_cursor" },
    });
  }
  return cursor;
}

/**
 * How many rows whoever asks received the last time they read each published table whole. They are
 * theirs: what another person received may be rows they do not see.
 */
export async function lastRowsReceived(
  db: Database,
  actor: Actor,
  workspaceId: string,
  datasets: readonly string[],
): Promise<Map<string, { count: number; more: boolean }>> {
  if (datasets.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([queryRun.datasetId], {
      id: queryRun.datasetId,
      count: queryRun.rowCount,
      cut: queryRun.truncatedBy,
    })
    .from(queryRun)
    .where(
      and(
        eq(queryRun.workspaceId, workspaceId),
        eq(queryRun.userId, actor.userId),
        inArray(queryRun.datasetId, [...datasets]),
        eq(queryRun.origin, "editor"),
        eq(queryRun.status, "succeeded"),
        isNotNull(queryRun.datasetVersion),
      ),
    )
    .orderBy(queryRun.datasetId, desc(queryRun.createdAt));
  return new Map(
    rows.flatMap(({ id, count, cut }) =>
      id === null || count === null ? [] : [[id, { count, more: cut !== null }] as const],
    ),
  );
}
