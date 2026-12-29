/**
 * Limpieza de lo que una corrida de pruebas cortada a la mitad deja en el Postgres de prueba:
 * bases `mixto_test_*` y roles `mixto_reader_*` sin dueño (ADR 0053).
 *
 * Quién lleva la cuenta de lo que está en uso es Postgres, no un número de proceso ni el nombre
 * de la máquina (un número se reusa, y las pruebas pueden correr en otro contenedor que la base):
 * - Una base está en uso mientras alguien tenga su candado de sesión (`pg_advisory_lock`) en la
 *   base de administración. El dueño lo toma antes de crear la base, y si muere, Postgres lo
 *   suelta solo. La limpieza borra una base solo si logra tomar ese candado.
 * - Un rol de lectura está en uso mientras tenga algo suyo en alguna base: una fila en
 *   `pg_shdepend` (permisos o pertenencias). El almacén crea el rol y le da sus permisos en una
 *   sola transacción, así que un rol vivo nunca se ve sin ellos.
 *
 * La limpieza corre dentro de `createTestDatabase`, así que no espera sin tope por nadie: lo que
 * otra sesión tiene tomado se salta pasado un plazo corto (`LOCK_WAIT_MS`) y queda para la
 * limpieza siguiente.
 *
 * Este archivo solo lo usa el código de pruebas.
 */
import { createHash } from "node:crypto";
import { Client } from "pg";

/** Con este nombre de aplicación se reconoce la conexión de un dueño de bases de prueba. */
export const OWNER_APPLICATION_NAME = "mixto-test-owner";
const CLEANER_APPLICATION_NAME = "mixto-test-cleaner";

export const TEST_DATABASE_PREFIX = "mixto_test_";
export const READER_ROLE_PREFIX = "mixto_reader_";

/**
 * Las bases de prueba llevan una marca ("owned") en el nombre: dicen que su dueño tomó el candado
 * antes de crearlas. Una base `mixto_test_*` sin esa marca (el formato de antes del candado,
 * `mixto_test_<hora>_<número>`) no se toca: no hay candado que diga si está en uso (ADR 0053,
 * sección "Changes").
 */
const OWNED_DATABASE = /^mixto_test_owned_(\d+)_[0-9a-f]+$/;

/**
 * Cuánto espera la limpieza por algo que otra sesión tiene tomado (una transacción abierta sobre
 * un rol, por ejemplo). Pasado esto se salta lo que quería borrar: la limpieza corre dentro de
 * `createTestDatabase` y no puede dejar colgado al archivo de pruebas que la llamó.
 */
export const LOCK_WAIT_MS = 1000;
/** Cuántas esperas vencidas aguanta una limpieza antes de dejar el resto para la siguiente. */
const MAX_EXPIRED_WAITS = 3;

/** Los candados de la prueba viven en este espacio: ningún otro código de la base de prueba lo usa. */
export const LOCK_NAMESPACE = 0x4d585444;

export type LockKind = "database" | "role" | "server";

/**
 * La llave del candado de un nombre: dos enteros de 32 bits, el primero fijo. Dos nombres pueden
 * caer en la misma llave. Quien crea una base y no logra tomar su llave elige otro nombre; la
 * limpieza que no logra tomarla se salta lo que ve. El error siempre queda del lado seguro.
 */
export function testLockKey(kind: LockKind, name: string): readonly [number, number] {
  const digest = createHash("sha256").update(`${kind}:${name}`).digest();
  return [LOCK_NAMESPACE, digest.readInt32BE(0)];
}

export async function tryLock(client: Client, kind: LockKind, name: string): Promise<boolean> {
  const [space, key] = testLockKey(kind, name);
  const result = await client.query<{ ok: boolean }>(
    "select pg_try_advisory_lock($1::int4, $2::int4) as ok",
    [space, key],
  );
  return result.rows[0]?.ok === true;
}

