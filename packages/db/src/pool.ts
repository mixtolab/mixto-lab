/**
 * The database pool with deadlines (ADR 0088), and the cancellation that reaches the server (ADR
 * 0134).
 *
 * - **Asking for a connection has a deadline** (`connectTimeoutMs`): taking a free one or opening a
 *   new one. With the pool full, past the deadline it fails with an error, instead of waiting
 *   forever.
 * - **Each statement has a deadline.** When it runs out, whoever asked for it receives their error
 *   at that moment, and the connection **is retired**: it never goes back to the pool. What is asked
 *   of that connection afterwards (the `rollback` of a transaction, for example) fails with the same
 *   error, without reaching the database.
 * - **The retirement asks the server to cancel the statement** (ADR 0134): with the protocol's
 *   cancel request, over a separate socket, delivered before closing the connection and with its own
 *   deadline (`cancelTimeoutMs`). Then it says goodbye with the close notice and waits for the
 *   server to close its side, also with a deadline (`closeTimeoutMs`). None of that can fail towards
 *   the caller.
 * - **The slot of a connection being retired stays taken until the server released it.** That way
 *   the server never has more connections from this pool than the cap, unless one of the two
 *   retirement deadlines runs out (see ADR 0134).
 * - **A connection with a deadline passes `pg` one statement at a time**, and only when `pg` can
 *   send it: `pg` never keeps one in its own queue. The others wait here, and if the connection
 *   expires they fail without reaching the database: after the cancellation nothing else goes out
 *   through it.
 * - **The session of each connection tells the server to release a client that left**
 *   (`idle_in_transaction_session_timeout` and `tcp_keepalives_*`), for when the cancel request does
 *   not arrive (ADR 0134).
 * - **The session of each connection is in `read committed`**, whatever the database has by default.
 * - **Each connection sends keepalives** (`keepAlive`): one whose network died without notice ends
 *   with an error when the system gives it up for dead, also while something long is running.
 *
 * The deadline of a statement depends on who asks for it. The short work (what a request asks for)
 * uses `queryTimeoutMs`. The long work (the store, the queue jobs) runs inside
 * `withQueryDeadline("long", …)` and uses `longQueryTimeoutMs`. Migrations run without a statement
 * deadline (`"none"`): their turn waits without a deadline on purpose (ADR 0054).
 *
 * Why not `pg`'s `query_timeout`: when it runs out, it fails the query but leaves the connection as
 * it was, with the query still in flight. If it is that of a transaction, the `rollback` stays
 * behind it and also expires; the connection goes back to the pool with the transaction open, and
 * the `commit` of whoever takes it next also commits what the first one gave up as failed
 * (reproduced, ADR 0088).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { Socket } from "node:net";
import { AppError } from "@mixto/core";
import { Client, type ClientConfig, DatabaseError, Pool, type PoolConfig } from "pg";

/**
 * Which deadline each statement carries: that of the short work, that of the long work, or none.
 */
export type QueryDeadline = "short" | "long" | "none";

export interface PoolTimeouts {
  /** How long to wait for a connection, in milliseconds. Without it, no deadline. */
  readonly connectTimeoutMs?: number | undefined;
  /** The deadline of each statement of the short work, in milliseconds. Without it, no deadline. */
  readonly queryTimeoutMs?: number | undefined;
  /** The deadline of each statement of the long work, in milliseconds. Without it, no deadline. */
  readonly longQueryTimeoutMs?: number | undefined;
  /**
   * How long without traffic before the first keepalive, in milliseconds. Without it, the system's.
   */
  readonly keepAliveInitialDelayMs?: number | undefined;
  /**
   * How long to wait, at most, to deliver the cancel request of an expired statement. During that
   * while the connection keeps its slot. Without it, `DEFAULT_CANCEL_TIMEOUT_MS`.
   */
  readonly cancelTimeoutMs?: number | undefined;
  /**
   * How long to wait, at most, for the server to release an expired connection, after the cancel
   * request. Past the deadline, the socket is cut. Without it, `DEFAULT_CLOSE_TIMEOUT_MS`.
   */
  readonly closeTimeoutMs?: number | undefined;
  /**
   * The `idle_in_transaction_session_timeout` of the session of each connection. Without it,
   * `DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS`.
   */
  readonly idleInTransactionTimeoutMs?: number | undefined;
}

