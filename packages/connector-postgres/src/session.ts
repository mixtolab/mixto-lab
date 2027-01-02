/**
 * The Postgres session: one connection, one call at a time.
 *
 * - Each query runs in a read-only transaction, with the deadline it has left. The transaction is
 *   the lock: even if the credential can write, the session does not write.
 * - With an account that reaches the server's files or programs nothing runs: the transaction does
 *   not prevent that. It is looked at in each transaction, before the query (ADR 0234,
 *   `server-access.ts`).
 * - A result is read in batches with a database cursor (`declare … cursor for`, `fetch`): it is not
 *   loaded whole into memory.
 * - The query can change its own deadlines (`set_config(…, true)`), and the server looks at the
 *   deadline again in each batch. That is why the session sets them again before each batch, with
 *   the time left, and again on finishing the batch: no batch runs without a deadline and no wait
 *   between batches is left with what the query set (ADR 0059).
 * - Texts always arrive in UTF-8, which is how the library reads them, and floating point decimals
 *   arrive in full. The query can change the two settings that depend on (`client_encoding` and
 *   `extra_float_digits`, with `set_config` or with a function that does it), and the server writes
 *   the rows of a `fetch` only when it has finished it, with the values there are then. That is why
 *   each batch request sets them before the `fetch` and reads them after, in the same request: if
 *   either was left changed, the batch is not delivered and the call fails (ADR 0059, "Changes from
 *   the fix" and "Changes from the review of the fix").
 * - The text of whoever writes the query always travels inside a prepared statement, where the
 *   server does not accept more than one statement: never in a simple request.
 * - What is only known once all of it has been read (a total, one row for each group) is not read with a
 *   cursor: the server plans a cursor to be stopped at any moment, and so it never shares its work among
 *   several processors. It is left prepared and executed (`prepare`, `execute`): the server works out the
 *   whole answer, keeps it on its side and delivers it in the same batches (ADR 0482).
 * - What does not fit in a cursor (what is not a read) runs only once, so that the server says why
 *   it is not a read, and never delivers rows.
 * - Cancelling cuts what runs on the server (from another connection) and leaves the session
 *   usable.
 */
import {
  type CallOptions,
  type Catalog,
  type CatalogResource,
  type ColumnInfo,
  type ConnectorContext,
  cursorFromBatches,
  type Estimate,
  type EstimateRequest,
  type ExecuteRequest,
  type IntrospectRequest,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import type { Client, Connection, QueryArrayConfig, QueryConfig, Submittable } from "pg";
import Cursor from "pg-cursor";
import {
  CONNECT_TIMEOUT_MS,
  cancelBackend,
  connectClient,
  dispose,
  FLOAT_DIGITS,
  lostConnection,
  type PostgresSettings,
  resolveEndpoint,
  untilAborted,
} from "./connection";
import { sqlStateOf, toSourceError } from "./errors";
import { reachesServer, SERVER_ACCESS_SQL, serverAccessError } from "./server-access";
import {
  columnsOf,
  commonTypeOfOid,
  createRowConverter,
  paramText,
  RAW_TEXT_TYPES,
  type ResultField,
} from "./values";

/**
 * How long is waited for the server to release what it had before giving the connection up as lost.
 */
const RELEASE_TIMEOUT_MS = 5000;

type Text = string | null;

export interface PostgresSession {
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  estimate(request: EstimateRequest, call: CallOptions): Promise<Estimate>;
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  close(): Promise<void>;
}

/**
 * Waits for a promise for a while; if it does not arrive, it fails. For what must not hang anyone.
 */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("The server did not answer in time")), ms).unref();
    }),
  ]);
}

/** The longest deadline the server accepts, in milliseconds (almost 25 days). */
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

/**
 * The deadline of an estimate: the plan does not run the query, but it does not run without a
 * deadline either.
 */
const ESTIMATE_TIMEOUT_MS = 30_000;

/**
 * The deadline as the server accepts it: an integer of milliseconds, from 1 to the cap. A longer
 * one is trimmed to the cap (written as is, the server would reject the transaction). Without time,
 * or without a number, it is left at the minimum: a call never runs without a deadline.
 */
function serverTimeout(timeoutMs: number): number {
  if (Number.isNaN(timeoutMs)) return 1;
  return Math.min(MAX_STATEMENT_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)));
}

/**
 * The source's transaction deadline (`transaction_timeout`, since version 17), read on opening the
 * session, before any query runs.
 */
export interface TransactionTimeout {
  /**
   * Does the server have it? If it does not, the session does not name it: the server would reject
   * it.
   */
  readonly exists: boolean;
  /** The one set by whoever administers the source, in milliseconds. 0 is that they set none. */
  readonly ms: number;
}

/**
 * What the session reads from the source on opening: its transaction deadline and how much text it
 * shows of what each connection runs.
 */
interface SourceSettings {
  readonly transaction: TransactionTimeout;
  /** How many bytes of what runs the server shows in `pg_stat_activity`. */
  readonly shownBytes: number;
  /** Does the server know how to compile to machine code (`jit`, since version 11)? If not, it is not named. */
  readonly compiles: boolean;
}

