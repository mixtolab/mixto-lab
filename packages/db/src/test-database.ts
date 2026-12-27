/**
 * Base de prueba: crea una base nueva por archivo de pruebas, le aplica las migraciones y la
 * borra al final. Necesita TEST_DATABASE_URL apuntando a un Postgres donde se puedan crear bases.
 *
 * Al borrar, comprueba en `pg_stat_activity` que no hayan quedado otras conexiones abiertas a esa
 * base (un segundo pool, un cliente suelto o el almacén de materialización sin cerrar). Si quedó
 * alguna, borra la base igual para no dejar basura y hace fallar el cierre. También borra los
 * roles `mixto_reader_*` que tenían permisos en ella: son del servidor entero y no se van con la
 * base.
 *
 * Cada proceso abre una conexión propia a la base de administración y la mantiene mientras tenga
 * bases: en ella toma un candado de sesión por cada base, antes de crearla, y lo suelta después de
 * borrarla. Con eso, la limpieza de lo que dejó una corrida cortada (una vez por proceso, antes de
 * la primera base) sabe qué está en uso sin mirar números de proceso (ADR 0053).
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "pg";
import { closeDatabase, createDatabase, type Database } from "./client";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import { cleanOrphanTestResources, dropReaderRoles, readerRolesOf } from "./test-database-cleanup";
import { claimTestDatabaseName, ownerClient, releaseName } from "./test-database-owner";

export {
  type GapRace,
  type GapRaceOptions,
  raceInTheGap,
  type SqlFailure,
} from "./test-catalog-gap";
export {
  dropRoleIfExists,
  SERVER_LOCK_APPLICATION_NAME,
  withServerLock,
} from "./test-database-cleanup";
export { controlDeadlines, type DeadlineClock } from "./test-deadlines";
export { type StallingProxy, startStallingProxy } from "./test-proxy";

/** Espera corta para que Postgres termine de cerrar un proceso cuyo socket ya se soltó. */
const LEAK_POLL_MS = 25;
const LEAK_POLL_ATTEMPTS = 10;

export interface TestDatabase {
  db: Database;
  url: string;
  drop(): Promise<void>;
}

export function testDatabaseAdminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is missing: point it to a Postgres where tests may create databases",
    );
  }
  return url;
}

/** Un proceso del servidor que está en una base, como lo muestra `pg_stat_activity`. */
export interface DatabaseActivity {
  readonly backend_type: string | null;
  readonly usename: string | null;
  readonly state: string | null;
  readonly application_name: string | null;
  readonly query: string | null;
}

/**
 * De lo que hay en una base, lo que es una conexión que alguien dejó abierta: solo las de
 * clientes. El servidor también entra por su cuenta (la limpieza automática de una tabla recién
 * cargada, por ejemplo), y eso no es una fuga de nadie.
 */
export function leakedConnections(activity: readonly DatabaseActivity[]): DatabaseActivity[] {
  return activity.filter((row) => row.backend_type === "client backend");
}

async function openConnectionsOn(admin: Client, database: string): Promise<DatabaseActivity[]> {
  let leaked: DatabaseActivity[] = [];
  for (let attempt = 0; attempt < LEAK_POLL_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, LEAK_POLL_MS));
    const result = await admin.query<DatabaseActivity>(
      `select backend_type, usename, state, application_name, left(query, 80) as query
       from pg_stat_activity
       where datname = $1 and pid <> pg_backend_pid()`,
      [database],
    );
    leaked = leakedConnections(result.rows);
    if (leaked.length === 0) return [];
  }
  return leaked;
}

async function dropDatabaseForce(admin: Client, name: string): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

/** La limpieza corre una vez por proceso y por servidor, antes de crear la primera base. */
const cleaned = new Map<string, Promise<void>>();

function cleanOnce(adminUrl: string): Promise<void> {
  let done = cleaned.get(adminUrl);
  if (!done) {
    done = cleanOrphanTestResources(adminUrl).then(
      (report) => {
        for (const failure of report.failures) {
          console.warn(`[mixto test] limpieza de pruebas: ${failure}`);
        }
      },
      (error: unknown) => {
        // La limpieza es higiene: si no puede correr, las pruebas siguen. Crear la base avisará
        // si el servidor de verdad no está.
        console.warn(
          `[mixto test] limpieza de pruebas omitida: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
    cleaned.set(adminUrl, done);
  }
  return done;
}

/**
 * Borra la base y sus roles de lectura, y suelta su candado. Devuelve las conexiones de clientes
 * que seguían abiertas a la base.
 */
async function dropOwned(adminUrl: string, name: string): Promise<DatabaseActivity[]> {
  try {
    const admin = await ownerClient(adminUrl);
    let leaked: DatabaseActivity[] = [];
    let roles: string[] = [];
    try {
      roles = await readerRolesOf(admin, name);
      leaked = await openConnectionsOn(admin, name);
    } finally {
      await dropDatabaseForce(admin, name);
    }
    await dropReaderRoles(admin, roles);
    return leaked;
  } finally {
    await releaseName(adminUrl, name);
  }
}

export async function createTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  const adminUrl = testDatabaseAdminUrl();
  await cleanOnce(adminUrl);
  const name = await claimTestDatabaseName(adminUrl);
  try {
    await (await ownerClient(adminUrl)).query(`CREATE DATABASE "${name}"`);
  } catch (error) {
    await releaseName(adminUrl, name);
    throw error;
  }

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const db = createDatabase(url.toString(), { poolMax: 4 });
  if (options.migrate ?? true) {
    try {
      await runMigrations(db);
    } catch (error) {
      await closeDatabase(db).catch(() => {});
      await dropOwned(adminUrl, name).catch(() => {});
      throw error;
    }
  }

  let dropped = false;
  return {
    db,
    url: url.toString(),
    async drop() {
      if (dropped) return;
      dropped = true;
      await closeDatabase(db);
      const leaked = await dropOwned(adminUrl, name);
      if (leaked.length > 0) {
        const detail = leaked
          .map(
            (row) =>
              `${row.usename ?? "unknown"} (${row.state ?? "unknown"}${row.application_name ? `, ${row.application_name}` : ""}${row.query ? `, "${row.query}"` : ""})`,
          )
          .join("; ");
        throw new Error(
          `Test database "${name}" still had ${leaked.length} open connection(s) at drop(): ${detail}`,
        );
      }
    },
  };
}

/** Una migración inventada para una prueba: su nombre en el diario y su SQL. */
export interface ExtraMigration {
  readonly tag: string;
  readonly sql: string;
}

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

/**
 * Copia de la carpeta de migraciones con otras al final del diario, para probar cómo se aplican
 * sin tocar las de verdad. `remove` borra la copia.
 */
export function migrationsFolderWith(extra: readonly ExtraMigration[]): {
  folder: string;
  remove(): void;
} {
  const folder = mkdtempSync(join(tmpdir(), "mixto-migrations-"));
  cpSync(MIGRATIONS_DIR, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal: { entries: JournalEntry[] } = JSON.parse(readFileSync(journalPath, "utf8"));
  let when = Math.max(...journal.entries.map((entry) => entry.when));
  for (const migration of extra) {
    when += 1;
    journal.entries.push({
      idx: journal.entries.length,
      version: "7",
      when,
      tag: migration.tag,
      breakpoints: true,
    });
    writeFileSync(join(folder, `${migration.tag}.sql`), migration.sql);
  }
  writeFileSync(journalPath, JSON.stringify(journal));
  return { folder, remove: () => rmSync(folder, { recursive: true, force: true }) };
}
