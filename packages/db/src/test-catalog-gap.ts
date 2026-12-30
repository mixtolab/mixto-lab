/**
 * For tests: it makes a table creation of the instance collide with another that commits in between
 * its steps, in the gap between looking at the table name and writing its row type. The database
 * then answers «type already exists» (42710), which is the race (ADR 0180). With the machine free
 * that gap lasts very little; here it is opened with a brake.
 *
 * The brake is `lock table pg_type in share mode` in a test session (ADR 0188). It lets everyone
 * read `pg_type` and does not let anyone write it. The instance then does all its lookups, those it
 * finds in its catalog cache and those it does not, and stays waiting right before writing its
 * table's type: it already looked at the table name and that of its type, and did not see the other
 * creation, which has not committed yet. The other is committed, the brake is released, and on
 * writing its type the instance finds the other's.
 *
 * Before (ADR 0180) the brake did not even let `pg_type` be read, and the instance had to have its
 * cache warm so as not to read it before the gap. If the cache was emptied in between (it happens
 * when other sessions of the same Postgres do a lot of DDL while it does not read the notices), the
 * instance stayed waiting before looking at the table name and the test expired or collided with
 * another code. This brake does not depend on the cache.
 *
 * If the instance does not reach the brake, or reaches it and does not collide with 42710, it fails
 * saying what it was waiting for and what each database process had, as `pg_locks` and
 * `pg_stat_activity` showed it. It never takes as good a run that did not go through the gap. If it
 * fails with the instance still running, it cuts it before releasing the brake, so that the failure
 * arrives without waiting for the instance to finish.
 */
import type { PoolClient } from "pg";
import { vi } from "vitest";
import type { Database } from "./client";

/** `pg_type` and `pg_class` have the same number in every database. */
const PG_TYPE = 1247;
const CATALOGS: ReadonlyMap<number, string> = new Map([
  [PG_TYPE, "pg_type"],
  [1259, "pg_class"],
]);
/** The most it waits for the instance to reach the brake. `vi.waitFor` cuts it. */
const REACH_TIMEOUT_MS = 25_000;
const REACH_INTERVAL_MS = 50;

/** An error of a statement of the instance: its code and its text. */
export interface SqlFailure {
  readonly code: string;
  readonly message: string;
}

export interface GapRaceOptions<Theirs, Result> {
  /** The test database. From it come the two test sessions: the other creation and the brake. */
  readonly db: Database;
  /** A connection to another database, to look at the processes of the test one. */
  readonly monitor: Database;
  /** The instance: the errors with which the statements that go through its pool end are noted. */
  readonly instance: Database;
  /** The other creation, inside a transaction that stays open until the gap. */
  readonly theirs: (creator: PoolClient) => Promise<Theirs>;
  /** What the instance does. It starts with the other creation open and the brake set. */
  readonly run: () => Promise<Result>;
  /** How long it is waited for to reach the brake. By default, 25 s. */
  readonly reachTimeoutMs?: number;
}

export interface GapRace<Theirs, Result> {
  /** What `theirs` returned. */
  readonly theirs: Theirs;
  /** How `run` ended. */
  readonly outcome: PromiseSettledResult<Result>;
  /** The errors of the instance's statements. Among them, the 42710. */
  readonly failures: readonly SqlFailure[];
}

/** A process of the test database, with its locks on relations. */
interface BackendState {
  readonly pid: number;
  readonly state: string | null;
  readonly wait: string | null;
  readonly query: string | null;
  readonly locks: readonly { relation: number; mode: string; granted: boolean }[];
}

function sqlFailureOf(error: unknown): SqlFailure | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  return code === undefined ? undefined : { code, message };
}

/** What is needed from a spy: its results and how to remove it. */
interface QuerySpy {
  readonly mock: { readonly settledResults: readonly { type: string; value: unknown }[] };
  mockRestore(): void;
}

/** What is known of the instance while it runs: its errors and the connections its pool lent it. */
interface InstanceWatch {
  readonly failures: () => SqlFailure[];
  readonly lent: () => readonly PoolClient[];
  readonly stop: () => void;
}

/**
 * Notes how the statements end that go through `pool.query` and through the connections the pool
 * lends (`connect`), when they return a promise, and keeps those connections. `stop` leaves
 * everything as it was.
 */