export async function unlock(client: Client, kind: LockKind, name: string): Promise<void> {
  const [space, key] = testLockKey(kind, name);
  await client.query("select pg_advisory_unlock($1::int4, $2::int4)", [space, key]);
}

/** Con este nombre de aplicación se reconoce a quien tiene (o espera) un candado de servidor. */
export const SERVER_LOCK_APPLICATION_NAME = "mixto-test-server-lock";

/**
 * La base donde viven los candados de todo el servidor. Un candado de aviso es de la base en que
 * se toma: para que valga por el servidor entero, todos lo toman en la misma, la de administración
 * (`postgres`), también quien trabaja sobre otra base del servidor. Sale de la URL de la base que
 * se trabaja: el mismo usuario y el mismo servidor, otra base.
 */
export function serverLockUrl(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = "/postgres";
  return parsed.toString();
}

/**
 * Corre `work` con el candado de servidor `name` tomado: de dos que lo piden a la vez, uno espera a
 * que el otro termine. Es para lo que cambia el catálogo compartido del servidor (roles y permisos
 * sobre las bases), que Postgres no serializa: dos cambios de la misma fila fallan con "tuple
 * concurrently updated" (XX000) en vez de esperarse. Los roles son del servidor y los permisos de
 * la base están en una fila de un catálogo compartido, así que el alcance es el servidor, no una
 * base.
 *
 * El candado es de sesión y vive en una conexión propia que se queda abierta mientras dura `work`.
 * Si el proceso muere, o su conexión se cae, Postgres lo suelta solo. La espera no tiene plazo: lo
 * que tarda es lo que tarda el dueño, y quien espera no puede saberlo. Un dueño detenido sin morir
 * (un `SIGSTOP`) hace esperar a los demás hasta que siga o muera; no se pierde ni se corrompe nada.
 */
export async function withServerLock<T>(
  url: string,
  name: string,
  work: () => Promise<T>,
): Promise<T> {
  const client = new Client({
    connectionString: serverLockUrl(url),
    application_name: SERVER_LOCK_APPLICATION_NAME,
  });
  // Un aviso de la conexión en reposo sin quien lo reciba tumba el proceso.
  client.on("error", () => {});
  await client.connect();
  try {
    const [space, key] = testLockKey("server", name);
    await client.query("select pg_advisory_lock($1::int4, $2::int4)", [space, key]);
    return await work();
  } finally {
    await unlock(client, "server", name).catch(() => {});
    await client.end().catch(() => {});
  }
}

/** Cómo se llama una base nueva de prueba (con la marca de las que tienen candado). */
export function newDatabaseName(now: number = Date.now(), random?: string): string {
  const suffix = random ?? createHash("sha256").update(`${Math.random()}:${now}`).digest("hex");
  return `${TEST_DATABASE_PREFIX}owned_${now}_${suffix.slice(0, 8)}`;
}

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const { code } = error;
  return typeof code === "string" ? code : undefined;
}

/** Un `drop role` sobre un rol que todavía tiene permisos o cosas suyas en alguna base. */
const DEPENDENT_OBJECTS = "2BP01";
/**
 * Dos `drop role` sobre el mismo rol a la vez: el que llega segundo, cuando el primero ya lo
 * borró, falla con este error interno de Postgres ("could not find tuple for role"). Medido: 300
 * de 300 rondas con dos conexiones. No es un fallo de verdad si el rol ya no existe.
 */
const CONCURRENT_DROP = "XX000";
/** La espera por algo que otra sesión tiene tomado pasó de `lock_timeout`. */
const LOCK_NOT_AVAILABLE = "55P03";
/** Un `drop database` sin `force` sobre una base con sesiones abiertas. */
const OBJECT_IN_USE = "55006";

export interface RoleDropper {
  query(text: string, values?: unknown[]): Promise<{ rowCount: number | null }>;
}

