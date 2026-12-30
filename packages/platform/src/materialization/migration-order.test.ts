/**
 * The turn of the migrations and the read role of a connection (ADR 0054): the role, through the
 * store session or entering with its own password, cannot take what orders the migrations, and
 * `runMigrations` does not wait for it.
 *
 * Before, migrations were ordered with a loose lock of fixed number (`pg_advisory_lock`), which any
 * database session could take. With that order this test fails: the connection's query takes the
 * number and the migration stays waiting.
 *
 * The data and passwords are made up.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createLogger } from "@mixto/core";
import { runMigrations } from "@mixto/db";
import {
  createTestDatabase,
  migrationsFolderWith,
  type TestDatabase,
  testDatabaseAdminUrl,
} from "@mixto/db/testing";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { queryIn, queryStore, sourceFailure } from "../testing/materialization-conformance";
import { createPostgresMaterializationStore, type PostgresMaterializationStore } from "./postgres";

/** The number with which migrations were ordered before. */
const OLD_MIGRATION_LOCK = 7_216_530_914;
/** How long the pending migration is given: applying it alone takes less than a second. */
const MIGRATION_BOUND_MS = 15_000;

const silent = createLogger({ sink: () => {} });
const roleSecret = new Uint8Array(randomBytes(32));

let test: TestDatabase;
let store: PostgresMaterializationStore;
const roles = new Set<string>();

beforeAll(async () => {
  test = await createTestDatabase();
  store = createPostgresMaterializationStore({
    pool: test.db.$client,
    databaseUrl: test.url,
    roleSecret,
    readerPoolMax: 2,
    logger: silent,
  });
});

afterAll(async () => {
  await store.close();
  await test.drop();
  const admin = new Client({ connectionString: testDatabaseAdminUrl() });
  await admin.connect();
  try {
    for (const role of roles) await admin.query(`drop role if exists "${role}"`);
  } finally {
    await admin.end();
  }
});

/** The test database address with another user and another password. */
function urlAs(base: string, user: string, password: string): string {
  const url = new URL(base);
  url.username = user;
  url.password = password;
  return url.toString();
}

describe("el turno de las migraciones", () => {
  // Besides its test database, it prepares a connection, enters as its role and applies a
  // migration: with the machine loaded it passes the 5 s of the others (ADR 0042). The deadline
  // covers the limit given to the migration.
  it("un rol de lectura del almacén no puede tomarlo, y runMigrations no espera por él", async () => {
    const owner = { workspaceId: randomUUID(), connectionId: randomUUID() };
    const { role } = await store.placeOf(owner);
    roles.add(role);
    const session = await store.openSession(owner);
    const password = createHmac("sha256", roleSecret)
      .update(`password\u0000${role}`)
      .digest("base64url");
    const direct = new Client({ connectionString: urlAs(test.url, role, password) });
    direct.on("error", () => {});
    const pending = migrationsFolderWith([
      { tag: "9000_prueba_turno", sql: 'CREATE TABLE "mixto_prueba_turno" (id integer);' },
    ]);
    let migrating: Promise<void> | undefined;
    try {
      // A person's query, through the store session: it takes the number of the old order and holds
      // it while the session stays open.
      const sessionPid = (await queryIn(session, "select pg_backend_pid()")).rows[0]?.[0];
      await queryIn(session, `select pg_advisory_lock(${OLD_MIGRATION_LOCK})`);
      expect(
        (
          await test.db.$client.query(
            "select count(*)::int as n from pg_locks where locktype = 'advisory' and granted and pid = $1",
            [sessionPid],
          )
        ).rows[0]?.n,
      ).toBe(1);
      // And it does not reach the migrations journal.
      expect(
        await sourceFailure(
          queryStore(store, owner, "select * from drizzle.__drizzle_migrations for update"),
        ),
      ).toBe("permission");

      // The role itself, entering with its password and without the read-only the session sets: it
      // tries everything on what orders the migrations, and the database denies it by permission.
      await direct.connect();
      await direct.query("begin read write");
      for (const attempt of [
        "lock table drizzle.__drizzle_migrations in exclusive mode",
        "lock table drizzle.__drizzle_migrations in row share mode",
        "lock table drizzle.__drizzle_migrations in access share mode",
        "select * from drizzle.__drizzle_migrations for update",
        "select * from drizzle.__drizzle_migrations for key share",
        "insert into drizzle.__drizzle_migrations (hash, created_at) values ('x', 0)",
        "select pg_relation_size('drizzle.__drizzle_migrations'::regclass)",
        "comment on table drizzle.__drizzle_migrations is 'x'",
        "create table drizzle.mixto_prueba (id integer)",
        "create schema mixto_prueba",
      ]) {
        await direct.query("savepoint attempt");
        await expect(direct.query(attempt), attempt).rejects.toMatchObject({ code: "42501" });
        await direct.query("rollback to savepoint attempt");
      }
      // By its number it does reach the journal size: the function takes a light lock while it runs
      // and releases it. On finishing it has nothing left on the journal, and the transaction stays
      // open while migrating.
      await direct.query(
        "select pg_relation_size(c.oid) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'drizzle' and c.relname = '__drizzle_migrations'",
      );
      const directPid = (await direct.query("select pg_backend_pid() as pid")).rows[0]?.pid;
      expect(
        (
          await test.db.$client.query(
            "select count(*)::int as n from pg_locks where pid = $1 and relation = 'drizzle.__drizzle_migrations'::regclass",
            [directPid],
          )
        ).rows[0]?.n,
      ).toBe(0);

      // With all that taken, a pending migration is applied without waiting.
      migrating = runMigrations(test.db, pending.folder);
      migrating.catch(() => {});
      const outcome = await Promise.race([
        migrating.then(() => "migrated" as const),
        new Promise<"waited">((resolve) => setTimeout(() => resolve("waited"), MIGRATION_BOUND_MS)),
      ]);
      expect(outcome).toBe("migrated");
      const created = await test.db.$client.query(
        "select to_regclass('public.mixto_prueba_turno') is not null as found",
      );
      expect(created.rows[0]?.found).toBe(true);
    } finally {
      await direct.query("rollback").catch(() => {});
      await direct.end().catch(() => {});
      // On closing, the session releases what it took; with the old order, the migration ends
      // there.
      await session.close();
      await migrating?.catch(() => {});
      pending.remove();
    }
  }, 30_000);
});
