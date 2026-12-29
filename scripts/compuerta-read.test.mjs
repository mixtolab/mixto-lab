// K14: no check of the gate stays green if it could not read what it had to look at. Here, each
// reading with an unreadable input, piece by piece; those that need the whole gate are in
// compuerta.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { readDeclarations } from "./compuerta/declaracion.mjs";
import { listVitest, runVitest } from "./compuerta/ejecutar.mjs";
import { textRules } from "./compuerta/estatica.mjs";
import { changes as changesOf } from "./compuerta/git.mjs";
import { runNode } from "./compuerta/nodetest.mjs";
import { listWalks } from "./compuerta/recorridos.mjs";

// The marks the gate forbids are built from parts: this file does not write them whole.
const SKIPS = ["s", "kip"].join("");
const SUPPRESSES = ["biome", "ignore"].join("-");

let folder;
let counter = 0;

before(() => {
  folder = mkdtempSync(join(tmpdir(), "compuerta-lectura-"));
});
after(() => rmSync(folder, { recursive: true, force: true }));

function added() {
  const filePath = join(folder, `c-${counter++}`);
  mkdirSync(filePath);
  return filePath;
}

function write(root, filePath, text) {
  mkdirSync(dirname(join(root, filePath)), { recursive: true });
  writeFileSync(join(root, filePath), text);
}

// The commits carry a fixed time: that way each repo comes out with the same objects on every run.
// With this time, the commit of main of the first case starts with 17, the same as its tree, and that
// is what makes git's automatic maintenance pack (see `repoWith`): if someone turns it back on,
// that case fails on every run and not once in 256.
const COMMIT_TIME = "1767225712 +0000";

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=p@example.test", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: COMMIT_TIME,
      GIT_COMMITTER_DATE: COMMIT_TIME,
    },
  }).trim();

