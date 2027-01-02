/**
 * Running with limits and normalizing: the engine steps that talk to the source. It receives an
 * already open session and an already built query; opening and closing the session, authorizing and
 * noting in the history belong to the caller (the app).
 *
 * The engine enforces the limits by counting, even if the connector does not respect them:
 * - Rows: those of the limit and one more are requested. If the extra one arrives, the result is
 *   cut there and marked as truncated.
 * - Result size: each row is counted as it will go in the response. The one that does not fit cuts
 *   the result, which is left truncated. This limit does not travel to the connector.
 * - Bytes read: if the connector knows how to estimate, it is asked before and what goes over is
 *   not run. During the reading, what the source reports after each batch is looked at.
 * - Time: a single one to estimate, run and read. When it is up, the call is cancelled and the
 *   connector stops being awaited, whether it answers or not. Going over bytes or time is a source
 *   error (`limit_exceeded`, `timeout`) that says which limit it was and how much it was.
 *   Truncating is not an error: the result reports it.
 *
 * Normalizing: the connector delivers each value in the single form of its common type. Here it is
 * checked, row by row: a value that does not have it is a connector failure.
 *
 * Data access (ADR 0032): if the caller delivers the access decision of whoever asks, each row goes
 * through the gate (`access.ts`) as soon as it is read and before counting it. What this file
 * returns is already filtered: there is no intermediate result with extra rows or values.
 */
import {
  type Capability,
  type ColumnInfo,
  type CommonValue,
  type ConnectorSession,
  type ResultCursor,
  type Row,
  type SourceErrorClass,
  sourceErrorClass,
} from "@mixto/connectors";
import { type AccessDecision, AppError } from "@mixto/core";
import type { RowCalculation } from "@mixto/core/formula";
import { type AccessGate, openAccessGate, type ResultColumn } from "./access";
import type { CompiledQuery } from "./compile";
import type { RowPrefilter } from "./pushdown";
import {
  assertParams,
  checkColumns,
  checkRow,
  invalidResult,
  reported,
  untilAborted,
} from "./source-reading";

// ── Limits ────────────────────────────────────────────────────────────────────────────

/** The four limits of an execution. */
export interface QueryLimits {
  /** Rows returned, at most. */
  readonly maxRows: number;
  /** Time to estimate, run and read, in milliseconds. */
  readonly timeoutMs: number;
  /** Size of the result as it goes in the response, in bytes. */
  readonly maxResultBytes: number;
  /** Bytes the source may read. */
  readonly maxBytesRead: number;
}

export const LIMIT_KEYS = ["maxRows", "timeoutMs", "maxResultBytes", "maxBytesRead"] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

/** What someone asks to lower of the limits: any of the four, or none. */
export type LowerLimits = { readonly [K in LimitKey]?: number | undefined };

const isLimit = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

/**
 * The limits of an execution: the installation's ceiling, lowered by what the connection, the
 * dataset or the request ask. What asks to go up stays at the ceiling: it is never raised. A value
 * that is not an integer from 1 is rejected.
 */
export function narrowLimits(
  ceiling: QueryLimits,
  ...lower: readonly (LowerLimits | null | undefined)[]
): QueryLimits {
  for (const key of LIMIT_KEYS) {
    if (!isLimit(ceiling[key])) {
      throw new AppError("internal", "The installation limits are not valid");
    }
  }
  const out: Record<LimitKey, number> = { ...ceiling };
  for (const limits of lower) {
    if (limits === null || limits === undefined) continue;
    for (const key of LIMIT_KEYS) {
      const value = limits[key];
      if (value === undefined) continue;
      if (!isLimit(value)) {
        throw new AppError("validation_failed", "A limit must be a whole number from 1", {
          details: { reason: "invalid_limits", limit: key },
        });
      }
      out[key] = Math.min(out[key], value);
    }
  }
  return out;
}

// ── What it returns ────────────────────────────────────────────────────────────────────

/** Why a result was cut. */
export type TruncatedBy = "rows" | "result_size";

