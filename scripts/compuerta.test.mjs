// The test gate (ADR 0119): its pieces, what it looks at before running anything, and what it does when it
// cannot look. The rules are in the other `compuerta-*.test.mjs`, by topic: a single file took five
// minutes, and a file is the smallest thing that can be handed to a machine (ADR 0316).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { overlayTestSide } from "./compuerta/arboles.mjs";
import { crossCheck, readDeclarations } from "./compuerta/declaracion.mjs";
import { runCommand as runOrder } from "./compuerta/ejecutar.mjs";
import { textRules } from "./compuerta/estatica.mjs";
import { changes as changesOf } from "./compuerta/git.mjs";
import { isTestSide, PACKAGE_ROOTS, packagesNotOnMain } from "./compuerta/lado-de-pruebas.mjs";
import { readTap } from "./compuerta/nodetest.mjs";
import { namesNewPackage, testsNotJudged } from "./compuerta/paquetes-nuevos.mjs";
import {
  block,
  buildPr,
  count,
  folder,
  git,
  green,
  mainWithWalks,
  next,
  ROOT,
  red,
  runCommand,
  SKIPS,
  SUPPRESSES,
  write,
} from "./compuerta/testing/gate.mjs";

/** A PR that adds a lint suppression (it has to be declared) and the line that declares it. */
const prWithSuppression = () =>
  buildPr((r) =>
    write(
      r,
      "packages/one/src/add.ts",
      `// ${SUPPRESSES} lint: fake\nexport const add = (a: number, b: number): number => a + b;\n`,
    ),
  );
const DECLARES_THE_SUPPRESSION = "supresion: packages/one/src/add.ts | needed in this test";

/**
 * A fake `gh` on the PATH: it fails the first `faultList` times as when GitHub does not answer and
 * then answers `body`. It keeps count of its calls in a file.
 */
function fakeGh({ faultList, body }) {
  const bin = join(folder, `gh-${next()}`);
  mkdirSync(bin);
  writeFileSync(join(bin, "body.md"), body);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
echo x >> "${bin}/calls"
if [ "$(wc -l < "${bin}/calls")" -le ${faultList} ]; then
  echo "Post \\"https://api.example.invalid/graphql\\": net/http: TLS handshake timeout" >&2
  exit 1
fi
cat "${bin}/body.md"
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  return {
    env: { PATH: `${bin}:${process.env.PATH}`, COMPUERTA_ESPERA_GH_MS: "10" },
    calls: () => readFileSync(join(bin, "calls"), "utf8").trim().split("\n").length,
  };
}

/** A run's summary without what changes from one to another: the time. */
const summaryOf = (output) =>
  output.slice(output.indexOf("== Test gate summary")).replace(/^ {2}Time: .*$/m, "");

