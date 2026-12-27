/**
 * ¿La cuenta puede llegar al servidor? (ADR 0234). Una cuenta superusuaria, o con uno de los
 * roles que leen y escriben archivos o ejecutan programas, puede hacerlo desde un `select`, y la
 * transacción de solo lectura no lo impide. Prohibir los nombres de esas funciones no basta: la
 * consulta los puede armar mientras corre (`query_to_xml('select pg_' || 'read_file(…)')`). Por
 * eso con una cuenta así no corre ninguna consulta: quien lo hace cumplir es el servidor, con los
 * permisos de una cuenta que no los tiene.
 *
 * `dblink_connect_u` es de la extensión `dblink`, que puede estar en cualquier esquema: se
 * reconoce por su biblioteca. Deja abrir conexiones sin contraseña.
 */
import { SourceError, type SourceErrorHelp } from "@mixto/connectors";

/** Los roles de la base que dan acceso a los archivos y a los programas del servidor. */
export const SERVER_ROLES = [
  "pg_read_server_files",
  "pg_write_server_files",
  "pg_execute_server_program",
] as const;

/**
 * Funciones de la base (`pg_catalog`, donde también las pone `adminpack` hasta la 16) que leen,
 * escriben o borran archivos del servidor. Nadie fuera de un superusuario las puede ejecutar si
 * no se le dio el permiso. Se miran solo ahí: una función propia que se llame igual en otro
 * esquema no llega a nada. No están las que solo listan nombres (`pg_ls_dir`, `pg_stat_file`): a
 * esas las rechaza el filtro de solo lectura.
 */
const SERVER_FUNCTIONS = [
  "pg_read_file",
  "pg_read_binary_file",
  "lo_import",
  "lo_export",
  "pg_file_write",
  "pg_file_unlink",
] as const;

const list = (names: readonly string[]) => names.map((name) => `'${name}'`).join(", ");

/**
 * Una fila, una columna (`reaches`). Se mira cada rol que la cuenta puede llegar a ser, y no solo
 * el actual: la consulta puede cambiar de rol mientras corre (`set_config('role', …)`), también a
 * uno que no hereda. Desde la versión 16 un rol se puede dar sin permiso para asumirlo (`SET`), y
 * ese no cuenta. Todo va con su esquema: la cuenta puede traer su propio `search_path`.
 */
export const SERVER_ACCESS_SQL = `
select exists (
  select 1 from pg_catalog.pg_roles r
  where pg_catalog.pg_has_role(session_user, r.oid,
      case when pg_catalog.current_setting('server_version_num')::pg_catalog.int4 >= 160000
        then 'SET' else 'MEMBER' end)
    and (
      r.rolsuper
      or exists (
        select 1 from pg_catalog.pg_roles server_role
        where server_role.rolname in (${list(SERVER_ROLES)})
          and pg_catalog.pg_has_role(r.oid, server_role.oid, 'USAGE'))
      or exists (
        select 1 from pg_catalog.pg_proc f
        where ((f.proname in (${list(SERVER_FUNCTIONS)})
              and f.pronamespace = 'pg_catalog'::pg_catalog.regnamespace)
            or (f.proname = 'dblink_connect_u' and f.probin like '%dblink'))
          and pg_catalog.has_function_privilege(r.oid, f.oid, 'EXECUTE'))
    )
) as reaches`
  .replace(/\s+/g, " ")
  .trim();

/** Un nombre citado, como lo escribe el servidor. */
const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;

const HELP_TEXT = {
  es: "Esta cuenta administra el servidor: puede leer sus archivos o ejecutar programas, así que no se usa para consultar. Pide a quien administra la base que cree una cuenta que solo lea, con estas órdenes (cambia la contraseña y repite las tres últimas por cada esquema), y pon esa cuenta en la conexión.",
  en: "This account administers the server: it can read its files or run programs, so it is not used to query. Ask whoever administers the database to create a read-only account with these commands (change the password and repeat the last three for each schema), and use that account in the connection.",
} as const;

/** Las órdenes que crean una cuenta de solo lectura en la base de la conexión. */
export function readerAccountCommands(database: string): string {
  return [
    "create role mixto_reader login password 'change-this-password';",
    `grant connect on database ${quoteName(database)} to mixto_reader;`,
    "grant usage on schema public to mixto_reader;",
    "grant select on all tables in schema public to mixto_reader;",
    "alter default privileges in schema public grant select on tables to mixto_reader;",
  ].join("\n");
}

export function serverAccessHelp(database: string): SourceErrorHelp {
  return { text: HELP_TEXT, code: readerAccountCommands(database) };
}

export function serverAccessError(database: string): SourceError {
  return new SourceError(
    "permission",
    "The account can reach the server's files or programs, so no query runs with it",
    {
      sourceMessage:
        "The account is a superuser, or it can use a role or a function that reads or writes files of the server or runs programs on it",
      help: serverAccessHelp(database),
    },
  );
}

/** Lo que contesta `SERVER_ACCESS_SQL`. Todo lo que no sea un "no" claro cuenta como que sí. */
export function reachesServer(row: unknown): boolean {
  return !(row !== null && typeof row === "object" && Reflect.get(row, "reaches") === false);
}
