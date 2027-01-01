import assert from "node:assert/strict";
import { test } from "node:test";
import { appFiles, wholeAppTests } from "./whole-app-tests.mjs";

test("a test reads the whole app by itself or through a helper that is only for tests", () => {
  const files = new Map([
    ["src/rules.test.ts", 'import { readdirSync } from "node:fs";'],
    ["src/api/routes.test.ts", 'import { all } from "./test-routes";\nimport { a } from "./a";'],
    ["src/api/test-routes.ts", 'import { walk } from "../testing/walk";'],
    ["src/testing/walk.ts", 'import { readdir } from "node:fs/promises";'],
    // The app also goes through folders, and whoever tests it does not read the app.
    ["src/api/disk.ts", 'import { readdir } from "node:fs/promises";'],
    ["src/api/disk.test.ts", 'import { list } from "./disk";'],
    ["src/api/a.test.ts", 'import { a } from "./a";'],
    ["src/api/a.ts", "export const a = 1;"],
  ]);
  assert.deepEqual(wholeAppTests(files), ["src/api/routes.test.ts", "src/rules.test.ts"]);
});

test("helpers that bring each other in do not leave it going round", () => {
  const files = new Map([
    ["src/a.test.ts", 'import { one } from "./test-one";'],
    ["src/test-one.ts", 'import { two } from "./test-two";'],
    ["src/test-two.ts", 'import { one } from "./test-one";'],
  ]);
  assert.deepEqual(wholeAppTests(files), []);
});

test("those of this app are found, also the one of the permissions of each route", () => {
  const found = wholeAppTests(appFiles());
  for (const path of [
    "src/app/api/permisos.test.ts",
    "src/server/connection-boundary.test.ts",
    "src/ui-rules.test.ts",
    "src/lib/theme-tailwind.test.ts",
  ]) {
    assert.ok(found.includes(path), `${path} is missing`);
  }
});
