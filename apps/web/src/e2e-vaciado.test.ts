/**
 * The emptying of the walkthroughs with the app running (review, ADR 0071). Each walkthrough
 * empties the database before starting, and the app keeps running: it may have a transaction of the
 * previous walkthrough halfway. The emptying has to wait for it, not cut it.
 */
import {
  closeDatabase,
  connection,
  createDatabase,
  type Database,
  queryJob,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import { count, getTableName, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowsInstance } from "../e2e/env";
import { insertWorkspace } from "./server/test-helpers";

let t: TestDatabase;
/** The app: a separate connection, with its transaction halfway. */
let app: Database;
let which: FlowsInstance;
let resetInstallation: (which: FlowsInstance) => Promise<void>;

beforeEach(async () => {
  t = await createTestDatabase();
  app = createDatabase(t.url, { poolMax: 1 });
  // `e2e/env.ts` reads the address when loaded: it is loaded with that of the test Postgres.
  vi.stubEnv("FLOWS_ADMIN_DATABASE_URL", testDatabaseAdminUrl());
  vi.resetModules();
  const { FLOWS } = await import("../e2e/env");
  ({ resetInstallation } = await import("../e2e/db"));
  which = { ...FLOWS, databaseName: new URL(t.url).pathname.slice(1) };
});

afterEach(async () => {
  await closeDatabase(app);
  await t.drop();
  vi.unstubAllEnvs();
});

/**
 * How many wait for a lock on that table, in this database. The table and the database are looked
 * at, not any server wait: other tests run at once against the same Postgres.
 */
async function esperandoPor(table: string): Promise<number> {
  const result = await t.db.execute<{ n: number }>(sql`
    select count(*)::int as n from pg_locks l
    where not l.granted and l.locktype = 'relation'
      and l.database = (select oid from pg_database where datname = current_database())
      and l.relation = ${table}::regclass`);
  return result.rows[0]?.n ?? 0;
}

async function hasta(condicion: () => Promise<boolean>): Promise<void> {
  const fin = Date.now() + 20_000;
  while (Date.now() < fin) {
    if (await condicion()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("se acabó la espera");
}

describe("el vaciado de los recorridos con la app en marcha", () => {
  it("una transacción de la app que leyó una tabla y después la escribe termina, y el vaciado la espera", async () => {
    let vaciado: Promise<unknown> = Promise.resolve("no corrió");
    const corte = await app
      .transaction(async (tx) => {
        // Like the first start: it looks whether there is already something and then writes to the
        // same table.
        await tx.select({ n: count() }).from(workspace);
        vaciado = resetInstallation(which).then(
          () => "vaciado",
          (error: unknown) => error,
        );
        // The emptying already reached the table and waits for this transaction.
        await hasta(async () => (await esperandoPor("workspace")) > 0);
        await insertWorkspace(tx, "huerto", "XTS");
      })
      .then(
        () => null,
        (error: unknown) => error,
      );

    // Without the lock requested at the start, here the app received `deadlock detected`.
    expect(corte).toBeNull();
    expect(await vaciado).toBe("vaciado");
    // The emptying ran afterwards: it also took that transaction's row.
    expect(await t.db.select({ n: count() }).from(workspace)).toEqual([{ n: 0 }]);
    const apagados = await t.db.execute(
      sql`select tgname from pg_trigger where not tgisinternal and tgenabled <> 'O'`,
    );
    expect(apagados.rows).toEqual([]);
  });

  it("an app transaction that reads one table and then another, in either order, is not cut", async () => {
    // The two of the run-queue claim. The emptying takes the tables in the order the catalog lists
    // them, so one of these two directions always goes against it, whatever that order is.
    for (const [first, second] of [
      [queryJob, connection],
      [connection, queryJob],
    ] as const) {
      let emptying: Promise<unknown> = Promise.resolve("did not run");
      const cut = await app
        .transaction(async (tx) => {
          await tx.select({ n: count() }).from(first);
          emptying = resetInstallation(which).then(
            () => "emptied",
            (error: unknown) => error,
          );
          await hasta(async () => (await esperandoPor(getTableName(first))) > 0);
          await tx.select({ n: count() }).from(second);
        })
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(cut).toBeNull();
      expect(await emptying).toBe("emptied");
    }
  });
});