/**
 * Borra un rol si existe y aguanta que otro lo borre a la vez. Si falla con el error de la carrera
 * y el rol ya no existe, lo cuenta como borrado. Un rol que todavía tiene permisos falla igual
 * (`2BP01`): quien lo llama decide si eso importa.
 */
export async function dropRoleIfExists(client: RoleDropper, role: string): Promise<void> {
  try {
    await client.query(`drop role if exists "${role}"`);
  } catch (error) {
    if (sqlStateOf(error) !== CONCURRENT_DROP) throw error;
    const left = await client.query("select 1 from pg_roles where rolname = $1", [role]);
    if (left.rowCount !== 0) throw error;
  }
}

/**
 * Los roles de lectura que tienen algo suyo en esta base: permisos dentro de ella o sobre ella
 * (`grant connect`). Se leen antes de borrar la base, porque al borrarla esas filas desaparecen.
 */
export async function readerRolesOf(client: Client, database: string): Promise<string[]> {
  const result = await client.query<{ rolname: string }>(
    `select distinct r.rolname
     from pg_roles r
     join pg_shdepend d on d.refclassid = 'pg_authid'::regclass and d.refobjid = r.oid
     join pg_database db on db.datname = $1
     where starts_with(r.rolname, $2)
       and (d.dbid = db.oid or (d.classid = 'pg_database'::regclass and d.objid = db.oid))`,
    [database, READER_ROLE_PREFIX],
  );
  return result.rows.map((row) => row.rolname);
}

/** Borra los roles que se quedaron sin base; el que todavía tiene algo en otra base se queda. */
export async function dropReaderRoles(client: Client, roles: readonly string[]): Promise<void> {
  for (const role of roles) {
    try {
      await dropRoleIfExists(client, role);
    } catch (error) {
      if (sqlStateOf(error) !== DEPENDENT_OBJECTS) throw error;
    }
  }
}

export interface CleanupReport {
  /** Lo que esta limpieza borró. */
  readonly databases: string[];
  readonly roles: string[];
  /** Lo que se saltó porque está en uso (candado ajeno) o por esperas vencidas. */
  readonly skipped: string[];
  /** Lo que no pudo borrar y sigue ahí. La limpieza no hace fallar las pruebas: avisa. */
  readonly failures: string[];
}

async function withLock(
  client: Client,
  kind: LockKind,
  name: string,
  work: () => Promise<void>,
): Promise<boolean> {
  if (!(await tryLock(client, kind, name))) return false;
  try {
    await work();
  } finally {
    await unlock(client, kind, name).catch(() => {});
  }
  return true;
}

async function exists(client: Client, sql: string, name: string): Promise<boolean> {
  return (await client.query(sql, [name])).rowCount !== 0;
}

/**
 * Otra base de administración con dueños vivos: los candados de sesión son por base, así que esta
 * limpieza no vería sus candados y podría borrarles una base viva. Si lo detecta, no toca bases.
 */
async function otherAdminDatabases(client: Client): Promise<string[]> {
  const result = await client.query<{ datname: string }>(
    `select distinct datname from pg_stat_activity
     where application_name = $1 and datname is not null and datname <> current_database()`,
    [OWNER_APPLICATION_NAME],
  );
  return result.rows.map((row) => row.datname);
}

/**
 * Borra las bases `mixto_test_*` y los roles `mixto_reader_*` que nadie usa. Corre contra el
 * servidor de la URL de administración que recibe, nunca contra la base de la app, con su propia
 * conexión (los candados de sesión se pueden tomar de nuevo desde la conexión que ya los tiene,
 * así que nunca debe ser la de un dueño). Varios procesos pueden correrla a la vez: lo que ya no
 * existe o ganó algo nuevo se salta.
 */
