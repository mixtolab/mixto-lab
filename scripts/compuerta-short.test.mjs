// The short check of the gate (ADR 0327), from start to end: it asks for the same declarations as the
// whole gate, never reads as the gate's result, and does not skip for a missing service.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  block,
  buildPr,
  count,
  environment,
  green,
  red,
  runCommand,
  SUBTRACT_TEST,
  write,
} from "./compuerta/testing/gate.mjs";

const short = (repo, options = {}) => runCommand(repo, { ...options, extra: ["--short"] });

/** The lines the gate offers to paste. */
const offered = (r) =>
  r.output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[a-z-]+: .*\| <reason>$/.test(line))
    .sort();

/** A change of behaviour with its test changed along, and one datum less for an untouched test. */
const changesBehaviour = () =>
  buildPr((r) => {
    write(
      r,
      "packages/one/src/subtract.ts",
      "export const subtract = (a: number, b: number): number => b - a;\n",
    );
    write(r, "packages/one/src/subtract.test.ts", SUBTRACT_TEST.replace("toBe(3)", "toBe(-3)"));
    write(r, "packages/one/src/kinds.ts", 'export const KINDS = ["a", "b"];\n');
  });

const DECLARED = block(
  "cambia-conducta: packages/one/src/subtract.test.ts :: subtracts two numbers | the order is the other",
  "quita: packages/one/src/kinds.test.ts :: kind c is text | that kind is gone",
);

describe("the short check", () => {
  it("offers the same lines as the whole gate, as a possible bug first", async () => {
    const repo = changesBehaviour();
    const whole = await runCommand(repo);
    const quick = await short(repo);
    red(quick, /POSSIBLE BUG: [^\n]*A test of main fails/);
    assert.equal(offered(quick).length, 2, count(quick));
    assert.deepEqual(offered(quick), offered(whole), count(quick));
    assert.match(quick.output, /SHORT CHECK RESULT: NOT READY TO PUSH/);
    assert.doesNotMatch(quick.output, /GATE RESULT/);
  });

  it("with everything declared, says what it did not look at and gives no green", async () => {
    const r = await short(changesBehaviour(), { body: DECLARED });
    green(r);
    assert.match(r.output, /Not looked at, and CI does/);
    assert.match(r.output, /SHORT CHECK RESULT: NOTHING TO SETTLE IN WHAT IT LOOKED AT/);
    assert.doesNotMatch(r.output, /GATE RESULT|GREEN/);
  });

  it("flags a declaration that is left over", async () => {
    const body = DECLARED.replace(
      "\n```\n",
      "\nconfig: packages/one/vitest.config.ts | nothing changes it\n```\n",
    );
    red(await short(changesBehaviour(), { body }), /Unused declaration[^\n]*config/);
  });

  it("does not run the tests the PR leaves alone", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a - b;\n",
      ),
    );
    red(await runCommand(repo), /Fails: packages\/one\/src\/add\.test\.ts/);
    green(await short(repo));
  });

  it("runs without a service its tests do not use, and does not start without one they use", async () => {
    const without = { TEST_REDIS_URL: "" };
    green(await short(changesBehaviour(), { body: DECLARED, env: without }));
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/cache.test.ts",
        'import { expect, it } from "vitest";\n\nit("has the cache", () => {\n  expect(process.env.TEST_REDIS_URL).toBeTruthy();\n});\n',
      ),
    );
    const r = await short(repo, { env: without });
    red(r, /Service redis is missing TEST_REDIS_URL/);
    assert.match(r.output, /Nothing ran/);
    assert.ok(environment.TEST_REDIS_URL, "the other tests keep their service");
  });
});
