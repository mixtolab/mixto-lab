// Generates a new migration without overwriting anything already there (ADR 0062).
//
// drizzle-kit numbers the new migration with the `idx` of the journal's last one plus one, and writes
// without looking whether the file already exists. main's journal has gaps in the names (there is no 0022),
// so that number may be one that already exists (and overwrite its `meta/` snapshot), or a free one but
// lower than that of the last snapshot, so the next generation would compare against the wrong
// snapshot. drizzle-kit's `migrations.prefix` option only offers fixed prefixes (index,
// date, unix, none): there is none that means "the one after the highest that exists".
//
// This script runs drizzle-kit on a COPY of the migrations folder, takes what it generated
// (the .sql, the snapshot and the journal entry), gives it the number after the highest there is
// anywhere and writes it in the real folder, only creating new files:
//   - the .sql and the snapshot are created with "only if it does not exist", they are never opened over one that is there;
//   - what was already in the journal has to stay identical and only one entry is added to it;
//   - if something does not add up, it fails before writing and the real folder stays as it was.
//
// Usage (from packages/db): pnpm --filter @mixto/db db:generate [--name <name>] [--custom]
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";
import { journalProblems } from "./check-migrations.mjs";
import { brokenEntries } from "./check-migrations-fixed.mjs";

/** What drizzle-kit prints when the schema is already in the migrations (pinned version). */
const NO_CHANGES = "No schema changes, nothing to migrate";
const WIDTH = 4;

export class GenerateError extends Error {}

const numberOf = (name) => {
  const m = /^(\d+)_/.exec(name);
  return m ? Number(m[1]) : null;
};

/**
 * The number of the new migration: the one after the highest that appears in the journal entries,
 * in the .sql files or in the snapshots. Being free is not enough: it has to be higher than all, because
 * drizzle-kit takes as "the previous one" the last snapshot in name order.
 */
export function nextNumber(tags, sqlFilesIn, snapshots) {
  let highest = -1;
  for (const name of [...tags, ...sqlFilesIn, ...snapshots]) {
    const n = numberOf(name);
    if (n !== null && n > highest) highest = n;
  }
  const nextIndex = highest + 1;
  if (String(nextIndex).length > WIDTH) {
    throw new GenerateError(
      `No more migrations fit with ${WIDTH} digits (next: ${nextIndex}). The order by name that drizzle-kit uses would stop working.`,
    );
  }
  return String(nextIndex).padStart(WIDTH, "0");
}

const readJournal = (folder) =>
  JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8"));

const list = (folder) => ({
  sql: readdirSync(folder).filter((f) => f.endsWith(".sql")),
  snapshots: existsSync(join(folder, "meta"))
    ? readdirSync(join(folder, "meta")).filter((f) => f.endsWith("_snapshot.json"))
    : [],
});

/**
 * Writes the new migration in `folder`. All it does is create: the .sql and the snapshot are opened
 * with the "wx" flag (fails if they already exist) and the journal is replaced whole by a rename,
 * after checking that it is still the one that was read. If something fails, it removes only what it created.
 * It never writes over an existing file.
 */
export function writeMigration({
  folder,
  sqlName,
  sql,
  snapshotName,
  snapshotData,
  journalFile,
  journalRead,
}) {
  const sqlPath = join(folder, sqlName);
  const snapshotPath = join(folder, "meta", snapshotName);
  const journalPath = join(folder, "meta", "_journal.json");
  const taken = [sqlPath, snapshotPath].filter((r) => existsSync(r));
  if (taken.length > 0) {
    throw new GenerateError(
      `Nothing is written: ${taken.join(" and ")} already exists. A migration already on main is not overwritten (ADR 0048).`,
    );
  }
  const created = [];
  const temporaryPath = `${journalPath}.${process.pid}.nuevo`;
  try {
    writeFileSync(sqlPath, sql, { flag: "wx" });
    created.push(sqlPath);
    writeFileSync(snapshotPath, snapshotData, { flag: "wx" });
    created.push(snapshotPath);
    if (readFileSync(journalPath, "utf8") !== journalRead) {
      throw new GenerateError(
        "The journal changed while generating; nothing is written. Run it again.",
      );
    }
    writeFileSync(temporaryPath, JSON.stringify(journalFile, null, 2), { flag: "wx" });
    created.push(temporaryPath);
    renameSync(temporaryPath, journalPath);
  } catch (error) {
    for (const filePath of created) rmSync(filePath, { force: true });
    throw error;
  }
}

/**
 * Generates the migration missing for the schema of `config` and writes it in `folder`.
 * Returns `{ tag }`, or `{ tag: null }` if the schema brings no changes (nothing is written).
 * `config` is drizzle-kit's configuration file: it has to read its output folder from
 * `MIXTO_MIGRATIONS_OUT` when it is set.
 */
