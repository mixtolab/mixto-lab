import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import type { Database } from "./client";
import { createUnlessPresent } from "./migrate-create";
import {
  compareJournal,
  type ExpectedMigration,
  expectedMigrations,
  type JournalRow,
  lastAppliedMillis,
  MigrationJournalError,
} from "./migrate-journal";
import { withQueryDeadline } from "./pool";

/**
 * Carpeta con las migraciones versionadas (SQL generado y revisado). Se arma con la ruta del
 * archivo y no con `new URL("../drizzle", import.meta.url)`: el empaquetador de la app trata esa
 * forma como un archivo a incluir y falla al encontrar una carpeta.
 */
export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "drizzle");

/**
 * El diario donde se anota cada migración aplicada: el mismo esquema, la misma tabla y las mismas
 * columnas que usa drizzle, para que una base migrada antes siga igual. Es también lo que ordena
 * a quienes migran (ADR 0054): solo la credencial de la app alcanza el esquema `drizzle`.
 */
const CREATE_JOURNAL_SCHEMA = `CREATE SCHEMA IF NOT EXISTS "drizzle"`;
const CREATE_JOURNAL = `CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
  id SERIAL PRIMARY KEY,
  hash text NOT NULL,
  created_at bigint
)`;
const JOURNAL = `"drizzle"."__drizzle_migrations"`;

/**
 * Una migración se anota una sola vez (ADR 0054, "Cambios de la revisión"). El turno ordena a
 * quienes lo toman, pero no a quien migra de otra forma: la versión anterior se ordenaba
 * con un candado suelto, y las dos formas no se excluyen. Las sentencias de una migración y su
 * fila del diario van en la misma transacción, en esta versión y en aquella; con este índice, la
 * transacción que aplicó lo que otra ya anotó no puede confirmar, y la base la deshace entera.
 *
 * Se mira por su forma y no por su nombre: si ya hay un índice único sobre la fecha, sirve. Si no
 * lo hay y el nombre está tomado por otra cosa, crear falla y no se aplica nada.
 */
const JOURNAL_ONCE_PRESENT = `select 1
  from pg_index i
  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
  where i.indrelid = '${JOURNAL}'::regclass
    and i.indisunique and i.indisvalid and i.indpred is null
    and i.indnkeyatts = 1 and a.attname = 'created_at'`;
const CREATE_JOURNAL_ONCE = `CREATE UNIQUE INDEX "__drizzle_migrations_created_at_once" ON ${JOURNAL} (created_at)`;

/**
 * Para que la base note pronto que quien migra murió y suelte su turno (propuesta, ADR 0054):
 * revisa la conexión cada pocos segundos aunque una sentencia siga corriendo, y manda señales de
 * vida por la red para notar una máquina que desapareció sin cerrar la conexión. Valen solo para
 * esta transacción, porque la conexión es del pool de la app.
 */
const DEAD_CLIENT_SETTINGS: readonly (readonly [string, string])[] = [
  ["client_connection_check_interval", "5s"],
  ["tcp_keepalives_idle", "30"],
  ["tcp_keepalives_interval", "10"],
  ["tcp_keepalives_count", "3"],
];
/** Un ajuste que esta base no admite (por la plataforma o la versión): se sigue sin él. */
const SETTING_NOT_SUPPORTED = new Set(["22023", "42704"]);

/**
 * La transacción de migrar fija su nivel de aislamiento y no toma el que la base tenga por
 * defecto (ADR 0061, "Cambios de la revisión"). Con `repeatable read` o `serializable`, la
 * transacción mira la base como estaba en su primera sentencia, que va antes de esperar el turno:
 * al recibirlo leería el diario de antes de que la otra instancia anotara. Daría por bueno un
 * diario que ya no es ese, y aplicaría otra vez lo que la otra ya aplicó. Con `read committed`
 * cada sentencia ve lo confirmado hasta ese momento, así que lo que se lee con el turno tomado es
 * lo que hay.
 */
const BEGIN = "begin transaction isolation level read committed";

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

/**
 * Crea el diario si falta (ADR 0054, punto 3, y ADR 0180). Va fuera del turno porque el turno es un
 * candado sobre el diario: sobre una base vacía no hay nada que tomar antes de crearlo, y un
 * candado suelto de la base lo puede tomar cualquiera. Si otra instancia lo crea a la vez,
 * se decide por lo que quedó (`createUnlessPresent`).
 */
async function ensureJournal(client: PoolClient): Promise<void> {
  await createUnlessPresent(client, CREATE_JOURNAL_SCHEMA, { schema: '"drizzle"' });
  await createUnlessPresent(client, CREATE_JOURNAL, { relation: JOURNAL });
}

/** Pone un ajuste solo para la transacción abierta; si la base no lo admite, sigue sin él. */
async function setLocalIfSupported(client: PoolClient, name: string, value: string) {
  await client.query("savepoint mixto_setting");
  try {
    await client.query(`select set_config($1, $2, true)`, [name, value]);
    await client.query("release savepoint mixto_setting");
  } catch (error) {
    const state = sqlStateOf(error);
    if (state === undefined || !SETTING_NOT_SUPPORTED.has(state)) throw error;
    await client.query("rollback to savepoint mixto_setting");
  }
}

/**
 * Dentro de una transacción abierta: espera su turno, comprueba que lo anotado en el diario es lo
 * que dicen los archivos (ADR 0061), lee la última migración anotada y aplica las que vienen
 * después, con la misma regla de drizzle (la fecha del diario de la carpeta contra la última
 * anotada).
 */
