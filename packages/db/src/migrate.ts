import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import type { Database } from "./client";
import { createUnlessPresent } from "./migrate-create";
import {
  compareJournal,
  type ExpectedMigration,
  expectedMigrations,
  type JournalRow,
  lastAppliedMillis,
  MigrationJournalError,
  repeatedRows,
} from "./migrate-journal";
import { withQueryDeadline } from "./pool";

/**
 * Folder with the versioned migrations (generated and reviewed SQL). It is built with the file path
 * and not with `new URL("../drizzle", import.meta.url)`: the app's bundler treats that form as a
 * file to include and fails on finding a folder.
 */
export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "drizzle");

/**
 * The journal where each applied migration is noted: the same schema, the same table and the same
 * columns drizzle uses, so that a database migrated earlier stays the same. It is also what orders
 * those who migrate (ADR 0054): only the app's credential reaches the `drizzle` schema.
 */
const CREATE_JOURNAL_SCHEMA = `CREATE SCHEMA IF NOT EXISTS "drizzle"`;
const CREATE_JOURNAL = `CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
  id SERIAL PRIMARY KEY,
  hash text NOT NULL,
  created_at bigint
)`;
const JOURNAL = `"drizzle"."__drizzle_migrations"`;
const READ_JOURNAL = `select hash, created_at::text as created_at from ${JOURNAL} order by created_at, id`;

/**
 * A migration is noted only once (ADR 0054, "Changes from the review"). The turn orders those who
 * take it, but not whoever migrates another way: the previous version was ordered with a standalone
 * lock, and the two ways do not exclude each other. The statements of a migration and its journal
 * row go in the same transaction, in this version and in that one; with this index, the transaction
 * that applied what another already noted cannot commit, and the database undoes it whole.
 *
 * It is looked at by its shape and not by its name: if there is already a unique index on the date,
 * it serves. If there is none and the name is taken by something else, creating fails and nothing
 * is applied.
 */
const JOURNAL_ONCE_PRESENT = `select 1
  from pg_index i
  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
  where i.indrelid = '${JOURNAL}'::regclass
    and i.indisunique and i.indisvalid and i.indpred is null
    and i.indnkeyatts = 1 and a.attname = 'created_at'`;
const CREATE_JOURNAL_ONCE = `CREATE UNIQUE INDEX "__drizzle_migrations_created_at_once" ON ${JOURNAL} (created_at)`;

/**
 * So that the database notices soon that whoever is migrating died and releases its turn (proposal,
 * ADR 0054): it checks the connection every few seconds even if a statement is still running, and
 * sends keepalives over the network to notice a machine that disappeared without closing the
 * connection. They apply only to this transaction, because the connection belongs to the app's
 * pool.
 */
const DEAD_CLIENT_SETTINGS: readonly (readonly [string, string])[] = [
  ["client_connection_check_interval", "5s"],
  ["tcp_keepalives_idle", "30"],
  ["tcp_keepalives_interval", "10"],
  ["tcp_keepalives_count", "3"],
];
/**
 * A setting that this database does not admit (because of the platform or the version): it carries
 * on without it.
 */
const SETTING_NOT_SUPPORTED = new Set(["22023", "42704"]);

/**
 * The migration transaction sets its isolation level and does not take the one the database has by
 * default (ADR 0061, "Changes from the review"). With `repeatable read` or `serializable`, the
 * transaction looks at the database as it was at its first statement, which goes before waiting for
 * the turn: on receiving it, it would read the journal from before the other instance noted. It
 * would accept a journal that is no longer that one, and would apply again what the other already
 * applied. With `read committed` each statement sees what has been committed up to that moment, so
 * what is read with the turn taken is what there is.
 */
const BEGIN = "begin transaction isolation level read committed";

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

/**
 * Creates the journal if it is missing (ADR 0054, point 3, and ADR 0180). It goes outside the turn
 * because the turn is a lock on the journal: on an empty database there is nothing to take before
 * creating it, and a standalone database lock can be taken by anyone. If another instance creates
 * it at the same time, it is decided by what was left (`createUnlessPresent`).
 */
async function ensureJournal(client: PoolClient): Promise<void> {
  await createUnlessPresent(client, CREATE_JOURNAL_SCHEMA, { schema: '"drizzle"' });
  await createUnlessPresent(client, CREATE_JOURNAL, { relation: JOURNAL });
}

/**
 * Sets a setting only for the open transaction; if the database does not admit it, it carries on
 * without it.
 */
async function setLocalIfSupported(client: PoolClient, name: string, value: string) {
  await client.query("savepoint mixto_setting");
  try {
    await client.query(`select set_config($1, $2, true)`, [name, value]);
    await client.query("release savepoint mixto_setting");
  } catch (error) {
    const state = sqlStateOf(error);
    if (state === undefined || !SETTING_NOT_SUPPORTED.has(state)) throw error;
    await client.query("rollback to savepoint mixto_setting");
  }
}

/**
 * Inside an open transaction: waits its turn, checks that what is noted in the journal is what the
 * files say (ADR 0061), reads the last noted migration and applies those that come after, with
 * drizzle's same rule (the date of the folder's journal against the last noted one).
 */
