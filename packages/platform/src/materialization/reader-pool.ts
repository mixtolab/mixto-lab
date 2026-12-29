/**
 * Shared pool of read connections of the materialization store (ADR 0045).
 *
 * Each file connection signs in to Postgres with its own role (`mixto_reader_*`, ADR 0064), so a
 * database connection opened with one role is never handed to another: it is only reused for the
 * same role. Even so, the total of connections this process has open across all roles stays bounded
 * to `maxConnections`:
 *
 * - If the cap is full and there are idle connections, the one unused for longest is closed before
 *   opening the new one. A connection in use is never evicted.
 * - If all are in use, the request waits its turn, with a deadline and listening for cancellation.
 *   When a connection is released, whoever waits for the role with the fewest connections taken
 *   goes first (and among equals, whoever arrived first): a role with many queries does not leave
 *   the others at the end of their own queue.
 * - Closing a connection has a deadline: if the server does not answer, the socket is cut. No
 *   request is left waiting for a close that does not arrive.
 * - The slot of a connection being closed (for being idle, because it dropped, because its role was
 *   retired, because it was evicted or because it was released with an error) stays taken until it
 *   finishes closing: no one opens another in its place while the old one still exists (what
 *   concerns one released with a query in progress, below).
 * - A connection released with an error (a cancelled read, a lost connection) may have something
 *   running on the server, which while running does not read what the app sends it, not the close
 *   notice either. Before closing it, the pool asks the server to cancel it, with the cancel
 *   request of the Postgres protocol (ADR 0069). That request goes only to a connection that is
 *   being discarded: if it arrives late, it does not fall on anyone else's query.
 * - The connection is closed only when the cancel request was delivered (whoever receives it closes
 *   that socket on handling it), or when its deadline runs out. The order matters: a connection
 *   broker recognizes the request by the client connection that sends it, and if that connection
 *   has already closed it throws it away without warning. Meanwhile the connection keeps its slot
 *   taken and no one else uses it.
 *
 * With the request delivered and a query still in progress, the library does not send the close
 * notice: it cuts the socket, and the slot comes back right away. The server process goes away when
 * it handles the cancellation, in milliseconds; during that while the server may have, for each
 * connection being cancelled, one read connection more than the cap. If the request does not
 * arrive, what was running ends, at the latest, with the query deadline (ADR 0033), and that while
 * lasts the same: with several lost requests in a row, there are that many extra connections.
 */
import { Socket } from "node:net";
import { SourceError } from "@mixto/connectors";
import { AppError, type Logger } from "@mixto/core";
import { Client, type ClientConfig } from "pg";

const DEFAULT_IDLE_TIMEOUT_MS = 10_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
const DEFAULT_CANCEL_TIMEOUT_MS = 5_000;
/** The code of the cancel request in the Postgres protocol. */
const CANCEL_REQUEST_CODE = 80_877_102;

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

export interface ReaderPoolOptions {
  readonly baseConfig: ClientConfig;
  readonly passwordOf: (role: string) => string;
  /** Open connections at most across all roles. */
  readonly maxConnections: number;
  /**
   * Connections a single workspace can have taken (all its roles together), at most (task 24, ADR
   * 0114). Without a value, those of the whole cap: no workspace is limited. A workspace that
   * reached its cap waits even if there are free connections, and the next in the queue is always
   * from a workspace that did not reach it: no workspace takes up all the read connections.
   */
  readonly maxPerSpace?: number;
  /** How long to wait for a slot, and how long to open the connection once there is one. */
  readonly connectTimeoutMs: number;
  /** How long an unused connection stays open. */
  readonly idleTimeoutMs?: number;
  /** How long to wait for a connection to finish closing before cutting its socket. */
  readonly closeTimeoutMs?: number;
  /**
   * How long to wait, at most, to deliver the cancel request of a connection released with an
   * error. During that while the connection stays open and with its slot taken.
   */
  readonly cancelTimeoutMs?: number;
  readonly applicationName: string;
  readonly logger: Logger;
}

