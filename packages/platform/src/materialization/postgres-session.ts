/**
 * The read session of the store in Postgres: a connection of the isolated role of a file connection
 * (ADR 0064), one call at a time. It has the shape of the session of a connector of the SQL family,
 * so the query engine uses it like any other (ADR 0033).
 *
 * - Each query runs in a read-only transaction that sets everything the session needs
 *   (`set local`): the deadline, the connection's schema as the only place to look for tables, the
 *   UTC zone and the output formats that the conversion expects. Nothing is set on connecting: that
 *   way the session works the same through a connection broker that hands out a different
 *   connection per transaction.
 * - The query goes inside a database cursor (`declare … cursor for`), so it can only be a read: the
 *   rest (`set`, `do`, `commit`, `prepare`, `listen`, `copy`) does not even run. The result is
 *   asked for in batches (`fetch`): it is not loaded whole into memory.
 * - The two deadlines can be changed by the query itself (`set_config`) while it delivers rows. The
 *   database counts that of each statement anew on each batch: the session sets it before each one,
 *   with the time left, and no batch runs without a deadline. That of the idle transaction is
 *   counted when the batch ends: the session sets it again right after each one, in the same
 *   request, so that what the query has done with it does not reach the wait.
 * - Cancelling releases the connection, and the pool asks the server to cancel what was running
 *   (ADR 0069). If that request does not arrive, what was running ends, at the latest, with its
 *   deadline.
 * - Texts always arrive in UTF-8, which is how the library reads them, and floating point decimals
 *   arrive complete. The query can change the two settings this depends on (`client_encoding` and
 *   `extra_float_digits`, with `set_config` or with a function that does it), and the server writes
 *   the rows of a `fetch` only when it has finished it, with whatever values there are then. That
 *   is why each batch sets them before the `fetch` and reads them afterwards, in the same request:
 *   if either was left changed, the batch is not delivered and the call fails (ADR 0080).
 *
 * Isolation does not depend on this session: it is given by the role it connects with. The
 * read-only transaction and the fixed schema make a correct query work; no query, however it is put
 * together, reaches beyond what the role can read.
 */
import {
  assertExecutionLimits,
  assertMaxResources,
  type CallOptions,
  type Catalog,
  type CatalogResource,
  type ColumnInfo,
  cursorFromBatches,
  type Row,
  SourceError,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import type { ClientBase, QueryArrayResult, QueryConfig } from "pg";
import { lostConnection, toStoreError } from "./postgres-errors";
import {
  columnsOf,
  commonTypeOfOid,
  createRowConverter,
  paramText,
  RAW_TEXT_TYPES,
} from "./postgres-values";
import type { StoreSession } from "./types";

/**
 * How long to wait for the server to release what it had before giving the connection up for lost.
 */
const RELEASE_TIMEOUT_MS = 5000;
/** The deadline of a catalog read. */
const INTROSPECT_TIMEOUT_MS = 30_000;
/** The longest deadline the server accepts, in milliseconds (almost 25 days). */
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;
/** The encoding with which all texts are asked for and read: the one the library decodes. */
const READ_ENCODING = "UTF8";
/**
 * With how many extra digits the server writes a floating point decimal (`extra_float_digits`).
 * With this value it writes it complete: read back it is the same number. From 0 down it rounds it.
 */
const FLOAT_DIGITS = 3;

type Text = string | null;

/** A quoted name: inside the double quotes only the quote is repeated. */
export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** The deadline as the server accepts it: an integer of milliseconds, from 1 to the cap. */
function serverTimeout(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs)) return 1;
  return Math.min(MAX_STATEMENT_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)));
}

/**
 * How long the transaction may stay open doing nothing: if whoever reads disappears without
 * closing, the database closes it on its own and releases its tables.
 */
function setIdleTimeout(timeoutMs: number): string {
  return `set local idle_in_transaction_session_timeout = ${serverTimeout(timeoutMs)}`;
}

/** How long a statement of the transaction may run. */
function setStatementTimeout(timeoutMs: number): string {
  return `set local statement_timeout = ${serverTimeout(timeoutMs)}`;
}

/**
 * Sets what the transaction has left: how long a statement may run and how long the transaction may
 * stay open doing nothing.
 */
