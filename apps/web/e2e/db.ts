/**
 * Access to the walkthroughs' database: to leave it empty and to change things the screen does not yet allow.
 */
import { closeDatabase, createDatabase, type Database } from "@mixto/db";
import { sql } from "drizzle-orm";
import { FLOWS, type FlowsInstance, flowsDatabaseUrl } from "./env";
import { dropReaderStores } from "./limpieza";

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
      await db.transaction(async (tx) => {
        // Before anything, the lock `truncate` asks for, on all tables and in a single statement.
        // Turning off a trigger takes a weaker lock, which lets the app read: a transaction of the
        // app that had already read the table and then writes to it was left waiting for the
        // emptying, the emptying for it, and Postgres cut the app. With the strong lock asked from
        // the start, that transaction goes first and the emptying waits for it.
        await tx.execute(sql.raw(`lock table ${names.join(", ")} in access exclusive mode`));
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
