/**
 * The MySQL and MariaDB session: one connection, one call at a time.
 *
 * Read-only (ADR 0233), in three layers that do not depend on the credential:
 * 1. Only what starts like a read and what the server, on preparing it, says delivers columns is
 *    run (`guard.ts`). The rest is rejected without running.
 * 2. Each query runs in a read-only transaction, which is rolled back on finishing.
 * 3. The text always travels as a prepared statement: the server does not accept more than one.
 *
 * Besides:
 * - Before each query the time zone (UTC), the texts (utf8mb4), the mode and the deadlines are set,
 *   and on finishing it is checked that the query did not change the settings with which the values
 *   are written.
 * - The deadline is counted here, with a clock of its own; the server's is the backup if this
 *   process dies. A query may lengthen the server's one with a hint, not the one here.
 * - Cancelling, going past the deadline or closing the session closes the connection from another
 *   one (`KILL CONNECTION`), and the next call opens a new one. Whoever cancelled does not wait for
 *   the server to answer (it may take seconds); the next call and the close do wait for it. The cut
 *   names the abandoned connection: it cannot fall on what comes next.
 */
import {
  type CallOptions,
  type Catalog,
  type ConnectorContext,
  cursorFromBatches,
  type ExecuteRequest,
  type IntrospectRequest,
  type NetworkEndpoint,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import type { Connection } from "mysql2";
import { readCatalog } from "./catalog";
import {
  CONNECT_TIMEOUT_MS,
  connectDriver,
  dispose,
  killRemote,
  type MysqlSettings,
  NO_ROW_LIMIT,
  ownQuery,
  resolveEndpoint,
  type ServerInfo,
  type ServerKind,
  serverInfo,
  untilAborted,
  wrongServer,
} from "./connection";
import { lostConnection, notARead, serverErrorOf, timedOut, toSourceError } from "./errors";
import { calculatesFormulas, cannotCalculate, namesValues } from "./formula-check";
import { changesSettingsByHint, readsServerFiles, startsAsRead } from "./guard";
import { RowFeed, type RunningStatement } from "./rows";
import { columnsOf, createRowConverter, paramText, type ResultField } from "./values";

export interface MysqlSession {
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  close(): Promise<void>;
}

/**
 * How long is waited for the server to release what it had before giving the connection up as lost.
 */
const RELEASE_TIMEOUT_MS = 5000;

/** The longest deadline asked of the server, in milliseconds (almost 25 days). */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** How much more than its own clock is given to the server's, which is only the backup. */
const SERVER_MARGIN_MS = 1000;

/** The error of preparing something that cannot be prepared (`load data`, `start transaction`…). */
const NOT_PREPARABLE = 1295;

/** The settings with which the server writes the values, as the session sets them. */
const PINNED = [
  { name: "time_zone", value: "+00:00", harm: "its instants would be shifted" },
  { name: "character_set_results", value: "utf8mb4", harm: "its text would be read wrongly" },
] as const;

/**
 * The deadline as a valid number of milliseconds. Without a number, the minimum: never without a
 * deadline.
 */
function timeoutOf(timeoutMs: number): number {
  if (Number.isNaN(timeoutMs)) return 1;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)));
}

/** The request that sets the session settings before a query. */
export function pinStatement(info: ServerInfo, timeoutMs: number): string {
  const server = Math.min(MAX_TIMEOUT_MS, timeoutOf(timeoutMs) + SERVER_MARGIN_MS);
  const seconds = Math.ceil(server / 1000);
  return [
    "SET NAMES utf8mb4",
    "@@SESSION.time_zone = '+00:00'",
    `@@SESSION.sql_mode = '${info.sqlMode}'`,
    `@@SESSION.sql_select_limit = ${NO_ROW_LIMIT}`,
    // With the brake on, the server waits to be read: let it hold out as long as the deadline
    // lasts.
    `@@SESSION.net_write_timeout = ${Math.min(31_536_000, seconds + 10)}`,
    info.mariadb
      ? `@@SESSION.max_statement_time = ${Math.min(31_536_000, server / 1000)}`
      : `@@SESSION.max_execution_time = ${server}`,
  ].join(", ");
}

/** A prepared statement, with what the library knows of it. */
interface Statement {
  readonly columns: readonly unknown[];
  readonly parameterCount: number;
  execute(values: readonly (string | null)[]): RunningStatement;
  close(): void;
}

function prepare(connection: Connection, sql: string): Promise<Statement> {
  return new Promise((resolve, reject) => {
    connection.prepare(sql, (error, statement) => {
      // The library types do not say the columns or the parameters, which it does bring.
      if (error) reject(error);
      else resolve(statement as unknown as Statement);
    });
  });
}

