/**
 * The app decides the isolation level of its transactions, whatever the database has by default
 * (issue #12). With a stricter default, two writes that cross fail with an error nobody expects.
 */
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { closeDatabase, createDatabase, type Database } from "./client";
import { createTestDatabase } from "./test-database";

async function levelOf(run: Database["execute"]): Promise<unknown> {
  const { rows } = await run(sql`show transaction_isolation`);
  return rows[0]?.transaction_isolation;
}

describe.each(["repeatable read", "serializable"] as const)(
  "with a database that is %s by default",
  (level) => {
    async function withApp(work: (db: Database) => Promise<void>): Promise<void> {
      const t = await createTestDatabase();
      const name = new URL(t.url).pathname.slice(1);
      await t.db.$client.query(
        `alter database "${name}" set default_transaction_isolation = '${level}'`,
      );
      const db = createDatabase(t.url, { poolMax: 2 });
      try {
        await work(db);
      } finally {
        await closeDatabase(db);
        await t.drop();
      }
    }

    it("runs statements and transactions in read committed", async () => {
      await withApp(async (db) => {
        expect(await levelOf((query) => db.execute(query))).toBe("read committed");
        await db.transaction(async (tx) => {
          expect(await levelOf((query) => tx.execute(query))).toBe("read committed");
        });
        const client = await db.$client.connect();
        try {
          await client.query("begin");
          const { rows } = await client.query("show transaction_isolation");
          expect(rows).toEqual([{ transaction_isolation: "read committed" }]);
          await client.query("rollback");
        } finally {
          client.release();
        }
      });
    });

    it("keeps the level a transaction asks for", async () => {
      await withApp(async (db) => {
        await db.transaction(
          async (tx) => {
            expect(await levelOf((query) => tx.execute(query))).toBe(level);
          },
          { isolationLevel: level },
        );
      });
    });

    it("lets two writes of one row follow each other instead of failing one", async () => {
      await withApp(async (db) => {
        await db.execute(sql`create table counter (n integer not null)`);
        await db.execute(sql`insert into counter values (0)`);
        // Both transactions have looked before either writes.
        let looked = 0;
        let release = () => {};
        const both = new Promise<void>((resolve) => {
          release = resolve;
        });
        const add = () =>
          db.transaction(async (tx) => {
            await tx.execute(sql`select n from counter`);
            looked += 1;
            if (looked === 2) release();
            await both;
            await tx.execute(sql`update counter set n = n + 1`);
          });
        await Promise.all([add(), add()]);
        const { rows } = await db.execute(sql`select n from counter`);
        expect(rows).toEqual([{ n: 2 }]);
      });
    });
  },
);