export interface TimedPoolOptions extends PoolTimeouts {
  /**
   * What to do when the cancellation did not reach the server: the request could not be delivered,
   * or it was taken as delivered and the server did not release the connection within the close
   * deadline. In both cases, what was running may continue on the server. By default, nothing.
   */
  readonly onCancelFailed?: ((sourceMessage: string) => void) | undefined;
}

/** The reason of the error of a statement that did not respond within its deadline. */
export const STATEMENT_TIMEOUT_REASON = "database_statement_timeout";

/** What is waited, at most, to deliver a cancel request (like the read pool, ADR 0069). */
export const DEFAULT_CANCEL_TIMEOUT_MS = 5_000;
/** What is waited, at most, for the server to release an expired connection (ADR 0134). */
export const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
/** How long a transaction may stay still before the server cuts it (ADR 0134). */
export const DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

/**
 * The keepalives from the server to the app, in seconds: the first after 30 s without traffic, then
 * every 10 s, and after 3 unanswered probes it gives the client up for dead. They are the same ones
 * the migration transaction sets (ADR 0054).
 */
const SERVER_KEEPALIVES: readonly (readonly [string, string])[] = [
  ["tcp_keepalives_idle", "30"],
  ["tcp_keepalives_interval", "10"],
  ["tcp_keepalives_count", "3"],
];

/**
 * A setting that this database does not admit (because of the platform or the version): it carries
 * on without it.
 */
const SETTING_NOT_SUPPORTED = new Set(["22023", "42704"]);

/** The code of the cancel request in the Postgres protocol. */
const CANCEL_REQUEST_CODE = 80_877_102;

/** The longest delay a Node timer admits: a larger number is taken as 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The scope goes on the global object, with a `Symbol.for` key: the app runs this module more than
 * once in the same process (see `AppError`), and whoever opens the scope (a job, the store) may
 * have a different copy than the pool's. With two different scopes, the pool would not see the one
 * that was opened and the long work would fall to the deadline of the short work.
 */
const SCOPE_KEY = Symbol.for("mixto.db.queryDeadline");

function deadlineScope(): AsyncLocalStorage<QueryDeadline> {
  const holder = globalThis as typeof globalThis & {
    [SCOPE_KEY]?: AsyncLocalStorage<QueryDeadline>;
  };
  const existing = holder[SCOPE_KEY];
  if (existing) return existing;
  const created = new AsyncLocalStorage<QueryDeadline>();
  holder[SCOPE_KEY] = created;
  return created;
}

/**
 * Runs `work` with a different deadline for each statement it asks, directly or indirectly, of a
 * `createDatabase` pool. What is inside inherits the scope even if it goes through several calls
 * and waits. An inner scope rules over the outer one. Outside any scope, the deadline is the short
 * one.
 *
 * `work` is awaited inside the scope: drizzle builds a query without running it until someone
 * awaits it, and if the one awaiting were the caller, it would run outside the scope, with the
 * short deadline.
 */
export function withQueryDeadline<T>(
  deadline: QueryDeadline,
  work: () => PromiseLike<T>,
): Promise<T> {
  return deadlineScope().run(deadline, async () => await work());
}

/** The deadline that a statement asked here would carry. */
export function currentQueryDeadline(): QueryDeadline {
  return deadlineScope().getStore() ?? "short";
}

function statementTimeout(limitMs: number): AppError {
  return new AppError("internal", "The database did not answer in time", {
    details: { reason: STATEMENT_TIMEOUT_REASON, limitMs },
  });
}

/**
 * True if the error is that of a statement that exceeded its deadline, also when wrapped: drizzle
 * puts the driver's one in `cause`.
 */