function setTimeouts(timeoutMs: number): string {
  return `${setStatementTimeout(timeoutMs)}; ${setIdleTimeout(timeoutMs)}`;
}

/**
 * A session setting on which depends how the server writes the values of a row, and that the query
 * can change while it runs.
 */
interface PinnedSetting {
  readonly name: string;
  /** The value the session sets, written as the server says it in a `show`. */
  readonly value: string;
  /** What would happen to the result with another value. It goes in the source message. */
  readonly harm: string;
}

/**
 * The settings that each batch sets before the `fetch` and reads afterwards. They are those that,
 * if changed, deliver a value different from the one in the database without giving an error:
 *
 * - `client_encoding`: the library always reads UTF-8, and with another encoding the text arrives
 *   badly decoded (like another change in the Postgres connector).
 * - `extra_float_digits`: from 0 down the server rounds floating point decimals when writing them
 *   (`123456.789` comes out as `100000`).
 *
 * The rest that `beginRead` sets (`DateStyle`, `IntervalStyle`, `bytea_output`) either fails in the
 * converter if the query changes it, or does not change the value that arrives: see ADR 0080.
 *
 * The order matters only for reading what the request answers (`FetchPlan.reads`).
 */
const PINNED_SETTINGS: readonly PinnedSetting[] = [
  { name: "client_encoding", value: READ_ENCODING, harm: "its text would be read wrongly" },
  {
    name: "extra_float_digits",
    value: String(FLOAT_DIGITS),
    harm: "its floating point numbers would lose digits",
  },
];

const pinSetting = (setting: PinnedSetting): string =>
  `set local ${setting.name} = '${setting.value}'`;

/**
 * It is `show` and not `current_setting(…)`: a `show` resolves no name, and the query can change
 * the transaction's `search_path` and put first a function of its own with that name.
 */
const showSetting = (setting: PinnedSetting): string => `show ${setting.name}`;

/**
 * Opens the read-only transaction of a query. The `select 1` at the end fixes the transaction in
 * read-only: before the first query, the server lets a `set transaction read write` through, and a
 * person's query must not be able to do that.
 *
 * It always carries a deadline. One longer than the server accepts is trimmed to that cap.
 */
export function beginRead(schema: string, timeoutMs: number): string {
  return [
    "begin read only",
    // The two settings of `PINNED_SETTINGS` already go here: the query text is read, when declaring
    // it, with the session encoding, and not with whatever whoever used it before may have left.
    ...PINNED_SETTINGS.map(pinSetting),
    setTimeouts(timeoutMs),
    `set local search_path = ${quoteIdent(schema)}`,
    "set local TimeZone = 'UTC'",
    "set local DateStyle = 'ISO, YMD'",
    "set local IntervalStyle = 'postgres'",
    "set local bytea_output = 'hex'",
    // In a single-quoted text the backslash is one more character, as the store dialect declares
    // (`stringEscape: "doubled"`, ADR 0066). A database may have it the other way round: setting it
    // here makes the parser and the read-only filter read texts the same as the server, however it
    // is configured.
    "set local standard_conforming_strings = on",
    // A cursor is planned, by default, to deliver the first rows fast. Here all the requested ones
    // are read: it is planned like any query.
    "set local cursor_tuple_fraction = 1",
    // The server compiles to machine code what it believes expensive, and here that is almost everything: what it
    // spends compiling is not won back even reading millions of rows (ADR 0479).
    "set local jit = off",
    "select 1",
  ].join("; ");
}

/** The cursor with which the session reads a query. It lives as long as its transaction. */
const READ_CURSOR = '"mixto_read"';

/** A query that the library always sends as a prepared statement: a single statement. */
interface PreparedStatement extends QueryConfig<Text[]> {
  readonly queryMode: "extended";
}

/**
 * Leaves the query inside a database cursor, without running it yet. It goes as a prepared
 * statement even if it brings no values: that way the server rejects a text with more than one
 * statement, and what follows `for` can only be a read.
 */
export function declareRead(sql: string, values: Text[]): PreparedStatement {
  return {
    text: `declare ${READ_CURSOR} no scroll cursor for ${sql}`,
    values,
    queryMode: "extended",
  };
}

type Fetched = QueryArrayResult<Text[]>;

