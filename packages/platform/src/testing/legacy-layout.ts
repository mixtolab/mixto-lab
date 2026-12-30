/**
 * The previous format of the materialization store (ADR 0064), built by hand for the conversion
 * tests: tables belonged to the workspace, in a schema and with a role per workspace. It is built
 * with the same statements with which the app built it. Only for tests.
 */
import { type Database, materialization } from "@mixto/db";
import { sql as raw } from "drizzle-orm";
import type { PostgresMaterializationStore } from "../materialization/postgres";
import type { StoreOwner } from "../materialization/types";

/**
 * A table of the previous format: its name, the connection that loaded it (or nobody, a table
 * without a row in the account) and how many rows it has. Its columns are `n` (from 1 on) and
 * `etiqueta`.
 */
export interface LegacyTableFixture {
  readonly name: string;
  readonly owner: StoreOwner | null;
  readonly rows: number;
}

/**
 * Builds the place of a workspace as the app left it before ADR 0064: the workspace role, with its
 * sign-in and connect permission (in a single statement, see ADR 0053), the workspace schema with
 * its tables, and the permission to read them all. Each table with an owner has its row in the
 * account. Returns the role, which belongs to the whole server: the caller deletes it at the end.
 */
export async function buildLegacyLayout(
  db: Database,
  store: PostgresMaterializationStore,
  workspaceId: string,
  tables: readonly LegacyTableFixture[],
): Promise<string> {
  const sql = (text: string, values: unknown[] = []) => db.$client.query(text, values);
  const { schema, role } = await store.legacyPlaceOf(workspaceId);
  const database = String((await sql("select current_database() as name")).rows[0]?.name);
  await sql(
    `create role "${role}" with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password 'clave-de-prueba'; grant connect on database "${database}" to "${role}"`,
  );
  await sql(`create schema "${schema}"`);
  await sql(`grant usage on schema "${schema}" to "${role}"`);
  for (const table of tables) {
    await sql(`create table "${schema}"."${table.name}" (n integer, etiqueta text)`);
    await sql(
      `insert into "${schema}"."${table.name}" select g, 'fila ' || g from generate_series(1, $1::int) g`,
      [table.rows],
    );
    if (table.owner !== null) {
      await db.insert(materialization).values({
        workspaceId,
        connectionId: table.owner.connectionId,
        tableName: table.name,
        status: "ready",
        columns: { schemaVersion: 1, columns: [] },
        rowCount: table.rows,
        refreshedAt: new Date(),
      });
    }
  }
  await sql(`grant select on all tables in schema "${schema}" to "${role}"`);
  return role;
}

/**
 * What an instance with the previous code did before loading or reading, with the same statements:
 * it prepares the workspace place if missing, its role and its schema, even if they had already
 * been retired. Returns the workspace role, to delete it at the end.
 */
export async function prepareWithLegacyFormat(
  db: Database,
  store: PostgresMaterializationStore,
  workspaceId: string,
): Promise<string> {
  const sql = (text: string, values: unknown[] = []) => db.$client.query(text, values);
  const { schema, role } = await store.legacyPlaceOf(workspaceId);
  const known = await sql("select 1 from pg_roles where rolname = $1", [role]);
  if (known.rowCount === 0) {
    const database = String((await sql("select current_database() as name")).rows[0]?.name);
    await sql(
      `create role "${role}" with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password 'clave-de-prueba'; grant connect on database "${database}" to "${role}"`,
    );
  }
  await sql(`create schema if not exists "${schema}"`);
  await sql(`grant usage on schema "${schema}" to "${role}"`);
  return role;
}

/**
 * What an instance with the previous code did on loading a table, with the same statements: it
 * prepares the workspace place if missing (`prepareWithLegacyFormat`), puts the table in the
 * workspace schema in place of whatever had that name, and leaves its row ready in the account. It
 * serves to test that such an instance, running at once with the new format, leaves nothing lost.
 * Returns the workspace role, to delete it at the end.
 */
export async function loadWithLegacyFormat(
  db: Database,
  store: PostgresMaterializationStore,
  owner: StoreOwner,
  table: string,
  rows: number,
): Promise<string> {
  const sql = (text: string, values: unknown[] = []) => db.$client.query(text, values);
  const { schema } = await store.legacyPlaceOf(owner.workspaceId);
  const role = await prepareWithLegacyFormat(db, store, owner.workspaceId);
  await sql(`drop table if exists "${schema}"."${table}"`);
  await sql(`create table "${schema}"."${table}" (n integer, etiqueta text)`);
  await sql(
    `insert into "${schema}"."${table}" select g, 'recarga ' || g from generate_series(1, $1::int) g`,
    [rows],
  );
  await sql(`grant select on "${schema}"."${table}" to "${role}"`);
  const loaded = {
    status: "ready" as const,
    columns: { schemaVersion: 1, columns: [] },
    rowCount: rows,
    loadId: raw`gen_random_uuid()`,
    loadStartedAt: raw`clock_timestamp()`,
    refreshedAt: raw`clock_timestamp()`,
  };
  await db
    .insert(materialization)
    .values({
      workspaceId: owner.workspaceId,
      connectionId: owner.connectionId,
      tableName: table,
      ...loaded,
    })
    .onConflictDoUpdate({
      target: [materialization.workspaceId, materialization.tableName],
      set: loaded,
    });
  return role;
}
