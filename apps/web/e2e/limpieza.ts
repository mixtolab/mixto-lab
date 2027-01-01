/**
 * What the walkthroughs create outside the app tables, and how it is deleted.
 *
 * The materialization store creates, for each connection that saves data, a schema and a read role
 * `mixto_reader_*`. The roles belong to the whole server: emptying the installation tables
 * (`resetInstallation`) or dropping its database does not take them away, and the cleanup of the
 * test databases (ADR 0053) does not take them for orphans while the walkthroughs database lives.
 * This file is the harness's deletion: each walkthrough runs it on starting, `serve.ts` before
 * recreating the database and the closing of the whole run, so what a walkthrough that failed
 * halfway left is deleted at the next step and does not pile up.
 *
 * It is deleted through the app's way: the store's `dropConnection`, the same one the app uses on
 * deleting a connection (schema, permissions, role and the «no longer exists» mark). Only what the
 * store cannot name (a role whose connection no longer has a row) is removed directly, and only if
 * it has something of its own in the walkthroughs database being cleaned: the role names carry the
 * database, so cleaning one installation never touches another's role or that of another run of the
 * server.
 *
 * Cleanups are not done at the same time (ADR 0115). Postgres does not serialize two changes of the
 * same row of a catalog: `drop owned by` removes the role's permissions on the database, which are
 * part of that database's row, and the store's `revoke … on database` touches the same one. Two
 * cleanups at once, even of different roles, fail with "tuple concurrently updated" (XX000), or
 * with "role does not exist" if one dropped the role the other read. Each cleanup takes a lock of
 * the whole server before reading anything, and releases it on finishing (`LOCK`, further below).
 */
import { closeDatabase, connection, createDatabase, type Database } from "@mixto/db";
import { dropRoleIfExists, withServerLock } from "@mixto/db/testing";
import {
  CONNECTION_SCHEMA_PREFIX,
  createPostgresMaterializationStore,
  materializationRoleSecret,
  SAVED_SCHEMA_PREFIX,
} from "@mixto/platform";
import { sql } from "drizzle-orm";
import {
  ADMIN_DATABASE_URL,
  appEnvironment,
  FLOWS,
  FLOWS_BOOT,
  FLOWS_DESKTOP,
  FLOWS_HTTPS,
  FLOWS_SERVERLESS,
  FLOWS_SERVERLESS_HTTPS,
  FLOWS_WITH_MAIL,
  FLOWS_WITH_OIDC,
  FLOWS_WITH_TEST_CONNECTORS,
  type FlowsInstance,
  flowsDatabaseUrl,
} from "./env";

/** All the walkthroughs installations, whether or not they exist at this moment. */
export const ALL_INSTALLATIONS: readonly FlowsInstance[] = [
  FLOWS,
  FLOWS_WITH_MAIL,
  FLOWS_WITH_TEST_CONNECTORS,
  FLOWS_SERVERLESS,
  FLOWS_HTTPS,
  FLOWS_SERVERLESS_HTTPS,
  FLOWS_WITH_OIDC,
  FLOWS_DESKTOP,
  FLOWS_BOOT,
];

const READER_PREFIX = "mixto_reader_";

/**
 * The cleanup lock. It belongs to the server and not to the database: the roles belong to the whole
 * server, and the permissions on a database are in a row of a shared catalog that every cleanup of
 * that database touches. A lock per database would be enough today, because the name of each role
 * carries its database (`roleOf`, of the store), but that is an assumption about names the lock has
 * no reason to make: the server one works even if two databases shared a role. It costs nothing: a
 * cleanup lasts a few seconds and the walkthroughs do them one at a time.
 */
export const CLEANUP_LOCK = "limpieza-de-los-recorridos";

export interface ReaderRole {
  name: string;
  /**
   * The databases in which the role has something of its own (permissions or the connection to it).
   */
  databases: string[];
}

/** With an administration connection open during `use`. */
async function withAdmin<T>(use: (admin: Database) => Promise<T>): Promise<T> {
  const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    return await use(admin);
  } finally {
    await closeDatabase(admin);
  }
}

/**
 * All the read roles of the server, with the databases in which they have something of their own.
 */
export async function readerRoles(): Promise<ReaderRole[]> {
  return withAdmin(async (admin) => {
    const result = await admin.execute<{ name: string; databases: string[] }>(sql`
      select r.rolname as name,
             coalesce(array_agg(distinct db.datname::text) filter (where db.datname is not null), '{}'::text[]) as databases
      from pg_roles r
      left join pg_shdepend d on d.refclassid = 'pg_authid'::regclass and d.refobjid = r.oid
      left join pg_database db on db.oid = d.dbid or (d.classid = 'pg_database'::regclass and db.oid = d.objid)
      where starts_with(r.rolname, ${READER_PREFIX})
      group by r.rolname
      order by r.rolname`);
    return result.rows.map((row) => ({ name: row.name, databases: row.databases }));
  });
}

