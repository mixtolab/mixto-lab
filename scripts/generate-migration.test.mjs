import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { journalProblems } from "./check-migrations.mjs";
import {
  GenerateError,
  generateMigration,
  nextNumber,
  readArguments,
  writeMigration,
} from "./generate-migration.mjs";

// The tests run real drizzle-kit. The test schema lives inside packages/db so that
// `drizzle-orm` resolves from its node_modules; the data is made up.
const dbDir = fileURLToPath(new URL("../packages/db", import.meta.url));
let job;
let config;
let schema;

const tables = (...names) =>
  `import { pgTable, text } from "drizzle-orm/pg-core";\n` +
  names
    .map((n) => `export const ${n} = pgTable("${n}", { id: text("id").primaryKey() });\n`)
    .join("");

const useSchema = (...names) => writeFileSync(schema, tables(...names));

/** All the files of a folder, with their content: to compare before and after. */
function snapshotData(folder, base = folder, acc = new Map()) {
  for (const f of readdirSync(folder, { withFileTypes: true })) {
    const filePath = join(folder, f.name);
    if (f.isDirectory()) snapshotData(filePath, base, acc);
    else acc.set(filePath.slice(base.length), readFileSync(filePath, "utf8"));
  }
  return acc;
}

before(() => {
  // This test runs real drizzle-kit: without the dependencies installed it is not skipped, it fails and
  // says so (the CI job that runs it installs first, see .github/workflows/ci.yml).
  for (const pkg of ["drizzle-kit", "drizzle-orm"]) {
    if (!existsSync(join(dbDir, "node_modules", pkg))) {
      throw new Error(
        `${pkg} is missing in packages/db/node_modules: run "pnpm install --frozen-lockfile" before this test.`,
      );
    }
  }
  job = mkdtempSync(join(dbDir, "node_modules", ".tmp-generate-"));
  schema = join(job, "schema.ts");
  config = join(job, "config.mjs");
  writeFileSync(
    config,
    `export default { dialect: "postgresql", schema: ${JSON.stringify(schema)}, ` +
      `out: process.env.MIXTO_MIGRATIONS_OUT ?? "./drizzle" };\n`,
  );
});
after(() => rmSync(job, { recursive: true, force: true }));

const generate = (folder, options = {}) =>
  generateMigration({ dbDir, config, folder, log: () => {}, ...options });

/** Renames a generated migration: builds the numbering gaps that main's journal has. */
function renumber(folder, ofFile, a) {
  const journalFilePath = join(folder, "meta", "_journal.json");
  const text = readFileSync(journalFilePath, "utf8");
  const journalFile = JSON.parse(text);
  const entry = journalFile.entries.find((e) => e.tag.startsWith(`${ofFile}_`));
  const name = entry.tag.slice(ofFile.length);
  entry.tag = `${a}${name}`;
  writeFileSync(journalFilePath, JSON.stringify(journalFile, null, 2));
  renameSync(join(folder, `${ofFile}${name}.sql`), join(folder, `${a}${name}.sql`));
  renameSync(
    join(folder, "meta", `${ofFile}_snapshot.json`),
    join(folder, "meta", `${a}_snapshot.json`),
  );
}

/**
 * A folder with three migrations whose journal skips names, like main's (there is no 0022, entry
 * 20 is 0026): idx 0, 1 and 2 with the names 0000, 0002 and 0003.
 */
function folderWithGaps() {
  const folder = join(job, `folder-${readdirSync(job).length}`);
  mkdirSync(join(folder, "meta"), { recursive: true });
  writeFileSync(
    join(folder, "meta", "_journal.json"),
    JSON.stringify({ version: "7", dialect: "postgresql", entries: [] }),
  );
  useSchema("alpha");
  generate(folder, { name: "one" });
  useSchema("alpha", "beta");
  generate(folder, { name: "two" });
  useSchema("alpha", "beta", "gamma");
  generate(folder, { name: "three" });
  renumber(folder, "0002", "0003");
  renumber(folder, "0001", "0002");
  return folder;
}

test("the built folder reproduces the clash: raw drizzle-kit would overwrite snapshot 0003", () => {
  const folder = folderWithGaps();
  const copy = `${folder}-raw`;
  cpSync(folder, copy, { recursive: true });
  useSchema("alpha", "beta", "gamma", "delta");
  execFileSync("pnpm", ["exec", "drizzle-kit", "generate", "--config", config, "--name", "raw"], {
    cwd: dbDir,
    env: { ...process.env, MIXTO_MIGRATIONS_OUT: copy.slice(dbDir.length + 1) },
    stdio: "ignore",
  });
  const before = readFileSync(join(folder, "meta", "0003_snapshot.json"), "utf8");
  const afterwards = readFileSync(join(copy, "meta", "0003_snapshot.json"), "utf8");
  assert.notEqual(
    afterwards,
    before,
    "without the script, the folder's snapshot 0003 is rewritten",
  );
});

