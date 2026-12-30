// How CI starts the services of the tests (ADR 0316), with a docker that does what each case says.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./ci-services.sh", import.meta.url));
const folders = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A machine whose docker exits with each of these codes, one per call, and notes how it was called. */
function machine(...codes) {
  const folder = mkdtempSync(join(tmpdir(), "ci-services-"));
  folders.push(folder);
  const docker = join(folder, "docker");
  writeFileSync(join(folder, "codes"), `${codes.join("\n")}\n`);
  writeFileSync(join(folder, "calls"), "");
  writeFileSync(
    docker,
    `#!/bin/sh
echo "$@" >> "${folder}/calls"
exit "$(sed -n "$(wc -l < "${folder}/calls" | tr -d ' ')p" "${folder}/codes")"
`,
  );
  chmodSync(docker, 0o755);
  const run = (...args) =>
    spawnSync("sh", [SCRIPT, ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${folder}:${process.env.PATH}`, RUNNER_TEMP: folder },
    });
  return { run, calls: () => readFileSync(join(folder, "calls"), "utf8").trim().split("\n") };
}

describe("the services of the tests in CI", () => {
  it("starting does not wait, and waiting ends well when they are up", () => {
    const { run, calls } = machine(0, 0);
    assert.equal(run("start", "postgres", "redis").status, 0);
    const waited = run("wait");
    assert.equal(waited.status, 0, waited.stderr);
    assert.equal(calls().length, 2);
    for (const call of calls()) assert.match(call, / up --detach --wait .*postgres redis$/);
  });

  it("with no names, all of them are asked for", () => {
    const { run, calls } = machine(0, 0);
    run("start");
    assert.equal(run("wait").status, 0);
    assert.match(calls()[0], /--quiet-pull$/);
  });

  it("one that did not arrive is tried once more", () => {
    const { run } = machine(1, 0);
    run("start");
    assert.equal(run("wait").status, 0);
  });

  it("if they do not start, the job fails", () => {
    const { run, calls } = machine(1, 1);
    run("start");
    assert.notEqual(run("wait").status, 0);
    assert.equal(calls().length, 2);
  });

  it("waiting for what nobody started, or asking for something else, is an error", () => {
    const { run } = machine();
    const waited = run("wait");
    assert.equal(waited.status, 1);
    assert.match(waited.stderr, /Nobody started the services/);
    const other = run("other");
    assert.equal(other.status, 2);
    assert.match(other.stderr, /^Usage: /);
  });
});
