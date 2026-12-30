/**
 * The test connection gate (ADR 0086): a connection cap for the whole run, set by the test Postgres
 * and not by each package's share.
 *
 * It is a semaphore of `cap` slots made with Postgres session locks (`pg_try_advisory_lock`):
 * - **One reservation per test file, all or nothing.** Each file asks for its whole reservation
 *   (`size` slots) before starting and asks for nothing more until finishing. Whoever waits holds no
 *   slots, so nobody can be waiting for what another waits for: there is no way for
 *   two to deadlock (see the ADR, "Why it does not deadlock").
 * - **One gets in at a time.** An admission lock lets only one process at a time look and take
 *   slots. Without it, two processes could each take half of what they need and release it.
 * - **Admission cuts itself.** The admission lock (and the "first" one) is a transaction one, and
 *   the transaction carries `idle_in_transaction_session_timeout`: if whoever holds it stops talking
 *   (stopped, hung, without network), the database closes its connection, releases admission and the next
 *   gets in, without anyone killing anything (ADR 0098). On getting in, the `commit` releases admission and ends
 *   the deadline in a single step: the reservation no longer has any deadline.
 * - **Slots belong to the connection that takes them, and that connection is the reservation's.** If
 *   the
 *   process dies or the connection drops, Postgres releases the locks by itself, without a process number or
 *   deadline (like ADR 0053). That connection takes one of the reservation's slots.
 * - **Whoever waits has no open connection.** Each attempt opens a connection, looks, and if there
 *   is no
 *   slot closes it and sleeps: waiting does not add connections nobody counted. An attempt lasts
 *   milliseconds and is the only thing outside the cap (the ADR's "margin"). A single exception:
 *   the reservation that has waited longest moves to the front of the queue (`probeAsHead`) and waits with its
 *   connection open, one at a time, so that the small ones arriving do not leave a big one without a slot.
 *
 * This file is only used by test code. The lock keys come from a name, not from a written number,
 * and live in a space of their own (ADR 0067, `scripts/check-advisory-locks.mjs`).
 */
import { createHash } from "node:crypto";
import { Client } from "pg";

/** The client connection cap of the whole test run, against a factory Postgres. */
export const DEFAULT_CONNECTION_CAP = 72;
/** How many server slots have to stay outside the cap, at least (the margin). */
export const MIN_HEADROOM = 8;

/** With this application name a reservation connection is recognized in `pg_stat_activity`. */
export const GATE_APPLICATION_NAME = "mixto-test-gate";

/** The test administration database (`TEST_DATABASE_URL`), or an error that says so. */
export function testGateAdminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url)
    throw new ConnectionGateError(
      "TEST_DATABASE_URL no está definida: la compuerta no sabe a qué base ir",
    );
  return url;
}

const DEFAULT_NAMESPACE = "mixto-test-gate";
const PROBE_MIN_MS = 100;
const PROBE_MAX_MS = 800;
/** If another process is looking right now, try again soon: it is not a lack of slots. */
const ADMISSION_RETRY_MS = [40, 400] as const;
/**
 * How long a reservation waits before moving to the front of the queue. Without this, the small
 * ones arriving all the time take the slots as soon as they are released and a big one never gets
 * in.
 */
const DEFAULT_STARVE_AFTER_MS = 5000;
/** How long the first of the queue waits between look and look, with admission taken. */
const HEAD_POLL_MS = [40, 100] as const;
/** How long one waits for a slot before giving up with an error that says who has them. */
const DEFAULT_WAIT_MS = 15 * 60_000;
/**
 * How long whoever holds admission can be silent before the database takes it away. A healthy
 * attempt talks every few milliseconds (the first of the queue, every 40 to 100 ms), so this only
 * decides how long the rest wait when someone stopped; it does not decide whether the result is
 * correct (see "What it assumes, and what happens if it fails", ADR 0098). Changed with `MIXTO_TEST_GATE_STALL_MS`.
 */
export const DEFAULT_STALL_MS = 30_000;

/** `too_many_connections`: the server has no slot for the attempt. It is "wait", not an error. */
const TOO_MANY_CONNECTIONS = "53300";
/**
 * `idle_in_transaction_session_timeout`: the database closed the connection of whoever went silent.
 */
const IDLE_IN_TRANSACTION_TIMEOUT = "25P03";

export class ConnectionGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionGateError";
  }
}

/** The two keys of a lock: a 32-bit integer that comes from the name, and the slot number. */
export function gateLockKeys(namespace: string = DEFAULT_NAMESPACE): {
  readonly slot: number;
  readonly admission: number;
  readonly head: number;
} {
  return {
    slot: classId(namespace, "slot"),
    admission: classId(namespace, "admission"),
    head: classId(namespace, "head"),
  };
}