export interface AcquiredReaderClient {
  readonly client: Client;
  /** Returns the connection, only once. With an error, it is closed instead of kept. */
  release(error?: Error): void;
}

export interface ReaderPool {
  /**
   * Takes a connection of the role. `space` is the workspace the role belongs to, for its cap;
   * without it, the role is its own workspace. A role is always asked for with the same workspace.
   */
  acquire(role: string, signal?: AbortSignal, space?: string): Promise<AcquiredReaderClient>;
  /**
   * Retires the connections of a role: the idle ones are closed now, and those in use are closed
   * when released, instead of going back to the pool.
   */
  evictRole(role: string): Promise<void>;
  /** Closes everything. It ends when the last connection in use was released and closed. */
  close(): Promise<void>;
}

type ClientState = "connecting" | "active" | "idle" | "closed";

interface ManagedClient {
  readonly role: string;
  /** The workspace of the role, for its cap. */
  readonly space: string;
  readonly client: Client;
  /** The socket of the connection, to be able to cut it if the close does not finish. */
  readonly socket: Socket;
  state: ClientState;
  /** Its role was retired: on release it is closed. */
  retired: boolean;
  closing?: Promise<void>;
}

interface IdleEntry {
  readonly managed: ManagedClient;
  readonly timer: ReturnType<typeof setTimeout>;
}

type WaitGrant =
  | { readonly kind: "reused"; readonly managed: ManagedClient }
  | { readonly kind: "slot"; readonly waitForClose?: Promise<void> };

