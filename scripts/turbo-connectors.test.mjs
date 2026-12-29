// The app no longer declares the connectors in its package.json, so turbo does not see them as
// its dependency (ADR 0081). Two things have to stay true, and here they are measured with
// real turbo (`--dry=json`, which works out the plan and the hashes without running anything) on a copy
// of the repo's files:
//
// 1. A change in a connector, or in any package of the repo a connector may use, changes
//    the hash of the app's `build`, test and `typecheck`. If not, turbo would accept a stored
//    result that no longer corresponds.
// 2. The connector registry is generated again on every turbo run, also when the
//    task hits the cache and its script does not run: an uncached task that the three
//    depend on does it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const { findConnectors } = createRequire(import.meta.url)("./connectors-installed.cjs");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TURBO = join(ROOT, "node_modules", ".bin", "turbo");
const APP = "@mixto/web";
const TASKS = ["build", "test", "typecheck"];
const GENERATE = `${APP}#conectores`;

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** The repo's files that git knows or does not ignore: what there is in a clean copy. */
function repoFiles() {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(ROOT, file)));
}

/** Turbo's plan for the app's tasks at `root`: `{ task: { hash, dependencies, ... } }`. */
function plan(root) {
  const out = execFileSync(TURBO, ["run", ...TASKS, `--filter=${APP}`, "--dry=json"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
  });
  const tasks = JSON.parse(out.slice(out.indexOf("{"))).tasks;
  return Object.fromEntries(tasks.map((task) => [task.taskId, task]));
}

function hashes(root) {
  const tasks = plan(root);
  return Object.fromEntries(TASKS.map((task) => [task, tasks[`${APP}#${task}`]?.hash]));
}

/** Fails if any of the app's three tasks kept the same hash. */
function assertAllChanged(before, after, what) {
  for (const task of TASKS) {
    assert.ok(after[task], `turbo did not give the hash of ${task}`);
    assert.notEqual(
      after[task],
      before[task],
      `${what}: the hash of the app's ${task} did not change`,
    );
  }
}

describe("turbo and the app's connectors", () => {
  let copy = "";

  before(() => {
    assert.ok(existsSync(TURBO), "turbo is missing: run `pnpm install` before this test");
    copy = mkdtempSync(join(tmpdir(), "mixto-turbo-connectors-"));
    for (const file of repoFiles()) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      cpSync(join(ROOT, file), join(copy, file));
    }
  });

  after(() => {
    if (copy !== "") rmSync(copy, { recursive: true, force: true });
  });

  it("the registry is generated on every run, even if build, test or typecheck hit the cache", () => {
    const tasks = plan(copy);
    const generate = tasks[GENERATE];
    assert.ok(generate, `the task ${GENERATE} does not exist`);
    assert.equal(
      generate.resolvedTaskDefinition.cache,
      false,
      `${GENERATE} cannot go with the cache`,
    );
    assert.match(
      readJson(join(copy, "apps/web/package.json")).scripts.conectores,
      /generate-connectors\.mjs/,
    );
    const rootTasks = readJson(join(copy, "turbo.json")).tasks;
    for (const name of TASKS) {
      const task = tasks[`${APP}#${name}`];
      assert.ok(
        task.dependencies.includes(GENERATE),
        `the app's ${name} does not depend on ${GENERATE}`,
      );
      // What the app adds does not take away what the root already asked for.
      for (const wanted of rootTasks[name].dependsOn ?? []) {
        assert.ok(
          task.resolvedTaskDefinition.dependsOn.includes(wanted),
          `the app's ${name} lost "${wanted}" from the root`,
        );
      }
      for (const key of ["outputs", "passThroughEnv"]) {
        assert.deepEqual(
          [...(task.resolvedTaskDefinition[key] ?? [])].sort(),
          [...(rootTasks[name][key] ?? [])].sort(),
          `the app's ${name} changed "${key}" from the root`,
        );
      }
    }
  });

  it("changing a connector's code changes the app's hash", () => {
    const connector = findConnectors(copy)[0];
    assert.ok(connector, "there are no connectors");
    const before = hashes(copy);
    appendFileSync(join(copy, connector.dir, connector.entry), "\n// a change\n");
    assertAllChanged(before, hashes(copy), `${connector.dir}/${connector.entry} changed`);
  });

  it("changing the rule or the generator changes the app's hash", () => {
    for (const file of [
      ".pnpmfile.cjs",
      "scripts/connectors-installed.cjs",
      "scripts/generate-connectors.mjs",
      "scripts/compuerta/lado-de-pruebas.mjs",
      "deploy/direct-call.mjs",
    ]) {
      const before = hashes(copy);
      appendFileSync(join(copy, file), "\n// a change\n");
      assertAllChanged(before, hashes(copy), `${file} changed`);
    }
  });

  it("adding a connector changes the app's hash", () => {
    const before = hashes(copy);
    const dir = join(copy, "packages", "connector-invented");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "@mixto/connector-invented",
        exports: { ".": "./src/index.ts" },
        mixto: { factory: "createInventedConnector" },
      }),
    );
    assertAllChanged(before, hashes(copy), "packages/connector-invented was added");
  });

  it("changing a repo package that only a connector uses changes the app's hash", () => {
    // A package the app does not declare: turbo does not see it as its dependency, but its code goes
    // into the app through the connector that uses it.
    const shared = join(copy, "packages", "invented-package");
    mkdirSync(join(shared, "src"), { recursive: true });
    writeFileSync(join(shared, "src", "index.ts"), "export const value = 1;\n");
    writeFileSync(
      join(shared, "package.json"),
      JSON.stringify({ name: "@mixto/invented-package", exports: { ".": "./src/index.ts" } }),
    );
    const connector = findConnectors(copy)[0];
    const manifest = join(copy, connector.dir, "package.json");
    const pkg = readJson(manifest);
    pkg.dependencies = { ...pkg.dependencies, "@mixto/invented-package": "workspace:*" };
    writeFileSync(manifest, JSON.stringify(pkg, null, 2));
    const app = readJson(join(copy, "apps/web/package.json"));
    assert.equal(app.dependencies["@mixto/invented-package"], undefined);

    const before = hashes(copy);
    writeFileSync(join(shared, "src", "index.ts"), "export const value = 2;\n");
    assertAllChanged(before, hashes(copy), "a package only a connector uses changed");
  });
});