export function generateMigration({
  dbDir,
  config,
  folder,
  name,
  custom = false,
  log = console.log,
}) {
  const journalRead = readFileSync(join(folder, "meta", "_journal.json"), "utf8");
  const journalBefore = JSON.parse(journalRead);
  const { sql: sqlBefore, snapshots: snapshotsBefore } = list(folder);

  const problems = journalProblems(journalBefore.entries, sqlBefore);
  if (problems.length > 0) {
    throw new GenerateError(
      `The migrations journal is broken:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
  }
  const last = journalBefore.entries.at(-1);
  const lastSnapshot = last ? `${last.tag.split("_")[0]}_snapshot.json` : null;
  const lastSnapshotId = lastSnapshot
    ? JSON.parse(readFileSync(join(folder, "meta", lastSnapshot), "utf8")).id
    : null;

  const job = mkdtempSync(join(tmpdir(), "mixto-generar-"));
  try {
    const copy = join(job, "drizzle");
    cpSync(folder, copy, { recursive: true });
    const args = ["exec", "drizzle-kit", "generate", "--config", config];
    if (name) args.push("--name", name);
    if (custom) args.push("--custom");
    let output;
    try {
      output = execFileSync("pnpm", args, {
        cwd: dbDir,
        encoding: "utf8",
        // drizzle-kit prefixes "./" to what it reads from the folder, so the path goes relative.
        env: { ...process.env, MIXTO_MIGRATIONS_OUT: relative(dbDir, copy) },
      });
    } catch (error) {
      throw new GenerateError(
        `drizzle-kit failed; nothing was written.\n${error.stdout ?? ""}${error.stderr ?? ""}`,
      );
    }

    const journalAfter = readJournal(copy);
    if (journalAfter.entries.length === journalBefore.entries.length) {
      if (!output.includes(NO_CHANGES)) {
        throw new GenerateError(
          `drizzle-kit generated nothing and did not say there were no changes either; nothing was written.\n${output}`,
        );
      }
      log("The schema brings no changes: no migration was generated.");
      return { tag: null };
    }
    if (journalAfter.entries.length !== journalBefore.entries.length + 1) {
      throw new GenerateError(
        "drizzle-kit added more than one entry to the journal; nothing was written.",
      );
    }
    const brokenOnes = brokenEntries(journalBefore.entries, journalAfter.entries);
    if (brokenOnes.length > 0) {
      throw new GenerateError(
        `drizzle-kit changed entries that were already in the journal (${brokenOnes.map((e) => e.tag).join(", ")}); nothing was written.`,
      );
    }

    const added = journalAfter.entries.at(-1);
    const [drizzlePrefix, ...rest] = added.tag.split("_");
    const slug = rest.join("_");
    const number = nextNumber(
      journalBefore.entries.map((e) => e.tag),
      sqlBefore,
      snapshotsBefore,
    );
    const tag = `${number}_${slug}`;
    const sql = readFileSync(join(copy, `${added.tag}.sql`), "utf8");
    const snapshotData = readFileSync(join(copy, "meta", `${drizzlePrefix}_snapshot.json`), "utf8");
    if (lastSnapshotId !== null && JSON.parse(snapshotData).prevId !== lastSnapshotId) {
      throw new GenerateError(
        "The new snapshot does not start from the snapshot of the journal's last migration; nothing was written.",
      );
    }
    const journalFile = { ...journalAfter, entries: [...journalBefore.entries, { ...added, tag }] };
    const newProblems = journalProblems(journalFile.entries, [...sqlBefore, `${tag}.sql`]);
    if (newProblems.length > 0) {
      throw new GenerateError(
        `The journal with the new migration would be broken; nothing was written:\n${newProblems.map((p) => `  - ${p}`).join("\n")}`,
      );
    }
    writeMigration({
      folder,
      sqlName: `${tag}.sql`,
      sql,
      snapshotName: `${number}_snapshot.json`,
      snapshotData,
      journalFile,
      journalRead,
    });
    log(`Migration created: ${tag}.sql (and its snapshot meta/${number}_snapshot.json).`);
    return { tag };
  } finally {
    rmSync(job, { recursive: true, force: true });
  }
}

/** Reads `--name <name>` and `--custom`; anything else is rejected, not passed on blindly. */
export function readArguments(argv) {
  let name;
  let custom = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--custom") custom = true;
    else if (a === "--name" && argv[i + 1] !== undefined) name = argv[++i];
    else
      throw new GenerateError(
        `Argument not accepted: ${a}. --name <name> and --custom are accepted.`,
      );
  }
  if (name !== undefined && !/^[a-z0-9_]+$/.test(name)) {
    throw new GenerateError("The name may only carry lowercase letters, numbers and underscore.");
  }
  return { name, custom };
}

if (calledDirectly(import.meta.url)) {
  try {
    const dbDir = resolve(fileURLToPath(new URL("../packages/db", import.meta.url)));
    const { name, custom } = readArguments(process.argv.slice(2));
    generateMigration({
      dbDir,
      config: "drizzle.config.ts",
      folder: join(dbDir, "drizzle"),
      name,
      custom,
    });
  } catch (error) {
    if (error instanceof GenerateError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