async function applyPending(
  client: PoolClient,
  migrations: readonly MigrationMeta[],
  expected: readonly ExpectedMigration[],
) {
  for (const [name, value] of DEAD_CLIENT_SETTINGS) {
    await setLocalIfSupported(client, name, value);
  }
  // The turn. `exclusive` lets anyone read the journal, but not write or take it, and the wait has
  // no deadline: whoever has the turn can only be another instance of the app, and if it dies, the
  // database undoes its transaction and the turn passes. The deadlines the database has come back
  // for the migrations.
  await client.query("set local lock_timeout = 0");
  await client.query("set local statement_timeout = 0");
  await client.query(`lock table ${JOURNAL} in exclusive mode`);
  await client.query("set local lock_timeout to default");
  await client.query("set local statement_timeout to default");

  // With the turn taken, no one else creates the index at the same time. If the journal already
  // brings a migration noted twice, the index cannot be created: it says which one and what to do,
  // and nothing is applied.
  if ((await client.query(JOURNAL_ONCE_PRESENT)).rowCount === 0) {
    const repeated = repeatedRows((await client.query<JournalRow>(READ_JOURNAL)).rows, expected);
    if (repeated.length > 0) throw new MigrationJournalError(repeated);
    await client.query(CREATE_JOURNAL_ONCE);
  }

  // With the turn taken no one notes anything in between: what is read here is what there is until
  // this transaction ends. If something does not match, nothing is applied. It goes after the
  // index: with the dates already unique, each row has at most one file to be compared with.
  const journal = (await client.query<JournalRow>(READ_JOURNAL)).rows;
  const problems = compareJournal(journal, expected);
  if (problems.length > 0) throw new MigrationJournalError(problems);

  const last = lastAppliedMillis(journal);
  // The statements go through drizzle, as before: that way a failure arrives with the same shape.
  const session = drizzle(client);
  for (const migration of migrations) {
    if (last !== undefined && !(last < migration.folderMillis)) continue;
    for (const statement of migration.sql) {
      await session.execute(sql.raw(statement));
    }
    await session.execute(
      sql`insert into ${sql.raw(JOURNAL)} ("hash", "created_at") values (${migration.hash}, ${migration.folderMillis})`,
    );
  }
}

/**
 * Applies the pending migrations. It is safe to run several times, and also at the same time from
 * several instances, even on an empty database: they migrate one at a time, and those that wait no
 * longer find anything pending.
 *
 * Everything goes in a single transaction of a single connection: taking the turn (a lock on the
 * journal, which only the app's credential reaches), reading what was applied, applying and noting.
 * If the connection is cut or the process dies halfway, the database undoes everything and releases
 * the turn.
 *
 * If at the same time a version that does not take this turn (the previous one) migrates, the
 * journal does not admit the same migration twice: one of the two fails and the database undoes
 * what it did. It fails on noting (23505), or earlier if the two clashed on something else (a
 * deadlock, 40P01, or creating what the other already created, 42P07). It may be this one: running
 * it again finds nothing pending. Creating the journal does not make this one fail: if another
 * instance creates it at the same time, it looks at what was left (`ensureJournal`).
 *
 * Before applying anything it compares the journal with the files, inside the turn (ADR 0061): if
 * an applied migration has a different fingerprint than its file, if the database brings one that
 * these files do not have or if one older than the last applied one is missing, it fails with
 * `MigrationJournalError` and applies nothing. That way a version that is not that of the database
 * does not carry on over it.
 *
 * That connection has to be direct to Postgres: that way the database knows when this process died.
 * A connection broker sits in the middle and the database stops seeing it.
 */
export async function runMigrations(
  db: Database,
  migrationsFolder = MIGRATIONS_DIR,
): Promise<void> {
  // Without the pool's statement deadline, wherever the database comes from (ADR 0088): the wait for
  // the turn has no deadline on purpose (ADR 0054, point 4), and migrations run with the deadlines
  // the database has. Asking for the connection does have its own, and the connection sends
  // keepalives.
  return withQueryDeadline("none", () => applyMigrations(db, migrationsFolder));
}

async function applyMigrations(db: Database, migrationsFolder: string): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder });
  const expected = expectedMigrations(migrationsFolder, migrations);
  const client = await db.$client.connect();
  // While the connection is lent out the pool does not listen to it: if the database cuts it, the
  // notice with no one to receive it would bring down the process. The failure arrives all the same
  // through the statement in progress.
  const ignore = () => {};
  client.on("error", ignore);
  let failed = true;
  try {
    await ensureJournal(client);
    await client.query(BEGIN);
    try {
      await applyPending(client, migrations, expected);
      await client.query("commit");
    } catch (error) {
      // If the connection was lost, the rollback fails too; the database already undid everything.
      await client.query("rollback").catch(() => {});
      throw error;
    }
    failed = false;
  } finally {
    client.removeListener("error", ignore);
    // A connection that failed does not go back to the pool: it may have been left halfway.
    client.release(failed);
  }
}
