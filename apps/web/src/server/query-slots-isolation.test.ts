/**
 * The slot distribution does not depend on the isolation the database brings by default (ADR 0114).
 * With `repeatable read`, the step would see the slots from before waiting for the lock and the cap
 * would not hold; the distribution asks for `read committed` on purpose. This test puts the
 * database in `repeatable read` and lets several requests of several instances compete for a cap of
 * 2.
 */
import { uuidv7 } from "@mixto/core";
import { closeDatabase, connection, createDatabase, type Database, querySlot } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { acquireSlot, inPersonLock } from "./query-slots";
import { insertUser, insertWorkspace } from "./test-helpers";

let t: TestDatabase;
const instances: Database[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  const name = new URL(t.url).pathname.slice(1);
  await t.db.execute(
    sql.raw(`alter database "${name}" set default_transaction_isolation = 'repeatable read'`),
  );
  // The app's pool asks for `read committed` on its connections (issue #12). The distribution does
  // not lean on that: these are left in `repeatable read`.
  for (let i = 0; i < 3; i++) {
    const instance = createDatabase(t.url, { poolMax: 2 });
    const clients = [await instance.$client.connect(), await instance.$client.connect()];
    for (const client of clients) {
      await client.query("set default_transaction_isolation = 'repeatable read'");
      client.release();
    }
    instances.push(instance);
  }
});
afterAll(async () => {
  for (const instance of instances) await closeDatabase(instance);
  await t?.drop();
});

it("con la base en repeatable read por defecto, el tope se sostiene entre instancias", async () => {
  const shown = await instances[0]?.execute(sql`show default_transaction_isolation`);
  expect(shown?.rows[0]).toMatchObject({ default_transaction_isolation: "repeatable read" });
  const workspaceId = await insertWorkspace(t.db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const connectionId = uuidv7();
  await t.db.insert(connection).values({
    id: connectionId,
    workspaceId,
    name: "Fuente",
    connectorId: "memory-sql",
    settingsVersion: 1,
    config: {},
  });
  const people: string[] = [];
  for (let i = 0; i < 30; i++) {
    people.push((await insertUser(t.db, `r${i}-${uuidv7()}@ejemplo.test`)).id);
  }
  const policy = { maxConcurrent: 2, maxWaiting: 0, maxWaitMs: 1000, maxPerPerson: 100 };
  const results = await Promise.all(
    people.map((userId, i) =>
      acquireSlot(instances[i % instances.length] as Database, connectionId, policy, {
        userId,
        holdMs: 60_000,
        wait: false,
      }),
    ),
  );
  expect(results.filter((slot) => slot !== null)).toHaveLength(2);
  expect(await t.db.select().from(querySlot)).toHaveLength(2);
});

it("con la base en repeatable read por defecto, contar y escribir bajo el candado de la persona no pasa del tope", async () => {
  await t.db.execute(
    sql`create table if not exists zz_isolation_count (n serial primary key, who uuid)`,
  );
  const [one] = await Promise.all([insertUser(t.db, `c-${uuidv7()}@ejemplo.test`)]);
  const limit = 3;
  const results = await Promise.allSettled(
    Array.from({ length: 24 }, (_, i) =>
      inPersonLock(instances[i % instances.length] as Database, one.id, async (tx) => {
        const counted = await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from zz_isolation_count where who = ${one.id}`,
        );
        if ((counted.rows[0]?.n ?? 0) >= limit) return false;
        await tx.execute(sql`insert into zz_isolation_count (who) values (${one.id})`);
        return true;
      }),
    ),
  );
  expect(results.filter((r) => r.status === "fulfilled" && r.value === true)).toHaveLength(limit);
  const rows = await t.db.execute<{ n: number }>(
    sql`select count(*)::int as n from zz_isolation_count where who = ${one.id}`,
  );
  expect(rows.rows[0]?.n).toBe(limit);
});
