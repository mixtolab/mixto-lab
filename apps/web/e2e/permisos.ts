/**
 * Lo que el usuario de `FLOWS_ADMIN_DATABASE_URL` tiene que poder para que los recorridos corran
 * y prueben lo que dicen (ADR 0071). No hace falta superusuario, pero tampoco alcanza con crear
 * bases y roles: sin lo demás, unos recorridos fallan con errores que no nombran el permiso y
 * otros pasan sin haber mirado nada.
 *
 * Playwright corre `comprobarPermisos` una vez, antes del primer recorrido (`globalSetup`).
 */
import { closeDatabase, createDatabase, type Database } from "@mixto/db";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL } from "./env";

/** Cada permiso, con el porqué: es lo que se le dice a quien le falta. */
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

/** Los permisos que le faltan al usuario con que está abierta `db`, en la base donde está. */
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
  // Un superusuario puede todo aunque no tenga marcado cada atributo.
  if (row.superusuario) return [];
  return (Object.keys(PERMISOS) as Permiso[]).filter((permiso) => !row[permiso]);
}

export function mensajeDePermisos(faltan: readonly Permiso[]): string {
  return [
    "Al usuario de FLOWS_ADMIN_DATABASE_URL le falta, para los recorridos:",
    ...faltan.map((permiso) => `  - ${PERMISOS[permiso]}`),
    "Cómo crearlo: docs/instalacion.md, «Comprobar que quedó bien».",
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