export function isStatementTimeout(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth++) {
    if (
      current instanceof AppError &&
      current.details.reason === STATEMENT_TIMEOUT_REASON &&
      typeof current.details.limitMs === "number"
    ) {
      return true;
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

function checkMs(name: string, value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TIMER_MS) {
    throw new TypeError(
      `${name} must be a whole number of milliseconds between 1 and ${MAX_TIMER_MS}`,
    );
  }
  return value;
}

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

/** Something that is fulfilled once, from outside. */
function signal(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** What each connection of a pool knows about the pool that opened it. */
interface ClientSettings {
  readonly cancelTimeoutMs: number;
  readonly closeTimeoutMs: number;
  readonly onCancelFailed: (sourceMessage: string) => void;
  /** The session settings, by name, as text. */
  readonly session: readonly (readonly [string, string])[];
}

/**
 * A statement of a connection with a deadline: it waits its turn, goes out to the database, and
 * ends when `pg` answers, when its deadline runs out, or when the connection expires.
 */
interface Turn {
  /** Passes the statement to `pg`. */
  start(): void;
  /** Ends it for whoever asked for it with this error, without waiting for the database. */
  fail(error: AppError): void;
  /** Fulfilled when `pg` answered the statement, or when it is no longer going to send it. */
  readonly answered: Promise<void>;
}

type Answer = (error: unknown, result?: unknown) => void;

const LIMIT = Symbol("statementLimitMs");
const EXPIRED = Symbol("expired");
const RETIRED = Symbol("retired");
const CURRENT = Symbol("current");
const WAITING = Symbol("waiting");
const SETTINGS = Symbol("settings");

/**
 * A connection of the pool. It carries the deadline of whoever asked for it, which the pool puts on
 * it when handing it over.
 *
 * It always listens for its error event. While it is lent out the pool does not listen to it, and
 * an event with no one to receive it brings down the process: it already happened on main with a
 * drizzle transaction whose connection was cut, and `keepAlive` would make it more frequent. The
 * failure reaches the statement in progress all the same, and the connection, which is no longer
 * usable, does not go back to the pool. The retirement also ends with that event: the connection is
 * closed without `pg` having asked for it (see `closeAfterCancel`).
 */
class TimedClient extends Client {
  [LIMIT]: number | null = null;
  [EXPIRED]: AppError | undefined = undefined;
  /**
   * The retirement of an expired connection: fulfilled when the server released it. It never fails.
   */
  [RETIRED]: Promise<void> | undefined = undefined;
  /** The statement `pg` has in progress, if it is of a connection with a deadline. */
  [CURRENT]: Turn | undefined = undefined;
  /** Those waiting their turn, in order. */
  readonly [WAITING]: Turn[] = [];
  readonly [SETTINGS]: ClientSettings;

  constructor(config: string | ClientConfig | undefined, settings: ClientSettings) {
    super(config);
    this[SETTINGS] = settings;
    this.on("error", () => {});
  }
}

/**
 * The connection class of a pool: the one above, with what that pool tells each one.
 *
 * Its name does not carry "Pool": drizzle takes as a pool anything that has that in its class name,
 * and in a transaction on a standalone connection it would ask it for another connection
 * (`connect`).
 */
function clientClassFor(settings: ClientSettings) {
  return class SettledClient extends TimedClient {
    constructor(config?: string | ClientConfig) {
      super(config, settings);
    }
  };
}

/**
 * The cancel request of the Postgres protocol: its length, its code, the server process and the key
 * the server gave that connection when opening it. It does not open a session: it does not ask for
 * a role password or take a server slot, and the server handles it even when full.
 */
function cancelRequest(processId: number, secretKey: number): Buffer {
  const packet = Buffer.alloc(16);
  packet.writeInt32BE(16, 0);
  packet.writeInt32BE(CANCEL_REQUEST_CODE, 4);
  packet.writeInt32BE(processId, 8);
  packet.writeInt32BE(secretKey, 12);
  return packet;
}

/** A signed 32-bit integer, like the ones the server gives when opening the connection. */
function int32Of(value: unknown): number | undefined {
  return typeof value === "number" && (value | 0) === value ? value : undefined;
}

/**
 * Asks the server to cancel what is running on the connection, over a separate socket and with the
 * process number and the key the server gave it when opening it: it is what a Postgres client does
 * when cancelling, and the same as the store's read pool (ADR 0069, point 4).
 *
 * It ends when the request was delivered: the server answers nothing, but closes that socket once
 * it has handled it, and a connection broker, once it has passed it on. That is why it is sent and
 * that close is awaited, without closing this side first. It also ends if it cannot be delivered or
 * if its deadline runs out: it reports it and carries on. It never fails.
 *
 * `pg` stores the process and the key in `processID` and `secretKey`, which `@types/pg` does not
 * declare: they are read with `Reflect.get` and checked.
 */
function deliverCancel(client: TimedClient): Promise<void> {
  const { cancelTimeoutMs, onCancelFailed } = client[SETTINGS];
  return new Promise<void>((resolve) => {
    const processId = int32Of(Reflect.get(client, "processID"));
    const secretKey = int32Of(Reflect.get(client, "secretKey"));
    if (processId === undefined || secretKey === undefined) {
      onCancelFailed("the connection has no cancel key");
      resolve();
      return;
    }
    const socket = new Socket();
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve();
    };
    const fail = (sourceMessage: string): void => {
      if (settled) return;
      onCancelFailed(sourceMessage);
      finish();
    };
    const timer = setTimeout(
      () => fail("the cancel request was not delivered in time"),
      cancelTimeoutMs,
    );
    socket.on("error", (error: Error) => fail(error.message));
    socket.once("close", finish);
    socket.once("connect", () => socket.write(cancelRequest(processId, secretKey)));
    try {
      const { host, port } = client;
      // The same way `pg` opens the connection: an address that starts with `/` is the folder of
      // the server's local connection file.
      if (host.startsWith("/")) socket.connect(`${host}/.s.PGSQL.${port}`);
      else socket.connect(port, host);
    } catch (error) {
      fail(error instanceof Error ? error.message : "the cancel request could not be sent");
    }
  });
}

/**
 * Closes an expired connection once the cancellation has been asked for, and ends when the server
 * released it.
 *
 * It waits for the database to answer the statement that was in progress (with the cancellation
 * error, or with its result if it finished first), and then says goodbye with the close notice:
 * `pg`'s `end`, which without a statement in progress sends the notice and waits for the server to
 * close its side. The server closes that socket only when its process is already gone (measured, ADR
 * 0134): that close is the one that says the slot is no longer taken on the server.
 *
 * If none of that happens within `closeTimeoutMs` (the request did not arrive and the statement goes
 * on, or the network does not answer), the socket is cut and it is reported: what was running may
 * continue on the server. The report goes here, and not only when delivering the request, because
 * the protocol does not confirm delivery: a broker that closes the request's socket without passing
 * it on looks the same as one that passed it on. What is known is whether the server released the
 * connection. It always ends.
 */
function closeAfterCancel(client: TimedClient, inFlight: Promise<void>): Promise<void> {
  const stream = client.connection.stream;
  return new Promise<void>((resolve) => {
    if (stream.destroyed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      client[SETTINGS].onCancelFailed("the server did not release the connection in time");
      stream.destroy();
    }, client[SETTINGS].closeTimeoutMs);
    stream.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    void inFlight.then(() => Reflect.apply(Client.prototype.end, client, []));
  });
}

