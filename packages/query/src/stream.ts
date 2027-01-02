/**
 * Reading a whole result in batches and passing it to whoever saves it, without gathering it in
 * memory: the refresh of a saved dataset (F4 task 3, ADR 0269).
 *
 * It talks to the source the same as `executeQuery`: it estimates first if the connector knows how,
 * asks to confirm a large read, enforces the time and the bytes even if the connector does not
 * respect them, and checks each value. It differs in two things:
 * - It does not truncate. A half result saved as if it were whole would give another figure, so
 *   going over the rows is an error.
 * - It applies no access decision and therefore **returns no rows**: it delivers them only to
 *   `consume`, and what it returns are counts. The caller saves what it reads and applies each
 *   person's access on reading what was saved.
 *
 * The time is a single one to estimate, run, read and save: `consume` receives the signal and stops
 * writing when it is activated.
 */
import type {
  Capability,
  ColumnInfo,
  ConnectorSession,
  ResultCursor,
  Row,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import type { CompiledQuery } from "./compile";
import {
  BATCH_ROWS,
  type CalculatedRows,
  CLOSE_GRACE_MS,
  cancelledError,
  closeWithin,
  limitError,
  passReadConfirmation,
  type QueryLimits,
  type ReadConfirmation,
} from "./execute";
import {
  assertParams,
  checkColumns,
  checkRow,
  invalidResult,
  reported,
  untilAborted,
} from "./source-reading";

export interface StreamOptions {
  /** The open session. The caller closes it. */
  readonly session: ConnectorSession;
  /** What the connector's manifest declares. */
  readonly capabilities: readonly Capability[];
  readonly query: CompiledQuery;
  /** The limits. The size is measured by whoever saves, who knows how much it really takes up. */
  readonly limits: Omit<QueryLimits, "maxResultBytes">;
  /** The warning threshold of the connection and what whoever asks accepted (ADR 0090). */
  readonly readConfirmation?: ReadConfirmation | undefined;
  /** Activated when whoever asked stops waiting. */
  readonly signal?: AbortSignal | undefined;
  /** What was already used of the time before calling, in milliseconds. */
  readonly elapsedMs?: number | undefined;
  /** The clock, in milliseconds. For tests. */
  readonly now?: (() => number) | undefined;
  /** What completes each row with the calculated columns of the dataset (`calculateRows`, ADR 0520). */
  readonly calculate?: ((columns: readonly ColumnInfo[]) => CalculatedRows | null) | undefined;
}

/** What whoever saves receives. */
export interface ResultStream {
  readonly columns: readonly ColumnInfo[];
  /** The rows, already checked, in the order of the source. It is walked only once. */
  readonly batches: AsyncIterable<readonly Row[]>;
  /** Activated when the time is up or when whoever asked stops waiting. */
  readonly signal: AbortSignal;
}

export interface StreamStats {
  readonly rows: number;
  /** What the source said it read, if it said so. */
  readonly bytesRead: number | null;
  readonly estimatedBytesRead: number | null;
}

/** The result has more rows than those allowed to be saved. */
export function tooManyRowsError(maxRows: number): AppError {
  return new AppError("validation_failed", "The result has more rows than allowed", {
    details: { reason: "too_many_rows", maxRows },
  });
}

/**
 * Estimates, runs and passes the result to `consume`. It returns what `consume` returned and the
 * read counts. If `consume` ends, the run ended well even if the time is up at that instant: what
 * was saved is already saved.
 */
export async function streamQuery<T>(
  options: StreamOptions,
  consume: (stream: ResultStream) => Promise<T>,
): Promise<{ readonly value: T; readonly stats: StreamStats }> {
  const { session, limits, query } = options;
  const now = options.now ?? (() => performance.now());
  const started = now();
  assertParams(query.params);
  const execute = session.execute;
  if (execute === undefined) {
    throw new AppError("validation_failed", "This connection does not run queries", {
      details: { reason: "not_a_query_source" },
    });
  }

  const budget = limits.timeoutMs - (reported(options.elapsedMs) ?? 0);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), Math.max(0, budget));
  if (budget <= 0) deadline.abort();
  const caller = options.signal;
  const signal =
    caller === undefined ? deadline.signal : AbortSignal.any([caller, deadline.signal]);
  const call = { signal };
  let cursor: ResultCursor | undefined;
  let opening: Promise<ResultCursor> | undefined;
  let estimatedBytesRead: number | null = null;
  let rows = 0;

  try {
    signal.throwIfAborted();
    if (options.capabilities.includes("estimate") && session.estimate !== undefined) {
      const estimate = await untilAborted(
        session.estimate.call(session, { sql: query.sql, params: query.params }, call),
        signal,
      );
      estimatedBytesRead = reported(estimate.bytesRead);
      if (estimatedBytesRead !== null && estimatedBytesRead > limits.maxBytesRead) {
        throw limitError("limit_exceeded", "bytes_read", limits.maxBytesRead);
      }
      passReadConfirmation(options.readConfirmation, estimatedBytesRead, false);
    }

    // One more row, to know it went over: a connector that cuts at the cap does not say so.
    const sourceRows = limits.maxRows + 1;
    opening = execute.call(
      session,
      {
        sql: query.sql,
        params: query.params,
        limits: {
          maxRows: sourceRows,
          maxBatchRows: Math.min(BATCH_ROWS, sourceRows),
          timeoutMs: Math.max(1, Math.ceil(budget - (now() - started))),
          maxBytesRead: limits.maxBytesRead,
        },
        ...(query.whole === true ? { whole: true } : {}),
      },
      call,
    );
    const reading = await untilAborted(opening, signal);
    cursor = reading;
    const types = checkColumns(reading.columns);
    const calculation = options.calculate?.(reading.columns) ?? null;

    let finished = false;
    const batches = (async function* (): AsyncGenerator<readonly Row[]> {
      for (;;) {
        const batch: unknown = await untilAborted(reading.next(), signal);
        if (batch === null) break;
        if (!Array.isArray(batch)) throw invalidResult("batch");
        const checked = batch.map((row: unknown) => {
          const read = checkRow(row, types);
          return calculation === null ? read : calculation.complete(read);
        });
        rows += checked.length;
        if (rows > limits.maxRows) throw tooManyRowsError(limits.maxRows);
        const read = reported(reading.stats().bytesRead);
        if (read !== null && read > limits.maxBytesRead) {
          throw limitError("limit_exceeded", "bytes_read", limits.maxBytesRead);
        }
        signal.throwIfAborted();
        if (checked.length > 0) yield checked;
      }
      finished = true;
    })();
    const columns = calculation?.columns ?? reading.columns;
    const value = await consume({ columns, batches, signal });
    // Saving only a part and giving it as whole would be another figure.
    if (!finished) {
      throw new AppError("internal", "The result was not read to its end", {
        details: { reason: "partial_read" },
      });
    }
    return {
      value,
      stats: { rows, bytesRead: reported(reading.stats().bytesRead), estimatedBytesRead },
    };
  } catch (error) {
    if (deadline.signal.aborted) throw limitError("timeout", "time", limits.timeoutMs);
    if (caller?.aborted) throw cancelledError();
    throw error;
  } finally {
    clearTimeout(timer);
    if (cursor !== undefined) await closeWithin(cursor, CLOSE_GRACE_MS);
    else opening?.then((late) => void closeWithin(late, CLOSE_GRACE_MS)).catch(() => {});
  }
}