/** An open connection and what is known of it. */
interface Link {
  readonly connection: Connection;
  readonly endpoint: NetworkEndpoint;
  readonly info: ServerInfo;
  dead: boolean;
  /** Whether the server calculates formulas correctly. It is asked before the first one. */
  formulas: boolean | undefined;
  /** What is being read, to warn it if the connection drops. */
  feed: RowFeed | undefined;
}

async function openLink(
  kind: ServerKind,
  settings: MysqlSettings,
  context: ConnectorContext,
  signal: AbortSignal,
): Promise<Link> {
  const endpoint = await resolveEndpoint(settings, context);
  const connection = await connectDriver(settings, endpoint, signal);
  const limit = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]);
  let info: ServerInfo;
  try {
    info = await untilAborted(serverInfo(connection), limit);
  } catch (error) {
    dispose(connection);
    throw signal.aborted ? error : toSourceError(error);
  }
  // Here and not only in the test: a connection can be saved without testing it, and the server can
  // change behind the same address. It also holds on reopening.
  const mismatch = wrongServer(kind, info);
  if (mismatch !== undefined) {
    dispose(connection);
    throw mismatch;
  }
  const link: Link = {
    connection,
    endpoint,
    info,
    dead: false,
    formulas: undefined,
    feed: undefined,
  };
  connection.on("error", (error) => {
    link.dead = true;
    link.feed?.fail(error);
  });
  return link;
}

/** The query left changed a setting with which the server writes values. */
function settingChanged(setting: (typeof PINNED)[number]): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage: `The query changed ${setting.name}, so ${setting.harm}: it has to stay in ${setting.value}`,
  });
}

function refused(sourceMessage: string): SourceError {
  return new SourceError("syntax", "The source could not run the query", { sourceMessage });
}