export interface QueryStats {
  /** Rows returned. */
  readonly rows: number;
  /** Size of the columns and rows returned, as they go in the response. */
  readonly resultBytes: number;
  /** What the source said it read, if it said. */
  readonly bytesRead: number | null;
  /** What the connector estimated before running, if it knows how to estimate. */
  readonly estimatedBytesRead: number | null;
  readonly durationMs: number;
}

export interface QueryResult {
  /**
   * The columns delivered. With a policy, without the hidden ones and with the empty ones marked.
   */
  readonly columns: readonly ResultColumn[];
  readonly rows: readonly Row[];
  readonly truncated: boolean;
  readonly truncatedBy: TruncatedBy | null;
  readonly stats: QueryStats;
}

// ── Errors ────────────────────────────────────────────────────────────────────────────

/** Which limit cut an execution with an error. */
export type LimitError = "bytes_read" | "time";

/**
 * An engine limit that was passed: a source error with its class, plus which limit it was and how
 * much it was. It brings no source message.
 */
export function limitError(errorClass: SourceErrorClass, limit: LimitError, max: number): AppError {
  const message =
    limit === "time"
      ? "The query did not finish within the time limit"
      : "The query reads more than the limit allows";
  return new AppError("source_error", message, { details: { errorClass, limit, max } });
}

/** The execution was cancelled because whoever asked for it no longer waits. */
export function cancelledError(): AppError {
  return new AppError("conflict", "The query was cancelled", { details: { reason: "cancelled" } });
}

// ── What the source reads and the person does not receive ────────────────────────────────────────

/**
 * Does whoever asks receive fewer rows than the source reads? Yes when their access decision
 * filters rows for them (`filtered`) and also when it leaves them none (`none`): in both cases the
 * source estimates and reads before that decision. Then no number that counts what the source reads
 * (estimated bytes, bytes read) is delivered to them, or compared with a cap they can move: it
 * would say how much there is of what they do not see (ADR 0090, revision).
 */
export function rowsHeldBack(access: AccessDecision | null): boolean {
  return access !== null && access.rows.kind !== "all";
}

// ── Confirming a large read ───────────────────────────────────────────────────────

/**
 * The warning threshold of a connection (ADR 0090): from how many estimated bytes one has to
 * confirm before running, and what whoever asks already accepted. It is not a limit: with the
 * confirmation, the query runs. It only holds in a source that estimates; one that does not know
 * how to estimate runs directly.
 */
export interface ReadConfirmation {
  /** From how many estimated bytes read confirmation is asked. */
  readonly thresholdBytes: number;
  /**
   * What whoever asks accepted: the bytes they saw in the rejection, or `null` if they accepted
   * without a number (the source did not report them, or they are not delivered to them). Without
   * this, they confirmed nothing.
   */
  readonly accepted?: { readonly bytesRead: number | null } | undefined;
  /**
   * There is no one to confirm (the prewarming): it runs all the same, and the caller leaves it
   * noted (`onPassed`).
   */
  readonly unattended?: boolean | undefined;
  /**
   * The estimate reached the threshold and the query goes on: confirmed, or with no one to confirm.
   */
  readonly onPassed?: ((passed: ReadConfirmationPassed) => void) | undefined;
}

export interface ReadConfirmationPassed {
  readonly outcome: "confirmed" | "unattended";
  /** What the source estimated, or `null` if it did not report bytes. */
  readonly estimatedBytesRead: number | null;
}

/**
 * The read has to be confirmed: nothing was run. It carries the threshold and, if delivered, the
 * estimate.
 */
export function readConfirmationError(
  thresholdBytes: number,
  estimatedBytesRead: number | null,
  withheld: boolean,
): AppError {
  return new AppError("conflict", "The query reads enough to need a confirmation", {
    details: {
      reason: "read_confirmation_required",
      confirmReadBytes: thresholdBytes,
      estimatedBytesRead: withheld ? null : estimatedBytesRead,
      withheld,
    },
  });
}

