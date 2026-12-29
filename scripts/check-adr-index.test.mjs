import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { reviewAdrIndex } from "./check-adr-index.mjs";

const SCRIPT = fileURLToPath(new URL("./check-adr-index.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const folders = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A made-up copy of the repo with these files (relative path → text). */
function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "mixto-adr-"));
  folders.push(root);
  for (const [filePath, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, filePath)), { recursive: true });
    writeFileSync(join(root, filePath), text);
  }
  return root;
}

const HEADING = ["# Decisions", "", "| N.º  | Decision | Phase |", "| ---- | --- | --- |"];
const ROW_1 = "| 0001 | One decision | F0 · 1 |";
const ROW_2 = "| 0002 | Another with `a \\| b` | F0 · 2 |";
const index = (...rows) => [...HEADING, ...rows, "", "More text.", ""].join("\n");
const BOTH = { "docs/adr/0001-one.md": "# 0001\n", "docs/adr/0002-another.md": "# 0002\n" };
const problems = (files) => reviewAdrIndex(repo(files)).problems;

test("the repo's index matches the files, and they were looked at", () => {
  const result = reviewAdrIndex(ROOT);
  assert.deepEqual(result.problems, []);
  assert.ok(result.files > 0);
  assert.equal(result.rows, result.files);
});

test("an index that matches flags nothing, even if numbers are missing", () => {
  const root = repo({ ...BOTH, "docs/adr/README.md": index(ROW_1, ROW_2) });
  assert.deepEqual(reviewAdrIndex(root), { files: 2, rows: 2, problems: [] });
});

test("an ADR with no row is named", () => {
  assert.deepEqual(problems({ ...BOTH, "docs/adr/README.md": index(ROW_1) }), [
    "docs/adr/0002-another.md:1: has no row in docs/adr/README.md",
  ]);
});

test("a row with no file is named with its line", () => {
  const readme = index(ROW_1, ROW_2, "| 0003 | Does not exist | F0 · 3 |");
  assert.deepEqual(problems({ ...BOTH, "docs/adr/README.md": readme }), [
    "docs/adr/README.md:7: the row of 0003 has no file in docs/adr",
  ]);
});

test("a repeated number, in rows or in files, goes red", () => {
  assert.deepEqual(problems({ ...BOTH, "docs/adr/README.md": index(ROW_1, ROW_2, ROW_1) }), [
    "docs/adr/README.md:7: 0001 already has a row at line 5",
  ]);
  const files = { ...BOTH, "docs/adr/0002-repeated.md": "# 0002\n" };
  assert.deepEqual(problems({ ...files, "docs/adr/README.md": index(ROW_1, ROW_2) }), [
    "docs/adr/0002-repeated.md:1: repeats the number of 0002-another.md",
  ]);
});

test("a row that is not understood goes red with its line", () => {
  for (const broken of [
    "| 0002 | Without the last bar | F0",
    "| 0002 | Two cells |",
    "| 2 | a | b |",
  ]) {
    const marked = problems({ ...BOTH, "docs/adr/README.md": index(ROW_1, broken) });
    assert.match(marked[0], /^docs\/adr\/README\.md:6: row not understood/, broken);
  }
});

test("a cut-off table or a row without the leading bar go red", () => {
  const cut = index(ROW_1, "", ROW_2);
  assert.match(
    problems({ ...BOTH, "docs/adr/README.md": cut })[0],
    /^docs\/adr\/README\.md:7: row outside the table/,
  );
  // Even if the file of the row that is not seen does not exist: the row is flagged on its own.
  const withoutPipe = index(ROW_1, ROW_2, "0003 | Fantasma | F0 · 3 |");
  assert.match(
    problems({ ...BOTH, "docs/adr/README.md": withoutPipe })[0],
    /^docs\/adr\/README\.md:7: row outside the table/,
  );
});

test("with no table, no header or no rows it never comes out green", () => {
  const cases = [
    ["# Decisions\n", /no table of decisions/],
    [[ROW_1, ROW_2, ""].join("\n"), /does not start with its header/],
    [index(), /no row/],
  ];
  for (const [readme, expected] of cases) {
    assert.match(problems({ ...BOTH, "docs/adr/README.md": readme })[0], expected, readme);
  }
});

test("an index or a folder that cannot be read go red", () => {
  assert.match(problems(BOTH)[0], /the index could not be looked at: ENOENT/);
  // The index is a folder: it fails for root too, unlike taking its permission away.
  assert.match(
    problems({ ...BOTH, "docs/adr/README.md/x": "" })[0],
    /the index could not be looked at: EISDIR/,
  );
  assert.match(problems({ "other.txt": "" })[0], /the index could not be looked at: ENOENT/);
  assert.ok(
    problems({ "docs/adr/README.md": index(ROW_1) }).includes(
      "docs/adr/README.md:1: no ADR was found in docs/adr",
    ),
  );
});

test("a file with another name in the folder goes red", () => {
  const files = {
    ...BOTH,
    "docs/adr/draft.md": "x",
    "docs/adr/README.md": index(ROW_1, ROW_2),
  };
  assert.deepEqual(problems(files), ["docs/adr/draft.md:1: is not named `NNNN-topic.md`"]);
});

test("the script exits with 1 and names the file; in green it says how much it looked at", () => {
  const wrong = spawnSync(process.execPath, [SCRIPT], {
    cwd: repo({ ...BOTH, "docs/adr/README.md": index(ROW_1) }),
    encoding: "utf8",
  });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /docs\/adr\/0002-another\.md:1: has no row/);
  const ok = spawnSync(process.execPath, [SCRIPT], {
    cwd: repo({ ...BOTH, "docs/adr/README.md": index(ROW_1, ROW_2) }),
    encoding: "utf8",
  });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /2 files and 2 rows/);
});
