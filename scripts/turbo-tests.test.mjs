// No turbo task is stored in its cache (ADR 0165).
//
// Turbo repeats a task's result as long as its declared inputs do not change, and no
// task of the repo reads only those:
// - a test can read any file, with a path it builds while running;
// - `tsc`, and with it `typecheck` and the app's `next build`, reads the root `tsconfig.base.json`,
//   which no package declares (review: with a stricter base, `typecheck` came out
//   green from the cache and run for real gave red).
// With the cache, a change in what the task reads and nobody declared comes out green without the task running.
// That is why no task uses the cache, and not only `test`: a cached task that runs tests and
// reaches `pnpm test` through a `dependsOn` would also come out green without running.
//
// Here it is measured with real turbo (`--dry=json`, which resolves the configuration without running anything),
// and not by reading `turbo.json`: that way the `turbo.json` of a package that turns it back
// on is also seen, and a `package#task` entry in the root one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TURBO = join(ROOT, "node_modules", ".bin", "turbo");
/** The package folders, the same as `pnpm-workspace.yaml`'s. */
const PACKAGES = ["apps/*/package.json", "packages/*/package.json"];

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** The `package.json` of the repo's packages. */
function packages() {
  return globSync(PACKAGES, { cwd: ROOT }).map((file) => readJson(join(ROOT, file)));
}

/**
 * Each task turbo knows how to run: the ones named by the root `turbo.json` (also as
 * `package#task`) and each package's. A task that is in no `turbo.json`, turbo does not
 * run it (`turbo run test:e2e` fails: "Could not find task").
 */
function turboTasks() {
  // Turbo also reads `turbo.jsonc`, and this list would not see a new task declared only there.
  const jsonc = globSync(
    ["turbo.jsonc", ...PACKAGES.map((pattern) => pattern.replace("package.json", "turbo.jsonc"))],
    { cwd: ROOT },
  );
  assert.deepEqual(jsonc, [], "turbo's configuration goes in turbo.json, not in turbo.jsonc");
  const files = [
    "turbo.json",
    ...globSync(
      PACKAGES.map((pattern) => pattern.replace("package.json", "turbo.json")),
      { cwd: ROOT },
    ),
  ];
  const names = new Set();
  for (const file of files) {
    for (const key of Object.keys(readJson(join(ROOT, file)).tasks ?? {})) {
      names.add(key.includes("#") ? key.slice(key.indexOf("#") + 1) : key);
    }
  }
  return [...names].sort();
}

/** Turbo's plan for `tasks`, without running anything: the tasks that have a command. */
function plan(tasks) {
  assert.ok(existsSync(TURBO), "turbo is missing: run `pnpm install` before this test");
  const out = execFileSync(TURBO, ["run", ...tasks, "--dry=json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
  });
  return JSON.parse(out.slice(out.indexOf("{"))).tasks.filter(
    (task) => task.command !== "<NONEXISTENT>",
  );
}

describe("turbo and the tests", () => {
  it("pnpm test runs the package tests with the `test` task", () => {
    // If `pnpm test` comes to ask turbo for another task, it has to be in a `turbo.json` and the
    // test below looks at it; this one makes it visible.
    const script = readJson(join(ROOT, "package.json")).scripts.test;
    const turbo = script
      .split("&&")
      .map((part) => part.trim())
      .filter((part) => /\bturbo\b/.test(part));
    assert.deepEqual(turbo, ["turbo run test"]);
  });

  it("no turbo task uses the cache", () => {
    const names = turboTasks();
    for (const name of ["test", "typecheck", "build"]) {
      assert.ok(names.includes(name), `I did not find the task \`${name}\` in any turbo.json`);
    }
    const tasks = plan(names);
    // If the plan does not bring each package with each of those scripts, what follows would not have
    // looked at it.
    for (const name of names) {
      const expected = packages()
        .filter((pkg) => pkg.scripts?.[name] !== undefined)
        .map((pkg) => pkg.name)
        .sort();
      const found = tasks
        .filter((task) => task.task === name)
        .map((task) => task.package)
        .sort();
      assert.deepEqual(found, expected, `turbo's plan does not bring all the \`${name}\` tasks`);
    }
    assert.ok(
      tasks.some((task) => task.task === "test"),
      "I did not find any package with tests",
    );
    const cached = tasks
      .filter((task) => task.resolvedTaskDefinition.cache !== false)
      .map((task) => task.taskId)
      .sort();
    assert.deepEqual(cached, [], 'these tasks use the cache: they are missing "cache": false');
  });
});
