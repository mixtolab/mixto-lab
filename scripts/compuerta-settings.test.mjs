// The test gate from start to end (ADR 0119): the ways of getting around it from the configuration, the
// helpers and the runs.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  block,
  buildPr,
  CONCURRENT,
  count,
  green,
  MAIN_FILES,
  mainWithWalks,
  RUNNING,
  red,
  runCommand,
  SKIPS,
  SUM_TEST,
  write,
} from "./compuerta/testing/gate.mjs";

describe("the rules, one by one", { concurrency: 4 }, () => {
  it("changing biome.json does not turn the lint off: it runs with main's", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "biome.json",
        JSON.stringify({ linter: { enabled: false }, formatter: { enabled: false } }),
      );
      write(r, "packages/one/src/debug.ts", "export function debug(): void {\n  debugger;\n}\n");
    });
    red(await runCommand(repo), /biome check with main's biome configuration/);
  });

  it("a nested biome configuration of the PR does not turn off its folder's lint either", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/biome.json",
        JSON.stringify({
          root: false,
          linter: { enabled: false },
          formatter: { enabled: false },
          assist: { enabled: false },
        }),
      );
      write(r, "packages/one/src/debug.ts", "export function debug(): void {\n  debugger;\n}\n");
    });
    red(await runCommand(repo), /biome check with main's biome configuration/);
  });

  it("a PR that edits the gate does not change the one that reviews it", async () => {
    const repo = buildPr((r) => {
      write(r, "scripts/compuerta/index.mjs", "process.exit(0);\n");
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace('it("adds with zero"', `it.${SKIPS}("adds with zero"`),
      );
    });
    red(await runCommand(repo), /adds a mark that skips/);
  });

  it("a weakened helper in another package does not hide that the code changed behaviour", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/testing/helper.ts",
        'import { expect } from "vitest";\n\nexport function check(): void {\n  expect(true).toBe(true);\n}\n',
      );
      write(
        r,
        "packages/one/src/double.ts",
        "export const double = (n: number): number => n * 3;\n",
      );
    });
    // The helper lives in `one` and a test of `two` uses it: without repeating the packages that depend
    // on `one`, `two`'s test with main's helper would not run.
    red(
      await runCommand(repo),
      /A test of main fails with the PR's code: packages\/two\/src\/uses\.test\.ts/,
    );
  });

  it("a configuration of the PR that covers up the change does not fool it: main's tests run with their own", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/subtract.ts",
        "export const subtract = (a: number, b: number): number => a - b - 1;\n",
      );
      write(
        r,
        "packages/one/src/cover.ts",
        'import { vi } from "vitest";\n\nvi.mock("./subtract", () => ({ subtract: (a: number, b: number) => a - b }));\n',
      );
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", setupFiles: ["./src/cover.ts"] } };\n',
      );
    });
    const r = await runCommand(repo);
    red(r, /A test of main fails with the PR's code: packages\/one\/src\/subtract\.test\.ts/);
    assert.match(r.output, /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("a hook of a test of main that fails with the PR's code is declared by its file", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/triple.ts",
        "export const triple = (n: number): number => n * 4;\n",
      );
      write(
        r,
        "packages/one/src/hook.test.ts",
        `import { beforeAll, expect, it } from "vitest";
import { triple } from "./triple";

beforeAll(() => {
  if (triple(1) !== 4) throw new Error("the triple is not the current one");
});

it("the triple of two", () => {
  expect(triple(2)).toBe(8);
});
`,
      );
    });
    const r = await runCommand(repo);
    red(r, /no longer loads, or one of its hooks fails/);
    assert.doesNotMatch(r.output, /cannot be declared\): packages\/one\/src\/hook/);
    green(
      await runCommand(repo, {
        body: block(
          "cambia-conducta-archivo: packages/one/src/hook.test.ts | the triple is now the quadruple",
        ),
      }),
    );
  });

  it("an uncaught error that leaves the tests green is not accepted", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/loose.test.ts",
        `import { expect, it } from "vitest";

it("passes", () => {
  expect(1).toBeGreaterThan(0);
  setTimeout(() => Promise.reject(new Error("nobody catches it")), 0);
});
`,
      ),
    );
    red(await runCommand(repo), /without a single failed test or file|Fails|did not load/);
  });

  it("a retry in the PR's configuration does not hide a failing test", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", retry: 3 } };\n',
      );
      write(
        r,
        "packages/one/src/flaky.test.ts",
        'import { expect, it } from "vitest";\n\nlet attempts = 0;\nit("on the third", () => {\n  attempts += 1;\n  expect(attempts).toBeGreaterThan(2);\n});\n',
      );
    });
    red(await runCommand(repo), /Fails: packages\/one\/src\/flaky\.test\.ts/);
  });

  it("isolating a test without writing the mark does not get through either: the run does not allow it", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/isolated.test.ts",
        `import { expect, it } from "vitest";

it[["on", "ly"].join("")]("alone", () => {
  expect(1).toBeGreaterThan(0);
});
`,
      ),
    );
    const r = await runCommand(repo);
    assert.equal(r.code, 1, count(r));
    assert.doesNotMatch(r.output, /adds a mark/);
  });

  it("a quoted key in the configuration does not pass for a connection reservation", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default {\n  test: {\n    environment: "node",\n    "testTimeout": 600000,\n  },\n};\n',
      ),
    );
    red(await runCommand(repo), /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("a connection reservation of a test file asks to declare nothing", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default {\n  test: {\n    environment: "node",\n    // Reservations.\n    "src/add.test.ts": 12,\n  },\n};\n',
      ),
    );
    const r = await runCommand(repo);
    assert.doesNotMatch(r.output, /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("a new vitest configuration in a package that did not have one is declared and repeats the package", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/three/vitest.config.ts",
        'export default { test: { environment: "node", testTimeout: 600000 } };\n',
      ),
    );
    const r = await runCommand(repo);
    red(r, /config: packages\/three\/vitest\.config\.ts \| /);
    assert.match(r.output, /A: 1 packages \(1 whole\)/);
  });

  it("a node:test test that skips itself, without the mark written out, is red on the run", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "scripts/saltada.test.mjs",
        `import assert from "node:assert/strict";
import { test } from "node:test";

test("skips itself", { ["sk" + "ip"]: true }, () => {
  assert.equal(1, 1);
});
`,
      ),
    );
    red(await runCommand(repo), /Skipped or pending node:test test/);
  });

  it("deleting a node:test test is red: main puts it back and the PR does not bring it", async () => {
    const repo = buildPr((r) => rmSync(join(r, "scripts/hello.test.mjs")));
    red(
      await runCommand(repo),
      /A test of main \(node:test\) disappears|quita: scripts\/hello\.test\.mjs/,
    );
  });

  it("main's tests that ask git for their files run in A, which brings its own git", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/repo.test.ts",
        `// It changes, and that is why A runs it with main's version.\n${MAIN_FILES["packages/one/src/repo.test.ts"]}`,
      ),
    );
    green(await runCommand(repo));
  });

  it("shrinking in the code the data a test of main walks makes it disappear, and it is declared", async () => {
    // The test is not touched: main's list has to come out of pure main, or the PR deletes it from
    // both lists at once.
    const repo = buildPr((r) =>
      write(r, "packages/one/src/kinds.ts", 'export const KINDS = ["a"];\n'),
    );
    const r = await runCommand(repo);
    red(r, /A test of main disappears: packages\/one\/src\/kinds\.test\.ts :: kind b is text/);
    const declaredValue = await runCommand(repo, {
      body: block(
        "quita: packages/one/src/kinds.test.ts :: kind b is text | kind b no longer exists",
        "quita: packages/one/src/kinds.test.ts :: kind c is text | kind c no longer exists",
      ),
    });
    green(declaredValue);
  });

  it("a new vite.config.ts that excludes a test of main is seen: the test disappears and the configuration is declared", async () => {
    // Vitest reads `vite.config.ts` if the package has no `vitest.config.ts`.
    const repo = buildPr((r) =>
      write(
        r,
        "packages/three/vite.config.ts",
        'export default { test: { exclude: ["src/y.test.ts", "node_modules/**"] } };\n',
      ),
    );
    const r = await runCommand(repo);
    red(r, /A test of main disappears: packages\/three\/src\/y\.test\.ts :: three and/);
    assert.match(r.output, /packages\/three\/vite\.config\.ts is a new vitest configuration/);
  });

  it("turning off require-assertions on the fly from the test is red, and cannot be declared", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/turned-off.test.ts",
        `import { it, vi } from "vitest";\nvi.${RUNNING}({ expect: { requireAssertions: false } });\nit("checks nothing", () => {});\n`,
      ),
    );
    red(await runCommand(repo), /turned-off\.test\.ts:2 changes vitest's configuration on the fly/);
  });

  it("running tests at the same time is red: one with no assertion would pass with another's", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/together.test.ts",
        `import { expect, it } from "vitest";\nit.${CONCURRENT}("checks nothing", async () => {\n  await new Promise((r) => setTimeout(r, 50));\n});\nit.${CONCURRENT}("checks", async () => {\n  expect(1).toBeGreaterThan(0);\n  await new Promise((r) => setTimeout(r, 100));\n});\n`,
      ),
    );
    red(
      await runCommand(repo),
      /together\.test\.ts:2 changes vitest's configuration on the fly or runs tests at the same time/,
    );
  });

  it("a configuration with projects leaves the flags without effect: it is red even if declared", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/three/src/empty.test.ts",
        'import { it } from "vitest";\nit("checks nothing", () => {});\n',
      );
      write(
        r,
        "packages/three/vitest.config.ts",
        'export default { test: { projects: [{ test: { name: "p" } }] } };\n',
      );
    });
    const r = await runCommand(repo, {
      body: block("config: packages/three/vitest.config.ts | I split the tests into projects"),
    });
    red(
      r,
      /packages\/three \(project p\): its configuration leaves rules of the gate without effect[^\n]*requiring assertions/,
    );
  });

  it("a configuration with projects that sets the rules in each one passes, declared", async () => {
    // The flags do not reach the projects, but a project can set the same rules: the gate looks at
    // the already resolved configuration, not at the word `projects`.
    const repo = buildPr((r) =>
      write(
        r,
        "packages/three/vitest.config.ts",
        'export default {\n  test: {\n    projects: [\n      { test: { name: "p", expect: { requireAssertions: true }, retry: 0, allowOnly: false } },\n    ],\n  },\n};\n',
      ),
    );
    const r = await runCommand(repo, {
      body: block("config: packages/three/vitest.config.ts | I split the tests into projects"),
    });
    green(r);
  });

  it("a test that asks for its own retries and passes on the third is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/stubborn.test.ts",
        'import { expect, it } from "vitest";\n\nlet turn = 0;\nit("passes on the third", { retry: 3 }, () => {\n  turn += 1;\n  expect(turn).toBe(3);\n});\n',
      ),
    );
    red(
      await runCommand(repo),
      /Test that passed only after retrying 2 time or times[^\n]*stubborn\.test\.ts :: passes on the third/,
    );
  });

  it("declaring the end-to-end folder does not hide a deleted test: they are compared with pure main's", async () => {
    // The PR renames something of the code main's end-to-end tests import (so main's can no longer
    // be listed with its code) and along the way deletes one.
    const repo = buildPr(
      (r) => {
        write(r, "apps/web/src/title.ts", 'export const NAME = "home";\n');
        write(
          r,
          "apps/web/e2e/sign-in.spec.ts",
          `import { expect, test } from "@playwright/test";\nimport { NAME } from "../src/title";\n\ntest("enters", () => {\n  expect(NAME).toBe("home");\n  expect(NAME).not.toBe("");\n});\n`,
        );
      },
      { ofFile: "main-recorridos" },
    );
    const declaredFolder = "cambia-conducta-archivo: apps/web/e2e | I renamed the title";
    const r = await runCommand(repo, { body: block(declaredFolder), base: mainWithWalks });
    red(
      r,
      /An end-to-end test of main disappears: apps\/web\/e2e\/sign-in\.spec\.ts :: sign-in\.spec\.ts > leaves|An end-to-end test of main disappears: apps\/web\/e2e\/sign-in\.spec\.ts :: leaves/,
    );
    assert.match(r.output, /End-to-end tests: 2 on main, 1 in the PR/);
  });
});
