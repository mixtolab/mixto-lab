/**
 * Access to the walkthroughs' database: to leave it empty and to change things the screen does not yet allow.
 */
import { closeDatabase, createDatabase, type Database } from "@mixto/db";
import { sql } from "drizzle-orm";
import { isLockTimeout } from "../src/server/query-slots";
import { FLOWS, type FlowsInstance, flowsDatabaseUrl } from "./env";
import { dropReaderStores } from "./limpieza";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** How long the emptying keeps asking for tables the app does not let go of. */
const LOCK_DEADLINE_MS = 20_000;

export async function withDatabase<T>(
  use: (db: Database) => Promise<T>,
  which: FlowsInstance = FLOWS,
): Promise<T> {
  const db = createDatabase(flowsDatabaseUrl(which), { poolMax: 1 });
  try {
    return await use(db);
  } finally {
    await closeDatabase(db);
  }
}

/**
 * Runs `work` in a transaction that has every table locked, without ever waiting for one of them
 * while holding another.
 *
 * `lock table a, b` takes them one at a time, in the order written, and the app takes them in other
 * orders: its run queue reads `query_job` and then `connection`, and deleting a connection goes the
 * other way round. No order of the list suits both, and a deadlock needs someone who waits while
 * holding. So each try waits only for its first table, with nothing held, and takes the others only
 * if they are free (`nowait`). If one is busy, the transaction rolls back, letting go of all of
 * them, and the next try waits for that one first.
 */
async function withAllTablesLocked(
  db: Database,
  names: readonly string[],
  work: (tx: Transaction) => Promise<void>,
): Promise<void> {
  const deadline = Date.now() + LOCK_DEADLINE_MS;
  let order = names;
  for (;;) {
    let asking: string | undefined;
    try {
      await db.transaction(async (tx) => {
        for (const [index, name] of order.entries()) {
          asking = name;
          const nowait = index === 0 ? "" : " nowait";
          await tx.execute(sql.raw(`lock table ${name} in access exclusive mode${nowait}`));
        }
        asking = undefined;
        await work(tx);
      });
      return;
    } catch (error) {
      const busy = asking;
      if (busy === undefined || !isLockTimeout(error) || Date.now() > deadline) throw error;
      order = [busy, ...names.filter((name) => name !== busy)];
    }
  }
}

/**
 * Leaves the installation as freshly migrated: without users, without workspaces, without sign-in attempts
 * and without the schemas or the read roles of its connections.
 */
export async function resetInstallation(which: FlowsInstance = FLOWS): Promise<void> {
  // Before emptying the tables: the schemas and read roles of the connections are dropped through
  // the app's way, and their rows are needed for that. Also what a walkthrough that failed halfway
  // left.
  await dropReaderStores(which);
  await withDatabase(async (db) => {
    const result = await db.execute<{ name: string }>(
      sql`select quote_ident(tablename) as name from pg_tables where schemaname = 'public'`,
    );
    const names = result.rows.map((row) => row.name);
    if (names.length > 0) {
      // The audit log and the dataset versions do not let themselves be emptied (that is their
      // reason for being). Only in this test database, and only inside this transaction, each
      // table's own triggers are turned off. It asks to be owner of the tables, not superuser, and
      // if something fails the transaction rolls back and the triggers stay as they were.
      // Every table is locked as `truncate` locks it before anything else: turning off a trigger
      // takes a weaker lock, which lets the app read, and a transaction of the app that had read a
      // table and then wrote to it was left waiting for the emptying, and the emptying for it.
      await withAllTablesLocked(db, names, async (tx) => {
        for (const name of names) {
          await tx.execute(sql.raw(`alter table ${name} disable trigger user`));
        }
        await tx.execute(sql.raw(`truncate table ${names.join(", ")} restart identity cascade`));
        for (const name of names) {
          await tx.execute(sql.raw(`alter table ${name} enable trigger user`));
        }
      });
    }
  }, which);
}