/**
 * Retires an expired connection: asks for the cancellation, and with the request already delivered
 * closes it.
 */
async function retire(client: TimedClient, inFlight: Promise<void>): Promise<void> {
  try {
    await deliverCancel(client);
    await closeAfterCancel(client, inFlight);
  } catch {
    // Neither of the two fails; if something unexpected made them, the connection is closed all the
    // same and its slot comes back.
    client.connection.stream.destroy();
  }
}

/**
 * Expires the connection: what waits its turn and what is in progress fail with the same error,
 * which stays for what is asked of it afterwards, and the retirement starts. Whoever asked for the
 * statement receives the error now, without waiting for the retirement.
 */
function expire(client: TimedClient, limitMs: number): AppError {
  const known = client[EXPIRED];
  if (known !== undefined) return known;
  const error = statementTimeout(limitMs);
  client[EXPIRED] = error;
  const current = client[CURRENT];
  const waiting = client[WAITING].splice(0);
  client[CURRENT] = undefined;
  client[RETIRED] = retire(client, current?.answered ?? Promise.resolve());
  current?.fail(error);
  for (const turn of waiting) turn.fail(error);
  return error;
}

/**
 * The statement goes out to the database if `pg` has no other of this connection in progress; if
 * not, it waits.
 */
function enterTurn(client: TimedClient, turn: Turn): void {
  if (client[CURRENT] === undefined) {
    client[CURRENT] = turn;
    turn.start();
    return;
  }
  client[WAITING].push(turn);
}