export async function openMysqlSession(
  kind: ServerKind,
  settings: MysqlSettings,
  context: ConnectorContext,
  /** Only a test changes it, to pass itself off as a server that answers wrong. */
  checkFormulas: typeof calculatesFormulas = calculatesFormulas,
): Promise<MysqlSession> {
  let link: Link | undefined = await openLink(kind, settings, context, context.signal);
  let closed = false;
  let busy = false;
  /** What has to be released when the session is closed with a result open. */
  let releaseOpenResult: (() => Promise<void>) | undefined;
  /** It resolves when the server answered (or stopped being awaited) all the cuts asked for. */
  let cutting: Promise<void> = Promise.resolve();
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

  /** The session connection; if it was lost or cut, a new one. */
  const acquire = async (signal: AbortSignal): Promise<Link> => {
    if (link === undefined || link.dead) {
      // What was abandoned is cut first: the session does not have two queries running at once, nor
      // does it add connections to an account that has them counted.
      await untilAborted(cutting, signal);
      link = await openLink(kind, settings, context, signal);
    }
    return link;
  };

  const lose = (lost: Link): void => {
    lost.dead = true;
    dispose(lost.connection);
  };

  /** Notes a requested cut, so that the next connection and the close wait for it. */
  const pending = <T>(kill: Promise<T>): Promise<T> => {
    cutting = Promise.all([cutting, kill]).then(() => {});
    return kill;
  };

  /**
   * Abandons the connection and asks to cut whatever is running on it. The promise resolves when
   * the server answered or stopped being awaited; it does not fail.
   */
  const cut = (current: Link): Promise<unknown> => {
    if (current.dead) return Promise.resolve();
    current.dead = true;
    const { endpoint, info, connection } = current;
    return pending(
      killRemote(settings, endpoint, info.connectionId, "connection").finally(() =>
        dispose(connection),
      ),
    );
  };

  /**
   * Runs something against the server. If the signal fires (cancelled or out of time), asks to cut
   * what runs and returns the reason without waiting for the answer.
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
        cut(current);
        throw signal.reason;
      }
      // What the server did not answer leaves the connection without knowing how it ended up.
      if (serverErrorOf(error) === undefined && !(error instanceof SourceError)) lose(current);
      throw toSourceError(error);
    }
  };

  /** Rolls back the transaction and releases the named locks the query may have taken. */
  const rollback = async (current: Link): Promise<void> => {
    if (current.dead) return;
    const limit = AbortSignal.timeout(RELEASE_TIMEOUT_MS);
    try {
      await untilAborted(ownQuery(current.connection, "ROLLBACK"), limit);
      await untilAborted(ownQuery(current.connection, "DO RELEASE_ALL_LOCKS()"), limit);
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
          readCatalog(current.connection, request.maxResources, current.info.mariadb),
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
      let statement: Statement | undefined;
      let released = false;

      /** Releases what the call has taken. It serves to finish well, fail or abandon. */
      const release = async (): Promise<void> => {
        if (released) return;
        released = true;
        releaseOpenResult = undefined;
        clearTimeout(timer);
        try {
          if (current === undefined) return;
          const { feed } = current;
          current.feed = undefined;
          // With the statement still running, closing the connection is what cuts it.
          feed?.resume();
          if (feed && !feed.done) {
            const stopped = cut(current);
            // Whoever cancelled or went past their deadline does not wait; whoever released the
            // result does.
            if (!signal.aborted) await stopped;
          }
          if (!current.dead) statement?.close();
          await rollback(current);
        } finally {
          leave();
        }
      };

      try {
        if (readsServerFiles(request.sql)) {
          throw refused("LOAD_FILE is not supported: it reads files of the server");
        }
        const values = request.params.map(paramText);
        current = await acquire(signal);
        const used: Link = current;
        const run = (sql: string) => guarded(used, signal, () => ownQuery(used.connection, sql));

        await run(pinStatement(used.info, limits.timeoutMs));
        await run("SET SESSION TRANSACTION READ ONLY");
        await run("START TRANSACTION READ ONLY");
        if (used.info.mariadb && namesValues(request.sql)) {
          used.formulas ??= await checkFormulas(run);
          if (!used.formulas) throw cannotCalculate(used.info.version);
        }

        const prepared = await guarded(used, signal, async () => {
          try {
            return await prepare(used.connection, request.sql);
          } catch (error) {
            if (serverErrorOf(error)?.errno === NOT_PREPARABLE) throw notARead();
            throw error;
          }
        });
        statement = prepared;
        if (!startsAsRead(request.sql) || prepared.columns.length === 0) throw notARead();
        if (changesSettingsByHint(request.sql)) {
          throw refused("The SET_VAR hint is not supported: it changes how values are written");
        }
        if (prepared.parameterCount !== values.length) {
          throw refused("The query does not have one mark for each parameter");
        }

        const feed = new RowFeed(prepared.execute(values), used.connection);
        used.feed = feed;
        const fields: readonly ResultField[] | undefined = await guarded(used, signal, () =>
          feed.fields(),
        );
        if (fields === undefined) throw notARead();
        const columns = columnsOf(fields);
        const convert = createRowConverter(fields);
        const next = () => guarded(used, signal, () => feed.next());

        /**
         * Leaves the connection as it was after the last row delivered, and checks that the rows
         * came out with the session settings. It runs before delivering the last batch: a result
         * that came out wrong does not finish well.
         */
        const finish = async (): Promise<void> => {
          feed.resume();
          if (!feed.done) {
            // The row cap was reached and the source is still sending: the query is cut, not the
            // connection, to be able to look at the settings afterwards.
            const kill = pending(
              killRemote(settings, used.endpoint, used.info.connectionId, "query"),
            );
            // Cancelling here does not wait for the answer either. The connection is abandoned even
            // if the query ends on its own: that cut may still fall on whatever runs on it.
            const outcome = await untilAborted(kill, signal).catch((reason) => {
              cut(used);
              throw reason;
            });
            // A cut not known to have arrived could fall on what comes: it is abandoned.
            if (outcome === "unknown") throw lostConnection();
            feed.discard();
            // Without a cut (the other connection could not be opened), what is left is read and
            // thrown away: the connection is still useful and the call deadline still rules.
            const limit =
              outcome === "killed"
                ? AbortSignal.any([signal, AbortSignal.timeout(RELEASE_TIMEOUT_MS)])
                : signal;
            await guarded(used, limit, () => feed.settled());
            // The cut request may have arrived with the query already finished: this one uses it
            // up.
            if (outcome === "killed") await run("DO 0").catch(() => {});
          }
          const read = PINNED.map((setting) => `@@SESSION.${setting.name}`).join(", ");
          const [now] = await run(`SELECT ${read}`);
          PINNED.forEach((setting, index) => {
            if (now?.[index] !== setting.value) throw settingChanged(setting);
          });
          await release();
        };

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
              if (last) await finish();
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
        throw error;
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      // The call in progress cuts its statement at the source, and it is waited for to end: also if
      // it was opening a new connection, which this way is not left loose.
      closing.abort(new AppError("internal", "The session is closed"));
      if (releaseOpenResult) await releaseOpenResult();
      await idle;
      await cutting;
      if (link && !link.dead) link.connection.end(() => {});
    },
  };
}