/**
 * The request of a batch: its statements in order and which are the ones that matter. The rest set
 * deadlines and settings and deliver nothing.
 */
export interface FetchPlan {
  readonly text: string;
  readonly statements: number;
  /** The position of the `fetch`, the only statement that delivers rows. */
  readonly fetch: number;
  /** The position of the statement that reads each setting, in the order of `PINNED_SETTINGS`. */
  readonly reads: readonly number[];
}

/**
 * Asks for the next batch. Everything goes in a single request, in this order:
 *
 * 1. The deadlines (`setTimeouts`), with the time left: the server arms the statement one on
 *    starting to read each, so it goes before.
 * 2. The settings of `PINNED_SETTINGS`, set again: what the query left in the previous batch, or on
 *    being planned, does not reach this one.
 * 3. The `fetch`. The query runs only inside here.
 * 4. Each setting, read with `show`. The server runs the whole `fetch` and only then writes its
 *    rows (it turns each value into text and converts it to the client encoding), so all the rows
 *    of the batch come out with the values these reads say. Nothing of the query runs between the
 *    `fetch` and them, and they do not depend on the notice the server sends (`ParameterStatus`),
 *    which does not say a change and its reversal within one same request.
 * 5. The idle transaction deadline, again: the server counts it when the batch ends, and the query
 *    could have changed it. It goes last, so between the batch and this deadline there is no moment
 *    in which the transaction waits without it.
 *
 * The request belongs to the session: it carries no text of whoever writes the query (that goes in
 * the `declare`, as a prepared statement), so it runs over the simple protocol and all its text is
 * ASCII.
 *
 * If the batch fails, what comes after does not run: the transaction is left aborted, without the
 * cursor or its tables (the database releases them on aborting), and the session undoes it right
 * away.
 */
export function fetchPlan(count: number, timeoutMs: number): FetchPlan {
  const rows = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
  const statements = [
    // The two statements of `setTimeouts`, one by one: the request counts its statements.
    setStatementTimeout(timeoutMs),
    setIdleTimeout(timeoutMs),
    ...PINNED_SETTINGS.map(pinSetting),
    `fetch forward ${rows} from ${READ_CURSOR}`,
    ...PINNED_SETTINGS.map(showSetting),
    setIdleTimeout(timeoutMs),
  ];
  const fetch = 2 + PINNED_SETTINGS.length;
  return {
    text: statements.join("; "),
    statements: statements.length,
    fetch,
    reads: PINNED_SETTINGS.map((_, index) => fetch + 1 + index),
  };
}

/** What a batch delivers: its rows, and what the server said of each setting. */
interface Batch {
  readonly result: Fetched;
  /** In the order of `PINNED_SETTINGS`: the values with which the server wrote the rows. */
  readonly settings: readonly string[];
}

/**
 * What the server answered to the request of a batch. The library delivers one result per
 * statement, in order. It fails closed: it only counts as a batch if the request got to the end,
 * the `fetch` answered a `FETCH` and each read a `SHOW` with a single row of a single text.
 * Anything else (`undefined`) is a connection that did not answer what was asked: taking it for an
 * empty batch would end the read short and without error.
 */
export function batchOf(answer: Fetched | Fetched[], plan: FetchPlan): Batch | undefined {
  if (!Array.isArray(answer) || answer.length !== plan.statements) return undefined;
  const result = answer[plan.fetch];
  if (result?.command !== "FETCH") return undefined;
  const settings: string[] = [];
  for (const position of plan.reads) {
    const read = answer[position];
    const [row] = read?.rows ?? [];
    const [value] = row ?? [];
    if (read?.command !== "SHOW" || read.rows.length !== 1 || row?.length !== 1) return undefined;
    if (typeof value !== "string") return undefined;
    settings.push(value);
  }
  return { result, settings };
}

/**
 * The query left changed a setting with which the server writes the rows: what arrived is not what
 * is in the database. The message names the setting and its value, which belong to the session:
 * nothing of the query or its rows.
 */
function settingChanged(setting: PinnedSetting): SourceError {
  return new SourceError("syntax", "The store could not run the query", {
    sourceMessage: `The query changed ${setting.name}, so ${setting.harm}: it has to stay in ${setting.value}`,
  });
}