/** The statement in progress ended and `pg` can send another: the next one goes out. */
function leaveTurn(client: TimedClient, turn: Turn): void {
  if (client[CURRENT] !== turn) return;
  const next = client[WAITING].shift();
  client[CURRENT] = next;
  next?.start();
}

/**
 * The database answered the statement in progress with an error: the next one goes out when `pg` can
 * send it.
 *
 * `pg` answers the database error as soon as it arrives, before the notice that the database is
 * ready for another statement. What is asked of it in that while does not go out: `pg` keeps it in
 * its own queue and sends it when the notice arrives. If the connection expires meanwhile, that
 * statement would go out **behind** the cancellation, which is what the queue in this file exists to
 * prevent (ADR 0134, point 3, "Changes from the review"). That is why the next one waits here, where
 * expiring the connection makes it fail without reaching the database, until `pg` reports that it
 * has nothing in progress or in its queue (`drain`: the database's notice arrived) or that the
 * connection ended (`end`): nothing goes out through an ended connection any more, and the next one
 * fails right away.
 *
 * If neither of the two arrives (the network got stuck right there), those waiting expire at their
 * deadline.
 */
function leaveWhenReady(client: TimedClient, turn: Turn): void {
  const leave = (): void => {
    client.off("drain", leave);
    client.off("end", leave);
    leaveTurn(client, turn);
  };
  client.once("drain", leave);
  client.once("end", leave);
}

/** Runs a statement with the connection's deadline, and answers once through `done`. */
function runTimed(
  client: TimedClient,
  limitMs: number,
  config: unknown,
  values: unknown,
  done: Answer,
): void {
  let settled = false;
  const answered = signal();
  const finish: Answer = (error, result) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    done(error, result);
  };
  const turn: Turn = {
    answered: answered.promise,
    fail: (error) => finish(error),
    start: () => {
      const answer: Answer = (error, result) => {
        answered.resolve();
        // A database error (`DatabaseError`) arrives before its ready notice. Any other answer
        // leaves `pg` in a position to send the next one, or without a connection.
        if (error instanceof DatabaseError) leaveWhenReady(client, turn);
        else leaveTurn(client, turn);
        finish(error, result);
      };
      try {
        Reflect.apply(
          Client.prototype.query,
          client,
          values === undefined ? [config, answer] : [config, values, answer],
        );
      } catch (error) {
        answer(error);
      }
    },
  };
  const timer = setTimeout(() => finish(expire(client, limitMs)), limitMs);
  enterTurn(client, turn);
}

/** What `pg` receives as a statement that holds the connection across several round trips. */
function isSubmittable(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "submit" in value &&
    typeof value.submit === "function"
  );
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

/**
 * `query` with the connection's deadline. It receives the same as `pg`'s: with a promise or with the
 * callback, which is how `pool.query` calls it.
 *
 * `pg` declares `query` (and `connect`, below) with many signatures. Replacing them as a class
 * method forces repeating them all; they are put on the prototype with a single function that
 * forwards what it receives.
 */