function classId(namespace: string, part: "slot" | "admission" | "head"): number {
  return createHash("sha256").update(`${namespace}:${part}`).digest().readInt32BE(0);
}

export interface GateOptions {
  /** The administration database of the test Postgres (`TEST_DATABASE_URL`). */
  readonly adminUrl: string;
  /** The cap: how many slots the whole run has. */
  readonly cap?: number;
  /** The key space. Another name is another semaphore (the gate tests use one). */
  readonly namespace?: string;
  /** Who asks, for the connection name and for messages. */
  readonly label: string;
  /** How long to wait before giving up. */
  readonly waitMs?: number;
  /** Called each time an attempt does not get in, with the reason. */
  readonly onWait?: (reason: string) => void;
  /** How long a reservation waits before moving to the front of the queue (see `probeAsHead`). */
  readonly starveAfterMs?: number;
  /** How long whoever holds admission can be silent before the database takes it away. */
  readonly stallMs?: number;
}

export interface Lease {
  /** How many slots the reservation has (including its own connection's). */
  readonly size: number;
  /**
   * The connection that holds the locks. It belongs to the reservation: nobody else is to use it.
   */
  readonly client: Client;
  /** If the reservation connection was lost: the slots no longer belong to anyone. */
  readonly lost: boolean;
  /** Warns if the reservation connection is lost. */
  onLost(listener: (error: Error) => void): void;
  /**
   * Releases the slots. If it receives the server processes its owner opened, it waits for them to
   * be gone before releasing: the slot comes back when the server no longer has the connection (ADR
   * 0045).
   */
  release(backendPids?: readonly number[]): Promise<void>;
}

/** The gate connections do not go through the count of `test-gate-count.ts`. */
const gateClients = new WeakSet<Client>();
export function isGateClient(client: Client): boolean {
  return gateClients.has(client);
}

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const { code } = error;
  return typeof code === "string" ? code : undefined;
}

/** What is known of an attempt's connection: whether the database closed it or it dropped. */
const gateConnections = new WeakMap<Client, { failure: Error | null; ended: boolean }>();

function newGateClient(options: GateOptions): Client {
  const client = new Client({
    connectionString: options.adminUrl,
    application_name: `${GATE_APPLICATION_NAME}:${options.label}`
      .replace(/[^\x20-\x7e]/g, "?")
      .slice(0, 63),
    keepAlive: true,
  });
  gateClients.add(client);
  // An idle connection the database closes emits `error`, and without a listener it brings down the
  // process: the one waking from a stop learns it lost its turn and goes back to the queue (see
  // `lostTurn`).
  const state = { failure: null as Error | null, ended: false };
  gateConnections.set(client, state);
  client.on("error", (error) => {
    state.failure ??= error;
  });
  client.on("end", () => {
    state.ended = true;
  });
  return client;
}

/**
 * Whether an attempt's error is because the database (or the network) closed its connection: it is not a
 * failure, it lost the turn.
 */
