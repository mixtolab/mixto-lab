// The test gate from start to end (ADR 0119): what it does with a PR that is right and with the packages
// main does not have.
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  block,
  buildPr,
  folder,
  git,
  green,
  next,
  red,
  runCommand,
  write,
} from "./compuerta/testing/gate.mjs";

describe("the rules, one by one", { concurrency: 4 }, () => {
  it("a PR that only changes code, with main's tests in place, gives green and brings its figures", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\nexport const NEW = 1;\n",
      );
      write(
        r,
        "packages/one/src/new.test.ts",
        'import { expect, it } from "vitest";\nimport * as mod from "./add";\nit("new", () => {\n  expect(Reflect.get(mod, "NEW")).toBe(1);\n});\n',
      );
    });
    const r = await runCommand(repo);
    green(r);
    assert.match(r.output, /Figures \(the gate computes them/);
    // Adding a test repeats no package in A: main does not have it.
    assert.match(r.output, /A: 0 packages \(0 whole\)/);
    assert.match(r.output, /GATE RESULT: GREEN/);
  });

  it("a new package with tests, which main does not have, gives green and the figures name it", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/new/package.json",
        '{"name":"@fx/new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(
        r,
        "packages/new/src/n.test.ts",
        'import { expect, it } from "vitest";\nit("new", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
      );
    });
    const r = await runCommand(repo);
    green(r);
    assert.match(r.output, /C: packages\/new does not exist on main/);
    // Its tests run in P: the one extra over those of the fake main.
    assert.match(r.output, /P: \d+ tests; 0 fail/);
  });

  it("a new widget does not break phase C of the app whose previous step generates the widget list", async () => {
    // As in Mixto Lab: the `test` script of apps/web first runs a generator that walks
    // `packages/widget-*` and does not accept a folder without package.json ("a half-done widget"). If
    // the new widget's tests reach main's tree, that previous step fails and phase C of apps/web does
    // not run.
    const withWidgets = `main-con-generador-${next()}`;
    const base = join(folder, withWidgets);
    git(folder, "clone", "-q", "--no-hardlinks", join(folder, "main"), base);
    write(base, ".gitignore", "node_modules\napps/web/src/widgets.generated.json\n");
    write(
      base,
      "scripts/widgets.cjs",
      `const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const names = [];
for (const dir of fs.readdirSync(path.join(root, "packages")).sort()) {
  if (!dir.startsWith("widget-")) continue;
  if (!fs.existsSync(path.join(root, "packages", dir, "package.json"))) {
    console.error("packages/" + dir + ": it is a half-done widget, it has no package.json");
    process.exit(1);
  }
  names.push(dir);
}
fs.writeFileSync(path.join(root, "apps/web/src/widgets.generated.json"), JSON.stringify(names));
`,
    );
    write(
      base,
      "apps/web/package.json",
      '{"name":"@fx/web","type":"module","scripts":{"test":"node ../../scripts/widgets.cjs && vitest run"}}\n',
    );
    write(
      base,
      "apps/web/src/list.test.ts",
      `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("the widget list is a list", () => {
  const list = JSON.parse(readFileSync(new URL("./widgets.generated.json", import.meta.url), "utf8"));
  expect(Array.isArray(list)).toBe(true);
});
`,
    );
    git(base, "add", "-A");
    git(base, "commit", "-q", "-m", "an app that generates the widget list");
    const sha = git(base, "rev-parse", "HEAD");
    const repo = buildPr(
      (r) => {
        write(
          r,
          "packages/widget-new/package.json",
          '{"name":"@fx/widget-new","type":"module","scripts":{"test":"vitest run"}}\n',
        );
        write(
          r,
          "packages/widget-new/src/w.test.ts",
          'import { expect, it } from "vitest";\nit("widget", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
        );
        // A new test of the app: with main's code it has to run, and fail.
        write(
          r,
          "apps/web/src/widgets.test.ts",
          `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("the app knows the new widget", () => {
  const list = JSON.parse(readFileSync(new URL("./widgets.generated.json", import.meta.url), "utf8"));
  expect(list).toContain("widget-new");
});
`,
        );
      },
      { ofFile: withWidgets },
    );
    const r = await runCommand(repo, { base: sha });
    green(r);
    assert.doesNotMatch(r.output, /It could not be checked which tests pass with main's code/);
    assert.match(r.output, /C: packages\/widget-new does not exist on main/);
    // The one of apps/web ran with main's code and failed on its assertion; the widget's counts as
    // of a package main does not have.
    assert.match(
      r.output,
      /2 tests in new or changed files; with main's code 2 fail \(1 because their file does not load or their package is not on main, 1 on an assertion\)/,
    );
  });

  it("a test of a main package that reads the test side of a new package asks for its reason", async () => {
    // The reproduction from the review (ADR 0179): main's tree gets nothing from the new package, so
    // a test that reads its `fixtures/` fails there because the file is missing, not because of
    // main's code. Without this rule it counted as telling the change apart and gave green.
    const READS = `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("reads the widget's datum", () => {
  const datum = JSON.parse(readFileSync(new URL("../../widget-new/fixtures/data.json", import.meta.url), "utf8"));
  expect(datum.value).toBe(7);
});
`;
    const repo = buildPr((r) => {
      write(
        r,
        "packages/widget-new/package.json",
        '{"name":"@fx/widget-new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(r, "packages/widget-new/fixtures/data.json", '{"value":7}\n');
      write(r, "packages/widget-new/src/value.ts", "export const VALUE = 7;\n");
      write(
        r,
        "packages/widget-new/src/w.test.ts",
        'import { expect, it } from "vitest";\nimport { VALUE } from "./value";\n\nit("widget", () => {\n  expect(VALUE).toBe(7);\n});\n',
      );
      // The relative path from a sibling package.
      write(r, "packages/one/src/reads.test.ts", READS);
      // Through a helper the test imports by relative path.
      write(
        r,
        "packages/one/src/testing/widget.ts",
        'import { readFileSync } from "node:fs";\n\nexport const readValue = (): number =>\n  JSON.parse(readFileSync(new URL("../../../widget-new/fixtures/data.json", import.meta.url), "utf8")).value;\n',
      );
      write(
        r,
        "packages/one/src/via-helper.test.ts",
        'import { expect, it } from "vitest";\nimport { readValue } from "./testing/widget";\n\nit("reads through the helper", () => {\n  expect(readValue()).toBe(7);\n});\n',
      );
      // A node:test one that builds the path from pieces.
      write(
        r,
        "scripts/reads-widget.test.mjs",
        `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("reads the widget's datum from pieces", () => {
  const filePath = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "widget-new", "fixtures", "data.json");
  assert.equal(JSON.parse(readFileSync(filePath, "utf8")).value, 7);
});
`,
      );
      // A changed support file that names the new package and that no test reaches.
      write(
        r,
        "packages/one/fixtures/paths.json",
        '{"path":"packages/widget-new/fixtures/data.json"}\n',
      );
      // This one imports the widget's code, not its test side: that code was not in main's tree
      // before either, and failing there is indeed the change. It counts as failing.
      write(
        r,
        "packages/one/src/code.test.ts",
        'import { expect, it } from "vitest";\nimport { VALUE } from "../../widget-new/src/value";\n\nit("uses the widget\'s code", () => {\n  expect(VALUE).toBe(7);\n});\n',
      );
    });
    const r = await runCommand(repo);
    red(
      r,
      /It could not be known which tests of packages\/one\/src\/reads\.test\.ts pass with main's code: names something of the test side of packages\/widget-new, a package main does not have \("\.\.\/\.\.\/widget-new\/fixtures\/data\.json", packages\/one\/src\/reads\.test\.ts:5\)/,
    );
    assert.match(
      r.output,
      /It could not be known which tests of packages\/one\/src\/via-helper\.test\.ts pass with main's code: imports packages\/one\/src\/testing\/widget\.ts, which names/,
    );
    assert.match(
      r.output,
      /It could not be known which tests of scripts\/reads-widget\.test\.mjs pass with main's code: names something of the test side of packages\/widget-new/,
    );
    assert.match(
      r.output,
      /packages\/one\/fixtures\/paths\.json names something of the test side of packages\/widget-new, a package main does not have .*no new or changed test imports it/,
    );
    assert.doesNotMatch(r.output, /tests of packages\/one\/src\/code\.test\.ts pass/);
    assert.match(
      r.output,
      /5 tests in new or changed files; with main's code 2 fail \(2 because their file does not load or their package is not on main, 0 on an assertion\); for 3 it could not be known/,
    );
    green(
      await runCommand(repo, {
        body: block(
          "igual-con-main-archivo: packages/one/src/reads.test.ts | reads the new widget's datum",
          "igual-con-main-archivo: packages/one/src/via-helper.test.ts | reads the datum through the helper",
          "igual-con-main-archivo: scripts/reads-widget.test.mjs | reads the new widget's datum",
          "igual-con-main-archivo: packages/one/fixtures/paths.json | it is only a list of paths",
        ),
      }),
    );
  });

  it('a test that goes up with ".." pieces to the test side of a new package asks for its reason', async () => {
    // Review 2: `join(here, "..", "..", "widget-new", …)` does not name `packages` and the rule did
    // not see it. It failed in main's tree because the file is missing and counted as telling the
    // change apart: GREEN, the same excess green as in the first review.
    const repo = buildPr((r) => {
      write(
        r,
        "packages/widget-new/package.json",
        '{"name":"@fx/widget-new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(r, "packages/widget-new/fixtures/data.json", '{"value":7}\n');
      write(r, "packages/widget-new/src/value.ts", "export const VALUE = 7;\n");
      write(
        r,
        "packages/widget-new/src/w.test.ts",
        'import { expect, it } from "vitest";\nimport { VALUE } from "./value";\n\nit("widget", () => {\n  expect(VALUE).toBe(7);\n});\n',
      );
      write(
        r,
        "packages/one/src/goes-up.test.ts",
        'import { readFileSync } from "node:fs";\nimport { join } from "node:path";\nimport { expect, it } from "vitest";\n\nit("reads the datum going up", () => {\n  const filePath = join(import.meta.dirname, "..", "..", "widget-new", "fixtures", "data.json");\n  expect(JSON.parse(readFileSync(filePath, "utf8")).value).toBe(7);\n});\n',
      );
    });
    const r = await runCommand(repo);
    red(
      r,
      /It could not be known which tests of packages\/one\/src\/goes-up\.test\.ts pass with main's code: names something of the test side of packages\/widget-new/,
    );
    green(
      await runCommand(repo, {
        body: block(
          "igual-con-main-archivo: packages/one/src/goes-up.test.ts | reads the new widget's example",
        ),
      }),
    );
  });

  it("a node:test file that does not load with main's code counts its tests, not one", async () => {
    const repo = buildPr((r) => {
      write(r, "scripts/new.mjs", "export const three = () => 3;\n");
      write(
        r,
        "scripts/new.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { three } from "./new.mjs";\n\ntest("one", () => {\n  assert.equal(three(), 3);\n});\ntest("two", () => {\n  assert.equal(three() - 1, 2);\n});\ntest("three", () => {\n  assert.equal(three() + 1, 4);\n});\n',
      );
    });
    const r = await runCommand(repo);
    green(r);
    assert.match(
      r.output,
      /3 tests in new or changed files; with main's code 3 fail \(3 because their file does not load or their package is not on main, 0 on an assertion\)/,
    );
  });

  it("a package main has with no package.json still gives red in the figures", async () => {
    const withoutManifest = `main-sin-manifiesto-${next()}`;
    const base = join(folder, withoutManifest);
    git(folder, "clone", "-q", "--no-hardlinks", join(folder, "main"), base);
    write(base, "packages/four/src/thing.ts", "export const thing = 1;\n");
    git(base, "add", "-A");
    git(base, "commit", "-q", "-m", "a folder with no manifest");
    const sha = git(base, "rev-parse", "HEAD");
    const repo = buildPr(
      (r) => {
        write(
          r,
          "packages/four/package.json",
          '{"name":"@fx/four","type":"module","scripts":{"test":"vitest run"}}\n',
        );
        write(
          r,
          "packages/four/src/c.test.ts",
          'import { expect, it } from "vitest";\nit("four", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
        );
      },
      { ofFile: withoutManifest },
    );
    red(
      await runCommand(repo, { base: sha }),
      /C: packages\/four exists on main and its package\.json cannot be read/,
    );
  });

  it("a new package whose configuration leaves out a test of the PR is red", async () => {
    // A new package's vitest configuration is not declared: if it leaves out a failing test, nobody
    // runs it. Before the review this gave green.
    const repo = buildPr((r) => {
      write(
        r,
        "packages/new/package.json",
        '{"name":"@fx/new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(
        r,
        "packages/new/vitest.config.ts",
        'export default {\n  test: {\n    exclude: ["src/failing.test.ts", "**/node_modules/**"],\n  },\n};\n',
      );
      write(
        r,
        "packages/new/src/fine.test.ts",
        'import { expect, it } from "vitest";\nit("fine", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
      );
      write(
        r,
        "packages/new/src/failing.test.ts",
        'import { expect, it } from "vitest";\nit("fails", () => {\n  expect(1).toBe(2);\n});\n',
      );
    });
    const r = await runCommand(repo);
    red(r, /packages\/new\/src\/failing\.test\.ts is a test of the PR .* did not run in P/);
    assert.doesNotMatch(r.output, /fine\.test\.ts is a test of the PR/);
  });

  it("a new package with a failing test is red in P, and only once", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/new/package.json",
        '{"name":"@fx/new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(
        r,
        "packages/new/src/failing.test.ts",
        'import { expect, it } from "vitest";\nit("fails", () => {\n  expect(1).toBe(2);\n});\n',
      );
    });
    const r = await runCommand(repo);
    red(r, /Fails: packages\/new\/src\/failing\.test\.ts :: fails/);
    assert.doesNotMatch(r.output, /did not run in P/);
  });

  it("renaming a package of main is still red for the tests it removes", async () => {
    const repo = buildPr((r) => git(r, "mv", "packages/three", "packages/four"));
    const r = await runCommand(repo);
    red(r, /The PR removes package packages\/three and packages\/three\/src\/x\.test\.ts with it/);
    assert.match(r.output, /C: packages\/four does not exist on main/);
  });
});
