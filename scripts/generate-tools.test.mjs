// The agent tool folders that `generate-connectors.mjs` gathers (ADR 0262).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { findTools, TOOLS_DIR } from "./generate-connectors.mjs";

/** A fake app with these files inside `server/agent-tools/`. */
function app(t, files) {
  const root = mkdtempSync(join(tmpdir(), "tools-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of files) {
    const path = join(root, TOOLS_DIR, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  return root;
}

test("each folder with index.ts is a tool, in order; loose files are not", (t) => {
  const root = app(t, ["README.md", "b_two/index.ts", "a_one/index.ts", "a_one/index.test.ts"]);
  assert.deepEqual(findTools(root), ["a_one", "b_two"]);
});

test("a folder that only has tests and their support files is not a tool", (t) => {
  const root = app(t, [
    "a_one/index.ts",
    "b_two/index.test.ts",
    "b_two/testing/world.ts",
    "b_two/fixtures/data.json",
    "b_two/test-world.ts",
    // Helpers shared between tools.
    "testing/world.ts",
  ]);
  assert.deepEqual(findTools(root), ["a_one"]);
});

test("an empty folder is not a tool: git does not keep it", (t) => {
  const root = app(t, ["a_one/index.ts"]);
  mkdirSync(join(root, TOOLS_DIR, "b_two", "testing"), { recursive: true });
  assert.deepEqual(findTools(root), ["a_one"]);
});

test("a folder with code and without index.ts is an error that names it", (t) => {
  for (const files of [["a_one/tool.ts"], ["a_one/idnex.ts", "a_one/index.test.ts"]]) {
    assert.throws(() => findTools(app(t, files)), /a_one: index\.ts is missing/);
  }
});

test("a folder that is not named like a tool is an error", (t) => {
  assert.throws(() => findTools(app(t, ["Bad-Folder/index.test.ts"])), /Bad-Folder/);
});