function lostTurn(client: Client, error: unknown): string | null {
  const state = gateConnections.get(client);
  const code = sqlStateOf(error);
  const closedByServer =
    code === IDLE_IN_TRANSACTION_TIMEOUT || code?.startsWith("57") || code?.startsWith("08");
  if (!state?.failure && !state?.ended && !closedByServer) return null;
  const cause = state?.failure ?? (error instanceof Error ? error : null);
  return (
    "perdió la conexión del intento" +
    (cause ? ` (${cause.message})` : "") +
    ": la base soltó lo que tenía y vuelve a la fila"
  );
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A random wait between `min` and `max`, so that those waiting do not all ask at once. */
function jitter(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

type Probe =
  | { readonly kind: "taken"; readonly client: Client }
  | { readonly kind: "busy"; readonly reason: string; readonly full: boolean };

/** The deadline of whoever goes silent with admission in hand, already validated. */
function stallMsOf(options: GateOptions): number {
  const stallMs = options.stallMs ?? DEFAULT_STALL_MS;
  if (!Number.isInteger(stallMs) || stallMs < 1) {
    throw new ConnectionGateError(
      `El plazo de la admisión de ${options.label} vale ${stallMs}: debe ser un entero de milisegundos desde 1`,
    );
  }
  return stallMs;
}

/**
 * Opens the turn's transaction: what is taken inside with transaction locks (admission and the
 * "first") is released by the database if this connection stays silent longer than `stallMs`, or
 * when the transaction ends, whichever comes first. `set_config(..., true)` holds only inside the
 * transaction: on `commit` the deadline disappears without another step, and the connection is left
 * without a deadline to be the reservation.
 */
async function beginTurn(client: Client, options: GateOptions): Promise<void> {
  await client.query("begin");
  await client.query("select set_config('idle_in_transaction_session_timeout', $1, true)", [
    String(stallMsOf(options)),
  ]);
}

/**
 * An attempt: opens a connection, takes admission and tries to take `size` slots. If it takes them,
 * the connection stays as the reservation's; if not, it closes and returns why.
 */
async function probe(options: GateOptions, cap: number, size: number): Promise<Probe> {
  const namespace = options.namespace ?? DEFAULT_NAMESPACE;
  const opened = await openGateClient(options);
  if (opened === "full") {
    return {
      kind: "busy",
      reason: "el servidor no tiene un lugar para la conexión de la reserva",
      full: true,
    };
  }
  const client = opened;
  let keep = false;
  try {
    await beginTurn(client, options);
    if (!(await tryXactLock(client, classId(namespace, "admission")))) {
      return {
        kind: "busy",
        reason: `otro proceso tiene la admisión: ${await holderOf(client, classId(namespace, "admission"))}`,
        full: false,
      };
    }
    const taken = await trySlots(client, namespace, cap, size);
    if (taken < size) {
      return {
        kind: "busy",
        reason: `quedan ${taken} de los ${size} lugares que pide (tope ${cap})`,
        full: true,
      };
    }
    // The `commit` releases admission and ends the deadline; only after it answers do the slots
    // belong to this connection. If the database closed it earlier, the `commit` fails and nothing
    // was taken.
    await client.query("commit");
    keep = true;
    return { kind: "taken", client };
  } catch (error) {
    const lost = lostTurn(client, error);
    if (lost === null) throw error;
    return { kind: "busy", reason: lost, full: true };
  } finally {
    if (!keep) await client.end().catch(() => {});
  }
}

/**
 * Tries to take `size` slots with the connection; if there are not enough, it releases those it
 * touched and returns how many there were. `limit` cuts the search as soon as it gathers `size`:
 * the function is only called for the slots looked at (`i` is the slot number).
 */
async function trySlots(
  client: Client,
  namespace: string,
  cap: number,
  size: number,
): Promise<number> {
  const taken = await client.query<{ i: number }>(
    `select i from generate_series(0, $2::int4 - 1) as i
     where pg_try_advisory_lock($1::int4, i)
     limit $3::int4`,
    [classId(namespace, "slot"), cap, size],
  );
  if (taken.rows.length >= size) return taken.rows.length;
  for (const row of taken.rows) {
    await client.query("select pg_advisory_unlock($1::int4, $2::int4)", [
      classId(namespace, "slot"),
      row.i,
    ]);
  }
  return taken.rows.length;
}

async function openGateClient(options: GateOptions): Promise<Client | "full"> {
  const client = newGateClient(options);
  try {
    await client.connect();
    return client;
  } catch (error) {
    await client.end().catch(() => {});
    if (sqlStateOf(error) === TOO_MANY_CONNECTIONS) return "full";
    throw error;
  }
}

/**
 * Takes a transaction lock: `commit` releases it, or the database if the connection drops or goes
 * silent.
 */
async function tryXactLock(client: Client, key: number): Promise<boolean> {
  const result = await client.query<{ ok: boolean }>(
    "select pg_try_advisory_xact_lock($1::int4, 0) as ok",
    [key],
  );
  return result.rows[0]?.ok === true;
}

/**
 * The first of the queue: a reservation that has waited more than `starveAfterMs` and manages to
 * take the "first" lock (only one at a time). It takes admission and **keeps it** while it gathers
 * slots: the others bounce off admission, so nothing new takes the slots being released, and the
 * big one gets in when those already there finish. Whoever is inside never asks for more, so this
 * cannot deadlock: the only thing it waits for are processes that wait for nobody. It waits with
 * its connection open, and there is only one at a time: the first's (it is counted in the margin).
 *
 * Everything the first has, except the slots, belongs to the turn's transaction: if it stops, the
 * database releases it after `stallMs` and the next moves to the front (ADR 0098). The slots it
 * already gathers are not like that, but they are not a risk: it releases the slots it touches if
 * they are not enough.
 */
async function probeAsHead(
  options: GateOptions,
  cap: number,
  size: number,
  deadline: number,
): Promise<Probe> {
  const namespace = options.namespace ?? DEFAULT_NAMESPACE;
  const opened = await openGateClient(options);
  if (opened === "full") {
    return {
      kind: "busy",
      reason: "el servidor no tiene un lugar para la conexión de la reserva",
      full: true,
    };
  }
  const client = opened;
  const head = classId(namespace, "head");
  const admission = classId(namespace, "admission");
  let keep = false;
  try {
    await beginTurn(client, options);
    if (!(await tryXactLock(client, head))) {
      return {
        kind: "busy",
        reason: `otra reserva espera primero: ${await holderOf(client, head)}`,
        full: true,
      };
    }
    while (!(await tryXactLock(client, admission))) {
      if (Date.now() >= deadline) {
        return {
          kind: "busy",
          reason: `no logró la admisión: la tiene ${await holderOf(client, admission)}`,
          full: true,
        };
      }
      await sleep(jitter(...HEAD_POLL_MS));
    }
    for (;;) {
      if ((await trySlots(client, namespace, cap, size)) >= size) break;
      if (Date.now() >= deadline) {
        return {
          kind: "busy",
          reason: `no juntó los ${size} lugares que pide (tope ${cap})`,
          full: true,
        };
      }
      await sleep(jitter(...HEAD_POLL_MS));
    }
    // The `commit` releases admission and the "first", and ends the deadline, all together.
    await client.query("commit");
    keep = true;
    return { kind: "taken", client };
  } catch (error) {
    const lost = lostTurn(client, error);
    if (lost === null) throw error;
    return { kind: "busy", reason: lost, full: true };
  } finally {
    if (!keep) await client.end().catch(() => {});
  }
}

/**
 * Who holds the transaction lock of `classid` (admission or the "first"), said for a message: the
 * name of their connection and how long it has been silent. It looks with the same connection of
 * the attempt, so as not to add connections to the margin. If they already released it, it says so.
 */
async function holderOf(client: Client, classid: number): Promise<string> {
  try {
    const result = await client.query<{
      application_name: string | null;
      state: string | null;
      quiet: number | null;
    }>(
      `select a.application_name, a.state,
              extract(epoch from (clock_timestamp() - a.state_change))::float8 as quiet
       from pg_locks l left join pg_stat_activity a on a.pid = l.pid
       where l.locktype = 'advisory' and l.granted and l.classid = $1::oid and l.objid = 0
         and l.objsubid = 2 and l.pid <> pg_backend_pid()
       limit 1`,
      [classid >>> 0],
    );
    const row = result.rows[0];
    if (!row) return "nadie (ya la soltó)";
    const name = row.application_name || "otro proceso (la base no deja ver cuál)";
    if (row.state?.startsWith("idle") && row.quiet !== null) {
      return `${name}, sin hablar hace ${row.quiet.toFixed(1)} s`;
    }
    return `${name}, trabajando`;
  } catch (error) {
    // If the connection dropped, it is the attempt that reports it; this is only the message text.
    if (lostTurn(client, error) !== null) throw error;
    return "no se pudo leer";
  }
}

/**
 * Who has the slots and who has admission now, said for a message (the error of the wait that is
 * exceeded and the notice of `test-gate-notice.ts`). Of each slot owner it says how many it has and
 * how long its connection has been silent. Careful with what that says: a reservation connection is
 * silent for the whole file, so a healthy file and a stopped one look the same from the database;
 * the value serves to know who it is and since when, not to cut it (ADR 0102).
 */
export async function describeGateHolders(options: GateOptions): Promise<string> {
  const namespace = options.namespace ?? DEFAULT_NAMESPACE;
  const client = newGateClient(options);
  try {
    await client.connect();
    const result = await client.query<{
      application_name: string;
      places: string;
      quiet: number | null;
    }>(
      `select a.application_name, count(*)::text as places,
              max(extract(epoch from (clock_timestamp() - a.state_change)))
                filter (where a.state like 'idle%')::float8 as quiet
       from pg_locks l join pg_stat_activity a on a.pid = l.pid
       where l.locktype = 'advisory' and l.granted and l.classid = $1::oid
       group by a.application_name order by count(*) desc`,
      [classId(namespace, "slot") >>> 0],
    );
    const places =
      result.rows
        .map(
          (row) =>
            `${row.application_name}: ${row.places}` +
            (row.quiet === null ? "" : ` (sin hablar hace ${row.quiet.toFixed(1)} s)`),
        )
        .join("; ") || "nadie";
    const admission = await holderOf(client, classId(namespace, "admission"));
    return `${places}. Tiene la admisión: ${admission}`;
  } catch {
    return "no se pudo leer";
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Checks that the cap fits in the server: a margin has to be left outside it for the connections the
 * gate does not count (the attempts of whoever waits, the watcher of a measurement).
 */
export async function checkCapFits(client: Client, cap: number, label: string): Promise<void> {
  const result = await client.query<{ available: number }>(
    `select (current_setting('max_connections')::int
             - current_setting('superuser_reserved_connections')::int) as available`,
  );
  const available = result.rows[0]?.available ?? 0;
  if (cap + MIN_HEADROOM > available) {
    throw new ConnectionGateError(
      `El tope de la compuerta (${cap}) no cabe en este Postgres: da ${available} conexiones a ` +
        `clientes y hace falta dejar al menos ${MIN_HEADROOM} fuera del tope. Baje MIXTO_TEST_CONNECTION_CAP (pide ${label}).`,
    );
  }
}

/**
 * Asks for a reservation of `size` slots and waits its turn until it has it. It has no test
 * deadline: it is called before the file starts.
 */
export async function acquireLease(size: number, options: GateOptions): Promise<Lease> {
  const cap = options.cap ?? DEFAULT_CONNECTION_CAP;
  if (!Number.isInteger(size) || size < 1) {
    throw new ConnectionGateError(
      `La reserva de ${options.label} pide ${size} lugares: debe ser un entero desde 1`,
    );
  }
  if (size > cap) {
    throw new ConnectionGateError(
      `La reserva de ${options.label} pide ${size} lugares y el tope de toda la corrida es ${cap}: nunca podría entrar`,
    );
  }
  const started = Date.now();
  const deadline = started + (options.waitMs ?? DEFAULT_WAIT_MS);
  const starveAfter = options.starveAfterMs ?? DEFAULT_STARVE_AFTER_MS;
  let delay = PROBE_MIN_MS;
  let admissionDelay: number = ADMISSION_RETRY_MS[0];
  let last = "";
  for (;;) {
    const result =
      Date.now() - started >= starveAfter
        ? await probeAsHead(options, cap, size, deadline)
        : await probe(options, cap, size);
    if (result.kind === "taken") {
      const { client } = result;
      try {
        await checkCapFits(client, cap, options.label);
      } catch (error) {
        await client.end().catch(() => {});
        throw error;
      }
      return leaseOf(client, size);
    }
    last = result.reason;
    options.onWait?.(last);
    if (Date.now() >= deadline) {
      throw new ConnectionGateError(
        `${options.label} esperó ${((options.waitMs ?? DEFAULT_WAIT_MS) / 1000).toFixed(1)} s por su reserva de ${size} ` +
          `lugares y no entró (${last}). Tienen lugares: ${await describeGateHolders(options)}`,
      );
    }
    if (result.full) {
      await sleep(jitter(delay, delay * 1.5));
      delay = Math.min(PROBE_MAX_MS, delay * 1.5);
    } else {
      await sleep(jitter(admissionDelay, admissionDelay * 1.5));
      admissionDelay = Math.min(ADMISSION_RETRY_MS[1], admissionDelay * 1.5);
    }
  }
}

function leaseOf(client: Client, size: number): Lease {
  const listeners: Array<(error: Error) => void> = [];
  let lost = false;
  let released = false;
  const lose = (error: Error) => {
    if (lost || released) return;
    lost = true;
    for (const listener of listeners) listener(error);
  };
  client.on("error", lose);
  client.on("end", () =>
    lose(new Error("La conexión de la reserva se cerró: sus lugares ya no son de nadie")),
  );
  return {
    size,
    client,
    get lost() {
      return lost;
    },
    onLost(listener) {
      listeners.push(listener);
    },
    async release(backendPids = []) {
      if (released) return;
      released = true;
      try {
        if (!lost) await waitUntilGone(client, backendPids);
      } finally {
        await client.end().catch(() => {});
      }
    },
  };
}

/** How long one waits for the server to finish collecting the already closed connections. */
const GONE_POLL_MS = 25;
const GONE_ATTEMPTS = 120;

async function waitUntilGone(client: Client, pids: readonly number[]): Promise<void> {
  if (pids.length === 0) return;
  for (let attempt = 0; attempt < GONE_ATTEMPTS; attempt += 1) {
    const result = await client
      .query<{ n: number }>(
        "select count(*)::int as n from pg_stat_activity where pid = any($1::int4[])",
        [[...pids]],
      )
      .catch(() => null);
    if (result === null || result.rows[0]?.n === 0) return;
    await sleep(GONE_POLL_MS);
  }
}
