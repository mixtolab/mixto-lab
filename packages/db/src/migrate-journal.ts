import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "@mixto/core";
import type { MigrationMeta } from "drizzle-orm/migrator";

/**
 * Comparar lo que la base anotó como aplicado con los archivos de esta versión (ADR 0061).
 *
 * Drizzle guarda en `drizzle.__drizzle_migrations` la huella (SHA-256 del archivo `.sql`, tal cual,
 * calculada por `readMigrationFiles`) y la fecha del diario de cada migración que aplica, pero
 * no las compara: aplica lo que tenga una fecha posterior a la última anotada. Esta pieza no
 * recalcula nada: usa la huella que ya trae `readMigrationFiles`, la misma que drizzle anotó.
 *
 * Es una función pura sobre lo leído, para probar cada caso sin una base. Quien la llama
 * (`applyPending`, en `migrate.ts`) la corre con el turno tomado y antes de aplicar nada.
 */

/** Una migración de los archivos, con lo que hace falta para compararla y nombrarla. */
export interface ExpectedMigration {
  /** El nombre del archivo en el diario (`0003_algo`); vacío si no se pudo leer. */
  readonly tag: string;
  /** La fecha del diario, en texto: así se compara exacta con el `bigint` de la base. */
  readonly createdAt: string;
  readonly millis: number;
  readonly hash: string;
}

/** Una fila del diario de la base. `created_at` puede venir nulo: la columna lo admite. */
export interface JournalRow {
  readonly hash: string;
  readonly created_at: string | null;
}

export type JournalProblem =
  /** Una migración aplicada cuyo archivo cambió después. */
  | {
      readonly kind: "edited";
      readonly tag: string;
      readonly createdAt: string;
      readonly expectedHash: string;
      readonly foundHash: string;
    }
  /** Una fila aplicada de la que estos archivos no tienen ninguna con su fecha. */
  | {
      readonly kind: "unknown";
      readonly createdAt: string | null;
      readonly foundHash: string;
    }
  /** Un archivo con fecha anterior a la última aplicada, que la base no tiene anotado. */
  | {
      readonly kind: "skipped";
      readonly tag: string;
      readonly createdAt: string;
      readonly expectedHash: string;
    }
  /**
   * Una migración de los archivos que la base todavía no tiene. `compareJournal` nunca la devuelve
   * (para `migrate` es lo normal: es lo que va a aplicar); la pide `compareAtStart`, para la app
   * que no migra (ADR 0065).
   */
  | {
      readonly kind: "pending";
      readonly tag: string;
      readonly createdAt: string;
      readonly expectedHash: string;
    };

/** Cuántos problemas se escriben en el mensaje: el resto se cuenta, para que no crezca sin fin. */
const MESSAGE_LIMIT = 10;
/** Un hash que no tiene la forma de una huella (una base tocada a mano) se corta antes de mostrarlo. */
const FOREIGN_HASH_LENGTH = 80;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Los nombres de los archivos, en el orden del diario de la carpeta. `readMigrationFiles` no los
 * devuelve y lee cada migración en el orden de las entradas del diario, así que el lugar de cada
 * una es el mismo. Si la lectura no cuadra, las migraciones se nombran por su fecha.
 */
function readTags(migrationsFolder: string): string[] {
  try {
    const journal: unknown = JSON.parse(
      readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
    );
    if (typeof journal !== "object" || journal === null || !("entries" in journal)) return [];
    if (!Array.isArray(journal.entries)) return [];
    return journal.entries.map((entry: unknown) =>
      typeof entry === "object" && entry !== null && "tag" in entry && typeof entry.tag === "string"
        ? entry.tag
        : "",
    );
  } catch {
    return [];
  }
}

/** Las migraciones de la carpeta, con su nombre, para compararlas con el diario de la base. */
export function expectedMigrations(
  migrationsFolder: string,
  migrations: readonly MigrationMeta[],
): ExpectedMigration[] {
  const tags = readTags(migrationsFolder);
  const named = tags.length === migrations.length;
  return migrations.map((migration, index) => ({
    tag: named ? (tags[index] ?? "") : "",
    createdAt: String(migration.folderMillis),
    millis: migration.folderMillis,
    hash: migration.hash,
  }));
}

/**
 * La fecha de la última migración anotada, con la regla de drizzle: la mayor fecha del diario. Sin
 * filas, no hay ninguna y todo está pendiente.
 */
export function lastAppliedMillis(rows: readonly JournalRow[]): number | undefined {
  let last: number | undefined;
  for (const row of rows) {
    if (row.created_at === null) continue;
    const millis = Number(row.created_at);
    if (last === undefined || millis > last) last = millis;
  }
  return last;
}

/**
 * Todo lo que no calza entre el diario de la base y los archivos. Una lista vacía quiere decir que
 * la base es un prefijo exacto de los archivos y lo que falta está pendiente de verdad.
 */
