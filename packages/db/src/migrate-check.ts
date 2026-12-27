import { AppError } from "@mixto/core";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { Pool } from "pg";
import { MIGRATIONS_DIR } from "./migrate";
import {
  compareAtStart,
  expectedMigrations,
  type JournalRow,
  MigrationJournalError,
} from "./migrate-journal";

/**
 * La comprobación de arranque de la app que no migra (ADR 0065): lee el diario de la base, lo
 * compara con las migraciones que trae esta versión y falla si no calzan. Es solo lectura:
 *
 * - manda **una sola sentencia**, un `select` sobre el diario, por el pool de la app. Sin
 *   transacción, sin `set`, sin turno ni candados: no puede esperar a quien migra, y funciona
 *   detrás de un intermediario de conexiones en modo transacción. Un `select` toma, mientras
 *   corre, el candado más débil que hay (`access share`), que solo choca con quien borra o
 *   reescribe la tabla;
 * - no crea el diario: si no existe, la base está sin migrar y todo está pendiente.
 *
 * Lo que sabe de la base cuando no calza lo dice `MigrationJournalError`, el mismo de `migrate`.
 */

const READ_JOURNAL = `select hash, created_at::text as created_at
  from "drizzle"."__drizzle_migrations" order by created_at, id`;
/** El diario o su esquema no existen: la base nunca se migró. */
const JOURNAL_MISSING = new Set(["42P01", "3F000"]);

/**
 * Cuánto se espera a la base, entre conectar y leer el diario (ADR 0065, "Cambios de la
 * revisión"). La lectura tarda milisegundos; sin un tope, una base que acepta la conexión y no
 * contesta, o un diario que otro tiene tomado entero, dejan a la app viva sin atender y sin decir
 * nada. Vencerlo no deja pasar nada: es "no se pudo comprobar", y la app no atiende. Una base que
 * tarda más que esto en despertar cuesta un arranque fallido; el siguiente la encuentra despierta.
 */
export const MIGRATION_CHECK_TIMEOUT_MS = 10_000;
/** El código con que se dice que venció ese plazo. */
const TIMED_OUT = "TIMEOUT";

/**
 * No se pudo hacer la comprobación (la base no contesta, la clave no vale, los archivos no se
 * leen, o no contestó dentro del plazo). El mensaje nunca lleva el de la falla de origen: el de
 * `pg` nombra el servidor y el puerto, y el de la lectura de archivos, la ruta. Solo lleva un
 * código corto (`ECONNREFUSED`, `28P01`, `TIMEOUT`) para saber qué pasó.
 */
export class MigrationCheckError extends AppError {
  constructor(what: "database" | "files", code: string | undefined) {
    const where =
      what === "database"
        ? "read the migration journal from the database"
        : "read the migration files that come with this version";
    super(
      "internal",
      `Could not ${where}${code === undefined ? "" : ` (${code})`}. The check is not skipped: this version does not serve requests until it can compare the database with its migration files.`,
      { details: code === undefined ? {} : { code } },
    );
    this.name = "MigrationCheckError";
  }
}

const SAFE_CODE = /^[0-9A-Z_]{3,20}$/;

function codeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" && SAFE_CODE.test(error.code) ? error.code : undefined;
}

/**
 * Lee el diario, con un tope para todo: conseguir la conexión y recibir la respuesta. El pool no
 * tiene plazo para conectar y el de una sentencia de `pg` no cubre la conexión, así que el tope va
 * por fuera. Si vence, la lectura queda sin nadie que la espere: quien llama termina el proceso.
 */
async function readJournal(pool: Pick<Pool, "query">, timeoutMs: number): Promise<JournalRow[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new MigrationCheckError("database", TIMED_OUT)), timeoutMs);
  });
  const reading = (async () => (await pool.query<JournalRow>(READ_JOURNAL)).rows)();
  // Si gana el plazo, la falla que la lectura dé después no puede quedar sin recibir: tumbaría el
  // proceso con el mensaje de `pg`, que nombra el servidor.
  reading.catch(() => {});
  try {
    return await Promise.race([reading, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Compara la base con las migraciones de `migrationsFolder`. Termina sin error solo si la base
 * está al día: ni una migración de más, ni una editada, ni una que falte. Nunca escribe, y no
 * espera a la base más de `timeoutMs`.
 *
 * Lanza `MigrationJournalError` si no calzan y `MigrationCheckError` si no pudo comprobar.
 */
export async function checkMigrations(
  pool: Pick<Pool, "query">,
  migrationsFolder: string = MIGRATIONS_DIR,
  timeoutMs: number = MIGRATION_CHECK_TIMEOUT_MS,
): Promise<void> {
  let expected: ReturnType<typeof expectedMigrations>;
  try {
    expected = expectedMigrations(migrationsFolder, readMigrationFiles({ migrationsFolder }));
  } catch (error) {
    throw new MigrationCheckError("files", codeOf(error));
  }
  if (expected.length === 0) throw new MigrationCheckError("files", undefined);

  let rows: JournalRow[];
  try {
    rows = await readJournal(pool, timeoutMs);
  } catch (error) {
    if (error instanceof MigrationCheckError) throw error;
    const code = codeOf(error);
    if (code === undefined || !JOURNAL_MISSING.has(code)) {
      throw new MigrationCheckError("database", code);
    }
    rows = [];
  }
  const problems = compareAtStart(rows, expected);
  if (problems.length > 0) throw new MigrationJournalError(problems);
}
