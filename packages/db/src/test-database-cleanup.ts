/**
 * Cleanup of what a test run cut halfway leaves in the test Postgres: `mixto_test_*` databases and
 * `mixto_reader_*` roles without an owner (ADR 0053).
 *
 * Who keeps count of what is in use is Postgres, not a process number or the machine name (a number
 * is reused, and the tests may run in another container than the database):
 * - A database is in use while someone has its session lock (`pg_advisory_lock`) on the
 *   administration database. The owner takes it before creating the database, and if it dies, Postgres
 *   releases it by itself. The cleanup deletes a database only if it manages to take that lock.
 * - A read role is in use while it has something of its own in some database: a row in
 *   `pg_shdepend` (permissions or memberships). The store creates the role and gives it its permissions in a
 *   single transaction, so a live role is never seen without them.
 *
 * The cleanup runs inside `createTestDatabase`, so it does not wait without a cap for anyone: what
 * another session has taken is skipped after a short deadline (`LOCK_WAIT_MS`) and is left for the
 * next cleanup.
 *
 * This file is only used by test code.
 */
import { createHash } from "node:crypto";
import { Client } from "pg";

/** With this application name the connection of an owner of test databases is recognized. */
export const OWNER_APPLICATION_NAME = "mixto-test-owner";
const CLEANER_APPLICATION_NAME = "mixto-test-cleaner";

export const TEST_DATABASE_PREFIX = "mixto_test_";
export const READER_ROLE_PREFIX = "mixto_reader_";

/**
 * Test databases carry a mark ("owned") in the name: they say their owner took the lock before
 * creating them. A `mixto_test_*` database without that mark (the format from before the lock,
 * `mixto_test_<time>_<number>`) is not touched: there is no lock to say whether it is in use (ADR
 * 0053, section "Cambios").
 */
const OWNED_DATABASE = /^mixto_test_owned_(\d+)_[0-9a-f]+$/;

/**
 * How long the cleanup waits for something another session has taken (an open transaction on a
 * role, for example). Past this it skips what it wanted to delete: the cleanup runs inside
 * `createTestDatabase` and cannot leave hung the test file that called it.
 */
export const LOCK_WAIT_MS = 1000;
/** How many expired waits a cleanup withstands before leaving the rest for the next one. */
const MAX_EXPIRED_WAITS = 3;

/** The test's locks live in this space: no other code of the test database uses it. */
export const LOCK_NAMESPACE = 0x4d585444;

export type LockKind = "database" | "role" | "server";

/**
 * The key of the lock of a name: two 32-bit integers, the first fixed. Two names may fall on the
 * same key. Whoever creates a database and cannot take its key picks another name; the cleanup that
 * cannot take it skips what it sees. The error always lands on the safe side.
 */
export function testLockKey(kind: LockKind, name: string): readonly [number, number] {
  const digest = createHash("sha256").update(`${kind}:${name}`).digest();
  return [LOCK_NAMESPACE, digest.readInt32BE(0)];
}

export async function tryLock(client: Client, kind: LockKind, name: string): Promise<boolean> {
  const [space, key] = testLockKey(kind, name);
  const result = await client.query<{ ok: boolean }>(
    "select pg_try_advisory_lock($1::int4, $2::int4) as ok",
    [space, key],
  );
  return result.rows[0]?.ok === true;
}

export async function unlock(client: Client, kind: LockKind, name: string): Promise<void> {
  const [space, key] = testLockKey(kind, name);
  await client.query("select pg_advisory_unlock($1::int4, $2::int4)", [space, key]);
}

/** With this application name whoever has (or waits for) a server lock is recognized. */
export const SERVER_LOCK_APPLICATION_NAME = "mixto-test-server-lock";

/**
 * The database where the locks of the whole server live. An advisory lock belongs to the database
 * where it is taken: for it to hold for the whole server, everyone takes it in the same one, the
 * administration one (`postgres`), also whoever works on another database of the server. It comes
 * from the URL of the database being worked on: the same user and the same server, another
 * database.
 */
export function serverLockUrl(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = "/postgres";
  return parsed.toString();
}

/**
 * Runs `work` with the server lock `name` taken: of two that ask for it at once, one waits for the
 * other to finish. It is for what changes the server's shared catalog (roles and permissions on
 * databases), which Postgres does not serialize: two changes of the same row fail with "tuple
 * concurrently updated" (XX000) instead of waiting for each other. Roles belong to the server and
 * database permissions are in a row of a shared catalog, so the scope is the server, not a
 * database.
 *
 * The lock is a session one and lives in a connection of its own that stays open while `work`
 * lasts. If the process dies, or its connection drops, Postgres releases it by itself. The wait has
 * no deadline: what it takes is what the owner takes, and whoever waits cannot know it. An owner
 * stopped without dying (a `SIGSTOP`) makes the others wait until it goes on or dies; nothing is
 * lost or corrupted.
 */
