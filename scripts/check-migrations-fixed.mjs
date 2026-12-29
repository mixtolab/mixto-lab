// A migration already on main is not edited, deleted or renamed (ADR 0048).
// Drizzle applies by the journal's date and does not compare the content: a database that already applied the
// old version never sees the new one.
//
// Usage: node scripts/check-migrations-fixed.mjs <base commit>
// It fails if, against that commit:
//   - a .sql of packages/db/drizzle/ was changed, deleted or renamed;
//   - an entry of meta/_journal.json that was already in the base changed or moved.
// Adding .sql files, schema snapshots and entries at the end of the journal is fine. The old snapshots
// (meta/NNNN_snapshot.json) are not looked at, on purpose: they do not change what is applied and a new
// version of drizzle-kit may rewrite them.
// If the base commit does not exist in the copy, it fails with a message that says so: it never passes silently.
// It compares against the working tree, so it also catches what has not been committed yet.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { calledDirectly } from "../deploy/direct-call.mjs";

const DIR = "packages/db/drizzle";
const JOURNAL = `${DIR}/meta/_journal.json`;

export class MissingBase extends Error {}

const git = (cwd, args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/** Stable form of an entry: it does not depend on the order of its keys. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Journal entries that were in the base and today changed, moved or are missing. */
export function brokenEntries(before, after) {
  return before.filter((e, i) => after[i] === undefined || canonical(e) !== canonical(after[i]));
}

/** Problems against `base`. Throws MissingBase if the commit is not in the copy. */
export function fixedMigrationProblems(base, cwd) {
  try {
    git(cwd, ["rev-parse", "--verify", "--quiet", `${base}^{tree}`]);
  } catch {
    throw new MissingBase(
      `The base commit "${base}" does not exist in this copy of the repo; it cannot be checked. ` +
        `Fetch the history (git fetch, or fetch-depth: 0 in actions/checkout) and run it again.`,
    );
  }
  const problems = [];

  const output = git(cwd, ["diff", "--name-status", "--no-renames", "-z", base, "--", DIR]);
  const parts = output.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i];
    const filePath = parts[i + 1];
    if (filePath.endsWith(".sql") && status !== "A") {
      const what = status === "D" ? "was deleted or renamed" : "was changed";
      problems.push(`${filePath}: was already in the base and ${what}`);
    }
  }

  let before = [];
  try {
    git(cwd, ["cat-file", "-e", `${base}:${JOURNAL}`]);
    before = JSON.parse(git(cwd, ["show", `${base}:${JOURNAL}`])).entries;
  } catch (e) {
    if (e instanceof SyntaxError) throw e;
    // The journal did not exist in the base: nothing to protect.
  }
  let after = [];
  let unreadable = false;
  const filePath = join(cwd, JOURNAL);
  if (existsSync(filePath)) {
    try {
      after = JSON.parse(readFileSync(filePath, "utf8")).entries;
    } catch {
      unreadable = true;
    }
  }
  if (unreadable) problems.push(`${JOURNAL}: cannot be read`);
  for (const e of brokenEntries(before, after ?? [])) {
    problems.push(
      `${JOURNAL}: the entry ${e.tag} was already in the base and changed, moved or is missing`,
    );
  }
  return problems;
}

if (calledDirectly(import.meta.url)) {
  const base = process.argv[2];
  if (!base) {
    console.error(
      "The base commit is missing: node scripts/check-migrations-fixed.mjs <base commit>",
    );
    process.exit(1);
  }
  try {
    const cwd = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
    const problems = fixedMigrationProblems(base, cwd);
    if (problems.length > 0) {
      console.error(
        `Migrations already in ${base} that cannot be touched (ADR 0048). ` +
          `The fix goes in a new migration:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
      );
      process.exit(1);
    }
    console.log(`Migrations of ${base} untouched.`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
