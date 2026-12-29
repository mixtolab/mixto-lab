/**
 * Can the account reach the server? (ADR 0234). A superuser account, or one with one of the roles
 * that read and write files or run programs, can do it from a `select`, and the read-only
 * transaction does not prevent it. Forbidding the names of those functions is not enough: the query
 * can assemble them while it runs (`query_to_xml('select pg_' || 'read_file(…)')`). That is why
 * with such an account no query runs: the one that enforces it is the server, with the permissions
 * of an account that does not have them.
 *
 * `dblink_connect_u` belongs to the `dblink` extension, which may be in any schema: it is
 * recognized by its library. It lets connections be opened without a password.
 */
import { SourceError, type SourceErrorHelp } from "@mixto/connectors";

/** The database roles that give access to the server's files and programs. */
export const SERVER_ROLES = [
  "pg_read_server_files",
  "pg_write_server_files",
  "pg_execute_server_program",
] as const;

/**
 * Database functions (`pg_catalog`, where `adminpack` also puts them up to 16) that read, write or
 * delete server files. No one but a superuser can run them if not given the permission. Only there
 * are they looked at: a function of one's own with the same name in another schema reaches nothing.
 * Those that only list names are not here (`pg_ls_dir`, `pg_stat_file`): those are rejected by the
 * read-only filter.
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
 * One row, one column (`reaches`). Each role the account can get to be is looked at, and not only
 * the current one: the query can change role while it runs (`set_config('role', …)`), also to one
 * it does not inherit. Since version 16 a role can be given without permission to assume it
 * (`SET`), and that one does not count. Everything goes with its schema: the account may bring its
 * own `search_path`.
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

/** A quoted name, as the server writes it. */
const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;

const HELP_TEXT = {
  es: "Esta cuenta administra el servidor: puede leer sus archivos o ejecutar programas, así que no se usa para consultar. Pide a quien administra la base que cree una cuenta que solo lea, con estas órdenes (cambia la contraseña y repite las tres últimas por cada esquema), y pon esa cuenta en la conexión.",
  en: "This account administers the server: it can read its files or run programs, so it is not used to query. Ask whoever administers the database to create a read-only account with these commands (change the password and repeat the last three for each schema), and use that account in the connection.",
} as const;

/** The commands that create a read-only account in the connection's database. */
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

/** What `SERVER_ACCESS_SQL` answers. Anything that is not a clear "no" counts as yes. */
export function reachesServer(row: unknown): boolean {
  return !(row !== null && typeof row === "object" && Reflect.get(row, "reaches") === false);
}
