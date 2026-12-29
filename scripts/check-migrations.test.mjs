import assert from "node:assert/strict";
import { test } from "node:test";
import { journalProblems } from "./check-migrations.mjs";

const entry = (idx, when, tag) => ({ idx, when, tag });

test("accepts a journal in order with its files", () => {
  const entries = [entry(0, 100, "0000_a"), entry(1, 200, "0001_b")];
  assert.deepEqual(journalProblems(entries, ["0000_a.sql", "0001_b.sql"]), []);
});

test("rejects a migration dated earlier than the one before it", () => {
  const entries = [entry(0, 200, "0000_a"), entry(1, 100, "0001_b")];
  const problems = journalProblems(entries, ["0000_a.sql", "0001_b.sql"]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /0001_b/);
});

test("rejects two migrations with the same date", () => {
  const entries = [entry(0, 100, "0000_a"), entry(1, 100, "0001_b")];
  assert.equal(journalProblems(entries, ["0000_a.sql", "0001_b.sql"]).length, 1);
});

test("rejects an SQL file outside the journal and an entry without a file", () => {
  const entries = [entry(0, 100, "0000_a"), entry(1, 200, "0001_b")];
  assert.equal(journalProblems(entries, ["0000_a.sql", "0001_b.sql", "0002_c.sql"]).length, 1);
  assert.equal(journalProblems(entries, ["0000_a.sql"]).length, 1);
});

test("rejects skipped journal numbers", () => {
  const entries = [entry(0, 100, "0000_a"), entry(2, 200, "0002_c")];
  assert.equal(journalProblems(entries, ["0000_a.sql", "0002_c.sql"]).length, 1);
});