export async function cleanOrphanTestResources(adminUrl: string): Promise<CleanupReport> {
  const client = new Client({
    connectionString: adminUrl,
    application_name: CLEANER_APPLICATION_NAME,
  });
  await client.connect();
  const report: CleanupReport = {
    databases: [],
    roles: [],
    skipped: [],
    failures: [],
  };
  try {
    // Sin esto, un `drop role` o un `drop database` espera sin tope a la transacción de otro.
    await client.query(`set lock_timeout = ${LOCK_WAIT_MS}`);
    const waits: Waits = { expired: 0 };
    const foreign = await otherAdminDatabases(client);
    if (foreign.length > 0) {
      report.failures.push(
        `bases de prueba con dueños en otra base de administración (${foreign.join(", ")}): no se tocan las bases`,
      );
    } else {
      await cleanDatabases(client, report, waits);
    }
    await cleanRoles(client, report, waits);
  } finally {
    await client.end().catch(() => {});
  }
  return report;
}

/** Las esperas que vencieron en esta limpieza: con pocas basta para dejar de intentar. */
interface Waits {
  expired: number;
}

/**
 * Lo que la limpieza no pudo borrar porque está en uso: otra sesión lo tiene tomado y no lo soltó
 * dentro del plazo, o hay sesiones abiertas en la base. Se salta, no es una falla.
 */
function busy(error: unknown, waits: Waits): boolean {
  const state = sqlStateOf(error);
  if (state === LOCK_NOT_AVAILABLE) waits.expired += 1;
  return state === LOCK_NOT_AVAILABLE || state === OBJECT_IN_USE;
}

async function cleanDatabases(client: Client, report: CleanupReport, waits: Waits): Promise<void> {
  const found = await client.query<{ datname: string }>(
    "select datname from pg_database where starts_with(datname, $1) order by datname",
    [TEST_DATABASE_PREFIX],
  );
  for (const { datname: name } of found.rows) {
    // Lo que no lleva la marca (el formato viejo, u otro nombre) no es de esta limpieza.
    if (!OWNED_DATABASE.test(name)) continue;
    if (waits.expired >= MAX_EXPIRED_WAITS) {
      report.skipped.push(name);
      continue;
    }
    try {
      let dropped = false;
      const mine = await withLock(client, "database", name, async () => {
        // El candado es del dueño: si se pudo tomar, su dueño ya no lo tiene.
        await client.query(`drop database if exists "${name}" with (force)`);
        dropped = true;
      });
      if (mine && dropped) report.databases.push(name);
      else report.skipped.push(name);
    } catch (error) {
      if (busy(error, waits)) {
        report.skipped.push(name);
        continue;
      }
      // Otra limpieza puede haberla borrado a la vez: si ya no existe, no hay nada que contar.
      if (await exists(client, "select 1 from pg_database where datname = $1", name)) {
        report.failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

async function cleanRoles(client: Client, report: CleanupReport, waits: Waits): Promise<void> {
  // Una sola consulta ve el rol y sus filas con la misma foto: no hay un instante en que el rol
  // aparezca sin los permisos que se le dieron en su misma transacción.
  const found = await client.query<{ rolname: string }>(
    `select r.rolname from pg_roles r
     where starts_with(r.rolname, $1)
       and not exists (
         select 1 from pg_shdepend d where d.refclassid = 'pg_authid'::regclass and d.refobjid = r.oid
       )
     order by r.rolname`,
    [READER_ROLE_PREFIX],
  );
  for (const { rolname: role } of found.rows) {
    if (waits.expired >= MAX_EXPIRED_WAITS) {
      report.skipped.push(role);
      continue;
    }
    try {
      const mine = await withLock(client, "role", role, async () => {
        await dropRoleIfExists(client, role);
      });
      if (mine) report.roles.push(role);
      else report.skipped.push(role);
    } catch (error) {
      // 2BP01: ganó permisos entre la lectura y el borrado, así que está en uso. Se queda. Lo
      // mismo si otra sesión lo tiene tomado en una transacción y no lo suelta dentro del plazo.
      if (sqlStateOf(error) === DEPENDENT_OBJECTS || busy(error, waits)) {
        report.skipped.push(role);
      } else {
        report.failures.push(`${role}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}