function timedQuery(this: TimedClient, ...args: unknown[]): unknown {
  const [config, values, third] = args;
  const done =
    typeof third === "function" ? third : typeof values === "function" ? values : undefined;
  const expired = this[EXPIRED];
  if (expired !== undefined) {
    if (done) {
      process.nextTick(() => done(expired));
      return undefined;
    }
    return Promise.reject(expired);
  }
  const limitMs = this[LIMIT];
  if (limitMs === null) return Reflect.apply(Client.prototype.query, this, args);
  // A cursor or a row stream holds the connection across several round trips, and this deadline
  // does not cover it. Nothing in the app uses them on this pool: they are rejected instead of
  // being left without a deadline.
  if (isSubmittable(config)) {
    throw new TypeError("Cursors and streams are not supported on a pool with deadlines");
  }
  const params = typeof values === "function" ? undefined : values;
  if (done) {
    runTimed(this, limitMs, config, params, (error, result) => done(error, result));
    return undefined;
  }
  return new Promise<unknown>((resolve, reject) => {
    runTimed(this, limitMs, config, params, (error, result) => {
      if (error === null || error === undefined) resolve(result);
      else reject(error);
    });
  });
}

Object.defineProperty(TimedClient.prototype, "query", {
  value: timedQuery,
  writable: true,
  configurable: true,
});

/**
 * A statement through `pg`, without a deadline: for preparing the session when opening the
 * connection.
 */
function rawQuery(client: TimedClient, text: string, values: readonly string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    Reflect.apply(Client.prototype.query, client, [
      text,
      values,
      (error: unknown) => {
        if (error === null || error === undefined) resolve();
        else reject(error);
      },
    ]);
  });
}

/**
 * Sets the session settings, for the whole life of the connection. They go with a statement after
 * opening it, and not as startup parameters: a connection broker rejects the startup parameters it
 * does not know, and the app may come in through one (`docs/installation.md`). If the database does
 * not admit one of them, they are set one by one and it carries on without that one.
 */
async function prepareSession(client: TimedClient): Promise<void> {
  const settings = client[SETTINGS].session;
  if (settings.length === 0) return;
  const calls = settings.map(
    (_, index) => `set_config($${2 * index + 1}, $${2 * index + 2}, false)`,
  );
  try {
    await rawQuery(client, `select ${calls.join(", ")}`, settings.flat());
  } catch (error) {
    const state = sqlStateOf(error);
    if (state === undefined || !SETTING_NOT_SUPPORTED.has(state)) throw error;
    for (const [name, value] of settings) {
      try {
        await rawQuery(client, "select set_config($1, $2, false)", [name, value]);
      } catch (each) {
        const eachState = sqlStateOf(each);
        if (eachState === undefined || !SETTING_NOT_SUPPORTED.has(eachState)) throw each;
      }
    }
  }
}

/**
 * The connection's `connect`: it opens like `pg` and prepares the session before handing it over.
 * That way it is covered by the deadline for asking for a connection, which `pg-pool` runs until
 * this answers. If preparing fails, the connection is closed here: `pg-pool` only takes it off its
 * list.
 */
function connectWithSession(this: TimedClient, ...args: unknown[]): unknown {
  const opened = new Promise<void>((resolve, reject) => {
    Reflect.apply(Client.prototype.connect, this, [
      (error: unknown) => {
        if (error === null || error === undefined) resolve();
        else reject(error);
      },
    ]);
  }).then(() =>
    prepareSession(this).catch((error: unknown) => {
      // `end` and not cutting the socket: that way `pg` knows the close is its own and does not
      // report it as a drop, which `pg-pool` would note as a pool error.
      void Reflect.apply(Client.prototype.end, this, []);
      throw error;
    }),
  );
  const [callback] = args;
  if (typeof callback === "function") {
    opened.then(
      () => callback(null, this),
      (error: unknown) => callback(error),
    );
    return undefined;
  }
  return opened.then(() => this);
}

Object.defineProperty(TimedClient.prototype, "connect", {
  value: connectWithSession,
  writable: true,
  configurable: true,
});

const LIMITS = Symbol("limits");

/**
 * The `createDatabase` pool: it hands over each connection with the deadline of whoever asks for
 * it.
 */
export class TimedPool extends Pool {
  readonly [LIMITS]: Readonly<Record<QueryDeadline, number | null>>;