/**
 * Decides, with what the source has just estimated, whether the query can go on. It goes right
 * after estimating and before running or launching a job, on the only path that goes to the source:
 * that way it does not depend on the caller having estimated before or on what their screen knew.
 *
 * - Under the threshold: it goes on.
 * - At the threshold or above, or without reported bytes (it cannot be known): it goes on only if
 *   whoever asks accepted that same thing. Accepting a number covers up to that number: if the
 *   estimate grew (another published version, other values, the source changed), it is asked again.
 *   Accepting without a number covers only the case where there is no number to show.
 * - `withheld`: whoever asks does not receive all the rows (`rowsHeldBack`) and the number is not
 *   delivered to them (it is from before their filter). Then they accept without a number, and that
 *   covers it.
 */
export function passReadConfirmation(
  confirmation: ReadConfirmation | undefined,
  estimatedBytesRead: number | null,
  withheld: boolean,
): void {
  if (confirmation === undefined) return;
  const { thresholdBytes, accepted } = confirmation;
  if (estimatedBytesRead !== null && estimatedBytesRead < thresholdBytes) return;
  if (confirmation.unattended === true) {
    confirmation.onPassed?.({ outcome: "unattended", estimatedBytesRead });
    return;
  }
  const covered =
    accepted !== undefined &&
    (withheld || estimatedBytesRead === null
      ? accepted.bytesRead === null
      : accepted.bytesRead !== null && estimatedBytesRead <= accepted.bytesRead);
  if (!covered) throw readConfirmationError(thresholdBytes, estimatedBytesRead, withheld);
  confirmation.onPassed?.({ outcome: "confirmed", estimatedBytesRead });
}

// ── Running ───────────────────────────────────────────────────────────────────────────

/** Rows per batch asked of the connector. */
export const BATCH_ROWS = 1000;

/** What completes the rows of a source with the calculated columns of its dataset (ADR 0520). */
export type CalculatedRows = RowCalculation<ColumnInfo, CommonValue>;

export interface ExecuteOptions {
  /** The open session. The caller closes it. */
  readonly session: ConnectorSession;
  /** What the connector manifest declares. */
  readonly capabilities: readonly Capability[];
  readonly query: CompiledQuery;
  readonly limits: QueryLimits;
  /**
   * The access decision of whoever asks about this result (`decideAccess` of `@mixto/core`). With
   * `null` the result comes out whole: it is a query without a policy. The caller decides when it
   * applies; this file only applies it, and applies it whenever it comes.
   *
   * It is mandatory on purpose: whoever runs has to say which decision applies, also when it is
   * none. Forgetting it does not compile.
   */
  readonly access: AccessDecision | null;
  /**
   * The decision already written in the query text (`compilePushdown`, ADR 0226): the rows arrive
   * filtered and it is not applied again here. It counts the same for what is delivered of the
   * estimate to whoever does not see all the rows.
   */
  readonly appliedAccess?: AccessDecision | null | undefined;
  /**
   * The row policies placed at the source before reading (`rowPrefilter`). It only saves rows:
   * `access` is applied all the same. The estimate and the large read warning are made over
   * `query`, as without a filter.
   */
  readonly prefilter?: RowPrefilter | null | undefined;
  /**
   * What completes each row with the calculated columns of the dataset (`calculateRows`, ADR 0520), given those
   * the source brings. It goes before the gate: for the policy they are columns like any other.
   */
  readonly calculate?: ((columns: readonly ColumnInfo[]) => CalculatedRows | null) | undefined;
  /**
   * The warning threshold of the connection and what whoever asks accepted (ADR 0090). Without
   * this, the connection does not ask to confirm. It is looked at with the estimate of this same
   * call, before running.
   */
  readonly readConfirmation?: ReadConfirmation | undefined;
  /** Fires when whoever asked stops waiting. */
  readonly signal?: AbortSignal | undefined;
  /**
   * What was already used of the time before calling, in milliseconds (opening the session, with
   * `withinTime`). It is discounted from the limit; the error still reports the whole limit.
   */
  readonly elapsedMs?: number | undefined;
  /** The clock, in milliseconds. For tests. */
  readonly now?: (() => number) | undefined;
}

/** Bytes of a text in UTF-8, without building the encoded text. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * The row cap asked of the source. It counts before filtering: with a row filter it would cut those
 * the person can see, so there there is no cap and the engine stops reading when it gathers the
 * visible ones (ADR 0032). It is also used by whoever launches a job at the source to collect it
 * later (task 11), which has to ask the same.
 */