/**
 * The settings, in their base unit (milliseconds and bytes). Without the `transaction_timeout` or the `jit` row,
 * the server does not have it.
 */
const SOURCE_SETTINGS_SQL = `
select name, setting from pg_catalog.pg_settings
where name in ('transaction_timeout', 'track_activity_query_size', 'jit')`;

/** What the server shows if it does not say otherwise (`track_activity_query_size`). */
const DEFAULT_SHOWN_BYTES = 1024;

/**
 * While `transaction_timeout` is more than 0, the server takes it for granted that that deadline
 * cuts before the other two if it is equal to or less than them, and does not arm them. A query can
 * leave it like that: it raises it to the cap (the server arms that deadline at almost 25 days) and
 * lowers it to 1 (it does not arm it again). At 0, the server disarms that deadline and always arms
 * the other two. The transaction deadline set by whoever administers the source is not lost: the
 * session counts it in its own (`execute`, ADR 0059).
 */
function withoutTransactionTimeout(transaction: TransactionTimeout): string[] {
  return transaction.exists ? ["set local transaction_timeout = 0"] : [];
}

/**
 * The two deadlines of what follows: how long a statement can run and how long the transaction can
 * stay open without doing anything (if the reader disappears without closing, the server closes the
 * connection). It does not set `lock_timeout`: waiting for a lock always happens inside a
 * statement, which already has its deadline, and one of its own could only lengthen the one set by
 * whoever administers the source (ADR 0059).
 */
function setTimeouts(timeoutMs: number, transaction: TransactionTimeout): string {
  const ms = serverTimeout(timeoutMs);
  return [
    ...withoutTransactionTimeout(transaction),
    `set local statement_timeout = ${ms}`,
    `set local idle_in_transaction_session_timeout = ${ms}`,
  ].join("; ");
}

/**
 * Opens the read-only transaction, with the deadline left. Its last `select` asks whether the
 * account reaches the server (`SERVER_ACCESS_SQL`) and along the way fixes the transaction as
 * read-only: before the first query, the server lets a `set transaction read write` through, and
 * this session must not let whoever writes the query do it.
 *
 * A cursor is planned, by default, to deliver the first rows fast. Here all the requested ones are
 * read: it is planned like any query (`cursor_tuple_fraction`).
 *
 * The server compiles to machine code (`jit`) what it believes expensive, and here that is almost everything: what
 * it spends compiling is not won back even reading millions of rows (ADR 0479).
 */
export function beginReadOnly(
  timeoutMs: number,
  transaction: TransactionTimeout,
  compiles = false,
): string {
  return [
    "begin read only",
    setTimeouts(timeoutMs, transaction),
    "set local cursor_tuple_fraction = 1",
    ...(compiles ? ["set local jit = off"] : []),
    SERVER_ACCESS_SQL,
  ].join("; ");
}

/** The cursor with which the session reads a query. It lives as long as its transaction. */
const READ_CURSOR = '"mixto_read"';

/**
 * A query the library always sends as a prepared statement, even if it brings no values: the server
 * does not accept more than one statement there.
 */
interface PreparedStatement extends QueryConfig<unknown[]> {
  readonly queryMode: "extended";
}

/**
 * Leaves the query inside a database cursor, without running it yet. It goes as a prepared
 * statement even if it brings no values: that way the server rejects a text with more than one
 * statement, and what follows `for` can only be a read.
 */
function declareRead(sql: string, values: Text[]): PreparedStatement {
  return {
    text: `declare ${READ_CURSOR} no scroll cursor for ${sql}`,
    values,
    queryMode: "extended",
  };
}

/** The name under which the query of a whole answer is prepared. It is released with its transaction. */
const WHOLE_STATEMENT = '"mixto_read"';
/** Where the server keeps a whole answer while its batches are requested. It lives as long as its transaction. */
const WHOLE_PORTAL = "mixto_rows";

/**
 * Leaves the query prepared, without running it. As with the cursor: one statement, and only a read. What
 * writes and can be prepared (`delete`, `insert`…) is rejected by the read-only transaction on running it.
 */
function prepareRead(sql: string): PreparedStatement {
  return { text: `prepare ${WHOLE_STATEMENT} as ${sql}`, values: [], queryMode: "extended" };
}

/**
 * A text with a null character cannot be written inside a statement. Separately the server rejects it and
 * says why, so that query is read with the cursor.
 */
const canBeWritten = (values: readonly Text[]): boolean =>
  values.every((value) => value === null || !value.includes("\0"));

/** A whole answer: its values, written for the server, and whether its first batch was already requested. */
export interface WholeAnswer {
  readonly values: readonly string[];
  readonly started: boolean;
}

/**
 * The copy of the query that goes with each batch, already cleaned. Only `activityCopy` builds it.
 */
export interface ActivityCopy {
  readonly line: string;
}

/** How many bytes a code point takes up in UTF-8. A lone one of a pair counts 3, like U+FFFD. */
function utf8Bytes(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  return codePoint < 0x10000 ? 3 : 4;
}