  constructor(config: PoolConfig, options: TimedPoolOptions = {}) {
    const connectTimeoutMs = checkMs("connectTimeoutMs", options.connectTimeoutMs);
    const keepAliveDelayMs = checkMs("keepAliveInitialDelayMs", options.keepAliveInitialDelayMs);
    const idleInTransactionMs =
      checkMs("idleInTransactionTimeoutMs", options.idleInTransactionTimeoutMs) ??
      DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS;
    const settings: ClientSettings = {
      cancelTimeoutMs:
        checkMs("cancelTimeoutMs", options.cancelTimeoutMs) ?? DEFAULT_CANCEL_TIMEOUT_MS,
      closeTimeoutMs: checkMs("closeTimeoutMs", options.closeTimeoutMs) ?? DEFAULT_CLOSE_TIMEOUT_MS,
      onCancelFailed: options.onCancelFailed ?? (() => {}),
      session: [
        ["idle_in_transaction_session_timeout", String(idleInTransactionMs)],
        // The app's transactions are written for this level: an installation may have another one by
        // default, and then writes that cross fail with an error nothing handles. A transaction
        // that asks for a level of its own gets it.
        ["default_transaction_isolation", "read committed"],
        ...SERVER_KEEPALIVES,
      ],
    };
    super({
      ...config,
      Client: clientClassFor(settings),
      keepAlive: true,
      // 0 leaves the system's.
      keepAliveInitialDelayMillis: keepAliveDelayMs ?? 0,
      ...(connectTimeoutMs === undefined ? {} : { connectionTimeoutMillis: connectTimeoutMs }),
    });
    this[LIMITS] = {
      short: checkMs("queryTimeoutMs", options.queryTimeoutMs) ?? null,
      long: checkMs("longQueryTimeoutMs", options.longQueryTimeoutMs) ?? null,
      none: null,
    };
  }
}

/**
 * Makes releasing an expired connection return it to the pool only when its retirement has
 * finished. Until then `pg-pool` keeps counting it among its own, and does not open another in its
 * place: the server does not go over the cap. `pg-pool` puts its `release` on the connection on
 * each loan, so it is wrapped on each one.
 *
 * It is released with the deadline error even if whoever releases it passes none (drizzle does
 * not): that way `pg-pool` discards it. Releasing it twice is still an error, as in `pg-pool`.
 */
function holdSlotWhileRetiring(client: TimedClient): void {
  const release: unknown = Reflect.get(client, "release");
  if (typeof release !== "function") return;
  let deferred = false;
  Reflect.set(client, "release", (error?: unknown): void => {
    if (deferred) {
      throw new Error("Release called on client which has already been released to the pool.");
    }
    const retired = client[RETIRED];
    if (retired === undefined) {
      Reflect.apply(release, client, [error]);
      return;
    }
    deferred = true;
    const reason = error instanceof Error ? error : client[EXPIRED];
    void retired.then(() => Reflect.apply(release, client, [reason]));
  });
}

/**
 * `connect` that looks at the scope of whoever asks **when asking**, not when handing over.
 * `pg-pool`'s `pool.query` passes the connection to the statement from the callback of `connect`,
 * and that one may run in the scope of another: that of whoever released the connection being
 * handed over.
 */
function timedConnect(this: TimedPool, ...args: unknown[]): unknown {
  const limitMs = this[LIMITS][currentQueryDeadline()];
  const lend = (client: unknown) => {
    if (!(client instanceof TimedClient)) return;
    client[LIMIT] = limitMs;
    holdSlotWhileRetiring(client);
  };
  const [callback] = args;
  if (typeof callback === "function") {
    return Reflect.apply(Pool.prototype.connect, this, [
      (error: unknown, client: unknown, release: unknown) => {
        lend(client);
        const handed = client instanceof TimedClient ? Reflect.get(client, "release") : release;
        callback(error, client, handed);
      },
    ]);
  }
  const pending: unknown = Reflect.apply(Pool.prototype.connect, this, []);
  if (!isThenable(pending)) return pending;
  return Promise.resolve(pending).then((client) => {
    lend(client);
    return client;
  });
}

Object.defineProperty(TimedPool.prototype, "connect", {
  value: timedConnect,
  writable: true,
  configurable: true,
});