async function databaseExists(name: string): Promise<boolean> {
  return withAdmin(async (admin) => {
    const result = await admin.execute(sql`select 1 from pg_database where datname = ${name}`);
    return result.rows.length > 0;
  });
}

/**
 * Deletes the schemas and read roles the `which` installation has in its database. If the database
 * does not exist (it was not created yet, or an earlier run already dropped it) there is nothing to
 * do. It can be repeated, and two runs at once over the same installation (or over two) do not get
 * in each other's way: `dropReaderStoresIn` takes the cleanup lock.
 */
export async function dropReaderStores(which: FlowsInstance): Promise<void> {
  if (!(await databaseExists(which.databaseName))) return;
  await dropReaderStoresIn(flowsDatabaseUrl(which), appEnvironment("", which).AUTH_SECRET ?? "");
}

/**
 * The same over any database, with the `AUTH_SECRET` of the installation that uses it. Waits its
 * turn: of two cleanups at once, the second starts when the first finished, and the first leaves
 * done what the second was going to delete (the second finds it deleted and does nothing).
 */
export async function dropReaderStoresIn(url: string, authSecret: string): Promise<void> {
  await withServerLock(url, CLEANUP_LOCK, () => dropReaderStoresLocked(url, authSecret));
}

/** The deletion, with the cleanup lock already taken. Everything it reads it reads with it. */
async function dropReaderStoresLocked(url: string, authSecret: string): Promise<void> {
  const db = createDatabase(url, { poolMax: 2 });
  const store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: url,
    roleSecret: materializationRoleSecret(authSecret),
    readerPoolMax: 1,
  });
  try {
    // The connections table may not exist if the database was left half migrated.
    const table = await db.execute<{ found: string | null }>(
      sql`select to_regclass('public.connection')::text as found`,
    );
    if (table.rows[0]?.found) {
      const rows = await db
        .select({ id: connection.id, workspaceId: connection.workspaceId })
        .from(connection);
      for (const row of rows) {
        const owner = { workspaceId: row.workspaceId, connectionId: row.id };
        const place = await store.placeOf(owner);
        const present = await db.execute(sql`
          select 1 from pg_roles where rolname = ${place.role}
          union all select 1 from pg_namespace where nspname = ${place.schema}`);
        // Without a schema or a role, the connection never saved data here: there is nothing to
        // delete, and `dropConnection` would create the place of the deletion mark.
        if (present.rows.length > 0) await store.dropConnection(owner);
      }
    }
    // What is still standing and the store cannot name: roles of a connection that no longer has a
    // row.
    const left = await db.execute<{ name: string }>(sql`
      select distinct r.rolname as name
      from pg_roles r
      join pg_shdepend d on d.refclassid = 'pg_authid'::regclass and d.refobjid = r.oid
      join pg_database db on db.datname = current_database()
      where starts_with(r.rolname, ${READER_PREFIX})
        and (d.dbid = db.oid or (d.classid = 'pg_database'::regclass and d.objid = db.oid))`);
    for (const { name } of left.rows) {
      await db.execute(sql`drop owned by ${sql.identifier(name)}`);
      await dropRoleIfExists(db.$client, name);
    }
    // And their schemas, which the store cannot name either without the connection, with those of
    // the saved datasets of each workspace (ADR 0269). The prefixes are the store's: nothing else of
    // the walkthroughs database uses them.
    const schemas = await db.execute<{ name: string }>(
      sql`select nspname as name from pg_namespace where starts_with(nspname, ${CONNECTION_SCHEMA_PREFIX}) or starts_with(nspname, ${SAVED_SCHEMA_PREFIX})`,
    );
    for (const { name } of schemas.rows) {
      await db.execute(sql`drop schema if exists ${sql.identifier(name)} cascade`);
    }
  } finally {
    await store.close();
    await closeDatabase(db);
  }
}

/** The same for all the installations that exist. */
export async function dropAllReaderStores(): Promise<void> {
  for (const which of ALL_INSTALLATIONS) await dropReaderStores(which);
}

/**
 * The read roles that grew in this run because of the walkthroughs: new with respect to `before`
 * and with something of their own only in walkthrough databases. A new role of another run of the
 * same server (a role of a test file, with its `mixto_test_*` database) does not count: this
 * harness is not responsible for that role, and a new role with nothing in any database is not
 * attributed to it either. Empty when the harness left the server as it found it.
 */
export function grownBy(before: readonly ReaderRole[], after: readonly ReaderRole[]): ReaderRole[] {
  const known = new Set(before.map((role) => role.name));
  const flows = new Set(ALL_INSTALLATIONS.map((which) => which.databaseName));
  return after.filter(
    (role) =>
      !known.has(role.name) &&
      role.databases.length > 0 &&
      role.databases.every((database) => flows.has(database)),
  );
}