/** How many rows are requested in a batch: an integer, from 1 upwards. */
function batchRowsOf(count: number): number {
  return Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
}

/** What the session writes in a batch request before the copy of the query. */
function fetchHead(count: number, whole?: WholeAnswer): string {
  if (whole === undefined) return `fetch forward ${batchRowsOf(count)} from ${READ_CURSOR} -- `;
  const values = whole.values.length === 0 ? "" : `(${whole.values.join(", ")})`;
  return `execute ${WHOLE_STATEMENT}${values} -- `;
}

/**
 * How many bytes of the copy the server gets to show in a batch of up to `count` rows: what it
 * shows (`track_activity_query_size`) minus what the session writes before and the end of the text.
 */
export function activityCopyRoom(shownBytes: number, count: number, whole?: WholeAnswer): number {
  let head = 0;
  for (const char of fetchHead(count, whole)) head += utf8Bytes(char.codePointAt(0) ?? 0);
  return Math.max(0, Math.floor(shownBytes) - 1 - head);
}

/**
 * The copy of the query each batch request carries, only so that whoever administers the source
 * sees it in `pg_stat_activity` while it runs. What runs is the `fetch`, and without the copy the
 * server shows only that.
 *
 * It is text of whoever writes the query. It travels as a line comment (`--`) at the end of the
 * `fetch`, inside a prepared statement (`fetchStatements`):
 * - the line breaks (`\n` and `\r`), which would end the comment, and the null character, which
 *   would cut the request, are removed from the copy. That way the server reads the `fetch` and
 *   nothing more;
 * - if something of it were still left outside the comment, it is not run: in a prepared statement
 *   the server does not accept more than one statement, and what follows the `fetch` without being
 *   separated is a syntax error. That does not depend on how the server reads a comment;
 * - it is trimmed to `room` bytes (`activityCopyRoom`), without splitting a character. Sending more
 *   would not be seen.
 */
export function activityCopy(sql: string, room: number): ActivityCopy {
  const available = Math.max(0, Math.floor(room));
  let used = 0;
  let end = 0;
  for (const char of sql) {
    const size = utf8Bytes(char.codePointAt(0) ?? 0);
    if (used + size > available) break;
    used += size;
    end += char.length;
  }
  return { line: sql.slice(0, end).replace(/[\n\r\0]/g, " ") };
}

/** The encoding in which all texts are requested and read: the one the library decodes. */
export const READ_ENCODING = "UTF8";

/**
 * A session setting on which how the server writes the values of a row depends, and which the query
 * can change while it runs.
 */
export interface PinnedSetting {
  readonly name: string;
  /** The value the session sets, written as the server says it in a `show`. */
  readonly value: string;
  /** What would happen to the result with another value. It goes in the source message. */
  readonly harm: string;
}

/**
 * The settings each batch request sets before the `fetch` and reads after. They are the ones that,
 * changed, deliver a value different from the one in the source without giving an error:
 *
 * - `client_encoding`: the library always reads UTF-8, and with another encoding text arrives badly
 *   decoded.
 * - `extra_float_digits`: from 0 downwards the server rounds floating point decimals on writing
 *   them (`123456.789` comes out as `100000`).
 *
 * Everything else the session asks on opening (`DateStyle`, `bytea_output`) gives an error in the
 * converter if the query changes it, and `TimeZone` does not change the instant that arrives: they
 * do not go here.
 *
 * The order matters only to read what the request answers (`BatchPlan.reads`).
 */
export const PINNED_SETTINGS: readonly PinnedSetting[] = [
  { name: "client_encoding", value: READ_ENCODING, harm: "its text would be read wrongly" },
  {
    name: "extra_float_digits",
    value: String(FLOAT_DIGITS),
    harm: "its floating point numbers would lose digits",
  },
];

/**
 * Sets a setting for what follows. It goes before the `fetch`. With the encoding, that way the
 * server reads the copy of the query (which goes in the `fetch`) and writes the `RowDescription`
 * with it. With both, that way the batch does not come out with whatever a plan that the query
 * changed while being built may have left, nor depends on the source having taken what the session
 * asked on connecting.
 */
const pinSetting = (setting: PinnedSetting): string =>
  `set local ${setting.name} = '${setting.value}'`;

/**
 * Reads a setting after the `fetch`. It is `show` and not `current_setting(…)`: a `show` resolves
 * no name, and the query can change the transaction's `search_path`.
 */
const showSetting = (setting: PinnedSetting): string => `show ${setting.name}`;

/**
 * The request of a batch: its statements in order and which are the ones that matter. The rest set
 * deadlines and settings and deliver nothing.
 */
export interface BatchPlan {
  readonly statements: readonly string[];
  /** The position of the `fetch`, the only statement that delivers rows and is described. */
  readonly fetch: number;
  /**
   * The position of the statement that reads each setting after the `fetch`, in the order of
   * `PINNED_SETTINGS`.
   */
  readonly reads: readonly number[];
  /**
   * Of a whole answer, where the server keeps it, how many rows are requested now and whether it has
   * to be worked out (the first batch) or only read on.
   */
  readonly portal?: { readonly name: string; readonly rows: number; readonly started: boolean };
}

