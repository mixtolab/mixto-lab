/**
 * The store runs with the deadline of the long (ADR 0088): on a pool that cuts the short at 300 ms,
 * a load that waits for its lock longer than that still passes, whether it comes from a request
 * (outside any scope) or from wherever. The same pool cuts the short that does not respond.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createLogger } from "@mixto/core";
import { closeDatabase, createDatabase, type Database, isStatementTimeout } from "@mixto/db";
import {
  createTestDatabase,
  type StallingProxy,
  startStallingProxy,
  type TestDatabase,
} from "@mixto/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createPostgresMaterializationStore,
  LOAD_SCHEMA,
  LOCK_TABLE,
  type PostgresMaterializationStore,
} from "./postgres";

const silent = createLogger({ sink: () => {} });

let test: TestDatabase;
let proxy: StallingProxy;
let timed: Database;
let store: PostgresMaterializationStore;

beforeAll(async () => {
  test = await createTestDatabase();
  proxy = await startStallingProxy(test.url);
  timed = createDatabase(proxy.url, {
    poolMax: 3,
    queryTimeoutMs: 300,
    longQueryTimeoutMs: 60_000,
    onPoolError: () => {},
  });
  store = createPostgresMaterializationStore({
    pool: timed.$client,
    databaseUrl: test.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: silent,
  });
});

afterAll(async () => {
  await store.close();
  await closeDatabase(timed);
  await proxy.close();
  await test.drop();
});

describe("el almacén con el plazo de lo largo (ADR 0088)", () => {
  it("una carga que espera su candado más que el plazo corto sigue pasando", async () => {
    const owner = { workspaceId: randomUUID(), connectionId: randomUUID() };
    // The first load leaves created the tables with which the instances are ordered.
    await store.replaceTable({
      ...owner,
      table: "antes",
      columns: [{ name: "n", type: "integer" }],
      rows: [[[1]]],
    });

    // Another instance holds the lock of the whole store for longer than the short deadline.
    const holder = await test.db.$client.connect();
    let loading: Promise<{ rowCount: number }> | undefined;
    try {
      await holder.query("begin");
      await holder.query(
        `select 1 from "${LOAD_SCHEMA}"."${LOCK_TABLE}" where name = 'store' for update`,
      );
      const other = { workspaceId: randomUUID(), connectionId: randomUUID() };
      loading = store.replaceTable({
        ...other,
        table: "despues",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[2], [3]]],
      });
      await vi.waitFor(
        async () => {
          const waiting = await test.db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'`,
          );
          expect(waiting.rows[0]?.n).toBe(1);
        },
        { timeout: 20_000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await holder.query("commit");
    } finally {
      holder.release();
    }
    expect(await loading).toMatchObject({ rowCount: 2 });

    // The short in the same pool is cut.
    proxy.stall();
    const cut = await timed.execute(sql`select 1`).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isStatementTimeout(cut)).toBe(true);
  }, 30_000);
});
