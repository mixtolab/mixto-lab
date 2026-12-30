// The test gate from start to end (ADR 0119): the ways of turning off, weakening or removing a test, and
// what is declared.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  block,
  buildPr,
  git,
  green,
  ONLY,
  red,
  runCommand,
  SKIPS,
  SUM_TEST,
  SUPPRESSES,
  write,
} from "./compuerta/testing/gate.mjs";

describe("the rules, one by one", { concurrency: 4 }, () => {
  it("adding a skip to a test is red, and cannot be declared", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace('it("adds with zero"', `it.${SKIPS}("adds with zero"`),
      ),
    );
    const r = await runCommand(repo, {
      body: block("afloja: packages/one/src/add.test.ts | I want it that way"),
    });
    red(r, /adds a mark that skips/);
  });

  it("isolating a test with the only-this-one mark is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace('it("adds two numbers"', `it.${ONLY}("adds two numbers"`),
      ),
    );
    red(await runCommand(repo), /adds a mark that skips/);
  });

  it("a new test with no assertion is red even if the PR touches its own configuration", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/empty.test.ts",
        'import { it } from "vitest";\nit("checks nothing", () => {});\n',
      );
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", expect: { requireAssertions: false } } };\n',
      );
    });
    const r = await runCommand(repo, {
      body: block("config: packages/one/vitest.config.ts | I changed it on purpose"),
    });
    red(r, /Test with no assertion at all/);
  });

  it("a test that skips itself from inside, with no mark in the text, is red on the run", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/inside.test.ts",
        // The method's name is built at run time: no line carries the mark written out, so only the
        // run can see it.
        `import { it } from "vitest";\nit("skips itself", (context) => {\n  context[["sk", "ip"].join("")]();\n});\n`,
      ),
    );
    const r = await runCommand(repo);
    red(r, /Skipped or pending test/);
    assert.doesNotMatch(r.output, /adds a mark/);
  });

  it("removing assertions from a test that existed has to be declared, and declared gives green", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.test.ts",
        // The second test compares twice; now once.
        SUM_TEST.replace("    expect(add(0, 5)).toBe(5);\n", ""),
      ),
    );
    const r = await runCommand(repo);
    red(r, /afloja: packages\/one\/src\/add\.test\.ts \| /);
    const said = await runCommand(repo, {
      body: block("afloja: packages/one/src/add.test.ts | it was a repeated check"),
    });
    green(said);
    assert.match(said.output, /DECLARES 1 change/);
  });

  it("deleting a test file is red: main puts it back and the PR does not bring it", async () => {
    const repo = buildPr((r) => rmSync(join(r, "packages/one/src/subtract.test.ts")));
    const r = await runCommand(repo);
    red(r, /A test of main disappears|quita: /);
    const said = await runCommand(repo, {
      body: block(
        "quita: packages/one/src/subtract.test.ts :: subtracts two numbers | subtraction no longer exists",
      ),
    });
    green(said);
  });

  it("renaming a test so that it does not run leaves main's one without its pair", async () => {
    const repo = buildPr((r) => {
      git(r, "mv", "packages/one/src/subtract.test.ts", "packages/one/src/subtract.check.ts");
    });
    red(await runCommand(repo), /A test of main disappears|quita: /);
  });

  it("excluding files from the vitest configuration shows as tests that disappear", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", exclude: ["**/subtract.test.ts", "node_modules/**"] } };\n',
      ),
    );
    const r = await runCommand(repo);
    red(r, /A test of main disappears|quita: /);
    assert.match(r.output, /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("raising the tests' timeout in the configuration asks for a declaration", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", testTimeout: 600000 } };\n',
      ),
    );
    red(await runCommand(repo), /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("changing the code's behaviour without touching the test gives red on the PR's tests", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b + 1;\n",
      ),
    );
    red(await runCommand(repo), /Fails: packages\/one\/src\/add\.test\.ts/);
  });

  it("changing the behaviour and the test at once: main's fails with the PR's code and it has to be declared", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b + 1;\n",
      );
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace("toBe(3)", "toBe(4)").replaceAll("toBe(5)", "toBe(6)"),
      );
    });
    const r = await runCommand(repo);
    red(r, /A test of main fails with the PR's code/);
    const said = await runCommand(repo, {
      body: block(
        "cambia-conducta: packages/one/src/add.test.ts :: add > adds two numbers | the addition now counts one more",
        "cambia-conducta: packages/one/src/add.test.ts :: add > adds with zero | the addition now counts one more",
      ),
    });
    green(said);
  });

  it("a declaration of a whole file covers all its tests", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b + 1;\n",
      );
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace("toBe(3)", "toBe(4)").replaceAll("toBe(5)", "toBe(6)"),
      );
    });
    green(
      await runCommand(repo, {
        body: block("cambia-conducta-archivo: packages/one/src/add.test.ts | the addition changed"),
      }),
    );
  });

  it("a declaration that matches nothing is red (nothing is declared in advance)", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, {
        body: block(
          "quita: packages/one/src/subtract.test.ts :: subtracts two numbers | just in case I need it",
        ),
      }),
      /Unused declaration/,
    );
  });

  it("a declaration with no reason or badly written is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, {
        body: block("quita: packages/one/src/subtract.test.ts :: subtracts two numbers | ok"),
      }),
      /no reason/,
    );
    red(await runCommand(repo, { body: block("whatever") }), /Badly written/);
  });

  it("adding a lint suppression asks for it to be declared", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        `// ${SUPPRESSES} lint/suspicious/noDebugger: test\nexport const add = (a: number, b: number): number => a + b;\n`,
      ),
    );
    red(await runCommand(repo), /supresion: packages\/one\/src\/add\.ts \| /);
  });
});