describe("not being able to look is neither green nor a red of the PR (K14 and another change)", {
  concurrency: 4,
}, () => {
  it("a test file the gate does not run is named, and it is not said that the PR brings no tests", async () => {
    // `deploy/server/…` is neither node:test of `scripts/` or `deploy/` nor inside a package with
    // vitest: it runs in no step. That it does not run is nothing new; that the summary keeps quiet, is.
    const repo = buildPr((r) =>
      write(
        r,
        "deploy/server/new.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("depends on nothing", () => {\n  assert.equal(2 + 2, 4);\n});\n',
      ),
    );
    const r = await runCommand(repo);
    green(r);
    assert.doesNotMatch(r.output, /the PR neither adds nor changes vitest or node:test test files/);
    assert.match(
      r.output,
      /New or changed test files the gate does not run [^\n]*: 1: deploy\/server\/new\.test\.mjs/,
      count(r),
    );
  });

  it("with a gh that fails the first times and then answers, the result is the same", async () => {
    const repo = prWithSuppression();
    const healthy = fakeGh({ faultList: 0, body: block(DECLARES_THE_SUPPRESSION) });
    const weak = fakeGh({ faultList: 4, body: block(DECLARES_THE_SUPPRESSION) });
    const [withoutFailures, withFailures] = await Promise.all([
      runCommand(repo, { extra: ["--pr", "7"], env: healthy.env }),
      runCommand(repo, { extra: ["--pr", "7"], env: weak.env }),
    ]);
    green(withoutFailures);
    green(withFailures);
    assert.equal(summaryOf(withFailures.output), summaryOf(withoutFailures.output));
    assert.match(withoutFailures.output, /DECLARES 1 change/);
    assert.equal(healthy.calls(), 1);
    assert.equal(weak.calls(), 5);
    assert.match(withFailures.output, /attempt 4 of 5: .*TLS handshake timeout/);
  });

  it("with gh down it says it could not read the description, not that the declarations do not hold", async () => {
    const fallen = fakeGh({ faultList: 1000, body: "" });
    const r = await runCommand(prWithSuppression(), { extra: ["--pr", "7"], env: fallen.env });
    assert.equal(r.code, 3, count(r));
    assert.equal(fallen.calls(), 5);
    assert.match(r.output, /Could not read the PR's description: gh could not read PR #7/);
    assert.match(r.output, /GATE RESULT: COULD NOT READ THE PR'S DESCRIPTION/);
    assert.doesNotMatch(r.output, /Reasons for the red|[Dd]eclaration:|GREEN|RED/);
    // It runs nothing: without the description there is nothing to judge with.
    assert.doesNotMatch(r.output, /Text rules/);
  });

  it("a declaration file that does not exist is said all the same, without giving green", async () => {
    const r = await runCommand(prWithSuppression(), {
      extra: ["--declaracion", join(folder, "does-not-exist.md")],
    });
    assert.equal(r.code, 3, count(r));
    assert.match(r.output, /could not read .*does-not-exist\.md/);
  });

  it("without biome there is no lint with main's configuration: it is red and not a warning", async () => {
    const repo = buildPr((r) => write(r, "note.txt", "a note\n"));
    const r = await runCommand(repo, { env: { COMPUERTA_BIOME: join(folder, "without-biome") } });
    red(r, /There is no biome at .*without-biome: the lint with main's configuration did not run/);
  });

  it('a list of main\'s tests that comes out empty is red, not "none disappears"', async () => {
    const fake = join(folder, `vitest-vacio-${next()}.mjs`);
    writeFileSync(
      fake,
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(process.argv.find((a) => a.startsWith("--outputFile=")).slice(13), '{"testResults":[]}');
`,
    );
    chmodSync(fake, 0o755);
    const repo = buildPr((r) => write(r, "note.txt", "a note\n"));
    const r = await runCommand(repo, { env: { COMPUERTA_VITEST: fake } });
    red(r, /The list of main's tests of packages\/one came out empty/);
  });

  it("a tree with no package with tests is red even if there is nothing to compare", async () => {
    const repo = buildPr((r) => {
      for (const pkg of ["one", "two", "three"]) {
        write(r, `packages/${pkg}/package.json`, `{"name":"@fx/${pkg}"}\n`);
      }
    });
    red(await runCommand(repo), /No package with vitest tests was found/);
  });

  it("deleting Playwright's configuration and the end-to-end tests makes them all disappear", async () => {
    const repo = buildPr(
      (r) => {
        rmSync(join(r, "apps/web/playwright.config.ts"));
        rmSync(join(r, "apps/web/e2e"), { recursive: true });
      },
      { ofFile: "main-recorridos" },
    );
    const r = await runCommand(repo, { base: mainWithWalks });
    red(r, /An end-to-end test of main disappears: apps\/web\/e2e\/sign-in\.spec\.ts/);
    assert.match(r.output, /End-to-end tests: 2 on main, 0 in the PR/);
  });

  it("deleting only Playwright's configuration is red: its end-to-end tests can no longer be listed", async () => {
    const repo = buildPr((r) => rmSync(join(r, "apps/web/playwright.config.ts")), {
      ofFile: "main-recorridos",
    });
    red(
      await runCommand(repo, { base: mainWithWalks }),
      /There are end-to-end tests \(apps\/web\/e2e\/sign-in\.spec\.ts\) and apps\/web\/playwright\.config\.ts is missing/,
    );
  });

  it("if git cannot read main's tree, the launcher gives red and does not say main does not carry the gate", async () => {
    const brokenFile = join(folder, `main-roto-${next()}`);
    mkdirSync(brokenFile);
    git(brokenFile, "init", "-q", "-b", "main");
    write(brokenFile, "a.txt", "a\n");
    git(brokenFile, "add", "-A");
    git(brokenFile, "commit", "-q", "-m", "a");
    const sha = git(brokenFile, "rev-parse", "HEAD");
    const mainTree = git(brokenFile, "rev-parse", "HEAD^{tree}");
    rmSync(join(brokenFile, ".git/objects", mainTree.slice(0, 2), mainTree.slice(2)), {
      force: true,
    });
    const r = await runCommand(brokenFile, { base: sha });
    assert.notEqual(r.code, 0, r.output);
    assert.doesNotMatch(r.output, /does not carry the test gate yet/);
  });
});

describe("the output of a failing test is kept (ADR 0206)", { concurrency: 3 }, () => {
  /** A PR that breaks `add`: its test of main fails in P, and no other. */
  const prThatFails = () =>
    buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b + 1;\n",
      ),
    );
  const exitReason = (r) =>
    r.output.split("\n").find((l) => l.startsWith("  * The output of the tests that failed"));

  it("with --guardar-en, it leaves there the report, the reporter's notes and the raw output of the package that failed, and says so in the reason", async () => {
    const destination = join(folder, `guardar-${next()}`);
    const r = await runCommand(prThatFails(), { extra: ["--guardar-en", destination] });
    red(r, /Fails: packages\/one\/src\/add\.test\.ts/);
    assert.equal(
      exitReason(r),
      `  * The output of the tests that failed (P: packages/one) is in ${destination}`,
      count(r),
    );
    // Only the package that failed; those that passed are not kept.
    assert.deepEqual(readdirSync(destination), ["P"]);
    assert.deepEqual(readdirSync(join(destination, "P")).sort(), [
      "packages_one-0.json",
      "packages_one-0.reporte",
      "packages_one-0.salida.txt",
    ]);
    const report = JSON.parse(readFileSync(join(destination, "P", "packages_one-0.json"), "utf8"));
    const failedList = report.testResults
      .flatMap((file) => file.assertionResults)
      .filter((testItem) => testItem.status === "failed")
      .map((testItem) => testItem.title);
    assert.deepEqual(failedList.sort(), ["adds two numbers", "adds with zero"]);
    assert.match(
      readFileSync(join(destination, "P", "packages_one-0.reporte"), "utf8"),
      /"kind":"proyecto"/,
    );
    assert.ok(existsSync(join(destination, "P", "packages_one-0.salida.txt")));
  });

  it("a node:test test that fails leaves its raw output, with its message, and only its own", async () => {
    const destination = join(folder, `guardar-${next()}`);
    const repo = buildPr((r) =>
      write(
        r,
        "scripts/falls.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\n' +
          'test("falls", () => {\n  assert.equal(1, 2, "the failure\'s own message");\n});\n',
      ),
    );
    const r = await runCommand(repo, { extra: ["--guardar-en", destination] });
    red(r, /Fails \(node:test\): scripts\/falls\.test\.mjs :: falls/);
    assert.match(
      exitReason(r) ?? "",
      new RegExp(`\\(P: scripts/falls\\.test\\.mjs[,)].* is in ${destination}$`),
      count(r),
    );
    assert.doesNotMatch(exitReason(r), /hello\.test\.mjs|packages\//);
    assert.deepEqual(readdirSync(join(destination, "P")), ["scripts_falls.test.mjs.salida.txt"]);
    assert.match(
      readFileSync(join(destination, "P", "scripts_falls.test.mjs.salida.txt"), "utf8"),
      /the failure's own message/,
    );
  });

  it("with everything green it keeps nothing", async () => {
    const destination = join(folder, `guardar-${next()}`);
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    const r = await runCommand(repo, { extra: ["--guardar-en", destination] });
    green(r);
    assert.equal(exitReason(r), undefined);
    assert.equal(existsSync(destination), false, "with everything green the folder is not created");
  });

  it("without --guardar-en, it leaves it in a new folder next to --cuerpo", async () => {
    const joined = join(folder, `next-to-the-body-${next()}`);
    mkdirSync(joined);
    const body = join(joined, "pr.cuerpo");
    writeFileSync(body, "No declarations.\n");
    const r = await runCommand(prThatFails(), { extra: ["--cuerpo", body] });
    red(r, /Fails: packages\/one\/src\/add\.test\.ts/);
    const filePath = /is in (\S+)$/.exec(exitReason(r) ?? "")?.[1];
    assert.ok(filePath, count(r));
    assert.equal(dirname(filePath), joined);
    assert.match(filePath, /compuerta-caidas-/);
    assert.ok(existsSync(join(filePath, "P", "packages_one-0.json")));
  });
});

describe("before running anything", { concurrency: 4 }, () => {
  it("if the run does not require all the services it is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, { env: { MIXTO_TEST_REQUIRE_SERVICES: "redis" } }),
      /does not require/,
    );
  });

  it("a service that does not answer is red in seconds, not a hung run", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, { env: { TEST_REDIS_URL: "redis://127.0.0.1:1" } }),
      /Service redis does not answer/,
    );
  });

  it("a missing variable is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(await runCommand(repo, { env: { TEST_PG17_URL: "" } }), /is missing TEST_PG17_URL/);
  });

  it("MySQL and MariaDB are required too", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    const without = await runCommand(repo, { env: { TEST_MYSQL_URL: "", TEST_MARIADB_URL: "" } });
    red(without, /is missing TEST_MYSQL_URL/);
    red(without, /is missing TEST_MARIADB_URL/);
  });

  it("SQL Server is required too, and it has to answer", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, { env: { TEST_SQLSERVER_URL: "" } }),
      /is missing TEST_SQLSERVER_URL/,
    );
    red(
      await runCommand(repo, { env: { TEST_SQLSERVER_URL: "sqlserver://u:p@127.0.0.1:1" } }),
      /Service sqlserver does not answer/,
    );
  });

  it("MongoDB is required too, and it has to answer", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(await runCommand(repo, { env: { TEST_MONGODB_URL: "" } }), /is missing TEST_MONGODB_URL/);
    red(
      await runCommand(repo, { env: { TEST_MONGODB_URL: "mongodb://u:p@127.0.0.1:1" } }),
      /Service mongodb does not answer/,
    );
  });

  it("a tree with uncommitted changes is red", async () => {
    const repo = buildPr((r) => write(r, "packages/one/src/add.ts", "// uncommitted change\n"), {
      dirty: true,
    });
    red(await runCommand(repo), /uncommitted changes/);
  });

  it("a branch that does not bring main's latest is red", async () => {
    const repo = buildPr((r) => write(r, "note.txt", "a note\n"));
    // main moves on elsewhere after the branch left it.
    const other = join(folder, `adelantado-${next()}`);
    git(folder, "clone", "-q", "--no-hardlinks", join(folder, "main"), other);
    write(other, "otra.txt", "otra\n");
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "main moves on");
    git(repo, "fetch", "-q", other, "HEAD");
    const newOne = git(repo, "rev-parse", "FETCH_HEAD");
    red(await runCommand(repo, { base: newOne }), /is not inside this branch/);
  });
});

describe("the pieces", { concurrency: 4 }, () => {
  it("what is on the test side", () => {
    for (const filePath of [
      "apps/web/src/a.test.ts",
      "apps/web/e2e/helpers.ts",
      "packages/x/src/testing/y.ts",
      "packages/db/src/test-database.ts",
      "packages/x/vitest.config.ts",
      "packages/connectors/src/conformance/index.ts",
    ]) {
      assert.equal(isTestSide(filePath), true, filePath);
    }
    for (const filePath of [
      "packages/x/src/index.ts",
      "apps/web/src/server/files.ts",
      "README.md",
    ]) {
      assert.equal(isTestSide(filePath), false, filePath);
    }
  });

  it("the packages main does not have are by folder, of any kind", () => {
    const fromMain = [
      "package.json",
      "apps/web/package.json",
      "packages/one/package.json",
      // A folder main has with no package.json exists on main all the same.
      "packages/four/src/algo.ts",
    ];
    const ofPr = [
      ...fromMain,
      "packages/one/src/new.test.ts",
      "packages/four/package.json",
      "packages/widget-new/package.json",
      "packages/connector-nuevo/fixtures/respuesta.json",
      "packages/sin-vitest/src/a.test.ts",
      "apps/otra/package.json",
      "scripts/new.test.mjs",
      "packages/suelto.md",
    ];
    assert.deepEqual([...packagesNotOnMain(fromMain, ofPr)].sort(), [
      "apps/otra",
      "packages/connector-nuevo",
      "packages/sin-vitest",
      "packages/widget-new",
    ]);
  });

  it("which ways of naming the test side of a new package the gate sees", () => {
    const newOnes = new Set(["packages/widget-x", "apps/otra"]);
    const ofPr = new Set([
      "packages/widget-x/package.json",
      "packages/widget-x/src/index.ts",
      "packages/widget-x/src/w.test.ts",
      "packages/widget-x/fixtures/data.json",
      "packages/widget-x/src/testing/helper.ts",
      "apps/otra/package.json",
      "apps/otra/src/app.ts",
    ]);
    const sees = (text) => namesNewPackage(text, newOnes, ofPr);
    // From the root, also inside a long relative path.
    assert.equal(sees('read("packages/widget-x/fixtures/data.json")')?.folder, "packages/widget-x");
    assert.equal(sees('new URL("../../../packages/widget-x/fixtures/data.json", u)')?.line, 1);
    // Relative from a sibling package, with or without an extension and with `.js` for `.ts`.
    assert.notEqual(sees('read("../../widget-x/fixtures/data.json")'), null);
    assert.notEqual(sees('import { a } from "../../widget-x/src/testing/helper";'), null);
    assert.notEqual(sees('import { a } from "../../widget-x/src/testing/helper.js";'), null);
    // The whole folder (or one of its folders with something of tests) counts.
    assert.notEqual(sees('readdirSync("packages/widget-x")'), null);
    // A JS template written as text: `$` and `{` go apart so that it is not read as such.
    const template = (before, variable, afterwards) => `${before}$${"{"}${variable}}${afterwards}`;
    assert.notEqual(sees(template("const dir = `packages/widget-x/", "name", "`;")), null);
    // In pieces: the name as a piece and the root as a piece in the same text.
    assert.equal(
      sees('const a = 1;\njoin(root, "packages", "widget-x", "fixtures", "data.json")')?.line,
      2,
    );
    assert.notEqual(
      sees(template('join(root, "packages/", name);\nconst c = `', "base", "/widget-x/`;")),
      null,
    );
    // Going up to the root with pieces that are only `..`, as the app's tests do (review 2).
    assert.equal(
      sees('const filePath = join(import.meta.dirname, "..", "..", "widget-x", "fixtures");')
        ?.folder,
      "packages/widget-x",
    );
    assert.notEqual(sees('const P = resolve(here, "../..");\nread(join(P, "widget-x"));'), null);
    // A relative import is not only `..`: it does not act as a root.
    assert.equal(sees('import { b } from "../b";\nexpect(list).toContain("widget-x");'), null);
    // These do not count: its code (it was not in main's tree before), its package's name
    // (resolved through node_modules), a path the PR does not have, another name that starts the
    // same, the bare name without its root and a package with nothing of tests.
    assert.equal(sees('import { a } from "../../widget-x/src/index";'), null);
    assert.equal(sees('import { a } from "packages/widget-x/src/index.js";'), null);
    assert.equal(sees('import { a } from "@fx/widget-x/testing";\nconst r = "packages";'), null);
    assert.equal(sees('read("packages/widget-x/fixtures/otro.json")'), null);
    assert.equal(sees('read("packages/widget-x2/fixtures/data.json")'), null);
    assert.equal(sees('expect(lista).toContain("widget-x");'), null);
    assert.equal(sees('read("apps/other/src/app.ts"); read("../other")'), null);
  });

  it("a test reaches a new package's side through the helpers it imports", () => {
    const dir = mkdtempSync(join(folder, "not-judged-"));
    write(dir, "packages/one/src/a.test.ts", 'import { x } from "./testing/one";\n');
    write(dir, "packages/one/src/testing/one.ts", 'export * from "./two.js";\n');
    write(
      dir,
      "packages/one/src/testing/two.ts",
      'import "./one";\nexport const x = read("../../../widget-x/fixtures/d.json");\n',
    );
    write(dir, "packages/one/src/b.test.ts", 'import { add } from "./add";\n');
    write(dir, "packages/one/src/add.ts", 'export const r = "../../widget-x/fixtures/d.json";\n');
    write(dir, "packages/one/fixtures/loose.json", '"packages/widget-x/fixtures/d.json"\n');
    write(dir, "packages/widget-x/fixtures/d.json", "{}\n");
    const { tests, supports } = testsNotJudged({
      tree: dir,
      tests: ["packages/one/src/a.test.ts", "packages/one/src/b.test.ts"],
      changedOnes: [
        "packages/one/src/testing/two.ts",
        "packages/one/fixtures/loose.json",
        "packages/widget-x/fixtures/d.json",
      ],
      newPackages: new Set(["packages/widget-x"]),
      prFiles: new Set(["packages/widget-x/fixtures/d.json"]),
    });
    // a arrives through two helpers (with a cycle between them); b imports code of main, which is not
    // followed; the loose support file is flagged on its own; the new package's is not in main's tree.
    assert.deepEqual([...tests.keys()], ["packages/one/src/a.test.ts"]);
    assert.match(
      tests.get("packages/one/src/a.test.ts"),
      /^imports packages\/one\/src\/testing\/one\.ts → packages\/one\/src\/testing\/two\.ts, which names/,
    );
    assert.deepEqual(
      supports.map((a) => a.file),
      ["packages/one/fixtures/loose.json"],
    );
  });

  it("nothing from the test side of a package main does not have reaches main's tree", () => {
    const dir = mkdtempSync(join(folder, "overlay-"));
    const destination = join(dir, "main");
    const source = join(dir, "pr");
    write(destination, "packages/one/src/vieja.test.ts", "vieja");
    write(destination, "packages/one/src/quitada.test.ts", "quitada");
    write(source, "packages/one/src/vieja.test.ts", "cambiada");
    write(source, "packages/one/src/new.test.ts", "nueva");
    write(source, "packages/widget-new/src/w.test.ts", "widget");
    write(source, "packages/connector-nuevo/fixtures/r.json", "{}");
    write(source, "scripts/new.test.mjs", "node");
    overlayTestSide(
      destination,
      source,
      new Set(["packages/widget-new", "packages/connector-nuevo"]),
    );
    assert.equal(
      readFileSync(join(destination, "packages/one/src/vieja.test.ts"), "utf8"),
      "cambiada",
    );
    assert.equal(readFileSync(join(destination, "packages/one/src/new.test.ts"), "utf8"), "nueva");
    assert.equal(existsSync(join(destination, "packages/one/src/quitada.test.ts")), false);
    assert.equal(readFileSync(join(destination, "scripts/new.test.mjs"), "utf8"), "node");
    assert.equal(existsSync(join(destination, "packages/widget-new")), false);
    assert.equal(existsSync(join(destination, "packages/connector-nuevo")), false);
  });

  it("the gate's package folders are those of the workspace", () => {
    // If `pnpm-workspace.yaml` adds a package folder and the gate does not, a new package of that
    // folder would reach main's tree and the gate would not run its tests.
    const text = readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8");
    const section = text.split(/^packages:\s*$/m)[1]?.split(/^\S/m)[0] ?? "";
    const patterns = [...section.matchAll(/^\s*-\s*["']?([^"'\s]+)["']?\s*$/gm)].map((m) => m[1]);
    assert.deepEqual(patterns.sort(), PACKAGE_ROOTS.map((root) => `${root}/*`).sort());
  });

  it("the declarations: form, reason and cross-check with what the gate flagged", () => {
    const { declarations, errors } = readDeclarations(
      block(
        "quita: a.test.ts :: x | the function is gone",
        "quita-archivo: b.test.ts | the module is gone",
        "invented: c | a long reason",
      ),
    );
    assert.equal(declarations.length, 2);
    assert.equal(errors.length, 1);
    const findings = [
      { kind: "quita", key: "a.test.ts :: x", file: "a.test.ts", message: "one" },
      { kind: "quita", key: "b.test.ts :: y", file: "b.test.ts", message: "two" },
      { kind: "quita", key: "z.test.ts :: w", file: "z.test.ts", message: "three" },
    ];
    const crossed = crossCheck(findings, declarations);
    assert.equal(crossed.declared.length, 2);
    assert.equal(crossed.reds.length, 1);
    assert.match(crossed.reds[0], /quita: z\.test\.ts :: w \| <reason>/);
    assert.equal(crossed.unused.length, 0);
  });

  it("a block other than the gate's declares nothing", () => {
    const { declarations } = readDeclarations("```js\nquita: a :: b | a long reason\n```\n");
    assert.equal(declarations.length, 0);
  });

  it("reads node's TAP: ok, failure, skip and pending, with the full name", () => {
    const tap = [
      "TAP version 13",
      "# Subtest: group",
      "    # Subtest: one",
      "    ok 1 - one",
      "    # Subtest: two",
      "    not ok 2 - two",
      "not ok 1 - group",
      "# Subtest: other",
      "ok 2 - other # SKIP",
      "# Subtest: third",
      "ok 3 - third # TODO",
    ].join("\n");
    const tests = readTap(tap);
    assert.deepEqual(
      tests.map((p) => [p.name, p.status]),
      [
        ["group > one", "passed"],
        ["group > two", "failed"],
        ["group", "failed"],
        ["other", "skipped"],
        ["third", "todo"],
      ],
    );
  });

  /** Stops a process the test launched and says whether it was still alive. */
  const stopLoad = (pid) => {
    try {
      process.kill(pid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  };

  it("a command ends when it ends, even if it leaves a loose process with its output open", {
    timeout: 120_000,
  }, async () => {
    // The loose process never ends and inherits the output. Waiting for the output to close is
    // waiting for it: the command would declare its limit passed without having hung.
    const r = await runOrder("sh", ["-c", "sleep 100000 & echo $!"], {
      cwd: folder,
      env: process.env,
      limitMs: 90_000,
    });
    const pid = Number(r.output.trim());
    const stayedAlive = Number.isInteger(pid) && pid > 0 && stopLoad(pid);
    assert.equal(r.expired, false);
    assert.equal(r.code, 0);
    assert.ok(stayedAlive, `the loose process had to stay alive: ${r.output}`);
  });

  it("the limit cuts a hung command even if a loose process of another group has its output open", {
    timeout: 120_000,
  }, async () => {
    // The command leaves a process in another process group (the limit does not reach it) and hangs.
    // When the limit passes it has to return: if it waits for the output to close, it never returns.
    const script =
      'const { spawn } = require("node:child_process");' +
      'const loose = spawn("sleep", ["100000"], { detached: true, stdio: "inherit" });' +
      "loose.unref(); console.log(loose.pid);" +
      // It gives notice once it has printed the number: the cut does not arrive before, however slow node is.
      'require("node:fs").writeFileSync(process.env.COMPUERTA_AVISO, "");' +
      "setInterval(() => {}, 1_000_000);";
    const r = await runOrder(process.execPath, ["-e", script], {
      cwd: folder,
      env: process.env,
      limitMs: 90_000,
      notice: join(folder, `aviso-suelto-${next()}`),
    });
    const pid = Number(r.output.trim());
    const stayedAlive = Number.isInteger(pid) && pid > 0 && stopLoad(pid);
    assert.equal(r.expired, true);
    assert.equal(r.byNotice, true);
    assert.ok(stayedAlive, `the loose process had to stay alive: ${r.output}`);
  });

  it("whoever runs a command leaves nothing of theirs in the temporary folder on exiting", () => {
    const temporaryFolder = join(folder, `tmp-outputs-${next()}`);
    mkdirSync(temporaryFolder);
    const script =
      `import { runCommand } from ${JSON.stringify(join(ROOT, "scripts/compuerta/ejecutar.mjs"))};` +
      'const r = await runCommand("sh", ["-c", "echo hello"], { cwd: process.cwd(), env: process.env });' +
      "process.stdout.write(r.output);";
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...process.env, TMPDIR: temporaryFolder },
    });
    assert.equal(output, "hello\n");
    assert.deepEqual(readdirSync(temporaryFolder), []);
  });

  it("the text rules see the mark on an added line, but not in a comment", () => {
    const repo = join(folder, "texto");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    write(repo, "a.test.ts", 'it("a", () => {\n  expect(1).toBeGreaterThan(0);\n});\n');
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "a");
    const base = git(repo, "rev-parse", "HEAD");
    write(
      repo,
      "a.test.ts",
      `// ${SKIPS} is not used\nit.${SKIPS}("a", () => {\n  expect(1).toBeGreaterThan(0);\n});\n` +
        // A block comment that closes does not turn the code that follows it into a comment.
        `/* note */ it.${SKIPS}("b", () => {\n  expect(1).toBeGreaterThan(0);\n});\n/* it.${SKIPS} */\n`,
    );
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "b");
    const tip = git(repo, "rev-parse", "HEAD");
    const { reds } = textRules({
      cwd: repo,
      main: base,
      tip,
      changes: changesOf(repo, base, tip),
    });
    assert.equal(reds.length, 2);
    assert.match(reds[0], /a\.test\.ts:2/);
    assert.match(reds[1], /a\.test\.ts:5/);
  });
});
