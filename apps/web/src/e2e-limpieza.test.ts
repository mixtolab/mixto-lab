/**
 * The deletion of what the walkthroughs create (ADR 0110), with a test database and the real store:
 * it deletes the schema and role of each connection, also that of a connection without a row,
 * withstands two cleanups at once, does not touch another database's, and the closing check points
 * out what grows. The data is made up.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { closeDatabase, connection, createDatabase, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import { createPostgresMaterializationStore, materializationRoleSecret } from "@mixto/platform";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_INSTALLATIONS, dropReaderStoresIn, grownBy } from "../e2e/limpieza";
import { insertWorkspace } from "./server/test-helpers";

const secret = randomBytes(24).toString("hex");
let a: TestDatabase;
let b: TestDatabase;
const created = new Set<string>();

function storeOf(t: TestDatabase) {
  return createPostgresMaterializationStore({
    pool: t.db.$client,
    databaseUrl: t.url,
    roleSecret: materializationRoleSecret(secret),
    readerPoolMax: 1,
  });
}

/** A connection with a loaded table: it leaves its schema and its role. Returns the role name. */
async function loaded(t: TestDatabase, withRow: boolean): Promise<{ role: string; id: string }> {
  const workspaceId = await insertWorkspace(t.db, `ws-${randomUUID().slice(-8)}`, "LIM");
  const id = randomUUID();
  if (withRow) {
    await t.db.insert(connection).values({
      id,
      workspaceId,
      name: `Ventas ${id.slice(-6)}`,
      connectorId: "files",
      settingsVersion: 1,
      config: {},
    });
  }
  const store = storeOf(t);
  try {
    await store.replaceTable({
      workspaceId,
      connectionId: id,
      table: "ventas",
      columns: [{ name: "id", type: "integer" }],
      rows: [[[1]]],
    });
    // And that of the saved datasets of its workspace (ADR 0269).
    const saved = { workspaceId, savedDatasets: true } as const;
    await store.replaceTable({
      ...saved,
      table: "copia",
      columns: [{ name: "id", type: "integer" }],
      rows: [[[1]]],
    });
    created.add((await store.placeOf(saved)).role);
    const place = await store.placeOf({ workspaceId, connectionId: id });
    created.add(place.role);
    return { role: place.role, id };
  } finally {
    await store.close();
  }
}

async function rolesPresent(names: string[]): Promise<string[]> {
  const admin: Database = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  try {
    const result = await admin.execute<{ rolname: string }>(
      sql`select rolname from pg_roles where rolname = any(string_to_array(${names.join(",")}, ',')) order by 1`,
    );
    return result.rows.map((row) => row.rolname);
  } finally {
    await closeDatabase(admin);
  }
}

beforeAll(async () => {
  a = await createTestDatabase();
  b = await createTestDatabase();
});

afterAll(async () => {
  await a?.drop();
  await b?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of created) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
});

describe("el borrado de los roles de lectura de los recorridos", () => {
  it("borra el rol de cada conexión y el de una conexión sin fila, sin tocar otra base", async () => {
    const withRow = await loaded(a, true);
    const withoutRow = await loaded(a, false);
    const other = await loaded(b, true);
    expect(await rolesPresent([withRow.role, withoutRow.role, other.role])).toHaveLength(3);

    await dropReaderStoresIn(a.url, secret);

    expect(await rolesPresent([withRow.role, withoutRow.role, other.role])).toEqual([other.role]);
    const schemas = await a.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_namespace where nspname ~ '^mixto_data_[cd]_'`,
    );
    expect(schemas.rows[0]?.n).toBe(0);
    // The connection stays as it was: what is deleted is its place in the store, not its row.
    const rows = await a.db.select().from(connection).where(eq(connection.id, withRow.id));
    expect(rows).toHaveLength(1);
  });

  it("dos limpiezas a la vez no fallan ni se estorban, y repetirla no hace nada", async () => {
    const one = await loaded(a, true);
    const two = await loaded(a, false);
    await Promise.all([dropReaderStoresIn(a.url, secret), dropReaderStoresIn(a.url, secret)]);
    expect(await rolesPresent([one.role, two.role])).toEqual([]);
    await dropReaderStoresIn(a.url, secret);
  });
});

describe("la comprobación del cierre", () => {
  const flows = ALL_INSTALLATIONS[0]?.databaseName ?? "";
  it("señala el rol nuevo que solo tiene algo en una base de los recorridos", () => {
    const before = [{ name: "mixto_reader_viejo", databases: [flows] }];
    const after = [
      ...before,
      { name: "mixto_reader_nuevo", databases: [flows] },
      { name: "mixto_reader_ajeno", databases: ["mixto_test_owned_1_x"] },
      { name: "mixto_reader_mixto", databases: [flows, "mixto_test_owned_1_x"] },
      { name: "mixto_reader_sin_nada", databases: [] },
    ];
    expect(grownBy(before, after).map((role) => role.name)).toEqual(["mixto_reader_nuevo"]);
    expect(grownBy(before, before)).toEqual([]);
  });
});
