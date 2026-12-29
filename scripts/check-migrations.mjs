// Drift check: the schema written in code and the versioned migrations must
// match. It reviews the migrations journal, generates the migrations from the schema and
// fails if something new appears.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

/**
 * Problems of the journal. Migrations are applied by the date noted in the journal: one with
 * a date earlier than the last one already applied is skipped silently. That is why the dates have to go
 * in the same order as the numbers, and every SQL file has to be in the journal.
 */
export function journalProblems(entries, sqlFiles) {
  const problems = [];
  entries.forEach((entry, i) => {
    if (entry.idx !== i) problems.push(`${entry.tag}: its number in the journal is not ${i}`);
    const previous = entries[i - 1];
    if (previous && entry.when <= previous.when) {
      problems.push(
        `${entry.tag}: its date in the journal is not later than that of ${previous.tag}; on a database that already applied ${previous.tag} it would not be applied. Generate it again.`,
      );
    }
  });
  const tags = new Set(entries.map((e) => e.tag));
  const files = new Set(sqlFiles.map((f) => f.replace(/\.sql$/, "")));
  for (const tag of tags)
    if (!files.has(tag)) problems.push(`${tag}: is in the journal without its SQL file`);
  for (const file of files)
    if (!tags.has(file))
      problems.push(`${file}.sql: is not in the journal, it would not be applied`);
  return problems;
}

if (calledDirectly(import.meta.url)) {
  const dbDir = fileURLToPath(new URL("../packages/db", import.meta.url));
  const status = () =>
    execFileSync(
      "git",
      ["ls-files", "--others", "--modified", "--exclude-standard", "--", "drizzle"],
      {
        cwd: dbDir,
        encoding: "utf8",
      },
    );

  const before = status();
  if (before.trim() !== "") {
    console.error(
      `There are changes in the migrations not added to git; add them before checking:\n${before}`,
    );
    process.exit(1);
  }
  const journal = JSON.parse(readFileSync(join(dbDir, "drizzle/meta/_journal.json"), "utf8"));
  const sqlFiles = readdirSync(join(dbDir, "drizzle")).filter((f) => f.endsWith(".sql"));
  const problems = journalProblems(journal.entries, sqlFiles);
  if (problems.length > 0) {
    console.error(`Broken migrations journal:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    process.exit(1);
  }
  execFileSync("pnpm", ["exec", "drizzle-kit", "check"], { cwd: dbDir, stdio: "inherit" });
  execFileSync("pnpm", ["exec", "drizzle-kit", "generate", "--name", "drift"], {
    cwd: dbDir,
    stdio: "inherit",
  });
  const after = status();
  if (after.trim() !== "") {
    execFileSync("git", ["checkout", "--", "drizzle"], { cwd: dbDir });
    execFileSync("git", ["clean", "-fq", "--", "drizzle"], { cwd: dbDir });
    console.error(
      `Drift: the schema changed without its migration. Run "pnpm --filter @mixto/db db:generate" and commit the result.\n${after}`,
    );
    process.exit(1);
  }
  console.log("Migrations: the journal is in order and the schema matches the migrations.");
}