export async function withServerLock<T>(
  url: string,
  name: string,
  work: () => Promise<T>,
): Promise<T> {
  const client = new Client({
    connectionString: serverLockUrl(url),
    application_name: SERVER_LOCK_APPLICATION_NAME,
  });
  // A notice of the idle connection without anyone to receive it brings down the process.
  client.on("error", () => {});
  await client.connect();
  try {
    const [space, key] = testLockKey("server", name);
    await client.query("select pg_advisory_lock($1::int4, $2::int4)", [space, key]);
    return await work();
  } finally {
    await unlock(client, "server", name).catch(() => {});
    await client.end().catch(() => {});
  }
}

/** What a new test database is called (with the mark of those that have a lock). */
export function newDatabaseName(now: number = Date.now(), random?: string): string {
  const suffix = random ?? createHash("sha256").update(`${Math.random()}:${now}`).digest("hex");
  return `${TEST_DATABASE_PREFIX}owned_${now}_${suffix.slice(0, 8)}`;
}

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const { code } = error;
  return typeof code === "string" ? code : undefined;
}

/** A `drop role` on a role that still has permissions or things of its own in some database. */
const DEPENDENT_OBJECTS = "2BP01";
/**
 * Two `drop role` on the same role at once: the one arriving second, when the first already deleted
 * it, fails with this internal Postgres error ("could not find tuple for role"). Measured: 300 of
 * 300 rounds with two connections. It is not a real failure if the role no longer exists.
 */
const CONCURRENT_DROP = "XX000";
/** The wait for something another session has taken passed `lock_timeout`. */
const LOCK_NOT_AVAILABLE = "55P03";
/** A `drop database` without `force` on a database with open sessions. */
const OBJECT_IN_USE = "55006";

export interface RoleDropper {
  query(text: string, values?: unknown[]): Promise<{ rowCount: number | null }>;
}

/**
 * Deletes a role if it exists and withstands another deleting it at once. If it fails with the race
 * error and the role no longer exists, it counts it as deleted. A role that still has permissions
 * fails just the same (`2BP01`): the caller decides whether that matters.
 */
export async function dropRoleIfExists(client: RoleDropper, role: string): Promise<void> {
  try {
    await client.query(`drop role if exists "${role}"`);
  } catch (error) {
    if (sqlStateOf(error) !== CONCURRENT_DROP) throw error;
    const left = await client.query("select 1 from pg_roles where rolname = $1", [role]);
    if (left.rowCount !== 0) throw error;
  }
}

/**
 * The read roles that have something of their own in this database: permissions inside it or on it
 * (`grant connect`). They are read before deleting the database, because on deleting it those rows
 * disappear.
 */
export async function readerRolesOf(client: Client, database: string): Promise<string[]> {
  const result = await client.query<{ rolname: string }>(
    `select distinct r.rolname
     from pg_roles r
     join pg_shdepend d on d.refclassid = 'pg_authid'::regclass and d.refobjid = r.oid
     join pg_database db on db.datname = $1
     where starts_with(r.rolname, $2)
       and (d.dbid = db.oid or (d.classid = 'pg_database'::regclass and d.objid = db.oid))`,
    [database, READER_ROLE_PREFIX],
  );
  return result.rows.map((row) => row.rolname);
}

/**
 * Deletes the roles left without a database; the one that still has something in another database
 * stays.
 */
export async function dropReaderRoles(client: Client, roles: readonly string[]): Promise<void> {
  for (const role of roles) {
    try {
      await dropRoleIfExists(client, role);
    } catch (error) {
      if (sqlStateOf(error) !== DEPENDENT_OBJECTS) throw error;
    }
  }
}

export interface CleanupReport {
  /** What this cleanup deleted. */
  readonly databases: string[];
  readonly roles: string[];
  /** What was skipped because it is in use (someone else's lock) or because of expired waits. */
  readonly skipped: string[];
  /**
   * What it could not delete and is still there. The cleanup does not make the tests fail: it
   * warns.
   */
  readonly failures: string[];
}

async function withLock(
  client: Client,
  kind: LockKind,
  name: string,
  work: () => Promise<void>,
): Promise<boolean> {
  if (!(await tryLock(client, kind, name))) return false;
  try {
    await work();
  } finally {
    await unlock(client, kind, name).catch(() => {});
  }
  return true;
}

async function exists(client: Client, sql: string, name: string): Promise<boolean> {
  return (await client.query(sql, [name])).rowCount !== 0;
}

/**
 * Another administration database with live owners: session locks are per database, so this cleanup
 * would not see their locks and could delete a live database of theirs. If it detects it, it does
 * not touch databases.
 */