/**
 * The statements of a batch request, in order. Each one goes as a prepared statement, and all in a
 * single request (`BatchRequest`).
 *
 * - The first ones set the settings of `PINNED_SETTINGS` (`pinSetting`).
 * - Then goes the `fetch`, with the copy of the query as a comment at the end (`activityCopy`): the
 *   session writes nothing after the person's text.
 * - Then each setting is read (`showSetting`), without anything of the query running between the
 *   `fetch` and these reads. The server runs the whole `fetch` and only then writes its rows (turns
 *   each value into text and converts it to the client encoding), so all the rows of the batch come
 *   out with the values these reads return.
 * - The ones that follow set the transaction deadline again without doing anything: the server
 *   takes it from the value there is when it finishes answering the request, and the query could
 *   have changed it while the batch ran (it or `transaction_timeout`).
 *
 * The statement deadline is set earlier, in another request (`setTimeouts`): the server arms the
 * `fetch` deadline when it starts reading it, with the value there is at that moment, and there the
 * query has not run yet (the statements that go before in this request are the session's).
 *
 * In a whole answer the place of the `fetch` is taken by the `execute`. It holds the same: the server runs the
 * query to its end, keeps its rows and only then writes them. The batches that follow write more of what it
 * kept, and nothing of the query runs in them.
 */
export function fetchStatements(
  count: number,
  timeoutMs: number,
  transaction: TransactionTimeout,
  copy: ActivityCopy,
  whole?: WholeAnswer,
): BatchPlan {
  const fetch = PINNED_SETTINGS.length;
  return {
    statements: [
      ...PINNED_SETTINGS.map(pinSetting),
      `${fetchHead(count, whole)}${copy.line}`,
      ...PINNED_SETTINGS.map(showSetting),
      ...withoutTransactionTimeout(transaction),
      `set local idle_in_transaction_session_timeout = ${serverTimeout(timeoutMs)}`,
    ],
    fetch,
    reads: PINNED_SETTINGS.map((_, index) => fetch + 1 + index),
    ...(whole === undefined
      ? {}
      : { portal: { name: WHOLE_PORTAL, rows: batchRowsOf(count), started: whole.started } }),
  };
}

/** What a batch delivers: its rows as text, the fields the result describes and the settings. */
interface Fetched {
  readonly rows: Text[][];
  readonly fields: ResultField[];
  /**
   * What the server said of each setting after the `fetch`, in the order of `BatchPlan.reads`: the
   * values with which it wrote the rows.
   */
  readonly settings: readonly string[];
}

/**
 * The request of a batch: several prepared statements, one after another, and a single close
 * (`Sync`). The server runs them in order and answers once. If one fails, it skips the following
 * ones, the same as in a simple request.
 *
 * It goes like this, and not as a simple request with several statements, because the `fetch` one
 * carries text of whoever writes the query: in a prepared statement the server does not accept more
 * than one statement. And it goes in a single request, and not in several, for two reasons: the
 * idle deadline has to be set before the server starts waiting (between two requests it would wait
 * with what the query set), and the settings are read in the same request as the `fetch`, without
 * anything of the query between the `fetch` and its reads.
 *
 * The library passes to this object what the server answers, as it does with its own cursor.
 */
export class BatchRequest implements Submittable {
  /**
   * What the `fetch` answered and the settings read afterwards, when the server finishes the
   * request. It is left without a value if the request did not run as sent (a `fetch` did not
   * answer, one of the settings did not answer, or it did not reach the last statement): taking
   * that for an empty batch would end the read short and without an error.
   */
  readonly answer: Promise<Fetched | undefined>;
  readonly #plan: BatchPlan;
  readonly #rows: Text[][] = [];
  #fields: ResultField[] = [];
  /**
   * What each statement that reads a setting answered, by its position: the rows it brought and
   * whether it finished as a `show`. It only counts if it brought one row, once, and with text.
   */
  readonly #reads: Map<number, { readonly values: Text[]; shown: boolean }>;
  /** How many statements the server finished, and whether the `fetch` one was the requested one. */
  #completed = 0;
  #fetched = false;
  #settle: { resolve(value: Fetched | undefined): void; reject(error: unknown): void } | undefined;

  constructor(plan: BatchPlan) {
    this.#plan = plan;
    this.#reads = new Map(plan.reads.map((position) => [position, { values: [], shown: false }]));
    this.answer = new Promise((resolve, reject) => {
      this.#settle = { resolve, reject };
    });
  }

