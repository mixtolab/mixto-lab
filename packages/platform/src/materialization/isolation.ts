/**
 * Checks in the database itself that the read role of a file connection is isolated (ADR 0064). The store
 * looks at it every time it prepares a connection's place, and if something does not match it opens no
 * session (it fails closed): the role may have changed outside the app, or the database may bring permissions
 * that reach everyone.
 *
 * The database is asked about the role's effective permissions (`has_*_privilege`), which also count what was
 * given to everyone (PUBLIC), what was given column by column and what is inherited. What the role may do:
 * - read (and only read) the tables of its schema;
 * - what the database gives everyone and does not touch data: connecting, using the `public` schema without
 *   any table, creating temporary tables (which the read-only transaction prevents) and reading the system
 *   catalog. Everything else is a problem.
 *
 * The objects of an installed extension do not count (for example, a statistics view that the extension opens
 * to everyone and that filters what it shows itself), nor do the functions that only run as triggers.
 */

import type { Pool, PoolClient } from "pg";

/** What it is asked with: the app's pool or a connection taken from it. */
export type Queryable = Pool | PoolClient;

export type IsolationProblemKind =
  | "role_missing"
  | "role_attribute"
  | "member_of_role"
  | "owns_objects"
  | "reads_outside"
  | "reads_inside"
  | "writes_inside"
  | "schema_create"
  | "other_store_schema"
  | "database_create"
  | "security_definer"
  | "large_objects_open";

export interface IsolationProblem {
  readonly kind: IsolationProblemKind;
  /**
   * The object or attribute of the problem, for whoever operates the installation. Never a piece of
   * data.
   */
  readonly object?: string;
}

export interface IsolationTarget {
  /** The connection's read role. */
  readonly role: string;
  /** The connection's schema, the only one the role can read. */
  readonly schema: string;
  /**
   * True for the store schemas that are not of this connection: those of the others, even if they
   * are of the same workspace, those of the previous format (one per workspace) and that of the
   * loads.
   */
  readonly isOtherStoreSchema: (schema: string) => boolean;
  /**
   * For a role that only reads standalone columns: those it can read in its schema. With this,
   * reading a whole table or another column is a problem.
   */
  readonly columnsInside?: readonly string[];
}

/** How many objects are named at most per kind of problem. */
const MAX_NAMED = 20;

/** The system schemas: their content is the catalog, which the database opens to everyone. */
const NOT_SYSTEM = (alias: string) =>
  `${alias}.nspname not in ('pg_catalog', 'information_schema') and ${alias}.nspname !~ '^pg_'`;

/** True if the object is part of an installed extension. */
const IN_EXTENSION = (catalog: string, alias: string) =>
  `exists (select 1 from pg_depend d where d.classid = '${catalog}'::regclass and d.objid = ${alias}.oid and d.deptype = 'e')`;

const RELATION_KINDS = "('r', 'p', 'v', 'm', 'f')";
const READ = "'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'";
const COLUMN_ANY = "'SELECT, INSERT, UPDATE, REFERENCES'";
const WRITE = "'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'";
const COLUMN_WRITE = "'INSERT, UPDATE, REFERENCES'";

const ATTRIBUTES_SQL = `
select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
from pg_roles where rolname = $1`;

const MEMBERSHIPS_SQL = `
select g.rolname as name
from pg_auth_members m
join pg_roles g on g.oid = m.roleid
join pg_roles r on r.oid = m.member
where r.rolname = $1
order by 1`;

const OWNED_SQL = `
select count(*)::int as n
from pg_shdepend d join pg_roles r on r.oid = d.refobjid
where d.refclassid = 'pg_authid'::regclass and d.deptype = 'o' and r.rolname = $1`;

const OUTSIDE_SQL = `
select n.nspname || '.' || c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname <> $2 and ${NOT_SYSTEM("n")}
  and not ${IN_EXTENSION("pg_class", "c")}
  and (
    (c.relkind in ${RELATION_KINDS}
      and (has_table_privilege($1, c.oid, ${READ}) or has_any_column_privilege($1, c.oid, ${COLUMN_ANY})))
    or (c.relkind = 'S' and has_sequence_privilege($1, c.oid, 'USAGE, SELECT, UPDATE'))
  )
order by 1
limit ${MAX_NAMED}`;

