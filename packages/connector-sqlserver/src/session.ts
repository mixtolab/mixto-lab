/**
 * The SQL Server session: one connection, one call at a time.
 *
 * That nothing is written is guaranteed by the account's permissions (`access.ts`): with one that
 * can write it does not open. Besides, as nets that do not depend on that:
 * - What leaves the server or reads its files is not run (`guard.ts`).
 * - Each query runs inside a transaction that is always rolled back.
 *
 * The deadline is counted here, with a clock of its own. Cancelling or going past the deadline
 * sends the server the cut notice; if it does not confirm it, the connection is closed and the next
 * call opens another.
 */
import {
  type CallOptions,
  type Catalog,
  type ConnectorContext,
  cursorFromBatches,
  type ExecuteRequest,
  type IntrospectRequest,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { type Connection, Request, TYPES } from "@mixto/source-kit/tds";
import { findWriting, linkedServersError, reachesOtherServers } from "./access";
import { readCatalog } from "./catalog";
import {
  CANCEL_TIMEOUT_MS,
  CONNECT_TIMEOUT_MS,
  connectDriver,
  dispose,
  ownQuery,
  retryPassing,
  type ServerInfo,
  type SqlServerSettings,
  serverInfo,
  untilAborted,
} from "./connection";
import { lostConnection, serverNumberOf, timedOut, toSourceError } from "./errors";
import { reachesOutside } from "./guard";
import { accountError } from "./refusal";
import { RowFeed } from "./rows";
import { columnsOf, convertValue, paramText } from "./values";

export interface SqlServerSession {
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  close(): Promise<void>;
}

/** The longest deadline the clock and the server understand, in milliseconds (almost 25 days). */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * The deadline as a valid number of milliseconds. Without a number, the minimum: never without a
 * deadline.
 */
function timeoutOf(timeoutMs: number): number {
  if (Number.isNaN(timeoutMs)) return 1;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)));
}

/**
 * Opens the transaction of a query. With `XACT_ABORT`, an error or a cut roll it back; with
 * `LOCK_TIMEOUT`, the server does not wait for a lock longer than the deadline, even if this
 * process dies.
 */
export function beginStatement(timeoutMs: number): string {
  return `SET XACT_ABORT ON; SET LOCK_TIMEOUT ${timeoutOf(timeoutMs)}; BEGIN TRANSACTION`;
}

const ROLLBACK_SQL = "IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION";

/** An open connection and what is known of it. */
interface Link {
  readonly connection: Connection;
  readonly info: ServerInfo;
  dead: boolean;
  /** What is being read, to warn it if the connection drops. */
  feed: RowFeed | undefined;
}

/**
 * Connects and examines the account. It is examined here and not only in the connection test: its
 * permissions and the server links can change after saving it.
 */
async function openChecked(
  settings: SqlServerSettings,
  context: ConnectorContext,
  limit: AbortSignal,
): Promise<{ connection: Connection; info: ServerInfo }> {
  const connection = await connectDriver(settings, context, limit);
  try {
    const info = await untilAborted(serverInfo(connection), limit);
    const ask = (sql: string) => untilAborted(ownQuery(connection, sql), limit);
    const found = await findWriting(ask, info.engineEdition, settings.database);
    if (found) throw accountError(settings.database, settings.user, found);
    if (!settings.allowLinkedServers && (await reachesOtherServers(ask, info.engineEdition))) {
      throw linkedServersError();
    }
    return { connection, info };
  } catch (error) {
    dispose(connection);
    throw error;
  }
}

async function openLink(
  settings: SqlServerSettings,
  context: ConnectorContext,
  signal: AbortSignal,
): Promise<Link> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]);
  let connection: Connection;
  let info: ServerInfo;
  try {
    ({ connection, info } = await retryPassing(limit, () => openChecked(settings, context, limit)));
  } catch (error) {
    throw signal.aborted ? signal.reason : toSourceError(error);
  }
  const link: Link = { connection, info, dead: false, feed: undefined };
  const drop = (error: unknown): void => {
    link.dead = true;
    link.feed?.fail(error);
    link.feed?.complete(undefined);
  };
  connection.on("error", drop);
  connection.on("end", () => drop(lostConnection()));
  return link;
}