test("takes the number after the highest, with its snapshot, without touching anything that was there", () => {
  const folder = folderWithGaps();
  const before = snapshotData(folder);
  useSchema("alpha", "beta", "gamma", "delta");
  const { tag } = generate(folder, { name: "four" });
  assert.equal(tag, "0004_four");

  const afterwards = snapshotData(folder);
  for (const [filePath, content] of before) {
    if (filePath === "/meta/_journal.json") continue;
    assert.equal(afterwards.get(filePath), content, `${filePath} changed`);
  }
  assert.deepEqual([...afterwards.keys()].filter((r) => !before.has(r)).sort(), [
    "/0004_four.sql",
    "/meta/0004_snapshot.json",
  ]);
  const journalBefore = JSON.parse(before.get("/meta/_journal.json"));
  const journalAfter = JSON.parse(afterwards.get("/meta/_journal.json"));
  assert.deepEqual(journalAfter.entries.slice(0, 3), journalBefore.entries);
  assert.equal(journalAfter.entries.length, 4);
  assert.equal(journalAfter.entries[3].tag, "0004_four");
  assert.equal(journalAfter.entries[3].idx, 3);
  assert.deepEqual(
    journalProblems(
      journalAfter.entries,
      readdirSync(folder).filter((f) => f.endsWith(".sql")),
    ),
    [],
  );

  // The migration brings only the new change, and its snapshot starts from the previous one.
  const sql = afterwards.get("/0004_four.sql");
  assert.match(sql, /CREATE TABLE "delta"/);
  assert.doesNotMatch(sql, /alpha|beta|gamma/);
  const added = JSON.parse(afterwards.get("/meta/0004_snapshot.json"));
  assert.equal(added.prevId, JSON.parse(afterwards.get("/meta/0003_snapshot.json")).id);
});

test("two migrations in a row: each brings only its change and its number is the next one", () => {
  const folder = folderWithGaps();
  useSchema("alpha", "beta", "gamma", "delta");
  assert.equal(generate(folder, { name: "four" }).tag, "0004_four");
  useSchema("alpha", "beta", "gamma", "delta", "epsilon");
  assert.equal(generate(folder, { name: "five" }).tag, "0005_five");
  const sql = readFileSync(join(folder, "0005_five.sql"), "utf8");
  assert.match(sql, /CREATE TABLE "epsilon"/);
  assert.doesNotMatch(sql, /delta/);
});

test("a higher number in the snapshots or the .sql files, even if not in the journal, is respected", () => {
  assert.equal(
    nextNumber(
      ["0000_a", "0002_b"],
      ["0000_a.sql", "0002_b.sql"],
      ["0000_snapshot.json", "0007_snapshot.json"],
    ),
    "0008",
  );
  assert.equal(nextNumber(["0000_a"], ["0000_a.sql", "0009_x.sql"], []), "0010");
  assert.equal(nextNumber([], [], []), "0000");
  assert.throws(() => nextNumber(["9999_a"], [], []), GenerateError);
});

test("with no changes in the schema it writes nothing", () => {
  const folder = folderWithGaps();
  const before = snapshotData(folder);
  useSchema("alpha", "beta", "gamma");
  assert.equal(generate(folder, { name: "nothing" }).tag, null);
  assert.deepEqual(snapshotData(folder), before);
});

test("if drizzle-kit fails, it writes nothing", () => {
  const folder = folderWithGaps();
  const before = snapshotData(folder);
  writeFileSync(schema, "this is not typescript {{{");
  assert.throws(() => generate(folder, { name: "broken" }), GenerateError);
  assert.deepEqual(snapshotData(folder), before);
});

test("a broken journal is not touched", () => {
  const folder = folderWithGaps();
  rmSync(join(folder, "0003_three.sql"));
  const before = snapshotData(folder);
  useSchema("alpha", "beta", "gamma", "delta");
  assert.throws(() => generate(folder, { name: "four" }), /journal/);
  assert.deepEqual(snapshotData(folder), before);
});

// The write guard: with the number "highest + 1" it should never clash, so it is tested
// apart, with a target that already exists.
function prepare(folder) {
  const journalRead = readFileSync(join(folder, "meta", "_journal.json"), "utf8");
  const journalFile = JSON.parse(journalRead);
  journalFile.entries.push({
    idx: 3,
    version: "7",
    when: Number.MAX_SAFE_INTEGER,
    tag: "0003_three",
    breakpoints: true,
  });
  return { folder, journalFile, journalRead };
}

test("trying to write over the .sql of an existing migration fails and writes nothing", () => {
  const folder = folderWithGaps();
  const before = snapshotData(folder);
  assert.throws(
    () =>
      writeMigration({
        ...prepare(folder),
        sqlName: "0003_three.sql",
        sql: "-- something else",
        snapshotName: "0009_snapshot.json",
        snapshotData: "{}",
      }),
    /Nothing is written/,
  );
  assert.deepEqual(snapshotData(folder), before);
});

test("trying to write over the snapshot of an existing migration fails and writes nothing", () => {
  const folder = folderWithGaps();
  const before = snapshotData(folder);
  assert.throws(
    () =>
      writeMigration({
        ...prepare(folder),
        sqlName: "0009_new.sql",
        sql: "-- new",
        snapshotName: "0003_snapshot.json",
        snapshotData: "{}",
      }),
    /Nothing is written/,
  );
  assert.deepEqual(snapshotData(folder), before);
});

test("if the journal changed meanwhile, it removes what it created and does not touch the journal", () => {
  const folder = folderWithGaps();
  const base = prepare(folder);
  const foreign = JSON.parse(base.journalRead);
  foreign.entries.push({ idx: 3, version: "7", when: 1, tag: "0003_foreign", breakpoints: true });
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify(foreign, null, 2));
  const before = snapshotData(folder);
  assert.throws(
    () =>
      writeMigration({
        ...base,
        sqlName: "0009_new.sql",
        sql: "-- new",
        snapshotName: "0009_snapshot.json",
        snapshotData: "{}",
      }),
    /changed while generating/,
  );
  assert.deepEqual(snapshotData(folder), before);
});

test("the arguments: only --name and --custom, and a name with no odd characters", () => {
  assert.deepEqual(readArguments(["--name", "adds_something", "--custom"]), {
    name: "adds_something",
    custom: true,
  });
  assert.deepEqual(readArguments([]), { name: undefined, custom: false });
  assert.throws(() => readArguments(["--out", "x"]), GenerateError);
  assert.throws(() => readArguments(["--name", "../x"]), GenerateError);
  assert.throws(() => readArguments(["--name"]), GenerateError);
});
