// The tests' real services are named in five places, and none can read the others:
// the gate runs alone, taken from main (ADR 0119); the suites are TypeScript of a package;
// `ci.yml`, `turbo.json` and `.github/test-services.yaml` are not code. Here it is checked that they say the same.
//
// With SQL Server two of them drifted apart: the gate did not know the service `ci.yml` already required, and
// `turbo.json` did not hand over its variable, so its tests were skipped without notice.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  KNOWN_TEST_SERVICES,
  PG17_TEST_VARIABLES,
  REQUIRE_SERVICES_VARIABLE,
  S3_TEST_VARIABLES,
} from "../packages/connectors/src/testing/services-env.ts";
import {
  address,
  JOINING_NEEDS_SERVICES,
  LIST_VARIABLE,
  requiredList,
  SERVICIOS,
} from "./compuerta/servicios.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TURBO = join(ROOT, "node_modules", ".bin", "turbo");
const EXPECTED_NAMES = Object.keys(SERVICIOS).sort();
const EXPECTED_VARIABLES = Object.values(SERVICIOS).flat();

/**
 * The jobs of `ci.yml`: their text and the variables of their `env`. It is read by indentation, which is what
 * the repo's format fixes; if it changed, the gate's job would not show up and the test fails.
 */
function ciJobs() {
  const lines = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8").split("\n");
  const jobs = [];
  // `env: &name` names a block and `env: *name` uses it again (ADR 0301).
  const named = new Map();
  let job;
  let inEnv = false;
  for (const line of lines.slice(lines.indexOf("jobs:") + 1)) {
    const name = /^ {2}([\w-]+):$/.exec(line)?.[1];
    if (name !== undefined) {
      job = { name, text: "", env: {} };
      jobs.push(job);
      inEnv = false;
      continue;
    }
    if (job === undefined) continue;
    job.text += `${line}\n`;
    if (/^ {4}\S/.test(line)) {
      const block = /^ {4}env:(?: ([&*])([\w-]+))?$/.exec(line);
      inEnv = block !== null && block[1] !== "*";
      if (block?.[1] === "&") named.set(block[2], job.env);
      if (block?.[1] === "*") job.env = named.get(block[2]);
    }
    const variable = inEnv ? /^ {6}(\w+): (.+)$/.exec(line) : null;
    if (variable !== null) job.env[variable[1]] = variable[2].replace(/^"(.*)"$/, "$1");
  }
  return jobs;
}

/** The services of `.github/test-services.yaml`: name → its text. By indentation, like the jobs. */
function startedServices() {
  const text = readFileSync(join(ROOT, ".github/test-services.yaml"), "utf8");
  const blocks = text.slice(text.indexOf("\nservices:\n") + 1).split(/^ {2}(?=[\w-]+:$)/m);
  return new Map(blocks.slice(1).map((block) => [block.slice(0, block.indexOf(":")), block]));
}