async function otherAdminDatabases(client: Client): Promise<string[]> {
  const result = await client.query<{ datname: string }>(
    `select distinct datname from pg_stat_activity
     where application_name = $1 and datname is not null and datname <> current_database()`,
    [OWNER_APPLICATION_NAME],
  );
  return result.rows.map((row) => row.datname);
}

/**
 * Deletes the `mixto_test_*` databases and `mixto_reader_*` roles nobody uses. It runs against the
 * server of the administration URL it receives, never against the app database, with its own
 * connection (session locks can be taken again from the connection that already has them, so it
 * must never be an owner's). Several processes may run it at once: what no longer exists or gained
 * something new is skipped.
 */
export async function cleanOrphanTestResources(adminUrl: string): Promise<CleanupReport> {
  const client = new Client({
    connectionString: adminUrl,
    application_name: CLEANER_APPLICATION_NAME,
  });
  await client.connect();
  const report: CleanupReport = {
    databases: [],
    roles: [],
    skipped: [],
    failures: [],
  };
  try {
    // Without this, a `drop role` or a `drop database` waits without a cap for another's
    // transaction.
    await client.query(`set lock_timeout = ${LOCK_WAIT_MS}`);
    const waits: Waits = { expired: 0 };
    const foreign = await otherAdminDatabases(client);
    if (foreign.length > 0) {
      report.failures.push(
        `bases de prueba con dueños en otra base de administración (${foreign.join(", ")}): no se tocan las bases`,
      );
    } else {
      await cleanDatabases(client, report, waits);
    }
    await cleanRoles(client, report, waits);
  } finally {
    await client.end().catch(() => {});
  }
  return report;
}

/** The waits that expired in this cleanup: a few are enough to stop trying. */
interface Waits {
  expired: number;
}

/**
 * What the cleanup could not delete because it is in use: another session has it taken and did not
 * release it within the deadline, or there are open sessions on the database. It is skipped, it is
 * not a failure.
 */
function busy(error: unknown, waits: Waits): boolean {
  const state = sqlStateOf(error);
  if (state === LOCK_NOT_AVAILABLE) waits.expired += 1;
  return state === LOCK_NOT_AVAILABLE || state === OBJECT_IN_USE;
}

async function cleanDatabases(client: Client, report: CleanupReport, waits: Waits): Promise<void> {
  const found = await client.query<{ datname: string }>(
    "select datname from pg_database where starts_with(datname, $1) order by datname",
    [TEST_DATABASE_PREFIX],
  );
  for (const { datname: name } of found.rows) {
    // What does not carry the mark (the old format, or another name) does not belong to this
    // cleanup.
    if (!OWNED_DATABASE.test(name)) continue;
    if (waits.expired >= MAX_EXPIRED_WAITS) {
      report.skipped.push(name);
      continue;
    }
    try {
      let dropped = false;
      const mine = await withLock(client, "database", name, async () => {
        // The lock is the owner's: if it could be taken, its owner no longer has it.
        await client.query(`drop database if exists "${name}" with (force)`);
        dropped = true;
      });
      if (mine && dropped) report.databases.push(name);
      else report.skipped.push(name);
    } catch (error) {
      if (busy(error, waits)) {
        report.skipped.push(name);
        continue;
      }
      // Another cleanup may have deleted it at once: if it no longer exists, there is nothing to
      // count.
      if (await exists(client, "select 1 from pg_database where datname = $1", name)) {
        report.failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

async function cleanRoles(client: Client, report: CleanupReport, waits: Waits): Promise<void> {
  // A single query sees the role and its rows with the same snapshot: there is no instant at which
  // the role appears without the permissions given to it in its same transaction.
  const found = await client.query<{ rolname: string }>(
    `select r.rolname from pg_roles r
     where starts_with(r.rolname, $1)
       and not exists (
         select 1 from pg_shdepend d where d.refclassid = 'pg_authid'::regclass and d.refobjid = r.oid
       )
     order by r.rolname`,
    [READER_ROLE_PREFIX],
  );
  for (const { rolname: role } of found.rows) {
    if (waits.expired >= MAX_EXPIRED_WAITS) {
      report.skipped.push(role);
      continue;
    }
    try {
      const mine = await withLock(client, "role", role, async () => {
        await dropRoleIfExists(client, role);
      });
      if (mine) report.roles.push(role);
      else report.skipped.push(role);
    } catch (error) {
      // 2BP01: it gained permissions between the read and the deletion, so it is in use. It stays.
      // The same if another session has it taken in a transaction and does not release it within
      // the deadline.
      if (sqlStateOf(error) === DEPENDENT_OBJECTS || busy(error, waits)) {
        report.skipped.push(role);
      } else {
        report.failures.push(`${role}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}
