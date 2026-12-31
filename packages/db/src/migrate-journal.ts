import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "@mixto/core";
import type { MigrationMeta } from "drizzle-orm/migrator";

/**
 * Comparing what the database noted as applied with the files of this version (ADR 0061).
 *
 * Drizzle stores in `drizzle.__drizzle_migrations` the fingerprint (SHA-256 of the `.sql` file, as
 * is, computed by `readMigrationFiles`) and the journal date of each migration it applies, but it
 * does not compare them: it applies what has a date after the last one noted. This piece recomputes
 * nothing: it uses the fingerprint that `readMigrationFiles` already brings, the same one drizzle
 * noted.
 *
 * It is a pure function over what was read, to test each case without a database. The caller
 * (`applyPending`, in `migrate.ts`) runs it with the turn taken and before applying anything.
 */

/** A migration of the files, with what is needed to compare and name it. */
export interface ExpectedMigration {
  /** The file name in the journal (`0003_algo`); empty if it could not be read. */
  readonly tag: string;
  /** The journal date, as text: that way it is compared exactly with the database's `bigint`. */
  readonly createdAt: string;
  readonly millis: number;
  readonly hash: string;
}

/** A row of the database journal. `created_at` may come null: the column allows it. */
export interface JournalRow {
  readonly hash: string;
  readonly created_at: string | null;
}

export type JournalProblem =
  /** An applied migration whose file changed afterwards. */
  | {
      readonly kind: "edited";
      readonly tag: string;
      readonly createdAt: string;
      readonly expectedHash: string;
      readonly foundHash: string;
    }
  /** An applied row for which these files have none with its date. */
  | {
      readonly kind: "unknown";
      readonly createdAt: string | null;
      readonly foundHash: string;
    }
  /**
   * A file with a date earlier than the last applied one, which the database does not have noted.
   */
  | {
      readonly kind: "skipped";
      readonly tag: string;
      readonly createdAt: string;
      readonly expectedHash: string;
    }
  /**
   * A date the database recorded more than once. Only `repeatedRows` returns it, for `migrate`,
   * which cannot go on over it; `tag` is empty if these files have no migration with that date.
   */
  | {
      readonly kind: "repeated";
      readonly tag: string;
      readonly createdAt: string;
      readonly times: number;
    }
  /**
   * A migration of the files that the database does not have yet. `compareJournal` never returns it
   * (for `migrate` it is normal: it is what it is going to apply); `compareAtStart` asks for it,
   * for the app that does not migrate (ADR 0065).
   */
  | {
      readonly kind: "pending";
      readonly tag: string;
      readonly createdAt: string;
      readonly expectedHash: string;
    };

/**
 * How many problems are written in the message: the rest is counted, so that it does not grow
 * without end.
 */
const MESSAGE_LIMIT = 10;
/**
 * A hash that does not have the shape of a fingerprint (a database touched by hand) is cut before
 * showing it.
 */
const FOREIGN_HASH_LENGTH = 80;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * The names of the files, in the order of the folder's journal. `readMigrationFiles` does not
 * return them and reads each migration in the order of the journal entries, so the place of each
 * one is the same. If the reading does not add up, the migrations are named by their date.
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

/** The migrations of the folder, with their name, to compare them with the database journal. */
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
 * The date of the last noted migration, with drizzle's rule: the greatest date in the journal.
 * Without rows, there is none and everything is pending.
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
 * Everything that does not match between the database journal and the files. An empty list means
 * that the database is an exact prefix of the files and what is missing is really pending.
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

  // Drizzle applies only what goes past the last noted date: a file with an earlier date that the
  // database does not have would never be applied, and nothing would warn about it.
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
 * What the app checks when starting without migrating (ADR 0065): everything in `compareJournal`
 * and, in addition, that no migration is missing. A migration that is missing but was already
 * "skipped over" is not counted twice. It is pure: it touches neither the database nor the files.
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