const INSIDE_SQL = `
select c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = $2
  and (
    (c.relkind in ${RELATION_KINDS}
      and (has_table_privilege($1, c.oid, ${WRITE}) or has_any_column_privilege($1, c.oid, ${COLUMN_WRITE})))
    or (c.relkind = 'S' and has_sequence_privilege($1, c.oid, 'USAGE, UPDATE'))
  )
order by 1
limit ${MAX_NAMED}`;

const INSIDE_COLUMNS_SQL = `
select c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = $2 and c.relkind in ${RELATION_KINDS}
  and (
    has_table_privilege($1, c.oid, 'SELECT')
    or exists (
      select 1 from pg_attribute a
      where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        and has_column_privilege($1, c.oid, a.attnum, 'SELECT') and not (a.attname = any($3::text[]))
    )
  )
order by 1
limit ${MAX_NAMED}`;

const SCHEMAS_SQL = `
select n.nspname as name,
       has_schema_privilege($1, n.oid, 'CREATE') as can_create,
       has_schema_privilege($1, n.oid, 'USAGE') as can_use
from pg_namespace n
where not ${IN_EXTENSION("pg_namespace", "n")}
order by 1`;

const DATABASE_SQL = `
select has_database_privilege($1, current_database(), 'CREATE') as can_create,
       current_setting('lo_compat_privileges') = 'on' as lo_open`;

const DEFINER_SQL = `
select n.nspname || '.' || p.proname as name
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where p.prosecdef and ${NOT_SYSTEM("n")}
  and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
  and not ${IN_EXTENSION("pg_proc", "p")}
  and has_function_privilege($1, p.oid, 'EXECUTE')
order by 1
limit ${MAX_NAMED}`;

const ATTRIBUTE_NAMES = [
  "rolsuper",
  "rolcreatedb",
  "rolcreaterole",
  "rolreplication",
  "rolbypassrls",
] as const;

/** What does not match an isolated role. Empty if the role is isolated. */
export async function isolationProblems(
  db: Queryable,
  target: IsolationTarget,
): Promise<IsolationProblem[]> {
  const { role, schema } = target;
  const attributes = await db.query<Record<string, unknown>>(ATTRIBUTES_SQL, [role]);
  const found = attributes.rows[0];
  if (found === undefined) return [{ kind: "role_missing", object: role }];

  const problems: IsolationProblem[] = [];
  for (const name of ATTRIBUTE_NAMES) {
    if (found[name] === true) problems.push({ kind: "role_attribute", object: name });
  }
  const memberships = await db.query<{ name: string }>(MEMBERSHIPS_SQL, [role]);
  for (const row of memberships.rows) problems.push({ kind: "member_of_role", object: row.name });

  const owned = await db.query<{ n: number }>(OWNED_SQL, [role]);
  const ownedCount = owned.rows[0]?.n ?? 0;
  if (ownedCount > 0) problems.push({ kind: "owns_objects", object: String(ownedCount) });

  const outside = await db.query<{ name: string }>(OUTSIDE_SQL, [role, schema]);
  for (const row of outside.rows) problems.push({ kind: "reads_outside", object: row.name });

  const inside = await db.query<{ name: string }>(INSIDE_SQL, [role, schema]);
  for (const row of inside.rows) problems.push({ kind: "writes_inside", object: row.name });

  if (target.columnsInside !== undefined) {
    const wider = await db.query<{ name: string }>(INSIDE_COLUMNS_SQL, [
      role,
      schema,
      target.columnsInside,
    ]);
    for (const row of wider.rows) problems.push({ kind: "reads_inside", object: row.name });
  }

  const schemas = await db.query<{ name: string; can_create: boolean; can_use: boolean }>(
    SCHEMAS_SQL,
    [role],
  );
  for (const row of schemas.rows) {
    if (row.can_create) problems.push({ kind: "schema_create", object: row.name });
    if (row.can_use && row.name !== schema && target.isOtherStoreSchema(row.name)) {
      problems.push({ kind: "other_store_schema", object: row.name });
    }
  }

  const database = await db.query<{ can_create: boolean; lo_open: boolean }>(DATABASE_SQL, [role]);
  if (database.rows[0]?.can_create === true) problems.push({ kind: "database_create" });
  if (database.rows[0]?.lo_open === true) problems.push({ kind: "large_objects_open" });

  const definers = await db.query<{ name: string }>(DEFINER_SQL, [role]);
  for (const row of definers.rows) problems.push({ kind: "security_definer", object: row.name });

  return problems;
}