function watchInstance(instance: Database): InstanceWatch {
  const pool = instance.$client;
  const spies: QuerySpy[] = [vi.spyOn(pool, "query")];
  const lent = new Set<PoolClient>();
  const onAcquire = (client: PoolClient) => {
    if (lent.has(client)) return;
    lent.add(client);
    spies.push(vi.spyOn(client, "query"));
  };
  pool.on("acquire", onAcquire);
  return {
    failures: () =>
      spies.flatMap((spy) =>
        spy.mock.settledResults.flatMap((result) => {
          const failure = result.type === "rejected" ? sqlFailureOf(result.value) : undefined;
          return failure ? [failure] : [];
        }),
      ),
    lent: () => [...lent],
    stop: () => {
      pool.removeListener("acquire", onAcquire);
      for (const spy of spies) spy.mockRestore();
      lent.clear();
    },
  };
}

/** The server process of a `pg` connection, if it already has one (the server sends it on opening). */
function processIdOf(client: PoolClient): number | undefined {
  const pid: unknown = Reflect.get(client, "processID");
  return typeof pid === "number" ? pid : undefined;
}

/** Deadline of `pg_terminate_backend` to wait for each process of the instance to finish. */
const STOP_TIMEOUT_MS = 10_000;

/**
 * Cuts the instance's processes, with the brake and the other creation still set. Without this, what
 * the instance had pending goes on when they are released (the journal one migrates whole), and
 * closing its pool waits for it to finish: with the machine loaded that passed the test deadline,
 * and vitest gave it up without the failure text. The instance's processes are those of the
 * connections its pool lent it and those that appeared in the database after `run` started (a
 * connection still opening, or those of another pool of what runs). Returns those still alive.
 */
async function stopInstance(
  monitor: Database,
  database: string,
  watched: InstanceWatch,
  before: ReadonlySet<number>,
): Promise<number[]> {
  const pids = new Set<number>();
  for (const client of watched.lent()) {
    // `pg-pool` removes its error listener from the connection it lends: without one, the cut would
    // be an error with no owner.
    client.on("error", () => {});
    const pid = processIdOf(client);
    if (pid !== undefined) pids.add(pid);
  }
  for (const backend of await backendsOf(monitor, database)) {
    if (!before.has(backend.pid)) pids.add(backend.pid);
  }
  if (pids.size === 0) return [];
  const result = await monitor.$client.query<{ pid: number }>(
    `with cut as (select t.pid, pg_terminate_backend(t.pid, $2) as ended
                    from unnest($1::int[]) as t(pid))
     select cut.pid from cut
      where not cut.ended and exists (select 1 from pg_stat_activity a where a.pid = cut.pid)`,
    [[...pids], STOP_TIMEOUT_MS],
  );
  return result.rows.map((row) => row.pid);
}

async function backendsOf(monitor: Database, database: string): Promise<BackendState[]> {
  const result = await monitor.$client.query<{
    pid: number;
    state: string | null;
    wait: string | null;
    query: string | null;
    locks: { relation: number; mode: string; granted: boolean }[] | null;
  }>(
    `select a.pid, a.state, a.wait_event_type || '/' || a.wait_event as wait, left(a.query, 120) as query,
            (select json_agg(json_build_object('relation', l.relation::bigint, 'mode', l.mode,
                                               'granted', l.granted) order by l.granted, l.relation)
               from pg_locks l where l.pid = a.pid and l.locktype = 'relation') as locks
       from pg_stat_activity a
      where a.datname = $1 and a.backend_type = 'client backend'
      order by a.pid`,
    [database],
  );
  return result.rows.map((row) => ({ ...row, locks: row.locks ?? [] }));
}

/** True if the process waits to write `pg_type`: the brake. */
function atTheBrake(backend: BackendState): boolean {
  return backend.locks.some(
    (lock) => lock.relation === PG_TYPE && !lock.granted && lock.mode === "RowExclusiveLock",
  );
}

/** The database processes, one per line, for a failure message. */
function describeBackends(backends: readonly BackendState[], roles: Map<number, string>): string {
  if (backends.length === 0) return "  (no process in the test database)";
  return backends
    .map((backend) => {
      const locks = backend.locks.map((lock) => {
        const name = CATALOGS.get(lock.relation) ?? `relation ${lock.relation}`;
        return `${lock.granted ? "holds" : "WAITS FOR"} ${lock.mode} on ${name}`;
      });
      const role = roles.get(backend.pid) ?? "another session";
      return `  pid ${backend.pid} (${role}) ${backend.state ?? "?"} ${backend.wait ?? "not waiting"} «${backend.query ?? ""}»: ${locks.join(", ") || "no relation locks"}`;
    })
    .join("\n");
}

