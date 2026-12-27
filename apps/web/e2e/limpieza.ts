/**
 * Lo que los recorridos crean fuera de las tablas de la app, y cómo se borra.
 *
 * El almacén de materialización crea, por cada conexión que guarda datos, un esquema y un rol de
 * lectura `mixto_reader_*`. Los roles son del servidor entero: vaciar las tablas de la instalación
 * (`resetInstallation`) o borrar su base no se los lleva, y la limpieza de las bases de prueba
 * (ADR 0053) no los toma por huérfanos mientras la base de los recorridos viva. Este archivo es el
 * borrado del arnés: lo corre cada recorrido al empezar, `serve.ts` antes de recrear la base y el
 * cierre de toda la corrida, así que lo que deja un recorrido que falló a la mitad se borra en el
 * siguiente paso y no se acumula.
 *
 * Se borra por la vía de la app: `dropConnection` del almacén, la misma que usa la app al borrar
 * una conexión (esquema, permisos, rol y la marca de «ya no existe»). Solo lo que el almacén no
 * sabe nombrar (un rol cuya conexión ya no tiene fila) se quita directo, y solo si tiene algo suyo
 * en la base de los recorridos que se limpia: los nombres de los roles llevan la base, así que
 * limpiar una instalación nunca toca el rol de otra ni el de otra corrida del servidor.
 *
 * Las limpiezas no se hacen a la vez (ADR 0115). Postgres no serializa dos cambios de
 * la misma fila de un catálogo: `drop owned by` quita los permisos del rol sobre la base, que son
 * parte de la fila de esa base, y `revoke … on database` del almacén toca la misma. Dos limpiezas
 * a la vez, también de roles distintos, fallan con "tuple concurrently updated" (XX000), o con
 * "role does not exist" si una borró el rol que la otra leyó. Cada limpieza toma un candado del
 * servidor entero antes de leer nada, y lo suelta al terminar (`LOCK`, más abajo).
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
  FLOWS_HTTPS,
  FLOWS_SERVERLESS,
  FLOWS_SERVERLESS_HTTPS,
  FLOWS_WITH_MAIL,
  FLOWS_WITH_OIDC,
  FLOWS_WITH_TEST_CONNECTORS,
  type FlowsInstance,
  flowsDatabaseUrl,
} from "./env";

/** Todas las instalaciones de los recorridos, existan o no en este momento. */
export const ALL_INSTALLATIONS: readonly FlowsInstance[] = [
  FLOWS,
  FLOWS_WITH_MAIL,
  FLOWS_WITH_TEST_CONNECTORS,
  FLOWS_SERVERLESS,
  FLOWS_HTTPS,
  FLOWS_SERVERLESS_HTTPS,
  FLOWS_WITH_OIDC,
  FLOWS_BOOT,
];

const READER_PREFIX = "mixto_reader_";

/**
 * El candado de las limpiezas. Es del servidor y no de la base: los roles son de todo el servidor,
 * y los permisos sobre una base están en una fila de un catálogo compartido que toda limpieza de
 * esa base toca. Con un candado por base bastaría hoy, porque el nombre de cada rol lleva su base
 * (`roleOf`, del almacén), pero eso es una suposición sobre nombres que el candado no tiene por
 * qué hacer: el del servidor sirve aunque dos bases compartieran un rol. Cuesta nada: una limpieza
 * dura pocos segundos y los recorridos las hacen de a una.
 */
export const CLEANUP_LOCK = "limpieza-de-los-recorridos";

export interface ReaderRole {
  name: string;
  /** Las bases en que el rol tiene algo suyo (permisos o la conexión a ella). */
  databases: string[];
}

/** Con una conexión de administración abierta durante `use`. */
async function withAdmin<T>(use: (admin: Database) => Promise<T>): Promise<T> {
  const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    return await use(admin);
  } finally {
    await closeDatabase(admin);
  }
}

/** Todos los roles de lectura del servidor, con las bases en que tienen algo suyo. */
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
 * Borra los esquemas y los roles de lectura que la instalación `which` tiene en su base. Si la
 * base no existe (todavía no se creó, o una corrida anterior ya la borró) no hay nada que hacer.
 * Se puede repetir, y dos corridas a la vez sobre la misma instalación (o sobre dos) no se
 * estorban: `dropReaderStoresIn` toma el candado de las limpiezas.
 */
export async function dropReaderStores(which: FlowsInstance): Promise<void> {
  if (!(await databaseExists(which.databaseName))) return;
  await dropReaderStoresIn(flowsDatabaseUrl(which), appEnvironment("", which).AUTH_SECRET ?? "");
}

/**
 * Lo mismo sobre una base cualquiera, con el `AUTH_SECRET` de la instalación que la usa. Espera su
 * turno: de dos limpiezas a la vez, la segunda empieza cuando la primera terminó, y la primera
 * deja hecho lo que la segunda iba a borrar (la segunda lo encuentra borrado y no hace nada).
 */
export async function dropReaderStoresIn(url: string, authSecret: string): Promise<void> {
  await withServerLock(url, CLEANUP_LOCK, () => dropReaderStoresLocked(url, authSecret));
}

/** El borrado, con el candado de las limpiezas ya tomado. Todo lo que lee lo lee con él. */
async function dropReaderStoresLocked(url: string, authSecret: string): Promise<void> {
  const db = createDatabase(url, { poolMax: 2 });
  const store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: url,
    roleSecret: materializationRoleSecret(authSecret),
    readerPoolMax: 1,
  });
  try {
    // La tabla de conexiones puede no existir si la base quedó a medio migrar.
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
        // Sin esquema ni rol, la conexión nunca guardó datos aquí: no hay nada que borrar, y
        // `dropConnection` crearía el lugar de la marca de borrado.
        if (present.rows.length > 0) await store.dropConnection(owner);
      }
    }
    // Lo que sigue en pie y el almacén no sabe nombrar: roles de una conexión que ya no tiene fila.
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
    // Y sus esquemas, que el almacén tampoco sabe nombrar sin la conexión, con los de los datasets
    // guardados de cada espacio (ADR 0269). Los prefijos son los del almacén: nada más de la base de
    // los recorridos los usa.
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

/** Lo mismo para todas las instalaciones que existan. */
export async function dropAllReaderStores(): Promise<void> {
  for (const which of ALL_INSTALLATIONS) await dropReaderStores(which);
}

/**
 * Los roles de lectura que crecieron en esta corrida por culpa de los recorridos: nuevos respecto
 * de `before` y con algo suyo solo en bases de los recorridos. Un rol nuevo de otra corrida del
 * mismo servidor (un rol de un archivo de pruebas, con su base `mixto_test_*`) no cuenta: de ese
 * rol no es responsable este arnés, y un rol nuevo sin nada en ninguna base tampoco se le
 * atribuye. Vacío cuando el arnés dejó el servidor como lo encontró.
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