export function sourceRowLimit(
  limits: Pick<QueryLimits, "maxRows">,
  access: AccessDecision | null,
): number {
  return access?.rows.kind === "filtered" ? Number.MAX_SAFE_INTEGER : limits.maxRows + 1;
}

/**
 * Estimates, runs, reads and checks. It cuts with a source error if it goes over bytes or time, and
 * with `cancelled` if whoever asked stopped waiting. It always closes the result.
 */
export async function executeQuery(options: ExecuteOptions): Promise<QueryResult> {
  const { session, limits } = options;
  let { query } = options;
  const now = options.now ?? (() => performance.now());
  const started = now();
  // Not saying the decision is not the same as "no policy": there nothing is run.
  const access = options.access;
  if (access === undefined) {
    throw new AppError("internal", "The access decision is missing", {
      details: { reason: "access_decision_missing" },
    });
  }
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
  // The row cap the connector receives counts before filtering: with a row filter it would cut
  // those the person can see. There no cap is put on it, and the engine stops reading when it
  // gathers the visible ones. Time and bytes read still rule.
  const sourceRows = sourceRowLimit(limits, access);
  let cursor: ResultCursor | undefined;
  let opening: Promise<ResultCursor> | undefined;
  let estimatedBytesRead: number | null = null;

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
      // The warning threshold of the connection (ADR 0090): with what was just estimated, before
      // running.
      passReadConfirmation(
        options.readConfirmation,
        estimatedBytesRead,
        rowsHeldBack(access) || rowsHeldBack(options.appliedAccess ?? null),
      );
    }

    const { prefilter } = options;
    /** The unfiltered query, if what is going to be asked is the filtered one. */
    let entire: CompiledQuery | undefined;
    if (prefilter) {
      // First the columns, without rows: with them it is known whether the filter can be written
      // the same. The author's query goes inside another, and not every query admits it (a `show`,
      // or two columns with the same name in some sources): if the source does not understand it
      // like that, it is read as it is and the gate filters each row.
      try {
        opening = execute.call(
          session,
          {
            sql: prefilter.probe.sql,
            params: prefilter.probe.params,
            limits: {
              maxRows: 1,
              maxBatchRows: 1,
              timeoutMs: Math.max(1, Math.ceil(budget - (now() - started))),
              maxBytesRead: limits.maxBytesRead,
            },
          },
          call,
        );
        cursor = await untilAborted(opening, signal);
        const narrowed = prefilter.narrow(cursor.columns);
        await closeWithin(cursor, CLOSE_GRACE_MS);
        if (narrowed !== null) {
          assertParams(narrowed.params);
          entire = query;
          query = narrowed;
        }
      } catch (error) {
        if (signal.aborted || sourceErrorClass(error) !== "syntax") throw error;
      }
      cursor = undefined;
      opening = undefined;
    }

    const open = ({ sql, params, whole = false }: CompiledQuery): Promise<ResultCursor> => {
      const timeoutMs = Math.max(1, Math.ceil(budget - (now() - started)));
      opening = execute.call(
        session,
        {
          sql,
          params,
          limits: {
            maxRows: sourceRows,
            maxBatchRows: Math.min(BATCH_ROWS, sourceRows),
            timeoutMs,
            maxBytesRead: limits.maxBytesRead,
          },
          ...(whole ? { whole } : {}),
        },
        call,
      );
      return untilAborted(opening, signal);
    };
    try {
      cursor = await open(query);
    } catch (error) {
      // A column of a type the source cannot compare like that: it is read whole and the gate
      // filters.
      if (entire === undefined || signal.aborted || sourceErrorClass(error) !== "syntax")
        throw error;
      cursor = await open(entire);
    }

    const types = checkColumns(cursor.columns);
    const calculation = options.calculate?.(cursor.columns) ?? null;
    const brought = calculation?.columns ?? cursor.columns;
    // The gate is built with the source columns. If the policy does not match them, it cuts here,
    // before reading a single row.
    const gate: AccessGate | null = access === null ? null : openAccessGate(access, brought);
    const columns: readonly ResultColumn[] = gate === null ? brought : gate.columns;
    const rows: Row[] = [];
    let resultBytes = utf8Length(JSON.stringify(columns));
    let truncatedBy: TruncatedBy | null = null;

    // Whoever receives no row reads none: they are left with the columns.
    reading: while (gate === null || gate.readsRows) {
      const batch: unknown = await untilAborted(cursor.next(), signal);
      if (batch === null) break;
      if (!Array.isArray(batch)) throw invalidResult("batch");
      for (const raw of batch) {
        const read = checkRow(raw, types);
        const checked = calculation === null ? read : calculation.complete(read);
        // First the gate: a row the person does not receive does not count for any limit, so a cut
        // result says nothing about the rows they do not see.
        const row = gate === null ? checked : gate.admit(checked);
        if (row === null) continue;
        if (rows.length >= limits.maxRows) {
          truncatedBy = "rows";
          break reading;
        }
        const size = utf8Length(JSON.stringify(row)) + 1;
        if (resultBytes + size > limits.maxResultBytes) {
          truncatedBy = "result_size";
          break reading;
        }
        rows.push(row);
        resultBytes += size;
      }
      const read = reported(cursor.stats().bytesRead);
      if (read !== null && read > limits.maxBytesRead) {
        throw limitError("limit_exceeded", "bytes_read", limits.maxBytesRead);
      }
      signal.throwIfAborted();
    }

    return {
      columns,
      rows,
      truncated: truncatedBy !== null,
      truncatedBy,
      stats: {
        rows: rows.length,
        resultBytes,
        bytesRead: reported(cursor.stats().bytesRead),
        estimatedBytesRead,
        durationMs: Math.max(0, Math.round(now() - started)),
      },
    };
  } catch (error) {
    if (deadline.signal.aborted) throw limitError("timeout", "time", limits.timeoutMs);
    if (caller?.aborted) throw cancelledError();
    throw error;
  } finally {
    clearTimeout(timer);
    // A connector that does not answer on closing does not stop the response: closing the session,
    // which is the caller's, releases what is left.
    if (cursor !== undefined) await closeWithin(cursor, CLOSE_GRACE_MS);
    // It stopped waiting before the connector delivered the result: if it delivers it late, it is
    // closed without waiting for it.
    else opening?.then((late) => void closeWithin(late, CLOSE_GRACE_MS)).catch(() => {});
  }
}

