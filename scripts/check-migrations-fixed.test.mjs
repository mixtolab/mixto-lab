import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-migrations-fixed.mjs", import.meta.url));
const D = "packages/db/drizzle";
const entry = (idx, when, tag) => ({
  idx,
  version: "7",
  when,
  tag,
  breakpoints: true,
});
const BASE_ENTRIES = [entry(0, 100, "0000_a"), entry(1, 200, "0001_b")];

let repo;
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
const write = (filePath, text) => {
  mkdirSync(join(repo, filePath, ".."), { recursive: true });
  writeFileSync(join(repo, filePath), text);
};
const journalFile = (entries) =>
  write(
    `${D}/meta/_journal.json`,
    `${JSON.stringify({ version: "7", dialect: "postgresql", entries: entries }, null, 2)}\n`,
  );
const commitAll = (msg) => {
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", msg);
};
/** Runs the script against the base; each case starts from the base and returns to it. */
const runCommand = (base) => spawnSync("node", [SCRIPT, base], { cwd: repo, encoding: "utf8" });
/** Builds a case: applies `change` on the base, commits it and runs the script. */
function testCase(change) {
  git("checkout", "-q", "--detach", "base");
  change();
  commitAll("caso");
  return runCommand("base");
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "migraciones-fijas-"));
  git("init", "-q");
  git("config", "user.email", "prueba@example.com");
  git("config", "user.name", "Prueba");
  git("config", "commit.gpgsign", "false");
  write(`${D}/0000_a.sql`, "create table a (id int);\n");
  write(`${D}/0001_b.sql`, "create table b (id int);\n");
  write(`${D}/meta/0000_snapshot.json`, '{"id":"a"}\n');
  write(`${D}/meta/0001_snapshot.json`, '{"id":"b"}\n');
  journalFile(BASE_ENTRIES);
  commitAll("base");
  git("tag", "base");
});
after(() => rmSync(repo, { recursive: true, force: true }));

const fail = (r, pattern) => {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, pattern);
};

test("no changes: it passes", () => {
  const r = testCase(() => {});
  assert.equal(r.status, 0, r.stderr);
});

test("editing a .sql: it fails and says which", () => {
  fail(
    testCase(() => write(`${D}/0001_b.sql`, "create table b (id bigint);\n")),
    /0001_b\.sql/,
  );
});

test("deleting a .sql: it fails and says which", () => {
  fail(
    testCase(() => rmSync(join(repo, `${D}/0000_a.sql`))),
    /0000_a\.sql/,
  );
});

test("renaming a .sql: it fails and says which", () => {
  fail(
    testCase(() => renameSync(join(repo, `${D}/0001_b.sql`), join(repo, `${D}/0001_c.sql`))),
    /0001_b\.sql/,
  );
});

test("changing the date of a journal entry: it fails and says which", () => {
  fail(
    testCase(() => journalFile([entry(0, 100, "0000_a"), entry(1, 250, "0001_b")])),
    /0001_b/,
  );
});

test("putting an entry in the middle of the journal: it fails", () => {
  fail(
    testCase(() =>
      journalFile([entry(0, 100, "0000_a"), entry(1, 150, "0000_x"), entry(2, 200, "0001_b")]),
    ),
    /0001_b/,
  );
});

test("removing the last journal entry: it fails and says which", () => {
  fail(
    testCase(() => journalFile([BASE_ENTRIES[0]])),
    /0001_b/,
  );
});

test("deleting the journal: it fails", () => {
  fail(
    testCase(() => rmSync(join(repo, `${D}/meta/_journal.json`))),
    /0000_a/,
  );
});

test("a new migration, its snapshot and its entry at the end: it passes", () => {
  const r = testCase(() => {
    write(`${D}/0002_c.sql`, "create table c (id int);\n");
    write(`${D}/meta/0002_snapshot.json`, '{"id":"c"}\n');
    journalFile([...BASE_ENTRIES, entry(2, 300, "0002_c")]);
  });
  assert.equal(r.status, 0, r.stderr);
});

test("touching the snapshot of an old migration: it passes, on purpose", () => {
  const r = testCase(() => write(`${D}/meta/0000_snapshot.json`, '{"id":"otra"}\n'));
  assert.equal(r.status, 0, r.stderr);
});

test("a base commit that does not exist: it fails and says so", () => {
  fail(runCommand("0123456789abcdef0123456789abcdef01234567"), /does not exist in this copy/);
});

test("without a base commit: it fails", () => {
  const r = spawnSync("node", [SCRIPT], { cwd: repo, encoding: "utf8" });
  fail(r, /The base commit is missing/);
});

test("uncommitted changes are looked at too", () => {
  git("checkout", "-q", "--detach", "base");
  write(`${D}/0000_a.sql`, "drop table a;\n");
  const r = runCommand("base");
  git("checkout", "-q", "--", ".");
  fail(r, /0000_a\.sql/);
});