describe("the test services are called the same everywhere", () => {
  it("the gate requires the same ones the suites know, with the same variables", () => {
    assert.equal(LIST_VARIABLE, REQUIRE_SERVICES_VARIABLE);
    assert.deepEqual(EXPECTED_NAMES, [...KNOWN_TEST_SERVICES].sort());
    assert.deepEqual(SERVICIOS.s3, [...S3_TEST_VARIABLES]);
    assert.deepEqual(SERVICIOS.pg17, [...PG17_TEST_VARIABLES]);
  });

  it("the ci.yml jobs that run the tests require them all and give their variables", () => {
    const withTests = ciJobs().filter((t) => /lanzador\.sh|matrix\.command/.test(t.text));
    assert.deepEqual(
      withTests.map((t) => t.name),
      ["suite", "gate-part", "test"],
      "I did not find in ci.yml the jobs that run the tests",
    );
    for (const { name, env } of withTests) {
      assert.deepEqual([...requiredList(env)].sort(), EXPECTED_NAMES, name);
      assert.deepEqual(
        EXPECTED_VARIABLES.filter((variable) => (env[variable] ?? "") === ""),
        [],
        `the job ${name} is missing these variables`,
      );
    }
  });

  it("the file CI starts them from has them all, each with a pinned image and a check", () => {
    const services = startedServices();
    assert.deepEqual([...services.keys()].sort(), EXPECTED_NAMES);
    for (const [name, text] of services) {
      const image = /^ {4}image: (\S+)$/m.exec(text)?.[1] ?? "";
      assert.match(image, /:[^:/]*\d[^:/]*$/, `${name}: ${image} is not pinned`);
      assert.match(
        text,
        /^ {4}healthcheck:\n {6}<<: \*check\n {6}test:\s+\[\s*"CMD-SHELL",\s+".+"/m,
        name,
      );
    }
  });

  it("each job starts the services it requires, and waits for them before its tests", () => {
    const commands = {
      suite: "{ matrix.command }}",
      "gate-part": 'sh "$RUNNER_TEMP/lanzador.sh"',
      test: 'sh "$RUNNER_TEMP/lanzador.sh"',
      "flows-part": "test:e2e --shard",
    };
    const demanding = ciJobs().filter((t) => LIST_VARIABLE in t.env);
    assert.deepEqual(demanding.map((t) => t.name).sort(), Object.keys(commands).sort());
    for (const { name, text, env } of demanding) {
      const [, listed] = /run: scripts\/ci-services\.sh start(.*)$/m.exec(text) ?? [];
      assert.notEqual(listed, undefined, `${name} does not start the services`);
      const started = listed === "" ? EXPECTED_NAMES : listed.trim().split(" ").sort();
      assert.deepEqual(started, [...requiredList(env)].sort(), name);
      const start = text.indexOf("ci-services.sh start");
      const wait = text.indexOf("run: scripts/ci-services.sh wait");
      assert.ok(start < wait && wait < text.indexOf(commands[name]), `${name} does not wait`);
    }
  });

  it("ci.yml finds in the gate the line that says that joining uses no service", () => {
    const line = /grep -qx '(.+)'; then$/m.exec(ciJobs().find((t) => t.name === "test").text)?.[1];
    const gate = readFileSync(join(ROOT, "scripts/compuerta/servicios.mjs"), "utf8");
    assert.ok(gate.split("\n").includes(line), line);
    assert.equal(JOINING_NEEDS_SERVICES, false);
  });

  it("no other ci.yml job requires a service that does not exist", () => {
    const demanding = ciJobs().filter((t) => LIST_VARIABLE in t.env);
    assert.ok(demanding.length > 1, "I did not find in ci.yml the jobs that require services");
    for (const { name, env } of demanding) {
      const unknownOnes = [...requiredList(env)].filter((service) => !(service in SERVICIOS));
      assert.deepEqual(unknownOnes, [], `the job ${name} requires services that do not exist`);
    }
  });

  it("turbo hands its variables to each package's tests", () => {
    // Measured with real turbo and not by reading `turbo.json`: that way wildcards count, and the
    // `turbo.json` of a package that changes its own.
    assert.ok(existsSync(TURBO), "turbo is missing: run `pnpm install` before this test");
    const requested = [...EXPECTED_VARIABLES, LIST_VARIABLE];
    const output = execFileSync(TURBO, ["run", "test", "--dry=json"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...Object.fromEntries(requested.map((variable) => [variable, "x"])),
        TURBO_TELEMETRY_DISABLED: "1",
      },
    });
    const tests = JSON.parse(output.slice(output.indexOf("{"))).tasks.filter(
      (taskDefinition) =>
        taskDefinition.task === "test" && taskDefinition.command !== "<NONEXISTENT>",
    );
    assert.ok(tests.length > 0, "I did not find any package with tests");
    for (const { package: pkg, environmentVariables } of tests) {
      const delivered = new Set(
        (environmentVariables.passthrough ?? []).map((pair) => pair.slice(0, pair.indexOf("="))),
      );
      assert.deepEqual(
        requested.filter((variable) => !delivered.has(variable)),
        [],
        `turbo does not hand these variables to the tests of ${pkg}`,
      );
    }
  });
});

describe("where the gate calls to know whether a service is there", () => {
  it("with no port written, its protocol's goes", () => {
    const ports = {
      postgres: 5432,
      postgresql: 5432,
      redis: 6379,
      rediss: 6379,
      mysql: 3306,
      sqlserver: 1433,
      mongodb: 27017,
    };
    for (const [protocol, port] of Object.entries(ports)) {
      assert.deepEqual(address(`${protocol}://u:p@server`), { host: "server", port });
    }
    assert.deepEqual(address("sqlserver://u:p@server:15"), { host: "server", port: 15 });
  });

  it("for a protocol it does not know it does not assume the port", () => {
    assert.throws(() => address("oracle://u:p@server"), /does not state the port/);
    assert.deepEqual(address("oracle://u:p@server:15"), { host: "server", port: 15 });
  });
});