export function compareJournal(
  rows: readonly JournalRow[],
  expected: readonly ExpectedMigration[],
): JournalProblem[] {
  const byDate = new Map<string, ExpectedMigration>();
  for (const migration of expected) byDate.set(migration.createdAt, migration);

  const problems: JournalProblem[] = [];
  const applied = new Set<string>();
  for (const row of rows) {
    const match = row.created_at === null ? undefined : byDate.get(row.created_at);
    if (row.created_at !== null) applied.add(row.created_at);
    if (match === undefined) {
      problems.push({ kind: "unknown", createdAt: row.created_at, foundHash: row.hash });
    } else if (match.hash !== row.hash) {
      problems.push({
        kind: "edited",
        tag: match.tag,
        createdAt: match.createdAt,
        expectedHash: match.hash,
        foundHash: row.hash,
      });
    }
  }

  // Drizzle aplica solo lo que pasa de la última fecha anotada: un archivo con fecha anterior que
  // la base no tiene no se aplicaría nunca, y nada lo avisaría.
  const last = lastAppliedMillis(rows);
  if (last !== undefined) {
    for (const migration of expected) {
      if (migration.millis < last && !applied.has(migration.createdAt)) {
        problems.push({
          kind: "skipped",
          tag: migration.tag,
          createdAt: migration.createdAt,
          expectedHash: migration.hash,
        });
      }
    }
  }
  return problems;
}

/**
 * Lo que comprueba la app al arrancar sin migrar (ADR 0065): todo lo de `compareJournal` y,
 * además, que no falte ninguna migración. Una migración que falta pero ya quedó "saltada" no se
 * cuenta dos veces. Es pura: no toca la base ni los archivos.
 */
export function compareAtStart(
  rows: readonly JournalRow[],
  expected: readonly ExpectedMigration[],
): JournalProblem[] {
  const problems = compareJournal(rows, expected);
  const applied = new Set<string>();
  for (const row of rows) if (row.created_at !== null) applied.add(row.created_at);
  const last = lastAppliedMillis(rows);
  for (const migration of expected) {
    if (applied.has(migration.createdAt)) continue;
    if (last !== undefined && migration.millis < last) continue;
    problems.push({
      kind: "pending",
      tag: migration.tag,
      createdAt: migration.createdAt,
      expectedHash: migration.hash,
    });
  }
  return problems;
}

function shownHash(hash: string): string {
  return SHA256_HEX.test(hash) ? hash : JSON.stringify(hash.slice(0, FOREIGN_HASH_LENGTH));
}

function shownName(tag: string, createdAt: string): string {
  return tag === "" ? `with date ${createdAt}` : `${tag} (date ${createdAt})`;
}

function describeProblem(problem: JournalProblem): string {
  switch (problem.kind) {
    case "edited":
      return `- Migration ${shownName(problem.tag, problem.createdAt)} was applied with other SQL than the file of this version has. The file has hash ${shownHash(problem.expectedHash)}; the database recorded ${shownHash(problem.foundHash)}.`;
    case "unknown":
      return `- The database recorded a migration (date ${problem.createdAt ?? "missing"}, hash ${shownHash(problem.foundHash)}) that this version has no file for.`;
    case "skipped":
      return `- Migration ${shownName(problem.tag, problem.createdAt)} (hash ${shownHash(problem.expectedHash)}) is older than the last one the database applied, but the database never recorded it, so it would never be applied.`;
    case "pending":
      return `- Migration ${shownName(problem.tag, problem.createdAt)} (hash ${shownHash(problem.expectedHash)}) is not applied in the database yet.`;
  }
}

/** Qué hacer, solo por las clases de problema que hay. No hay forma de aceptar una diferencia. */
function advice(problems: readonly JournalProblem[]): string[] {
  const kinds = new Set(problems.map((problem) => problem.kind));
  const lines: string[] = [];
  if (kinds.has("edited")) {
    lines.push(
      "Edited migration: a migration that is already applied must never change (ADR 0048). Put the file back as it was (git checkout) and make the change in a new migration at the end of the journal. If the database was migrated by another version of Mixto Lab, run that version.",
    );
  }
  if (kinds.has("unknown")) {
    lines.push(
      "Migration without a file: the database was migrated by a newer version than this one (or by a branch), and this version does not understand what it saved. Do not run this version on it: run the version that migrated it, or restore the backup taken before that update (docs/despliegue/restaurar.md; in serverless mode, docs/despliegue/serverless.md).",
    );
  }
  if (kinds.has("skipped")) {
    lines.push(
      "Skipped migration: the database was migrated from a source that did not have that file. Create the database again, or restore a backup that is older than the last migration it recorded.",
    );
  }
  if (kinds.has("pending")) {
    lines.push(
      "Pending migration: this version does not apply migrations when it starts. Run the migration with the direct database address before publishing it (docs/despliegue/serverless.md, step 4).",
    );
  }
  lines.push(
    "Nothing was applied, and there is no setting to skip this check: the database and the migration files have to agree.",
  );
  return lines;
}

/**
 * La base no es la que describen los archivos. El mensaje lleva solo nombres, fechas y huellas de
 * archivos: nunca el SQL, ni una ruta, ni la dirección de la base.
 */
export class MigrationJournalError extends AppError {
  readonly problems: readonly JournalProblem[];

  constructor(problems: readonly JournalProblem[]) {
    const shown = problems.slice(0, MESSAGE_LIMIT).map(describeProblem);
    const more = problems.length - shown.length;
    const message = [
      "The migrations recorded in the database do not match the migration files of this version of Mixto Lab.",
      ...shown,
      ...(more > 0 ? [`- And ${more} more.`] : []),
      ...advice(problems),
    ].join("\n");
    super("conflict", message, { details: { problems } });
    this.name = "MigrationJournalError";
    this.problems = problems;
  }
}
