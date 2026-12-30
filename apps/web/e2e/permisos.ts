/**
 * What the user of `FLOWS_ADMIN_DATABASE_URL` has to be able to do for the walkthroughs to run and
 * test what they say (ADR 0071). Superuser is not needed, but being able to create databases and
 * roles is not enough either: without the rest, some walkthroughs fail with errors that do not name
 * the permission and others pass without having looked at anything.
 *
 * Playwright runs `comprobarPermisos` once, before the first walkthrough (`globalSetup`).
 */
import { closeDatabase, createDatabase, type Database } from "@mixto/db";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL } from "./env";

/** Each permission, with the why: it is what whoever lacks it is told. */
export const PERMISOS = {
  crearBases: "crear bases (CREATEDB): cada instalación de los recorridos crea la suya",
  crearRoles:
    "crear roles (CREATEROLE): las fuentes de los recorridos y el almacén de la app crean cuentas de solo lectura",
  basePropia:
    "ser dueño de la base a la que apunta la dirección: ahí se crean los esquemas de las fuentes, y un recorrido la usa como la cuenta que puede escribir",
  verActividad:
    "ver las consultas de otras cuentas (ser miembro de pg_read_all_stats): los recorridos de cancelar miran en la fuente que la consulta se cortó, y sin esto ven siempre cero",
  repartirArchivos:
    "dar el rol pg_read_server_files a otra cuenta (tenerlo con admin option): un recorrido comprueba que con una cuenta así no se consulta",
} as const;

export type Permiso = keyof typeof PERMISOS;

/** The permissions the user `db` is open with lacks, in the database it is on. */
export async function permisosQueFaltan(db: Database): Promise<Permiso[]> {
  const result = await db.execute<Record<Permiso | "superusuario", boolean>>(sql`
    select r.rolsuper as "superusuario",
           r.rolcreatedb as "crearBases",
           r.rolcreaterole as "crearRoles",
           pg_has_role(r.oid, d.datdba, 'USAGE') as "basePropia",
           pg_has_role(r.oid, 'pg_read_all_stats', 'USAGE') as "verActividad",
           pg_has_role(r.oid, 'pg_read_server_files', 'MEMBER WITH ADMIN OPTION') as "repartirArchivos"
    from pg_roles r, pg_database d
    where r.rolname = current_user and d.datname = current_database()`);
  const [row] = result.rows;
  if (!row) throw new Error("No se pudo leer el usuario de los recorridos");
  // A superuser can do everything even without each attribute marked.
  if (row.superusuario) return [];
  return (Object.keys(PERMISOS) as Permiso[]).filter((permiso) => !row[permiso]);
}

export function mensajeDePermisos(faltan: readonly Permiso[]): string {
  return [
    "Al usuario de FLOWS_ADMIN_DATABASE_URL le falta, para los recorridos:",
    ...faltan.map((permiso) => `  - ${PERMISOS[permiso]}`),
    "Cómo crearlo: docs/installation.md, «Check the installation».",
  ].join("\n");
}

export default async function comprobarPermisos(): Promise<void> {
  const db = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    const faltan = await permisosQueFaltan(db);
    if (faltan.length > 0) throw new Error(mensajeDePermisos(faltan));
  } finally {
    await closeDatabase(db);
  }
}