  submit(connection: Connection): void {
    // Everything goes out in a single write, with the close at the end.
    connection.stream.cork();
    try {
      const { fetch, portal } = this.#plan;
      this.#plan.statements.forEach((text, index) => {
        if (index === fetch && portal !== undefined) {
          if (!portal.started) {
            connection.parse({ name: "", text, types: [] }, true);
            connection.bind({ portal: portal.name }, true);
          }
          connection.describe({ type: "P", name: portal.name }, true);
          connection.execute({ portal: portal.name, rows: String(portal.rows) }, true);
          return;
        }
        connection.parse({ name: "", text, types: [] }, true);
        connection.bind({}, true);
        // Only the `fetch` delivers rows of the query: it is the only one whose description is
        // requested.
        if (index === fetch) connection.describe({ type: "P" }, true);
        connection.execute({}, true);
      });
      connection.sync();
    } finally {
      connection.stream.uncork();
    }
  }

  handleRowDescription(message: { fields: ResultField[] }): void {
    this.#fields = message.fields;
  }

  /**
   * The rows arrive before the server finishes its statement: `#completed` says which one they belong
   * to.
   */
  handleDataRow(message: { fields: Text[] }): void {
    if (this.#completed === this.#plan.fetch) this.#rows.push(message.fields);
    else this.#reads.get(this.#completed)?.values.push(message.fields[0] ?? null);
  }

  handleCommandComplete(message: { text: string }): void {
    // An `execute` answers with the name of what it ran, and only what reads says `SELECT`.
    const ran = this.#plan.portal === undefined ? /^FETCH\b/ : /^SELECT\b/;
    if (this.#completed === this.#plan.fetch) this.#fetched = ran.test(message.text);
    const read = this.#reads.get(this.#completed);
    if (read) read.shown = /^SHOW\b/.test(message.text);
    this.#completed += 1;
  }

  /** An empty statement does not count as finished: the request did not run as sent. */
  handleEmptyQuery(): void {}

  /**
   * Of a whole answer, there are rows left for another batch. A `fetch` is requested without a row cap: the
   * server does not leave it halfway.
   */
  handlePortalSuspended(): void {
    if (this.#plan.portal === undefined || this.#completed !== this.#plan.fetch) return;
    this.#fetched = true;
    this.#completed += 1;
  }

  /** This session only delivers rows: an inward copy is rejected right there. */
  handleCopyInResponse(connection: { sendCopyFail(message: string): void }): void {
    connection.sendCopyFail("This session only reads rows");
  }

  handleCopyData(): void {}

  handleError(error: unknown): void {
    this.#settle?.reject(error);
    this.#settle = undefined;
  }

  handleReadyForQuery(): void {
    const settings: string[] = [];
    for (const position of this.#plan.reads) {
      const read = this.#reads.get(position);
      const [value] = read?.values ?? [];
      if (read?.shown === true && read.values.length === 1 && typeof value === "string") {
        settings.push(value);
      }
    }
    const ran =
      this.#fetched &&
      this.#completed === this.#plan.statements.length &&
      settings.length === this.#plan.reads.length;
    this.#settle?.resolve(ran ? { rows: this.#rows, fields: this.#fields, settings } : undefined);
    this.#settle = undefined;
  }
}

/**
 * What a database cursor does not accept (what is not a read: `delete`, `set`, `copy`, `show`, two
 * statements) the server rejects as badly written, or as something a cursor does not know how to do
 * (a `with` that writes).
 */
function notInACursor(error: unknown): boolean {
  const state = sqlStateOf(error);
  return state === "42601" || state === "0A000";
}

/**
 * The server could not reserve what it needs to answer. Processes that share a query also share memory, which
 * comes out of a place of its own that can be small (a container gives it 64 MB) whatever memory the server has.
 * One that works alone does not need it.
 */
const lacksResources = (error: unknown): boolean => sqlStateOf(error) === "53100";

/**
 * The query left changed a setting with which the server writes rows: what arrived is not what is
 * in the source. The message names the setting and its value, which are the session's: nothing of
 * the query or of its rows.
 */
function settingChanged(setting: PinnedSetting): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage: `The query changed ${setting.name}, so ${setting.harm}: it has to stay in ${setting.value}`,
  });
}

function timedOut(): SourceError {
  return new SourceError("timeout", "The source took too long");
}

/** What ran without failing, but is not a read that can be delivered in batches. */
function notARead(): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage:
      "Only a read can run here: a query that fits in a cursor (select, with, values or table)",
  });
}

/**
 * The library cursor, plus what it lacks for a copy (`COPY`). The library warns the result in
 * progress when the server answers with a copy instead of rows, and its cursor has nothing to
 * receive the notice with: the error jumps outside any call and brings down the whole process. This
 * session only delivers rows, so an outward copy is reported to whoever opened the cursor (who cuts
 * it) and an inward one is rejected right there.
 */
class ReadCursor extends Cursor<Text[]> {
  /** Called once, with the first chunk of an outward copy. */
  onCopy: (() => void) | undefined;

  handleCopyData(): void {
    const notify = this.onCopy;
    this.onCopy = undefined;
    notify?.();
  }

  handleCopyInResponse(connection: { sendCopyFail(message: string): void }): void {
    connection.sendCopyFail("This session only reads rows");
  }
}

function copyRefused(): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage: "COPY is not supported: a query has to return rows",
  });
}

/** Reads up to `count` rows of the cursor. It also returns the fields the result describes. */
function readRows(
  cursor: ReadCursor,
  count: number,
): Promise<{ rows: Text[][]; fields: ResultField[] }> {
  return new Promise((resolve, reject) => {
    cursor.read(count, (error, rows, result: { fields: ResultField[] } | undefined) => {
      // A cursor that already finished answers without a result: there are no rows or fields left
      // to say.
      if (error) reject(error);
      else resolve({ rows, fields: result?.fields ?? [] });
    });
  });
}

