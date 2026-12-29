/**
 * Test database: it creates a new database per test file, applies the migrations to it and deletes
 * it at the end. It needs TEST_DATABASE_URL pointing to a Postgres where databases can be created.
 *
 * On deleting, it checks in `pg_stat_activity` that no other connections to that database are left
 * open (a second pool, a loose client or the materialization store not closed). If any remained, it
 * deletes the database just the same so as not to leave trash and makes the close fail. It also
 * deletes the `mixto_reader_*` roles that had permissions in it: they belong to the whole server
 * and do not go away with the database.
 *
 * Each process opens a connection of its own to the administration database and keeps it while it
 * has databases: in it it takes a session lock for each database, before creating it, and releases
 * it after deleting it. With that, the cleanup of what a cut run left (once per process, before the
 * first database) knows what is in use without looking at process numbers (ADR 0053).
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "pg";
import { closeDatabase, createDatabase, type Database } from "./client";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import { cleanOrphanTestResources, dropReaderRoles, readerRolesOf } from "./test-database-cleanup";
import { claimTestDatabaseName, ownerClient, releaseName } from "./test-database-owner";

export {
  type GapRace,
  type GapRaceOptions,
  raceInTheGap,
  type SqlFailure,
} from "./test-catalog-gap";
export {
  dropRoleIfExists,
  SERVER_LOCK_APPLICATION_NAME,
  withServerLock,
} from "./test-database-cleanup";
export { controlDeadlines, type DeadlineClock } from "./test-deadlines";
export { type StallingProxy, startStallingProxy } from "./test-proxy";

/** A short wait for Postgres to finish closing a process whose socket was already released. */
const LEAK_POLL_MS = 25;
const LEAK_POLL_ATTEMPTS = 10;

export interface TestDatabase {
  db: Database;
  url: string;
  drop(): Promise<void>;
}

export function testDatabaseAdminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is missing: point it to a Postgres where tests may create databases",
    );
  }
  return url;
}

/** A server process that is in a database, as `pg_stat_activity` shows it. */
export interface DatabaseActivity {
  readonly backend_type: string | null;
  readonly usename: string | null;
  readonly state: string | null;
  readonly application_name: string | null;
  readonly query: string | null;
}

/**
 * Of what is in a database, what is a connection someone left open: only client ones. The server
 * also gets in on its own (the autovacuum of a freshly loaded table, for example), and that is
 * nobody's leak.
 */
export function leakedConnections(activity: readonly DatabaseActivity[]): DatabaseActivity[] {
  return activity.filter((row) => row.backend_type === "client backend");
}

async function openConnectionsOn(admin: Client, database: string): Promise<DatabaseActivity[]> {
  let leaked: DatabaseActivity[] = [];
  for (let attempt = 0; attempt < LEAK_POLL_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, LEAK_POLL_MS));
    const result = await admin.query<DatabaseActivity>(
      `select backend_type, usename, state, application_name, left(query, 80) as query
       from pg_stat_activity
       where datname = $1 and pid <> pg_backend_pid()`,
      [database],
    );
    leaked = leakedConnections(result.rows);
    if (leaked.length === 0) return [];
  }
  return leaked;
}

async function dropDatabaseForce(admin: Client, name: string): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

/** The cleanup runs once per process and per server, before creating the first database. */
const cleaned = new Map<string, Promise<void>>();

function cleanOnce(adminUrl: string): Promise<void> {
  let done = cleaned.get(adminUrl);
  if (!done) {
    done = cleanOrphanTestResources(adminUrl).then(
      (report) => {
        for (const failure of report.failures) {
          console.warn(`[mixto test] limpieza de pruebas: ${failure}`);
        }
      },
      (error: unknown) => {
        // The cleanup is hygiene: if it cannot run, the tests go on. Creating the database will
        // warn if the server really is not there.
        console.warn(
          `[mixto test] limpieza de pruebas omitida: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
    cleaned.set(adminUrl, done);
  }
  return done;
}

/**
 * Deletes the database and its read roles, and releases its lock. Returns the client connections
 * that were still open to the database.
 */
async function dropOwned(adminUrl: string, name: string): Promise<DatabaseActivity[]> {
  try {
    const admin = await ownerClient(adminUrl);
    let leaked: DatabaseActivity[] = [];
    let roles: string[] = [];
    try {
      roles = await readerRolesOf(admin, name);
      leaked = await openConnectionsOn(admin, name);
    } finally {
      await dropDatabaseForce(admin, name);
    }
    await dropReaderRoles(admin, roles);
    return leaked;
  } finally {
    await releaseName(adminUrl, name);
  }
}

export async function createTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  const adminUrl = testDatabaseAdminUrl();
  await cleanOnce(adminUrl);
  const name = await claimTestDatabaseName(adminUrl);
  try {
    await (await ownerClient(adminUrl)).query(`CREATE DATABASE "${name}"`);
  } catch (error) {
    await releaseName(adminUrl, name);
    throw error;
  }

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const db = createDatabase(url.toString(), { poolMax: 4 });
  if (options.migrate ?? true) {
    try {
      await runMigrations(db);
    } catch (error) {
      await closeDatabase(db).catch(() => {});
      await dropOwned(adminUrl, name).catch(() => {});
      throw error;
    }
  }

  let dropped = false;
  return {
    db,
    url: url.toString(),
    async drop() {
      if (dropped) return;
      dropped = true;
      await closeDatabase(db);
      const leaked = await dropOwned(adminUrl, name);
      if (leaked.length > 0) {
        const detail = leaked
          .map(
            (row) =>
              `${row.usename ?? "unknown"} (${row.state ?? "unknown"}${row.application_name ? `, ${row.application_name}` : ""}${row.query ? `, "${row.query}"` : ""})`,
          )
          .join("; ");
        throw new Error(
          `Test database "${name}" still had ${leaked.length} open connection(s) at drop(): ${detail}`,
        );
      }
    },
  };
}

/** A made-up migration for a test: its name in the journal and its SQL. */
export interface ExtraMigration {
  readonly tag: string;
  readonly sql: string;
}

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

/**
 * A copy of the migrations folder with others at the end of the journal, to test how they are
 * applied without touching the real ones. `remove` deletes the copy.
 */
export function migrationsFolderWith(extra: readonly ExtraMigration[]): {
  folder: string;
  remove(): void;
} {
  const folder = mkdtempSync(join(tmpdir(), "mixto-migrations-"));
  cpSync(MIGRATIONS_DIR, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal: { entries: JournalEntry[] } = JSON.parse(readFileSync(journalPath, "utf8"));
  let when = Math.max(...journal.entries.map((entry) => entry.when));
  for (const migration of extra) {
    when += 1;
    journal.entries.push({
      idx: journal.entries.length,
      version: "7",
      when,
      tag: migration.tag,
      breakpoints: true,
    });
    writeFileSync(join(folder, `${migration.tag}.sql`), migration.sql);
  }
  writeFileSync(journalPath, JSON.stringify(journal));
  return { folder, remove: () => rmSync(folder, { recursive: true, force: true }) };
}