function timedOut(): SourceError {
  return new SourceError("timeout", "The query took too long");
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("The server did not answer in time")), ms).unref();
    }),
  ]);
}

/** The tables of the connection's schema that the role can read. */
const TABLES_SQL = `
select c.relname, c.reltuples::float8::text, c.oid::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = $1 and c.relkind in ('r', 'p') and has_table_privilege(c.oid, 'SELECT')
order by c.relname
limit $2`;

const COLUMNS_SQL = `
select a.attrelid::text, a.attname, a.atttypid::int4::text,
       format_type(a.atttypid, a.atttypmod), (not a.attnotnull)::text
from pg_attribute a
where a.attrelid = any($1::text[]::oid[]) and a.attnum > 0 and not a.attisdropped
  and has_column_privilege(a.attrelid, a.attnum, 'SELECT')
order by a.attrelid, a.attnum`;

/** A session over a database connection already opened with the connection's read role. */
export function createStoreSession(
  client: ClientBase,
  schema: string,
  releaseClient: (error?: Error) => void,
): StoreSession {
  let closed = false;
  let busy = false;
  let broken = false;
  /** The connection already went back to the pool (or was discarded). */
  let returned = false;
  /** What has to be released when the session is closed with an open result. */
  let releaseOpenResult: (() => Promise<void>) | undefined;

  const onError = () => {
    broken = true;
  };
  client.on("error", onError);

  /**
   * Returns the connection to the pool, only once. With an error, the pool closes and discards it.
   */
  const giveBack = (error?: Error): void => {
    if (returned) return;
    returned = true;
    client.off("error", onError);
    releaseClient(error);
  };

  const enter = (call: CallOptions): void => {
    if (closed) throw new AppError("internal", "The session is closed");
    if (busy) throw new AppError("internal", "The session is busy with another call");
    if (broken) throw lostConnection();
    call.signal.throwIfAborted();
    busy = true;
  };

  /**
   * Gives the connection up for lost: the pool closes it instead of keeping it, and what was
   * waiting for an answer is rejected.
   */
  const lose = (): void => {
    broken = true;
    giveBack(new Error("The connection to the store was dropped"));
  };

  /**
   * Runs something against the server. If it is cancelled while running, it releases the connection
   * and stops waiting: the pool asks the server to cancel what was running (ADR 0069).
   */
  const guarded = async <T>(call: CallOptions, work: () => Promise<T>): Promise<T> => {
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => {
        lose();
        reject(call.signal.reason);
      };
      call.signal.addEventListener("abort", onAbort, { once: true });
    });
    aborted.catch(() => {});
    try {
      return await Promise.race([work(), aborted]);
    } catch (error) {
      if (call.signal.aborted) throw call.signal.reason;
      throw toStoreError(error);
    } finally {
      if (onAbort) call.signal.removeEventListener("abort", onAbort);
    }
  };

  const rollback = async (): Promise<void> => {
    if (broken) return;
    await withTimeout(client.query("rollback"), RELEASE_TIMEOUT_MS).catch(lose);
  };

  const textQuery = (text: string, values: unknown[]) =>
    client.query<Text[]>({ text, values, rowMode: "array", types: RAW_TEXT_TYPES });

  return {
    async introspect(request, call): Promise<Catalog> {
      // The store does not go through the connector contract, so its limits are checked here. With a
      // `NaN`, "am I over?" is false and everything is returned.
      const maxResources = assertMaxResources(request, {
        connector: "materialization",
        method: "introspect",
      });
      enter(call);
      try {
        await guarded(call, () => client.query(beginRead(schema, INTROSPECT_TIMEOUT_MS)));
        try {
          return await guarded(call, async () => {
            const found = await textQuery(TABLES_SQL, [schema, maxResources + 1]);
            const truncated = found.rows.length > maxResources;
            const rows = found.rows.slice(0, maxResources);
            const columns = new Map<string, ColumnInfo[]>();
            if (rows.length > 0) {
              const described = await textQuery(COLUMNS_SQL, [rows.map((row) => row[2] ?? "")]);
              for (const row of described.rows) {
                const [oid, name, typeOid, typeName, nullable] = row.map((cell) => cell ?? "");
                const key = oid ?? "";
                const list = columns.get(key) ?? [];
                list.push({
                  name: name ?? "",
                  type: commonTypeOfOid(Number(typeOid)),
                  sourceType: typeName ?? "",
                  nullable: nullable === "true",
                });
                columns.set(key, list);
              }
            }
            const resources: CatalogResource[] = rows.map((row) => {
              const [name, tuples, oid] = row;
              const estimated = tuples === null || tuples === undefined ? -1 : Number(tuples);
              return {
                path: [name ?? ""],
                kind: "table",
                columns: columns.get(oid ?? "") ?? [],
                ...(Number.isFinite(estimated) && estimated >= 0
                  ? { rowCount: Math.round(estimated) }
                  : {}),
              };
            });
            return { resources, truncated };
          });
        } finally {
          await rollback();
        }
      } finally {
        busy = false;
      }
    },

    async execute(request, call) {
      const limits = assertExecutionLimits(request.limits, {
        connector: "materialization",
        method: "execute",
      });
      enter(call);
      let released = false;
      const release = async (): Promise<void> => {
        if (released) return;
        released = true;
        releaseOpenResult = undefined;
        try {
          // Undoing the transaction closes its cursor and everything the query set in it.
          if (!broken) await withTimeout(client.query("rollback"), RELEASE_TIMEOUT_MS);
        } catch {
          lose();
        } finally {
          busy = false;
        }
      };
      try {
        const batchRows = Math.max(1, limits.maxBatchRows);
        const deadline = performance.now() + serverTimeout(limits.timeoutMs);
        let delivered = 0;
        const wanted = () => Math.max(1, Math.min(batchRows, limits.maxRows - delivered));
        const fetch = async (count: number): Promise<Fetched> => {
          try {
            return await guarded(call, async () => {
              const left = deadline - performance.now();
              if (left < 1) throw timedOut();
              const plan = fetchPlan(count, left);
              const answer: Fetched | Fetched[] = await client.query<Text[]>({
                text: plan.text,
                rowMode: "array",
                types: RAW_TEXT_TYPES,
              });
              const batch = batchOf(answer, plan);
              if (batch === undefined) throw lostConnection();
              // The rows came out with the settings the server says now: with another encoding they
              // would come badly decoded, and with fewer digits, rounded. Both, without error.
              PINNED_SETTINGS.forEach((setting, index) => {
                if (batch.settings[index] !== setting.value) throw settingChanged(setting);
              });
              return batch.result;
            });
          } catch (error) {
            // A batch that fails leaves the transaction aborted and without the session's idle
            // deadline (it goes back to the database's): it is undone now, without waiting for the
            // cursor to be closed.
            await release();
            throw error;
          }
        };

        await guarded(call, () => client.query(beginRead(schema, limits.timeoutMs)));
        await guarded(call, () =>
          client.query(declareRead(request.sql, request.params.map(paramText))),
        );
        const first = await fetch(wanted());
        const columns = columnsOf(first.fields);
        const convert = createRowConverter(columns);

        async function* batches(): AsyncGenerator<readonly Row[]> {
          let { rows } = first;
          let asked = wanted();
          for (;;) {
            if (rows.length === 0) return;
            delivered += rows.length;
            yield rows.map(convert);
            // Fewer rows than requested: there are no more.
            if (delivered >= limits.maxRows || rows.length < asked) return;
            call.signal.throwIfAborted();
            asked = wanted();
            rows = (await fetch(asked)).rows;
          }
        }

        releaseOpenResult = release;
        return cursorFromBatches(columns, batches(), { onClose: release });
      } catch (error) {
        await release();
        throw error;
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      if (releaseOpenResult) {
        await releaseOpenResult();
      } else if (busy) {
        // A call is still in progress: its connection does not go back to the pool, where another
        // session would take it with that transaction still open.
        lose();
      }
      // A query can take database locks that last longer than its transaction (`pg_advisory_lock`).
      // `discard all` releases them, along with anything else the session holds, before returning
      // the connection to the pool. Inside a transaction it fails: if one was left open, the
      // connection is discarded instead of returned.
      if (!broken) {
        await withTimeout(client.query("discard all"), RELEASE_TIMEOUT_MS).catch(lose);
      }
      // A lost connection does not go back to the pool: it is discarded.
      giveBack(broken ? new Error("The connection to the store was lost") : undefined);
    },
  };
}
