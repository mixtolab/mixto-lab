import { AppError } from "@mixto/core";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { Pool } from "pg";
import { MIGRATIONS_DIR } from "./migrate";
import {
  compareAtStart,
  expectedMigrations,
  type JournalRow,
  MigrationJournalError,
} from "./migrate-journal";

/**
 * The startup check of the app that does not migrate (ADR 0065): it reads the database journal,
 * compares it with the migrations this version brings and fails if they do not match. It is
 * read-only:
 *
 * - it sends **a single statement**, a `select` on the journal, through the app's pool. Without a
 *   transaction, without `set`, without a turn or locks: it cannot wait for whoever is migrating,
 *   and it works behind a connection broker in transaction mode. A `select` takes, while it runs,
 *   the weakest lock there is (`access share`), which only clashes with whoever drops or rewrites
 *   the table;
 * - it does not create the journal: if it does not exist, the database is not migrated and
 *   everything is pending.
 *
 * What it knows about the database when it does not match is said by `MigrationJournalError`, the
 * same one as `migrate`'s.
 */

const READ_JOURNAL = `select hash, created_at::text as created_at
  from "drizzle"."__drizzle_migrations" order by created_at, id`;
/** The journal or its schema does not exist: the database was never migrated. */
const JOURNAL_MISSING = new Set(["42P01", "3F000"]);

/**
 * How long to wait for the database, between connecting and reading the journal (ADR 0065,
 * "Changes from the review"). The read takes milliseconds; without a cap, a database that accepts the
 * connection and does not answer, or a journal that someone else has taken whole, leaves the app
 * alive without serving and without saying anything. Running out of it lets nothing through: it is
 * "could not be checked", and the app does not serve. A database that takes longer than this to
 * wake up costs a failed startup; the next one finds it awake.
 */
export const MIGRATION_CHECK_TIMEOUT_MS = 10_000;
/** The code with which it is said that that deadline ran out. */
const TIMED_OUT = "TIMEOUT";

/**
 * The check could not be done (the database does not answer, the password is not valid, the files
 * cannot be read, or it did not answer within the deadline). The message never carries that of the
 * original failure: that of `pg` names the server and port, and that of reading files, the path. It
 * only carries a short code (`ECONNREFUSED`, `28P01`, `TIMEOUT`) to know what happened.
 */
export class MigrationCheckError extends AppError {
  constructor(what: "database" | "files", code: string | undefined) {
    const where =
      what === "database"
        ? "read the migration journal from the database"
        : "read the migration files that come with this version";
    super(
      "internal",
      `Could not ${where}${code === undefined ? "" : ` (${code})`}. The check is not skipped: this version does not serve requests until it can compare the database with its migration files.`,
      { details: code === undefined ? {} : { code } },
    );
    this.name = "MigrationCheckError";
  }
}

/**
 * A code that can be written: the shape of a system, TLS or Postgres one. The TLS ones are long
 * (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`), and without them a certificate failure says nothing.
 */
const SAFE_CODE = /^[0-9A-Z_]{3,48}$/;

function codeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" && SAFE_CODE.test(error.code) ? error.code : undefined;
}

/**
 * Reads the journal, with a cap for everything: getting the connection and receiving the answer.
 * The pool has no deadline for connecting and that of a `pg` statement does not cover the
 * connection, so the cap goes outside. If it runs out, the read is left with no one waiting for it:
 * the caller ends the process.
 */
async function readJournal(pool: Pick<Pool, "query">, timeoutMs: number): Promise<JournalRow[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new MigrationCheckError("database", TIMED_OUT)), timeoutMs);
  });
  const reading = (async () => (await pool.query<JournalRow>(READ_JOURNAL)).rows)();
  // If the deadline wins, the failure the read gives afterwards cannot be left without a receiver:
  // it would bring down the process with the `pg` message, which names the server.
  reading.catch(() => {});
  try {
    return await Promise.race([reading, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Compares the database with the migrations in `migrationsFolder`. It ends without error only if
 * the database is up to date: not one migration too many, nor an edited one, nor a missing one. It
 * never writes, and does not wait for the database longer than `timeoutMs`.
 *
 * Throws `MigrationJournalError` if they do not match and `MigrationCheckError` if it could not
 * check.
 */
export async function checkMigrations(
  pool: Pick<Pool, "query">,
  migrationsFolder: string = MIGRATIONS_DIR,
  timeoutMs: number = MIGRATION_CHECK_TIMEOUT_MS,
): Promise<void> {
  let expected: ReturnType<typeof expectedMigrations>;
  try {
    expected = expectedMigrations(migrationsFolder, readMigrationFiles({ migrationsFolder }));
  } catch (error) {
    throw new MigrationCheckError("files", codeOf(error));
  }
  if (expected.length === 0) throw new MigrationCheckError("files", undefined);

  let rows: JournalRow[];
  try {
    rows = await readJournal(pool, timeoutMs);
  } catch (error) {
    if (error instanceof MigrationCheckError) throw error;
    const code = codeOf(error);
    if (code === undefined || !JOURNAL_MISSING.has(code)) {
      throw new MigrationCheckError("database", code);
    }
    rows = [];
  }
  const problems = compareAtStart(rows, expected);
  if (problems.length > 0) throw new MigrationJournalError(problems);
}
