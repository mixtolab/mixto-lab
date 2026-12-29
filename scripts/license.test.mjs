import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The repo is Apache-2.0: a new package that does not declare it would be published without a license. */
test("every package.json of the repo declares the Apache-2.0 license", () => {
  const files = execFileSync("git", ["ls-files", "-z", "package.json", "*/package.json"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  assert.ok(files.length > 1, "the packages were not found");
  const without = files.filter(
    (file) => JSON.parse(readFileSync(`${ROOT}/${file}`, "utf8")).license !== "Apache-2.0",
  );
  assert.deepEqual(without, []);
});