function refused(sourceMessage: string): SourceError {
  return new SourceError("syntax", "The source could not run the query", { sourceMessage });
}

export async function openSqlServerSession(
  settings: SqlServerSettings,
  context: ConnectorContext,
): Promise<SqlServerSession> {
  let link: Link | undefined = await openLink(settings, context, context.signal);
  let closed = false;
  let busy = false;
  /** What has to be released when the session is closed with a result open. */
  let releaseOpenResult: (() => Promise<void>) | undefined;
  /** Cuts the call in progress when the session is closed. */
  const closing = new AbortController();
  /** It resolves when the call in progress released everything. */
  let idle = Promise.resolve();
  let leave = (): void => {};

  const enter = (call: CallOptions): void => {
    if (closed) throw new AppError("internal", "The session is closed");
    if (busy) throw new AppError("internal", "The session is busy with another call");
    call.signal.throwIfAborted();
    busy = true;
    idle = new Promise((resolve) => {
      leave = () => {
        busy = false;
        resolve();
      };
    });
  };

  /** The session connection; if it was lost or closed, a new one. */
  const acquire = async (signal: AbortSignal): Promise<Link> => {
    if (link === undefined || link.dead) link = await openLink(settings, context, signal);
    return link;
  };

  const lose = (lost: Link): void => {
    lost.dead = true;
    dispose(lost.connection);
  };

  /** Cuts the query on the server. If it does not confirm it in time, closes the connection. */
  const cut = async (current: Link, feed: RowFeed): Promise<void> => {
    if (current.dead || feed.done) return;
    current.connection.cancel();
    feed.discard();
    try {
      await untilAborted(feed.settled(), AbortSignal.timeout(CANCEL_TIMEOUT_MS));
    } catch {
      lose(current);
    }
  };

  /**
   * Runs something against the server. If the signal fires (cancelled or out of time), cuts what
   * runs before returning the reason.
   */
  const guarded = async <T>(
    current: Link,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T> => {
    try {
      signal.throwIfAborted();
      return await untilAborted(work(), signal);
    } catch (error) {
      if (signal.aborted) {
        // Without a query to warn of the cut, closing the connection is what releases it.
        if (current.feed) await cut(current, current.feed);
        else lose(current);
        throw signal.reason;
      }
      // What the server did not answer leaves the connection without knowing how it ended up.
      if (serverNumberOf(error) === undefined && !(error instanceof SourceError)) lose(current);
      throw toSourceError(error);
    }
  };

  /** Rolls back the query transaction. */
  const rollback = async (current: Link): Promise<void> => {
    if (current.dead) return;
    try {
      const limit = AbortSignal.timeout(CANCEL_TIMEOUT_MS);
      await untilAborted(ownQuery(current.connection, ROLLBACK_SQL), limit);
    } catch {
      lose(current);
    }
  };

  return {
    async introspect(request, call) {
      enter(call);
      const signal = AbortSignal.any([call.signal, closing.signal]);
      try {
        const current = await acquire(signal);
        return await guarded(current, signal, () =>
          retryPassing(signal, () => readCatalog(current.connection, request.maxResources)),
        );
      } finally {
        leave();
      }
    },

    async execute(request, call) {
      enter(call);
      const { limits } = request;
      // The deadline runs from here and covers up to the last row.
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(timedOut()), timeoutOf(limits.timeoutMs));
      const signal = AbortSignal.any([call.signal, deadline.signal, closing.signal]);
      let current: Link | undefined;
      let releasing: Promise<void> | undefined;
      /**
       * Whether there is something waiting for the server, which on being cut releases on its own.
       */
      let waiting = false;

      const letGo = async (): Promise<void> => {
        releaseOpenResult = undefined;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        try {
          if (current === undefined) return;
          const { feed } = current;
          if (feed) await cut(current, feed);
          current.feed = undefined;
          await rollback(current);
        } finally {
          leave();
        }
      };
      /**
       * Releases what the call has taken. It serves to finish well, fail or abandon, and whoever
       * calls while it is already being released waits for it to finish.
       */
      const release = (): Promise<void> => {
        releasing ??= letGo();
        return releasing;
      };
      // The deadline and the cut hold even if the reader does not ask for more rows.
      const onAbort = (): void => {
        if (!waiting) void release();
      };
      const fromServer = async <T>(used: Link, work: () => Promise<T>): Promise<T> => {
        waiting = true;
        try {
          return await guarded(used, signal, work);
        } finally {
          waiting = false;
        }
      };

      try {
        if (reachesOutside(request.sql)) {
          throw refused(
            "Functions that open another connection or read files of the server are not supported",
          );
        }
        // The dialect placeholder carries the parameter name (`@p1`).
        const values = request.params.map((param) => [param.name, paramText(param)] as const);
        current = await acquire(signal);
        const used: Link = current;

        await fromServer(used, () => ownQuery(used.connection, beginStatement(limits.timeoutMs)));

        const feed = new RowFeed();
        const statement = new Request(request.sql, (error) => feed.complete(error));
        // The values travel as text; the dialect placeholder gives them their type.
        for (const [name, value] of values) statement.addParameter(name, TYPES.NVarChar, value);
        feed.watch(statement);
        feed.onSecondResult = () => {
          feed.fail(refused("The query gives more than one result: only one can be read"));
        };
        used.feed = feed;
        used.connection.execSql(statement);
        signal.addEventListener("abort", onAbort);

        const fields = await fromServer(used, () => feed.fields());
        if (fields === undefined) throw refused("The query does not give a result");
        const columns = columnsOf(fields);
        const next = () => fromServer(used, () => feed.next());
        const convert = (raw: readonly unknown[]) =>
          fields.map((field, index) => convertValue(field, raw[index]));

        const batchRows = Math.max(1, Math.floor(limits.maxBatchRows));
        async function* batches(): AsyncGenerator<readonly Row[]> {
          let delivered = 0;
          let ahead: unknown[] | undefined;
          try {
            for (;;) {
              signal.throwIfAborted();
              const wanted = Math.max(1, Math.min(batchRows, limits.maxRows - delivered));
              const rows: unknown[][] = ahead ? [ahead] : [];
              ahead = undefined;
              while (rows.length < wanted) {
                const row = await next();
                if (row === undefined) break;
                rows.push(row);
              }
              delivered += rows.length;
              let last = rows.length < wanted || delivered >= limits.maxRows;
              if (!last) {
                ahead = await next();
                last = ahead === undefined;
              }
              const converted = rows.map(convert);
              // Before delivering the last batch everything is released: what the source keeps
              // sending is cut and the transaction is rolled back.
              if (last) await release();
              if (converted.length > 0) yield converted;
              if (last) return;
            }
          } catch (error) {
            await release();
            if (signal.aborted) throw signal.reason;
            throw error;
          }
        }

        // A close or a cut that arrived while the columns were arriving: up to here no one else can
        // release the call, and `close` is waiting for it.
        signal.throwIfAborted();
        releaseOpenResult = release;
        return cursorFromBatches(columns, batches(), { onClose: release });
      } catch (error) {
        await release();
        if (signal.aborted) throw signal.reason;
        // A query error arrives through the row or the columns, already converted.
        throw error;
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      // The call in progress cuts its query at the source, and it is waited for to end: also if it
      // was opening a new connection, which this way is not left loose.
      closing.abort(new AppError("internal", "The session is closed"));
      if (releaseOpenResult) await releaseOpenResult();
      await idle;
      if (link && !link.dead) dispose(link.connection);
    },
  };
}