/**
 * Runs `work` within `timeoutMs`, with a signal that fires when the time is up or when whoever
 * asked stops waiting. In that case it stops waiting for `work`, whether it answers or not: it
 * throws the time error (with `max: timeoutMs`) or `cancelled`, and if `work` finishes late it
 * delivers what it returned to `late`, to close it. It is for opening the session, which the
 * connector may never answer.
 *
 * `elapsedMs` is what was already spent of the time before calling (for example, waiting for
 * another request that was computing the same, ADR 0041): it is discounted, and the error still
 * says the whole limit.
 */
export async function withinTime<T>(
  timeoutMs: number,
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
  late: (value: T) => void,
  elapsedMs = 0,
): Promise<T> {
  const deadline = new AbortController();
  const budget = timeoutMs - Math.max(0, elapsedMs);
  const timer = setTimeout(() => deadline.abort(), Math.max(0, budget));
  if (budget <= 0) deadline.abort();
  const combined =
    signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal]);
  let pending: Promise<T> | undefined;
  try {
    combined.throwIfAborted();
    pending = work(combined);
    return await untilAborted(pending, combined);
  } catch (error) {
    if (combined.aborted) pending?.then(late, () => {});
    if (deadline.signal.aborted) throw limitError("timeout", "time", timeoutMs);
    if (signal?.aborted) throw cancelledError();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** How long is waited for a connector to close something before going on without it. */
export const CLOSE_GRACE_MS = 2000;

/**
 * Closes and waits at most `ms`. An error on closing does not cover the result or the earlier
 * error.
 */
export async function closeWithin(target: { close(): Promise<void> }, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([Promise.resolve(target.close()).catch(() => {}), waited]);
  } catch {
    // `close` threw before returning a promise.
  } finally {
    clearTimeout(timer);
  }
}