/** A repo with two commits: `before` (main) and `afterwards` (the tip of the PR). */
function repoWith(before, afterwards) {
  const repo = added();
  git(repo, "init", "-q", "-b", "main");
  // `breakObject` needs loose objects. `git commit` launches `git maintenance run --auto` behind the
  // scenes, which in git 2.54 packs everything if it estimates more than 256 loose objects; it
  // estimates them by counting those in `objects/17` times 256, so two there are enough. The tree of
  // main of the first case starts with 17; if the commit does too (one time in 256), the object to be
  // deleted was already in a pack. That is why this test failed in the control.
  git(repo, "config", "maintenance.auto", "false");
  git(repo, "config", "gc.auto", "0");
  for (const [filePath, text] of Object.entries(before)) write(repo, filePath, text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main");
  const main = git(repo, "rev-parse", "HEAD");
  for (const [filePath, text] of Object.entries(afterwards)) write(repo, filePath, text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "pr");
  const tip = git(repo, "rev-parse", "HEAD");
  return { repo, main, tip };
}

const rules = ({ repo, main, tip }) =>
  textRules({ cwd: repo, main, tip, changes: changesOf(repo, main, tip) });

/** Deletes from the object database a file's content at a revision: git can no longer read it. */
function breakObject({ repo }, rev, filePath) {
  const sha = git(repo, "rev-parse", `${rev}:${filePath}`);
  const loose = join(repo, ".git/objects", sha.slice(0, 2), sha.slice(2));
  // The case is set up this way or not at all: if the object is not loose, the test says what there is.
  if (!existsSync(loose))
    assert.fail(
      `${filePath} at ${rev} is not loose in the object database:\n${git(repo, "count-objects", "-v")}`,
    );
  unlinkSync(loose);
  // And it checks that it broke what it says: git can no longer read that content.
  assert.throws(() => git(repo, "cat-file", "-e", sha), `git still reads ${filePath} at ${rev}`);
}

const TWO_ASSERTIONS = "expect(1).toBe(1);\nexpect(2).toBe(2);\n";

describe("the text rules, if git cannot read", () => {
  it("not reading main's version of a test is an error with its path, not «no loosening»", () => {
    const testCase = repoWith(
      { "a.test.ts": TWO_ASSERTIONS },
      { "a.test.ts": "expect(1).toBe(1);\n" },
    );
    const changes = changesOf(testCase.repo, testCase.main, testCase.tip);
    breakObject(testCase, testCase.main, "a.test.ts");
    assert.throws(
      () => textRules({ cwd: testCase.repo, main: testCase.main, tip: testCase.tip, changes }),
      /a\.test\.ts/,
    );
  });

  it("not reading the tip's version is an error with its path, not «no marks»", () => {
    const testCase = repoWith(
      { "a.ts": "export const a = 1;\n" },
      { "a.ts": `// ${SUPPRESSES} x: y\nexport const a = 2;\n` },
    );
    const changes = changesOf(testCase.repo, testCase.main, testCase.tip);
    breakObject(testCase, testCase.tip, "a.ts");
    assert.throws(
      () => textRules({ cwd: testCase.repo, main: testCase.main, tip: testCase.tip, changes }),
      /a\.ts/,
    );
  });

  it("a git attribute that declares the file binary does not hide its lines", () => {
    const testCase = repoWith(
      { "a.test.ts": "expect(1).toBe(1);\n" },
      {
        ".gitattributes": "*.test.ts -diff\n",
        "a.test.ts": `expect(1).toBe(1);\nit.${SKIPS}("x", () => {});\n`,
      },
    );
    assert.match(rules(testCase).reds.join("\n"), /a\.test\.ts:2 adds a mark/);
  });

  it("an added line that starts with ++ is not mistaken for the diff's header", () => {
    const testCase = repoWith(
      { "a.test.ts": "expect(1).toBe(1);\n" },
      { "a.test.ts": `expect(1).toBe(1);\n++n; it.${SKIPS}("x", () => {});\n` },
    );
    assert.match(rules(testCase).reds.join("\n"), /a\.test\.ts:2 adds a mark/);
  });

  it("a path with brackets is read as a path and not as a pattern", () => {
    const testCase = repoWith(
      { "app/[id]/a.test.ts": "expect(1).toBe(1);\n", "app/i/a.test.ts": "expect(1).toBe(1);\n" },
      {
        // Read as a pattern, the path with brackets also matches app/i and repeats its mark.
        "app/[id]/a.test.ts": "expect(1).toBe(1);\nexpect(2).toBe(2);\n",
        "app/i/a.test.ts": `expect(1).toBe(1);\nit.${SKIPS}("x", () => {});\n`,
      },
    );
    const { reds } = rules(testCase);
    assert.equal(reds.length, 1, reds.join("\n"));
    assert.match(reds[0], /^app\/i\/a\.test\.ts:2 /);
  });
});

describe("the declarations, if the block cannot be read", () => {
  it("an unclosed compuerta block is an error and not a body with no declarations", () => {
    const { errors } = readDeclarations(
      "Text\n```compuerta\nafloja: a.test.ts | because I say so, sure\n",
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0], /left unclosed.*line 2/);
  });

  it("mentioning the block in the middle of a sentence is not opening it", () => {
    assert.deepEqual(readDeclarations("Paste a ```compuerta block into the PR.\n").errors, []);
  });
});

/** A fake executable, written in node. */
function executable(code) {
  const filePath = join(added(), "falso.mjs");
  writeFileSync(filePath, `#!/usr/bin/env node\n${code}`);
  chmodSync(filePath, 0o755);
  return filePath;
}

