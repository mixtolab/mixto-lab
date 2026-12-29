// The tests run on several machines at once (ADR 0301). What this file watches is that nothing is
// left out on the way: the parts add up to `pnpm test`, and `Pruebas`, the check that main requires,
// is green only if all of them are.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TURBO = join(ROOT, "node_modules", ".bin", "turbo");
const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");

/** The text of one job, up to the next one. */
function job(name) {
  const start = ci.indexOf(`\n  ${name}:\n`);
  assert.ok(start > 0, `ci.yml has no job ${name}`);
  const next = ci.slice(start + 1).search(/\n {2}[\w-]+:\n/);
  return next < 0 ? ci.slice(start) : ci.slice(start, start + 1 + next);
}

/** The script of the only `run: |` of a job. */
const scriptOf = (text) =>
  text
    .slice(text.indexOf("        run: |\n") + "        run: |\n".length)
    .split("\n")
    .map((line) => line.trim())
    .join("\n");

const commands = [...job("suite").matchAll(/^ {12}command: (.+)$/gm)].map((m) => m[1]);

/** The packages whose tests a turbo command runs. */
function packagesOf(args) {
  const out = execFileSync(TURBO, ["run", "test", ...args, "--dry=json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
  });
  return JSON.parse(out.slice(out.indexOf("{")))
    .tasks.filter((t) => t.task === "test" && t.command !== "<NONEXISTENT>")
    .map((t) => t.package);
}

describe("the parts of the suite add up to `pnpm test`", () => {
  it("each package runs in exactly one part", () => {
    assert.ok(existsSync(TURBO), "turbo is missing: run `pnpm install` before this test");
    const turbo = commands.filter((c) => c.startsWith("pnpm exec turbo run test "));
    assert.equal(turbo.length, 2);
    const parts = turbo.flatMap((c) =>
      packagesOf(c.slice("pnpm exec turbo run test ".length).split(" ")),
    );
    const all = packagesOf([]);
    assert.ok(all.length > 20, "turbo listed too few packages");
    assert.deepEqual(parts.sort(), all.sort());
  });

  it("the script tests are the same ones that `pnpm test` runs", () => {
    const { test } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
    const scripts = test.split(" && ")[0];
    assert.equal(test, `${scripts} && turbo run test`);
    assert.ok(commands.includes(`${scripts} && pnpm conformance:connectors`));
  });
});

describe("the walks run in parts", () => {
  it("each machine takes its share out of as many as there are", () => {
    const text = job("flows-part");
    const parts = JSON.parse(/^ {8}part: (\[.+\])$/m.exec(text)?.[1] ?? "[]");
    assert.ok(parts.length > 1);
    assert.deepEqual(
      parts,
      parts.map((_, i) => i + 1),
    );
    assert.match(
      text,
      /run: pnpm --filter @mixto\/web test:e2e --shard=\$\{\{ matrix\.part \}\}\/\$\{\{ strategy\.job-total \}\}$/m,
    );
  });

  it("`Flujos` waits for all of them and is green only if they are", () => {
    const text = job("flows");
    assert.match(text, /^ {4}name: Flujos$/m);
    assert.match(text, /^ {4}needs: flows-part$/m);
    assert.match(text, /^ {4}if: always\(\)$/m);
    const run = (FLOWS) =>
      spawnSync("bash", ["-e", "-c", scriptOf(text)], { env: { PATH: process.env.PATH, FLOWS } })
        .status;
    assert.equal(run("success"), 0);
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      assert.notEqual(run(result), 0, result);
    }
  });
});

describe("`Pruebas` is green only if everything is", () => {
  const text = job("test");
  const script = scriptOf(text);
  const run = (env) =>
    spawnSync("bash", ["-e", "-c", script], { env: { PATH: process.env.PATH, ...env } }).status;
  const green = {
    SUITE: "success",
    GATE_PART: "success",
    GATE: "success",
    GATE_EXPECTED: "success",
  };

  it("it waits for all of them, and always runs", () => {
    assert.match(text, /^ {4}name: Pruebas$/m);
    assert.match(text, /^ {4}needs: \[suite, gate-part, gate\]$/m);
    assert.match(text, /^ {4}if: always\(\)$/m);
  });

  it("anything that is not green makes it red", () => {
    assert.equal(run(green), 0);
    for (const name of ["SUITE", "GATE_PART", "GATE"]) {
      for (const result of ["failure", "cancelled", "skipped", ""]) {
        assert.notEqual(run({ ...green, [name]: result }), 0, `${name}=${result}`);
      }
    }
  });

  it("on a push to main the gate does not run, and the suite still counts", () => {
    const push = { ...green, GATE_PART: "skipped", GATE: "skipped", GATE_EXPECTED: "skipped" };
    assert.equal(run(push), 0);
    assert.notEqual(run({ ...push, SUITE: "failure" }), 0);
  });
});
