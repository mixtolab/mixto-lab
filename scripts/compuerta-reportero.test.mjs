// The gate's reporter (`compuerta/reportero.mjs`): what a test writes with `console` has to stay in
// vitest's output, which is what the gate keeps of a package that fails. With the JSON report alone, it was lost.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const VITEST = fileURLToPath(new URL("../node_modules/.bin/vitest", import.meta.url));
const REPORTER = fileURLToPath(new URL("./compuerta/reportero.mjs", import.meta.url));

const folders = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** Runs `testSource` as the gate does: the JSON report to a file and this reporter. */
function runCommand(testSource) {
  const folder = mkdtempSync(join(tmpdir(), "reporter-test-"));
  folders.push(folder);
  writeFileSync(join(folder, "notice.test.js"), testSource);
  return spawnSync(
    VITEST,
    [
      "run",
      "--root",
      folder,
      "--globals",
      "--reporter=json",
      `--reporter=${REPORTER}`,
      `--outputFile=${join(folder, "report.json")}`,
    ],
    { cwd: folder, encoding: "utf8", env: { ...process.env, COMPUERTA_REPORTE: "" } },
  );
}

describe("the gate's reporter", () => {
  it("what a failing test writes to the console stays in vitest's output", () => {
    const run = runCommand(`describe("a group", () => {
  afterEach(() => console.error("notice on cleaning up"));
  it("fails", () => {
    onTestFailed(() => console.error("notice on failing"));
    console.log("loose datum");
    expect(1).toBe(2);
  });
});
`);
    assert.equal(run.status, 1, run.stderr);
    for (const [output, text] of [
      [run.stderr, "notice on failing"],
      [run.stderr, "notice on cleaning up"],
      [run.stdout, "loose datum"],
    ]) {
      assert.match(output, new RegExp(`\\[a group > fails\\] ${text}`));
    }
  });

  it("an error that belongs to no test stays at the end of the output, with its file", () => {
    // The test passes and vitest exits with 1: without this, why was not said anywhere.
    const run = runCommand(`it("passes", async () => {
  void Promise.reject(new Error("a promise nobody caught"));
  void Promise.reject(new Error("broken\\n  into two lines"));
  void Promise.reject(new Error("very long " + "x".repeat(2000)));
  void Promise.reject("only a text");
  void Promise.reject({ code: 5 });
  await new Promise((ready) => setTimeout(ready, 50));
});
`);
    assert.equal(run.status, 1, run.stderr);
    // The gate shows the end of the output: all of them have to be there, one line each.
    const final = run.stderr.slice(-1200);
    for (const line of [
      /^Stray error in notice\.test\.js: Error: a promise nobody caught$/m,
      /^Stray error in notice\.test\.js: Error: broken into two lines$/m,
      /^Stray error in notice\.test\.js: Error: very long x+$/m,
      /^Stray error: what was thrown is 'only a text'$/m,
      /^Stray error in notice\.test\.js: what was thrown is \{ code: 5 \}$/m,
    ]) {
      assert.match(final, line);
    }
  });
});