/**
 * Runs `run` with the other creation open and the brake set, waits for the instance to reach the
 * brake, commits the other creation, releases the brake and returns how the instance ended. Fails
 * if the instance does not reach the brake or if it did not collide with 42710. If it fails before
 * the instance finishes, it cuts its processes (`stopInstance`) before releasing the other creation
 * and the brake: that way what it had pending does not keep running, and closing its pool waits for
 * nothing.
 */
export async function raceInTheGap<Theirs, Result>(
  options: GapRaceOptions<Theirs, Result>,
): Promise<GapRace<Theirs, Result>> {
  const { db, monitor } = options;
  const creator = await db.$client.connect();
  const blocker = await db.$client.connect();
  const roles = new Map<number, string>();
  const watched = watchInstance(options.instance);
  /** The test database and its processes before `run`, once known. */
  let started: { database: string; before: ReadonlySet<number> } | undefined;
  let settled: PromiseSettledResult<Result> | undefined;
  try {
    const session = await creator.query<{ database: string; pid: number }>(
      "select current_database() as database, pg_backend_pid() as pid",
    );
    const database = session.rows[0]?.database;
    const creatorPid = session.rows[0]?.pid;
    const blockerPid = (await blocker.query<{ pid: number }>("select pg_backend_pid() as pid"))
      .rows[0]?.pid;
    if (database === undefined || creatorPid === undefined || blockerPid === undefined) {
      throw new Error("the test sessions have no server process");
    }
    roles.set(creatorPid, "the other creation");
    roles.set(blockerPid, "the brake");

    await creator.query("begin");
    const theirs = await options.theirs(creator);
    await blocker.query("begin");
    await blocker.query("lock table pg_catalog.pg_type in share mode");

    const before = new Set((await backendsOf(monitor, database)).map((backend) => backend.pid));
    started = { database, before };
    /** The instance's processes are named this way in the text of a failure. */
    const nameTheInstance = (backends: readonly BackendState[]) => {
      const lent = watched.lent().map(processIdOf);
      for (const backend of backends) {
        if (!before.has(backend.pid) || lent.includes(backend.pid)) {
          roles.set(backend.pid, "the instance");
        }
      }
    };
    const running = options.run().then(
      (value): PromiseSettledResult<Result> => {
        settled = { status: "fulfilled", value };
        return settled;
      },
      (reason: unknown): PromiseSettledResult<Result> => {
        settled = { status: "rejected", reason };
        return settled;
      },
    );
    const reached = await vi.waitFor(
      async () => {
        const backends = await backendsOf(monitor, database);
        nameTheInstance(backends);
        const parked = backends.find((backend) => atTheBrake(backend));
        if (parked) return { parked, backends };
        if (settled) {
          const how =
            settled.status === "fulfilled"
              ? "it finished"
              : `it failed with ${String(sqlFailureOf(settled.reason)?.code ?? settled.reason)}`;
          return { finished: `${how} without waiting to write pg_type`, backends };
        }
        throw new Error(
          "Timed out waiting for the instance to wait to write pg_type (the gap between the name " +
            `and the type of its table). What the test database showed:\n${describeBackends(backends, roles)}`,
        );
      },
      { timeout: options.reachTimeoutMs ?? REACH_TIMEOUT_MS, interval: REACH_INTERVAL_MS },
    );
    if ("finished" in reached) {
      throw new Error(
        `The instance did not reach the gap: ${reached.finished}. What the test database ` +
          `showed:\n${describeBackends(reached.backends, roles)}`,
      );
    }
    roles.set(reached.parked.pid, "the instance");
    const atTheGap = describeBackends(reached.backends, roles);

    await creator.query("commit");
    await blocker.query("rollback");
    const outcome = await running;
    const failures = watched.failures();
    if (!failures.some((failure) => failure.code === "42710")) {
      const seen = failures.map((f) => `${f.code} ${f.message}`).join("; ") || "none";
      throw new Error(
        "The instance reached the brake but did not collide in the gap (no 42710). Its errors: " +
          `${seen}. What the test database showed at the brake:\n${atTheGap}`,
      );
    }
    return { theirs, outcome, failures };
  } catch (error) {
    if (started !== undefined && settled === undefined) {
      const alive = await stopInstance(monitor, started.database, watched, started.before).catch(
        (stopping: unknown) => [`could not stop it: ${String(stopping)}`],
      );
      if (alive.length > 0 && error instanceof Error) {
        error.message += `\n(The instance is still running: ${alive.join(", ")}.)`;
      }
    }
    throw error;
  } finally {
    await blocker.query("rollback").catch(() => {});
    await creator.query("rollback").catch(() => {});
    blocker.release();
    creator.release();
    watched.stop();
  }
}