interface Waiter {
  readonly role: string;
  readonly space: string;
  readonly resolve: (grant: WaitGrant) => void;
  readonly reject: (error: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly detachAbort: () => void;
}

function closedError(): AppError {
  return new AppError("internal", "The materialization store is closed");
}

/**
 * The cap filled up and no one released a connection in time. It comes out as `unavailable`, the
 * class that tells the person "try again later": the query did nothing wrong. The message is its
 * own, so that whoever operates can tell it apart from a database that is down.
 */
function noFreeConnection(): SourceError {
  return new SourceError("unavailable", "The store has no free connections", {
    sourceMessage: "timeout exceeded when waiting for a reader connection",
  });
}

/**
 * Waits for something without ceasing to hear the cancellation. What arrives later is left for the
 * caller.
 */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  try {
    return await Promise.race([work, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export function createReaderPool(options: ReaderPoolOptions): ReaderPool {
  const { baseConfig, passwordOf, connectTimeoutMs, applicationName, logger } = options;
  const maxConnections = Math.max(1, Math.floor(options.maxConnections));
  const maxPerSpace = Math.min(
    maxConnections,
    Math.max(1, Math.floor(options.maxPerSpace ?? maxConnections)),
  );
  const idleTimeoutMs = Math.max(1, Math.floor(options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS));
  const closeTimeoutMs = Math.max(
    1,
    Math.floor(options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS),
  );
  const cancelTimeoutMs = Math.max(
    1,
    Math.floor(options.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS),
  );

  let closed = false;
  /** The slots taken by whoever asks for or uses a connection, per role. */
  const held = new Map<string, number>();
  /** The same, per workspace. */
  const heldBySpace = new Map<string, number>();
  let heldTotal = 0;
  /** The idle connections, from the one unused for longest to the most recent. */
  const idle: IdleEntry[] = [];
  const waiters: Waiter[] = [];
  /** The slots of the connections that are closing and have not finished yet. */
  let closingSlots = 0;
  /** All the connections that have not finished closing. */
  const clients = new Set<ManagedClient>();
  const whenEmpty: (() => void)[] = [];

  const takeSlot = (role: string, space: string): void => {
    heldTotal += 1;
    held.set(role, (held.get(role) ?? 0) + 1);
    heldBySpace.set(space, (heldBySpace.get(space) ?? 0) + 1);
  };

  const giveSlot = (role: string, space: string): void => {
    heldTotal -= 1;
    const left = (held.get(role) ?? 1) - 1;
    if (left > 0) held.set(role, left);
    else held.delete(role);
    const spaceLeft = (heldBySpace.get(space) ?? 1) - 1;
    if (spaceLeft > 0) heldBySpace.set(space, spaceLeft);
    else heldBySpace.delete(space);
  };

  /** Whether the workspace can still take another connection. */
  const underSpaceCap = (space: string): boolean => (heldBySpace.get(space) ?? 0) < maxPerSpace;

  const freeSlots = (): number => maxConnections - heldTotal - idle.length - closingSlots;

  const notifyIfEmpty = (): void => {
    if (clients.size > 0) return;
    for (const resolve of whenEmpty.splice(0)) resolve();
  };

  /** Closes a connection. It always ends: past the deadline, it cuts the socket. */
  const endClient = (managed: ManagedClient): Promise<void> => {
    if (managed.closing) return managed.closing;
    managed.state = "closed";
    managed.closing = new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        clients.delete(managed);
        notifyIfEmpty();
        resolve();
      };
      const timer = setTimeout(() => {
        managed.socket.destroy();
        done();
      }, closeTimeoutMs);
      timer.unref();
      managed.client.end().then(done, done);
    });
    return managed.closing;
  };

  const removeIdle = (managed: ManagedClient): boolean => {
    const index = idle.findIndex((entry) => entry.managed === managed);
    if (index === -1) return false;
    const [entry] = idle.splice(index, 1);
    if (entry) clearTimeout(entry.timer);
    return true;
  };

  const takeIdleForRole = (role: string): ManagedClient | undefined => {
    for (let i = idle.length - 1; i >= 0; i -= 1) {
      const entry = idle[i];
      if (entry && entry.managed.role === role) {
        idle.splice(i, 1);
        clearTimeout(entry.timer);
        return entry.managed;
      }
    }
    return undefined;
  };

  /**
   * Who is next: among those waiting for a workspace that did not reach its cap, that of the
   * workspace with the fewest slots taken; if equal, that of the role with fewest; if equal, the
   * first. A workspace at its cap has no turn, even if there are free slots: that way it does not
   * keep them all.
   */
  const takeNextWaiter = (): Waiter | undefined => {
    let best = -1;
    let fewestSpace = Number.POSITIVE_INFINITY;
    let fewestRole = Number.POSITIVE_INFINITY;
    for (const [index, waiter] of waiters.entries()) {
      if (!underSpaceCap(waiter.space)) continue;
      const bySpace = heldBySpace.get(waiter.space) ?? 0;
      const byRole = held.get(waiter.role) ?? 0;
      if (bySpace < fewestSpace || (bySpace === fewestSpace && byRole < fewestRole)) {
        best = index;
        fewestSpace = bySpace;
        fewestRole = byRole;
      }
    }
    if (best === -1) return undefined;
    const [waiter] = waiters.splice(best, 1);
    if (!waiter) return undefined;
    clearTimeout(waiter.timer);
    waiter.detachAbort();
    return waiter;
  };

  /** Shares out the free slots among those waiting. */
  const drainWaiters = (): void => {
    while (!closed && waiters.length > 0 && freeSlots() > 0) {
      const waiter = takeNextWaiter();
      if (!waiter) break;
      takeSlot(waiter.role, waiter.space);
      waiter.resolve({ kind: "slot" });
    }
  };

  /**
   * Asks the server to cancel what is running on a connection being discarded. It goes over a
   * separate connection, with the process number and the key the server gave that connection: it is
   * what a Postgres client does when cancelling.
   *
   * It ends when the request was delivered: the server answers nothing, but closes that socket once
   * it has handled it, and a connection broker, once it has passed it on. That is why it is sent
   * and that close is awaited, without closing this side first. It also ends if it cannot be
   * delivered or if the deadline runs out: it is left in the log and what was running ends with its
   * deadline. It never fails.
   */
  const cut = (managed: ManagedClient): Promise<void> =>
    new Promise<void>((resolve) => {
      const processId = int32Of(Reflect.get(managed.client, "processID"));
      const secretKey = int32Of(Reflect.get(managed.client, "secretKey"));
      if (processId === undefined || secretKey === undefined) {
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
        logger.warn("materialization.reader_cancel_failed", { role: managed.role, sourceMessage });
        finish();
      };
      const timer = setTimeout(
        () => fail("the cancel request was not delivered in time"),
        cancelTimeoutMs,
      );
      timer.unref();
      socket.on("error", (error: Error) => fail(error.message));
      socket.once("close", finish);
      socket.once("connect", () => socket.write(cancelRequest(processId, secretKey)));
      try {
        const { host, port } = managed.client;
        // The same way the library opens the connection: an address that starts with `/` is the
        // folder of the server's local connection file.
        if (host.startsWith("/")) socket.connect(`${host}/.s.PGSQL.${port}`);
        else socket.connect(port, host);
      } catch (error) {
        fail(error instanceof Error ? error.message : "the cancel request could not be sent");
      }
    });

  /**
   * Closes a connection that no longer has an owner and keeps its slot until it finishes closing.
   * That way neither a new request nor a waiting one opens another while this one still exists.
   * Since closing has a deadline, the slot always comes back.
   */
  const closeKeepingSlot = (managed: ManagedClient, before?: Promise<void>): Promise<void> => {
    closingSlots += 1;
    // `before` is the cancel request of a connection released with an error: it is closed when it
    // was delivered. It has a deadline and never fails, so the close always arrives.
    const closing =
      before === undefined ? endClient(managed) : before.then(() => endClient(managed));
    return closing.then(() => {
      closingSlots -= 1;
      drainWaiters();
    });
  };

  const parkIdle = (managed: ManagedClient): void => {
    managed.state = "idle";
    const timer = setTimeout(() => {
      if (!removeIdle(managed)) return;
      void closeKeepingSlot(managed);
    }, idleTimeoutMs);
    timer.unref();
    idle.push({ managed, timer });
  };

  const wrap = (managed: ManagedClient): AcquiredReaderClient => {
    managed.state = "active";
    let released = false;
    return {
      client: managed.client,
      release(error?: Error): void {
        if (released) return;
        released = true;
        giveSlot(managed.role, managed.space);

        if (error !== undefined) {
          // Released because of an error or cancellation, what was running may continue on the
          // server: it is asked to cancel it and, with the request already delivered, it is closed.
          // The slot waits for it to finish closing, like any other. The request and the close have
          // a deadline, so the slot always comes back.
          void closeKeepingSlot(managed, cut(managed));
          return;
        }
        const usable = !closed && !managed.retired && managed.state === "active";
        if (!usable) {
          // Without error but not going back to the pool (its role was retired, or the pool
          // closed): the slot waits for it to finish closing.
          void closeKeepingSlot(managed);
          return;
        }

        const waiter = takeNextWaiter();
        if (!waiter) {
          parkIdle(managed);
          return;
        }
        takeSlot(waiter.role, waiter.space);
        if (waiter.role === managed.role) {
          waiter.resolve({ kind: "reused", managed });
          return;
        }
        // Who is next is of another role: this connection is no good to it. It is closed and it
        // opens its own.
        waiter.resolve({ kind: "slot", waitForClose: endClient(managed) });
      },
    };
  };

  const newClient = (role: string, space: string): ManagedClient => {
    const socket = new Socket();
    const client = new Client({
      ...baseConfig,
      user: role,
      password: passwordOf(role),
      connectionTimeoutMillis: connectTimeoutMs,
      application_name: applicationName,
      stream: () => socket,
    });
    const managed: ManagedClient = {
      role,
      space,
      client,
      socket,
      state: "connecting",
      retired: false,
    };
    clients.add(managed);
    // An idle connection that drops must not bring down the process: it is taken out and another
    // takes its slot.
    client.on("error", (error: Error) => {
      if (!removeIdle(managed)) return;
      void closeKeepingSlot(managed);
      logger.warn("materialization.reader_pool_error", { role, sourceMessage: error.message });
    });
    return managed;
  };

  /**
   * Opens a connection for whoever already has their slot taken. If it fails or is cancelled, it
   * returns the slot. `before` is the close of the connection that left that slot: it is waited for
   * so as not to go over the cap even for a moment, but with the cancellation in view.
   */
  const openWithSlot = async (
    role: string,
    space: string,
    signal: AbortSignal | undefined,
    before?: Promise<void>,
  ): Promise<AcquiredReaderClient> => {
    const returnSlot = (): void => {
      giveSlot(role, space);
      drainWaiters();
    };
    if (before) {
      try {
        await untilAborted(before, signal);
      } catch (error) {
        // The slot comes back when the previous connection finished closing, not before.
        void before.then(returnSlot);
        throw error;
      }
    }
    let managed: ManagedClient | undefined;
    try {
      if (closed) throw closedError();
      signal?.throwIfAborted();
      managed = newClient(role, space);
      await untilAborted(managed.client.connect(), signal);
      if (closed) throw closedError();
    } catch (error) {
      if (managed) {
        // What got to be opened is closed, and the slot comes back when it finishes closing.
        giveSlot(role, space);
        void closeKeepingSlot(managed);
      } else {
        returnSlot();
      }
      throw error;
    }
    return wrap(managed);
  };

  const waitForSlot = (
    role: string,
    space: string,
    signal: AbortSignal | undefined,
  ): Promise<WaitGrant> =>
    new Promise<WaitGrant>((resolve, reject) => {
      const removeSelf = (): boolean => {
        const index = waiters.indexOf(waiter);
        if (index === -1) return false;
        waiters.splice(index, 1);
        return true;
      };
      const onAbort = (): void => {
        if (!removeSelf()) return;
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const detachAbort = (): void => {
        signal?.removeEventListener("abort", onAbort);
      };
      const timer = setTimeout(() => {
        if (!removeSelf()) return;
        detachAbort();
        reject(noFreeConnection());
      }, connectTimeoutMs);
      timer.unref();
      signal?.addEventListener("abort", onAbort, { once: true });

      const waiter: Waiter = { role, space, resolve, reject, timer, detachAbort };
      waiters.push(waiter);
    });

  return {
    async acquire(
      role: string,
      signal?: AbortSignal,
      space: string = role,
    ): Promise<AcquiredReaderClient> {
      if (closed) throw closedError();
      signal?.throwIfAborted();

      // A workspace that already has all the connections it is due waits its turn even if there are
      // free slots or idle connections: it neither reuses one nor opens another.
      if (underSpaceCap(space)) {
        const reused = takeIdleForRole(role);
        if (reused) {
          takeSlot(role, space);
          return wrap(reused);
        }

        if (freeSlots() > 0) {
          takeSlot(role, space);
          return openWithSlot(role, space, signal);
        }

        // Cap full: the idle connection unused for longest goes out, of another role.
        const evicted = idle.shift();
        if (evicted) {
          clearTimeout(evicted.timer);
          takeSlot(role, space);
          return openWithSlot(role, space, signal, endClient(evicted.managed));
        }
      }

      const grant = await waitForSlot(role, space, signal);
      if (grant.kind === "reused") {
        const handle = wrap(grant.managed);
        if (closed) {
          handle.release();
          throw closedError();
        }
        if (signal?.aborted) {
          handle.release();
          throw signal.reason;
        }
        return handle;
      }
      return openWithSlot(role, space, signal, grant.waitForClose);
    },

    async evictRole(role: string): Promise<void> {
      const closing: Promise<void>[] = [];
      for (const managed of [...clients]) {
        if (managed.role !== role) continue;
        if (removeIdle(managed)) closing.push(closeKeepingSlot(managed));
        else managed.retired = true;
      }
      await Promise.all(closing);
    },

    async close(): Promise<void> {
      closed = true;
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.detachAbort();
        waiter.reject(closedError());
      }
      for (const entry of idle.splice(0)) {
        clearTimeout(entry.timer);
        void endClient(entry.managed);
      }
      await new Promise<void>((resolve) => {
        whenEmpty.push(resolve);
        notifyIfEmpty();
      });
    },
  };
}