/**
 * The dates the database recorded more than once (a previous version migrating at the same time as
 * another could leave them, ADR 0054). Rows without a date are not counted: the unique index admits
 * them.
 */
export function repeatedRows(
  rows: readonly JournalRow[],
  expected: readonly ExpectedMigration[],
): JournalProblem[] {
  const times = new Map<string, number>();
  for (const { created_at } of rows) {
    if (created_at !== null) times.set(created_at, (times.get(created_at) ?? 0) + 1);
  }
  const tags = new Map(expected.map((migration) => [migration.createdAt, migration.tag]));
  return [...times]
    .filter(([, count]) => count > 1)
    .map(([createdAt, count]) => ({
      kind: "repeated",
      tag: tags.get(createdAt) ?? "",
      createdAt,
      times: count,
    }));
}

function shownHash(hash: string): string {
  return SHA256_HEX.test(hash) ? hash : JSON.stringify(hash.slice(0, FOREIGN_HASH_LENGTH));
}

function boundedHash(problem: JournalProblem): JournalProblem {
  if (!("foundHash" in problem)) return problem;
  return { ...problem, foundHash: problem.foundHash.slice(0, FOREIGN_HASH_LENGTH) };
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
    case "repeated":
      return `- Migration ${shownName(problem.tag, problem.createdAt)} is recorded ${problem.times} times in the database, and it has to be recorded once.`;
    case "pending":
      return `- Migration ${shownName(problem.tag, problem.createdAt)} (hash ${shownHash(problem.expectedHash)}) is not applied in the database yet.`;
  }
}

/** What to do, only by the kinds of problem there are. There is no way to accept a difference. */
function advice(problems: readonly JournalProblem[]): string[] {
  const kinds = new Set(problems.map((problem) => problem.kind));
  const lines: string[] = [];
  if (kinds.has("edited")) {
    lines.push(
      "Edited migration: a migration that is already applied must never change (ADR 0048). Put the file back as it was (git checkout) and make the change in a new migration at the end of the journal. If the database was migrated by another version of Mixto Lab, run that version. If every applied migration looks edited, check the line endings of the .sql files: the fingerprint is of the file byte by byte, so a checkout or a copy that turns LF into CRLF changes all of them.",
    );
  }
  if (kinds.has("unknown")) {
    lines.push(
      "Migration without a file: the database was migrated by a newer version than this one (or by a branch), and this version does not understand what it saved. Do not run this version on it: run the version that migrated it, or restore the backup taken before that update (docs/deployment/restore.md; in serverless mode, docs/deployment/serverless.md).",
    );
  }
  if (kinds.has("skipped")) {
    lines.push(
      "Skipped migration: the database was migrated from a source that did not have that file. Create the database again, or restore a backup that is older than the last migration it recorded.",
    );
  }
  if (kinds.has("repeated")) {
    lines.push(
      'Repeated migration: its SQL may have run more than once. Check what that migration changed and repair it, or restore a backup from before it was repeated. When the data is right, leave a single row with that date (column created_at) in "drizzle"."__drizzle_migrations" and run the migration again.',
    );
  }
  if (kinds.has("pending")) {
    lines.push(
      "Pending migration: this version does not apply migrations when it starts. Run the migration with the direct database address before publishing it (docs/deployment/serverless.md, step 4).",
    );
  }
  lines.push(
    "Nothing was applied, and there is no setting to skip this check: the database and the migration files have to agree.",
  );
  return lines;
}

/**
 * The database is not the one the files describe. The message carries only names, dates and
 * fingerprints of files: never the SQL, or a path, or the database address.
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
    // The details are logged whole: what the database holds in place of a fingerprint is cut there
    // too.
    const bounded = problems.map(boundedHash);
    super("conflict", message, { details: { problems: bounded } });
    this.name = "MigrationJournalError";
    this.problems = bounded;
  }
}