/** Leaves an environment variable set while `job` runs and restores it on the way out. */
async function withVariable(name, value, job) {
  const before = process.env[name];
  process.env[name] = value;
  try {
    return await job();
  } finally {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
}

function treeWithPackage() {
  const tree = added();
  write(tree, "packages/uno/package.json", '{"scripts":{"test":"vitest run"}}');
  write(tree, "packages/uno/src/a.test.ts", "// empty\n");
  return tree;
}

/** A fake vitest that leaves `report` where asked and exits with `code`. */
const fakeVitest = (report, code) =>
  executable(`import { writeFileSync } from "node:fs";
const output = process.argv.find((a) => a.startsWith("--outputFile=")).slice(13);
writeFileSync(output, ${JSON.stringify(report)}.replaceAll("__CWD__", process.cwd()));
process.exit(${code});
`);

const reportWith = (status) =>
  JSON.stringify({
    testResults: [
      {
        name: "__CWD__/src/a.test.ts",
        status: "passed",
        assertionResults: [{ title: "one", status: status }],
      },
    ],
  });

describe("what the test tools leave, if it cannot be read", () => {
  const list = (tree) =>
    listVitest({ tree, pkg: "packages/uno", outputFolder: added(), env: process.env });

  it("a truncated list of main (vitest exits badly without saying which file failed) is not taken as good", async () => {
    const r = await withVariable("COMPUERTA_VITEST", fakeVitest(reportWith("skipped"), 1), () =>
      list(treeWithPackage()),
    );
    assert.match(r.problem ?? "", /packages\/uno: .*exited with 1/);
  });

  it("a report that is not JSON is a problem that names the package, on listing and on running", async () => {
    const tree = treeWithPackage();
    await withVariable("COMPUERTA_VITEST", fakeVitest('{"testResults":[', 0), async () => {
      assert.match((await list(tree)).problem ?? "", /packages\/uno: .*could not read/);
      const run = await runVitest({
        tree,
        pkg: "packages/uno",
        outputFolder: added(),
        env: process.env,
      });
      assert.match(run.problem ?? "", /packages\/uno: .*could not read/);
    });
  });

  it("node:test exiting badly with no failed test in what was read is a problem", async () => {
    // A fake `node`: the output that gets read brings only passes and the process exits badly.
    const bin = added();
    writeFileSync(join(bin, "node"), "#!/bin/sh\necho 'ok 1 - passes'\nexit 1\n");
    chmodSync(join(bin, "node"), 0o755);
    const { problems } = await runNode({
      tree: added(),
      files: ["scripts/x.test.mjs"],
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.match(problems.join("\n"), /scripts\/x\.test\.mjs: exited with 1/);
  });

  function treeWithWalks({ withConfig }) {
    const tree = added();
    write(tree, "apps/web/package.json", "{}");
    write(tree, "apps/web/e2e/a.spec.ts", "// end-to-end\n");
    if (withConfig) write(tree, "apps/web/playwright.config.ts", "export default {};\n");
    return tree;
  }

  const fakePlaywright = (report, code) =>
    executable(
      `process.stdout.write(${JSON.stringify(JSON.stringify(report))});\nprocess.exitCode = ${code};\n`,
    );

  const ONE_LISTED = { suites: [{ title: "a", specs: [{ file: "a.spec.ts", title: "enters" }] }] };

  it("a list of end-to-end tests with load errors is not taken as good even if it brings some", async () => {
    const report = { ...ONE_LISTED, errors: [{ message: "b.spec.ts does not load" }] };
    const r = await withVariable("COMPUERTA_PLAYWRIGHT", fakePlaywright(report, 1), () =>
      listWalks(treeWithWalks({ withConfig: true }), process.env),
    );
    assert.match(r.problem ?? "", /b\.spec\.ts does not load/);
  });

  it("if listing end-to-end tests exits badly without saying why, neither", async () => {
    const r = await withVariable("COMPUERTA_PLAYWRIGHT", fakePlaywright(ONE_LISTED, 1), () =>
      listWalks(treeWithWalks({ withConfig: true }), process.env),
    );
    assert.match(r.problem ?? "", /exited with 1/);
  });

  it("having end-to-end tests without the configuration that lists them is a problem, not «there are none»", async () => {
    const r = await listWalks(treeWithWalks({ withConfig: false }), process.env);
    assert.match(r.problem ?? "", /apps\/web\/e2e\/a\.spec\.ts.*playwright\.config\.ts/);
  });
});