/**
 * A catalog or estimate query: rows as text, in the order of the columns. It always goes as a
 * prepared statement, also without values: that way the server does not accept more than one
 * statement (with the simple request, `explain … ; rollback; …` would get out of the transaction).
 */
function textQuery(client: Client, text: string, values: unknown[] = []) {
  const query: PreparedStatement & QueryArrayConfig<unknown[]> = {
    text,
    values,
    rowMode: "array",
    types: RAW_TEXT_TYPES,
    queryMode: "extended",
  };
  return client.query<Text[]>(query);
}

/**
 * Reads the source settings the session needs. It runs on opening, before any query: what it reads
 * is what whoever administers the source set (for the account, the database or the server). It is
 * waited for as long as on connecting: it is part of opening the session.
 */
async function sourceSettingsOf(client: Client, signal: AbortSignal): Promise<SourceSettings> {
  const found = await untilAborted(
    withTimeout(textQuery(client, SOURCE_SETTINGS_SQL), CONNECT_TIMEOUT_MS),
    signal,
  );
  const settings = new Map(found.rows.map(([name, setting]) => [name, Number(setting)]));
  const transactionMs = settings.get("transaction_timeout");
  const shownBytes = settings.get("track_activity_query_size");
  return {
    transaction:
      transactionMs === undefined
        ? { exists: false, ms: 0 }
        : {
            exists: true,
            ms: Number.isFinite(transactionMs) && transactionMs > 0 ? transactionMs : 0,
          },
    shownBytes:
      shownBytes !== undefined && Number.isFinite(shownBytes) && shownBytes > 0
        ? shownBytes
        : DEFAULT_SHOWN_BYTES,
    compiles: settings.has("jit"),
  };
}

const RELATION_KINDS = "'r','p','v','m','f'";
/** The system schemas: the catalog does not list them. */
const USER_SCHEMA = "n.nspname <> 'information_schema' and n.nspname !~ '^pg_'";

/**
 * What the credential can read. The permission given column by column also counts: a table of which
 * only some columns can be read is listed, with those columns and not the others.
 */
const RESOURCES_SQL = `
select n.nspname, c.relname, c.relkind::text, c.reltuples::float8::text,
       obj_description(c.oid, 'pg_class'), c.oid::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in (${RELATION_KINDS}) and ${USER_SCHEMA}
  and has_schema_privilege(n.oid, 'USAGE') and has_any_column_privilege(c.oid, 'SELECT')
order by n.nspname, c.relname
limit $1`;

const COLUMNS_SQL = `
select a.attrelid::text, a.attname, a.atttypid::int4::text,
       format_type(a.atttypid, a.atttypmod), (not a.attnotnull)::text
from pg_attribute a
where a.attrelid = any($1::text[]::oid[]) and a.attnum > 0 and not a.attisdropped
  and has_column_privilege(a.attrelid, a.attnum, 'SELECT')
order by a.attrelid, a.attnum`;

function kindOf(relkind: string): CatalogResource["kind"] {
  if (relkind === "r" || relkind === "p") return "table";
  if (relkind === "v" || relkind === "m") return "view";
  return "other";
}

