/**
 * Comprueba en la propia base que el rol de lectura de una conexión de archivos está aislado
 * (ADR 0064). El almacén lo mira cada vez que prepara el lugar de una conexión, y si algo no calza no abre ninguna sesión
 * (falla cerrado): el rol pudo cambiar por fuera de la app, o la base traer permisos que
 * alcanzan a todos.
 *
 * Se pregunta a la base por los permisos efectivos del rol (`has_*_privilege`), que cuentan
 * también lo que se le dio a todos (PUBLIC), lo dado columna por columna y lo heredado. Lo que el
 * rol puede hacer:
 * - leer (y solo leer) las tablas de su esquema;
 * - lo que la base le da a todos y no toca datos: conectarse, usar el esquema `public` sin
 *   ninguna tabla, crear tablas temporales (que la transacción de solo lectura impide) y leer el
 *   catálogo del sistema.
 * Todo lo demás es un problema.
 *
 * No cuentan los objetos de una extensión instalada (por ejemplo, una vista de estadísticas que
 * la extensión abre a todos y que filtra ella misma lo que muestra), ni las funciones que solo
 * corren como disparadores.
 */

import type { Pool, PoolClient } from "pg";

/** Con qué se pregunta: el pool de la app o una conexión tomada de él. */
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
  /** El objeto o el atributo del problema, para quien opera la instalación. Nunca un dato. */
  readonly object?: string;
}

export interface IsolationTarget {
  /** El rol de lectura de la conexión. */
  readonly role: string;
  /** El esquema de la conexión, el único que el rol puede leer. */
  readonly schema: string;
  /**
   * Cierto para los esquemas del almacén que no son de esta conexión: los de las demás, aunque
   * sean del mismo espacio, los del formato anterior (uno por espacio) y el de las cargas.
   */
  readonly isOtherStoreSchema: (schema: string) => boolean;
  /**
   * Para un rol que solo lee columnas sueltas: las que puede leer en su esquema. Con esto, leer
   * una tabla entera u otra columna es un problema.
   */
  readonly columnsInside?: readonly string[];
}

/** Cuántos objetos se nombran como máximo por clase de problema. */
const MAX_NAMED = 20;

/** Los esquemas del sistema: su contenido es el catálogo, que la base abre a todos. */
const NOT_SYSTEM = (alias: string) =>
  `${alias}.nspname not in ('pg_catalog', 'information_schema') and ${alias}.nspname !~ '^pg_'`;

/** Cierto si el objeto es parte de una extensión instalada. */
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

/** Lo que no calza con un rol aislado. Vacío si el rol está aislado. */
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