async function applyPending(
  client: PoolClient,
  migrations: readonly MigrationMeta[],
  expected: readonly ExpectedMigration[],
) {
  for (const [name, value] of DEAD_CLIENT_SETTINGS) {
    await setLocalIfSupported(client, name, value);
  }
  // El turno. `exclusive` deja leer el diario a quien sea, pero no escribirlo ni tomarlo, y la
  // espera no tiene plazo: quien tiene el turno solo puede ser otra instancia de la app, y si
  // muere, la base deshace su transacción y el turno pasa. Los plazos que tenga la base vuelven
  // para las migraciones.
  await client.query("set local lock_timeout = 0");
  await client.query("set local statement_timeout = 0");
  await client.query(`lock table ${JOURNAL} in exclusive mode`);
  await client.query("set local lock_timeout to default");
  await client.query("set local statement_timeout to default");

  // Con el turno tomado, nadie más crea el índice a la vez. Si el diario ya trae una migración
  // anotada dos veces, crear falla (23505) y no se aplica nada.
  if ((await client.query(JOURNAL_ONCE_PRESENT)).rowCount === 0) {
    await client.query(CREATE_JOURNAL_ONCE);
  }

  // Con el turno tomado nadie anota en medio: lo que se lee aquí es lo que hay hasta que esta
  // transacción termine. Si algo no calza, no se aplica nada. Va después del índice: con las
  // fechas ya únicas, cada fila tiene a lo más un archivo con el que compararse.
  const journal = (
    await client.query<JournalRow>(
      `select hash, created_at::text as created_at from ${JOURNAL} order by created_at, id`,
    )
  ).rows;
  const problems = compareJournal(journal, expected);
  if (problems.length > 0) throw new MigrationJournalError(problems);

  const last = lastAppliedMillis(journal);
  // Las sentencias pasan por drizzle, como antes: así una falla llega con la misma forma.
  const session = drizzle(client);
  for (const migration of migrations) {
    if (last !== undefined && !(last < migration.folderMillis)) continue;
    for (const statement of migration.sql) {
      await session.execute(sql.raw(statement));
    }
    await session.execute(
      sql`insert into ${sql.raw(JOURNAL)} ("hash", "created_at") values (${migration.hash}, ${migration.folderMillis})`,
    );
  }
}

/**
 * Aplica las migraciones pendientes. Es seguro correrlo varias veces, y también a la vez desde
 * varias instancias, aun sobre una base vacía: migran de a una, y las que esperan ya no
 * encuentran nada pendiente.
 *
 * Todo va en una sola transacción de una sola conexión: tomar el turno (un candado sobre el
 * diario, que solo la credencial de la app alcanza), leer lo aplicado, aplicar y anotar. Si la
 * conexión se corta o el proceso muere a mitad de camino, la base deshace todo y suelta el turno.
 *
 * Si a la vez migra una versión que no toma este turno (la anterior), el diario no admite
 * la misma migración dos veces: una de las dos falla y la base deshace lo que hizo. Falla al
 * anotar (23505), o antes si las dos chocaron en otra cosa (un interbloqueo, 40P01, o crear lo
 * que la otra ya creó, 42P07). Puede ser esta: correrla otra vez no encuentra nada pendiente.
 * Crear el diario no hace fallar a esta: si otra instancia lo crea a la vez, se mira lo que quedó
 * (`ensureJournal`).
 *
 * Antes de aplicar nada compara el diario con los archivos, dentro del turno (ADR 0061): si una
 * migración aplicada tiene otra huella que su archivo, si la base trae una que estos archivos no
 * tienen o si falta una más vieja que la última aplicada, falla con `MigrationJournalError` y no
 * aplica nada. Así una versión que no es la de la base no sigue adelante sobre ella.
 *
 * Esa conexión tiene que ser directa a Postgres: así la base sabe cuándo murió este proceso. Un
 * intermediario de conexiones queda en medio y la base deja de verlo.
 */
export async function runMigrations(
  db: Database,
  migrationsFolder = MIGRATIONS_DIR,
): Promise<void> {
  // Sin plazo de sentencia del pool, venga de donde venga la base (ADR 0088): la espera por el turno
  // no tiene plazo a propósito (ADR 0054, punto 4), y las migraciones corren con los plazos que
  // tenga la base. Pedir la conexión sí tiene el suyo, y la conexión manda señales de vida.
  return withQueryDeadline("none", () => applyMigrations(db, migrationsFolder));
}

async function applyMigrations(db: Database, migrationsFolder: string): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder });
  const expected = expectedMigrations(migrationsFolder, migrations);
  const client = await db.$client.connect();
  // Mientras la conexión está prestada el pool no la escucha: si la base la corta, el aviso sin
  // nadie que lo reciba tumbaría el proceso. La falla llega igual por la sentencia en curso.
  const ignore = () => {};
  client.on("error", ignore);
  let failed = true;
  try {
    await ensureJournal(client);
    await client.query(BEGIN);
    try {
      await applyPending(client, migrations, expected);
      await client.query("commit");
    } catch (error) {
      // Si la conexión se perdió, el rollback también falla; la base ya deshizo todo.
      await client.query("rollback").catch(() => {});
      throw error;
    }
    failed = false;
  } finally {
    client.removeListener("error", ignore);
    // Una conexión que falló no vuelve al pool: puede haber quedado a medias.
    client.release(failed);
  }
}
