import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ALLOWED, lockProblems, usesInText, withoutComments } from "./check-advisory-locks.mjs";

// A `${` written in an ordinary string is flagged by the lint; this is how the text is built without it.
const DOLLAR = "$";
const SCRIPT = fileURLToPath(new URL("./check-advisory-locks.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("the product has no loose lock with a fixed number", () => {
  assert.deepEqual(lockProblems(ROOT), []);
});

test("a comment that names it is not a use", () => {
  const text = [
    "// pg_advisory_lock(1) is not used",
    "/* nor pg_advisory_xact_lock(2)",
    "   nor pg_try_advisory_lock(3) */",
    "const x = 1;",
  ].join("\n");
  assert.deepEqual(usesInText(text), []);
  assert.deepEqual(
    usesInText("-- pg_advisory_lock(1)\n/* pg_advisory_lock(2) */\nselect 1;", true),
    [],
  );
});

test("a use in a string, a template or SQL does count, with its line", () => {
  const text = [
    "const a = 1; // pg_advisory_lock(9) in a comment",
    'await db.query("select pg_advisory_lock(7216530915)");',
    `await tx.execute(sql\`select pg_advisory_xact_lock(${DOLLAR}{ID})\`);`,
    `const b = \`${DOLLAR}{a + \`${DOLLAR}{1}\`} pg_try_advisory_lock(5)\`;`,
  ].join("\n");
  assert.deepEqual(
    usesInText(text).map((u) => [u.line, u.name]),
    [
      [2, "pg_advisory_lock"],
      [3, "pg_advisory_xact_lock"],
      [4, "pg_try_advisory_lock"],
    ],
  );
  assert.equal(usesInText("select pg_advisory_xact_lock(42);", true).length, 1);
});

test("a comment inside a string or a string with quotes does not confuse the reader", () => {
  const text = [
    'const url = "http://example.test/pg_advisory_lock"; // comment',
    "const c = 'it\\'s'; /* pg_advisory_lock */ const d = 1;",
    "select 'pg_advisory_lock''x';",
  ].join("\n");
  assert.deepEqual(
    usesInText(text).map((u) => u.line),
    [1, 3],
  );
});

test("a regular expression that seems to open a comment does not swallow what follows", () => {
  const text = [
    'const cleaned = x.replace(/\\/*$/, ""); q("select pg_advisory_lock(1)");',
    "const half = a / b; // pg_advisory_lock(2)",
    "const r = /[/*]/.test(s); /* pg_advisory_lock(3) */ const u = 1;",
    'return /a\\/b/.test(y) && q("select pg_advisory_lock(4)");',
  ].join("\n");
  assert.deepEqual(
    usesInText(text).map((u) => u.line),
    [1, 4],
  );
});

test("a key passed as a parameter is told apart from a written number", () => {
  const [parameter] = usesInText('q("select pg_try_advisory_lock($1::int4, $2::int4)")');
  assert.equal(parameter?.perParameter, true);
  const [number] = usesInText('q("select pg_try_advisory_lock(4242)")');
  assert.equal(number?.perParameter, false);
  const [constant] = usesInText(`q(sql\`select pg_advisory_xact_lock(${DOLLAR}{ID})\`)`);
  assert.equal(constant?.perParameter, false);
});

test("withoutComments keeps the lines", () => {
  const text = "a\n/* x\n y */\nb // c\nd";
  assert.equal(withoutComments(text, false).split("\n").length, text.split("\n").length);
});

let repo;
before(() => {
  repo = mkdtempSync(join(tmpdir(), "candados-"));
});
after(() => rmSync(repo, { recursive: true, force: true }));
const write = (filePath, text) => {
  mkdirSync(join(repo, filePath, ".."), { recursive: true });
  writeFileSync(join(repo, filePath), text);
};

test("the script fails with a fixed-number lock in the product and says where", () => {
  write(
    "apps/web/src/server/setup.ts",
    `await tx.execute(sql\`select pg_advisory_xact_lock(${DOLLAR}{ID})\`);\n`,
  );
  write("packages/db/src/migrate.ts", "// antes: pg_advisory_lock(7216530914)\n");
  write("packages/db/drizzle/0001_x.sql", "-- pg_advisory_lock(1)\nselect 1;\n");
  write("apps/web/src/server/setup.test.ts", 'await c.query("select pg_advisory_lock(1)");\n');
  write("apps/web/node_modules/x/index.js", "pg_advisory_lock(1)\n");
  const r = spawnSync("node", [SCRIPT], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /apps\/web\/src\/server\/setup\.ts:1: pg_advisory_xact_lock/);
  assert.doesNotMatch(r.stderr, /migrate\.ts|0001_x|setup\.test|node_modules/);
});

test("a test support file passes with a key by parameter and fails with a number", () => {
  const [filePath] = [...ALLOWED.keys()];
  write(filePath, 'q("select pg_try_advisory_lock($1::int4, $2::int4)");\n');
  rmSync(join(repo, "apps"), { recursive: true });
  assert.deepEqual(lockProblems(repo), []);
  write(filePath, 'q("select pg_try_advisory_lock(4242, $1::int4)");\n');
  assert.equal(lockProblems(repo).length, 1);
});

test("with no locks, the script ends well", () => {
  rmSync(join(repo, "packages"), { recursive: true });
  write("apps/web/src/a.ts", "export const a = 1;\n");
  const r = spawnSync("node", [SCRIPT], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0);
});