export async function openPostgresSession(
  settings: PostgresSettings,
  context: ConnectorContext,
): Promise<PostgresSession> {
  const endpoint = await resolveEndpoint(settings, context);
  const client = await connectClient(settings, endpoint, context.signal);

  let closed = false;
  let busy = false;
  let broken: unknown;
  /** What has to be released when the session is closed with a result open. */
  let releaseOpenResult: (() => Promise<void>) | undefined;

  // The session state already exists when listening starts: the connection may drop while the
  // source settings are being read, and this notice arrives outside any call.
  client.on("error", (error) => {
    broken = error;
  });
  const { transaction, shownBytes, compiles } = await sourceSettingsOf(
    client,
    context.signal,
  ).catch((error: unknown) => {
    dispose(client);
    throw context.signal.aborted ? error : toSourceError(error);
  });
  /**
   * The deadline of a call, as the session counts it: the requested one, but never longer than the
   * transaction deadline set by whoever administers the source. The session disarms that deadline
   * on the server (`withoutTransactionTimeout`) and keeps meeting it with its own.
   */
  const callTimeout = (timeoutMs: number): number => {
    const ms = serverTimeout(timeoutMs);
    return transaction.ms > 0 ? Math.min(ms, transaction.ms) : ms;
  };

  const enter = (call: CallOptions): void => {
    if (closed) throw new AppError("internal", "The session is closed");
    if (busy) throw new AppError("internal", "The session is busy with another call");
    if (broken !== undefined) throw lostConnection();
    call.signal.throwIfAborted();
    busy = true;
  };

  const lose = (): void => {
    broken ??= new Error("The connection was dropped");
    dispose(client);
  };

  /**
   * Runs something against the server. If it is cancelled while running, it asks the server to cut
   * it and waits for that to happen before going on, so that the cut does not fall on what comes
   * next.
   */
  const guarded = async <T>(call: CallOptions, work: () => Promise<T>): Promise<T> => {
    let cutting: Promise<void> | undefined;
    const onAbort = () => {
      const processId: unknown = Reflect.get(client, "processID");
      cutting = cancelBackend(
        settings,
        endpoint,
        typeof processId === "number" ? processId : 0,
      ).then((cut) => {
        if (!cut) lose();
      });
    };
    call.signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await work();
    } catch (error) {
      if (call.signal.aborted) throw call.signal.reason;
      throw toSourceError(error);
    } finally {
      call.signal.removeEventListener("abort", onAbort);
      if (cutting) await cutting;
    }
  };

  /**
   * Opens the transaction of a query. With an account that reaches the server it fails here, before
   * anything of the query runs: the caller rolls back the transaction.
   */
  const begin = async (call: CallOptions, timeoutMs: number): Promise<void> => {
    const answers: unknown = await guarded(call, () =>
      client.query(beginReadOnly(timeoutMs, transaction, compiles)),
    );
    // Several statements in one request: the library answers one response for each.
    const last: unknown = Array.isArray(answers) ? answers.at(-1) : undefined;
    const rows: unknown = last && typeof last === "object" ? Reflect.get(last, "rows") : undefined;
    if (reachesServer(Array.isArray(rows) ? rows[0] : undefined)) {
      throw serverAccessError(settings.database);
    }
  };

  /** A read-only transaction with the deadline left, which always ends by being rolled back. */
  const readOnly = async <T>(
    call: CallOptions,
    timeoutMs: number,
    work: () => Promise<T>,
  ): Promise<T> => {
    try {
      await begin(call, callTimeout(timeoutMs));
      return await work();
    } finally {
      // With the connection lost there is nothing left to roll back.
      if (broken === undefined) {
        await withTimeout(client.query("rollback"), RELEASE_TIMEOUT_MS).catch(lose);
      }
    }
  };

  return {
    async introspect(request, call) {
      enter(call);
      try {
        return await guarded(call, async () => {
          const found = await textQuery(client, RESOURCES_SQL, [request.maxResources + 1]);
          const truncated = found.rows.length > request.maxResources;
          const rows = found.rows.slice(0, request.maxResources);
          const columns = new Map<string, ColumnInfo[]>();
          if (rows.length > 0) {
            const oids = rows.map((row) => row[5] ?? "");
            const described = await textQuery(client, COLUMNS_SQL, [oids]);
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
            const [schema, name, relkind, tuples, description, oid] = row;
            const estimated = tuples === null || tuples === undefined ? -1 : Number(tuples);
            return {
              path: [schema ?? "", name ?? ""],
              kind: kindOf(relkind ?? ""),
              columns: columns.get(oid ?? "") ?? [],
              ...(description === null || description === undefined ? {} : { description }),
              // -1 is what the source says of a table it never analyzed.
              ...(Number.isFinite(estimated) && estimated >= 0
                ? { rowCount: Math.round(estimated) }
                : {}),
            };
          });
          return { resources, truncated };
        });
      } finally {
        busy = false;
      }
    },

    async estimate(request, call) {
      enter(call);
      try {
        return await readOnly(call, ESTIMATE_TIMEOUT_MS, () =>
          guarded(call, async () => {
            const plan = await textQuery(
              client,
              `explain (format json) ${request.sql}`,
              request.params.map(paramText),
            );
            return estimateOf(plan.rows[0]?.[0]);
          }),
        );
      } finally {
        busy = false;
      }
    },

    async execute(request, call) {
      enter(call);
      const { limits } = request;
      // The deadline runs from here. The server receives it before each batch, with what is left,
      // and without time nothing more is asked of it.
      const deadline = performance.now() + callTimeout(limits.timeoutMs);
      const batchRows = Math.max(1, limits.maxBatchRows);
      const values = request.params.map(paramText);
      let written =
        request.whole === true && canBeWritten(values)
          ? values.map((value) => (value === null ? "null" : client.escapeLiteral(value)))
          : undefined;
      let started = false;
      /** The server could not share the work out, and not a row has been delivered yet. */
      let alone = false;
      const whole = (): WholeAnswer | undefined =>
        written === undefined ? undefined : { values: written, started };
      const copied = () =>
        activityCopy(request.sql, activityCopyRoom(shownBytes, batchRows, whole()));
      let copy = copied();
      const left = (): number => {
        const ms = Math.floor(deadline - performance.now());
        if (ms < 1) throw timedOut();
        return ms;
      };
      let released = false;
      let prepared = false;
      const release = async (): Promise<void> => {
        if (released) return;
        released = true;
        releaseOpenResult = undefined;
        try {
          // Rolling back the transaction closes its cursor and everything the query set in it. With
          // the connection lost there is nothing left to roll back: the server no longer answers.
          // What was prepared outlives its transaction: it is released in the same request, so that
          // both reach the same server also through something that shares connections out.
          const leaving = prepared ? `rollback; deallocate ${WHOLE_STATEMENT}` : "rollback";
          if (broken === undefined) await withTimeout(client.query(leaving), RELEASE_TIMEOUT_MS);
        } catch {
          lose();
        } finally {
          busy = false;
        }
      };

      /** Requests the next batch, with the deadlines set again just before. */
      const readBatch = async (count: number): Promise<Fetched> => {
        try {
          return await guarded(call, async () => {
            await client.query(setTimeouts(left(), transaction));
            // Cancelled between the two requests: the server has nothing to cut yet, and the batch
            // must not go out.
            call.signal.throwIfAborted();
            const fetched = await client
              .query(new BatchRequest(fetchStatements(count, left(), transaction, copy, whole())))
              .answer.catch((error: unknown) => {
                alone = written !== undefined && !started && lacksResources(error);
                throw error;
              });
            if (fetched === undefined) throw lostConnection();
            started = true;
            // The rows came out with the settings the server says now: with another encoding they
            // would come badly decoded, and with fewer digits, rounded. Both, without an error.
            PINNED_SETTINGS.forEach((setting, index) => {
              if (fetched.settings[index] !== setting.value) throw settingChanged(setting);
            });
            return fetched;
          });
        } catch (error) {
          // A batch that fails leaves the transaction aborted: it is rolled back now, and not when
          // the reader closes, so that it is not left waiting with the deadline the query may have
          // set. What is going to be tried again rolls it back on its own.
          if (!alone) await release();
          throw error;
        }
      };

      /**
       * What does not fit in a cursor runs only once, in a new read-only transaction and with the
       * deadline left, so that the server says why it is not a read: a write comes out as
       * `permission`, something badly written as `syntax`. It never delivers rows or asks for a
       * second batch: everything it does runs within that single deadline.
       */
      const runOnceAndRefuse = async (values: Text[]): Promise<never> => {
        await guarded(call, () => client.query("rollback"));
        await begin(call, left());
        const once = client.query(
          new ReadCursor(request.sql, values, { rowMode: "array", types: RAW_TEXT_TYPES }),
        );
        // An outward copy cannot be rejected halfway: it is only cut by releasing the connection.
        // After that the library cursor may never report that it finished, so the pending read is
        // rejected from here.
        const copying = new Promise<never>((_, reject) => {
          once.onCopy = () => {
            lose();
            reject(copyRefused());
          };
        });
        copying.catch(() => {});
        await guarded(call, () => Promise.race([readRows(once, 1), copying]));
        // It ran without failing, so it is not a read: whatever was left open is released.
        await withTimeout(once.close(), RELEASE_TIMEOUT_MS).catch(lose);
        throw notARead();
      };

      try {
        let delivered = 0;
        const wanted = () => Math.max(1, Math.min(batchRows, limits.maxRows - delivered));
        const declare = async () => {
          await begin(call, left());
          return guarded(call, async () => {
            try {
              if (written === undefined) await client.query(declareRead(request.sql, values));
              else {
                await client.query(prepareRead(request.sql));
                prepared = true;
              }
              return true;
            } catch (error) {
              if (notInACursor(error)) return false;
              throw error;
            }
          });
        };
        let asked = wanted();
        const read = async (): Promise<Fetched> => {
          if (!(await declare())) await runOnceAndRefuse(values);
          return readBatch(asked);
        };
        const first = await read().catch(async (error: unknown) => {
          if (!alone) throw error;
          // With a cursor the server shares nothing out: slower, but it answers.
          await guarded(call, () => client.query(`rollback; deallocate ${WHOLE_STATEMENT}`));
          alone = false;
          prepared = false;
          written = undefined;
          copy = copied();
          return read();
        });
        const columns = columnsOf(first.fields);
        const convert = createRowConverter(columns);

        async function* batches(): AsyncGenerator<readonly Row[]> {
          let { rows } = first;
          for (;;) {
            if (rows.length === 0) return;
            delivered += rows.length;
            yield rows.map(convert);
            // Fewer rows than requested: there are no more.
            if (delivered >= limits.maxRows || rows.length < asked) return;
            call.signal.throwIfAborted();
            asked = wanted();
            rows = (await readBatch(asked)).rows;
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
      if (releaseOpenResult) await releaseOpenResult();
      dispose(client);
    },
  };
}

/**
 * What the server's plan says: how many rows and how many bytes it calculates it is going to move.
 */
function estimateOf(planText: Text | undefined): Estimate {
  const parsed: unknown = planText === null || planText === undefined ? null : JSON.parse(planText);
  const first: unknown = Array.isArray(parsed) ? parsed[0] : undefined;
  const plan: unknown =
    first !== null && typeof first === "object" ? Reflect.get(first, "Plan") : undefined;
  const number = (key: string): number | undefined => {
    const value: unknown =
      plan !== null && typeof plan === "object" ? Reflect.get(plan, key) : undefined;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  };
  const rows = number("Plan Rows");
  const width = number("Plan Width");
  return {
    ...(rows === undefined ? {} : { rows: Math.round(rows) }),
    ...(rows === undefined || width === undefined ? {} : { bytesRead: Math.round(rows * width) }),
  };
}
