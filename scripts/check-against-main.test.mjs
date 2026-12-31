// `check-against-main.mjs`: what it says before a pull request is opened has to be what phase C of
// the test gate says in the CI, on the same fake repos the gate's tests use.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  buildPr,
  environment,
  folder,
  git,
  main,
  next,
  ROOT,
  SUM_TEST,
  write,
} from "./compuerta/testing/gate.mjs";

/** Runs the command from the repo, as a person would, and waits. */
function check(repo, { base = main, body = null, env = {} } = {}) {
  const args = [join(ROOT, "scripts/check-against-main.mjs"), base];
  if (body !== null) {
    const file = join(folder, `body-${next()}.md`);
    writeFileSync(file, `\`\`\`compuerta\n${body.join("\n")}\n\`\`\`\n`);
    args.push("--body", file);
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: repo, env: { ...environment, ...env } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => {
        output += chunk;
      });
    }
    child.on("close", (code) => resolve({ code, output }));
  });
}

/** Where a run leaves its temporary files, to see that it takes them away. */
function ownTemporaries() {
  const path = join(folder, `tmp-${next()}`);
  mkdirSync(path);
  return {
    env: { TMPDIR: path },
    left: () => readdirSync(path).filter((name) => name.startsWith("against-main-")),
  };
}

/** One test main already satisfies, one only the PR's code does, and a node:test main satisfies. */
const prWithOneOfEach = () =>
  buildPr((repo) => {
    write(
      repo,
      "packages/one/src/add.ts",
      "export const add = (a: number, b: number, c = 0): number => a + b + c;\n",
    );
    write(
      repo,
      "packages/one/src/add.test.ts",
      SUM_TEST.replace(
        "    expect(add(0, 5)).toBe(5);\n  });\n",
        "    expect(add(0, 5)).toBe(5);\n    expect(add(0, 0)).toBe(0);\n  });\n" +
          '  it("adds three", () => {\n    expect(add(1, 2, 3)).toBe(6);\n  });\n',
      ),
    );
    write(
      repo,
      "scripts/already.test.mjs",
      'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\n' +
        'test("main already does it", () => {\n  assert.equal(1 + 1, 2);\n});\n',
    );
  });

const TOUCHED = "packages/one/src/add.test.ts :: add > adds with zero";
const NEW_NODE = "scripts/already.test.mjs :: main already does it";
const DECLARED = [
  `igual-con-main: ${TOUCHED} | guard of what was already there`,
  `igual-con-main: ${NEW_NODE} | guard of what was already there`,
];

describe("the check against main before opening a pull request", () => {
  it("names each new or touched test that main also passes, and leaves the tree and no rubbish", async () => {
    const repo = prWithOneOfEach();
    const tip = git(repo, "rev-parse", "HEAD");
    const temporaries = ownTemporaries();
    const r = await check(repo, { env: temporaries.env });
    assert.equal(r.code, 1, r.output);
    assert.match(r.output, /add\.test\.ts:8 \(the PR changes it\)/);
    assert.match(r.output, /already\.test\.mjs:4 \(it is new\)/);
    assert.ok(r.output.includes(`igual-con-main: ${TOUCHED} | <reason>`), r.output);
    assert.ok(r.output.includes(`igual-con-main: ${NEW_NODE} | <reason>`), r.output);
    assert.doesNotMatch(r.output, /adds three|adds two numbers/);
    assert.equal(git(repo, "rev-parse", "HEAD"), tip);
    assert.equal(git(repo, "status", "--porcelain"), "");
    assert.deepEqual(temporaries.left(), []);
  });

  it("leaves out what the description declares, and asks to remove what declares nothing", async () => {
    const repo = prWithOneOfEach();
    const clean = await check(repo, { body: DECLARED });
    assert.equal(clean.code, 0, clean.output);
    assert.match(clean.output, /Nothing left to declare: .* 2 already declared/);
    const stale = "packages/one/src/add.test.ts :: add > adds two numbers";
    const over = await check(repo, {
      body: [...DECLARED, `igual-con-main: ${stale} | it is not true any more`],
    });
    assert.equal(over.code, 1, over.output);
    assert.ok(over.output.includes(`Unused declaration`), over.output);
    assert.ok(over.output.includes(stale), over.output);
  });

  it("compares with the base it is given, for a pull request on top of another", async () => {
    const test = (name) =>
      `import { expect, it } from "vitest";\n\nit("${name}", () => {\n  expect(1 + 1).toBe(2);\n});\n`;
    let below = "";
    const repo = buildPr((r) => {
      write(r, "packages/one/src/below.test.ts", test("of the branch below"));
      git(r, "add", "-A");
      git(r, "commit", "-q", "-m", "the branch below");
      below = git(r, "rev-parse", "HEAD");
      write(r, "packages/one/src/above.test.ts", test("of this branch"));
    });
    const r = await check(repo, { base: below });
    assert.equal(r.code, 1, r.output);
    assert.match(r.output, /above\.test\.ts :: of this branch \| <reason>/);
    assert.doesNotMatch(r.output, /below\.test\.ts/);
  });

  it("says what it could not know: a file that does not load, a service, a loop", async () => {
    const repo = buildPr((r) => {
      write(r, "packages/one/src/later.ts", "export const LATER = 1;\n");
      write(
        r,
        "packages/one/src/later.test.ts",
        'import { expect, it } from "vitest";\nimport { LATER } from "./later";\n\n' +
          'it("is later", () => {\n  expect(LATER).toBe(1);\n});\n',
      );
      write(
        r,
        "packages/one/src/stored.test.ts",
        'import { it } from "vitest";\n\nit("needs a database", () => {\n' +
          '  throw new Error("no database: TEST_DATABASE_URL is " + process.env.TEST_DATABASE_URL);\n' +
          "});\n",
      );
      write(
        r,
        "packages/one/src/kinds.test.ts",
        'import { expect, it } from "vitest";\nimport { KINDS } from "./kinds";\n\n' +
          "const MORE = [...KINDS];\n\n" +
          'it.each(KINDS)("kind %s is text", (kind) => {\n  expect(typeof kind).toBe("string");\n});\n',
      );
    });
    // Set and not answering (port 0): taken away, so that nothing passes for a red of main's code.
    const r = await check(repo, { env: { TEST_DATABASE_URL: "postgres://u:p@127.0.0.1:0/x" } });
    assert.equal(r.code, 0, r.output);
    assert.match(r.output, /stored\.test\.ts: some of its tests did not really run here/);
    assert.match(r.output, /\(TEST_DATABASE_URL not set\)/);
    assert.match(r.output, /Nothing left to declare in what was checked/);
    assert.match(r.output, /later\.test\.ts does not load, or a hook of it fails/);
    assert.match(r.output, /kinds\.test\.ts:6: 3 tests built from this line/);
  });

  it("does not start with changes that are not committed, and takes its tree away when it fails", async () => {
    const dirtyTree = buildPr(
      (r) => write(r, "packages/one/src/add.test.ts", `${SUM_TEST}// later\n`),
      { dirty: true },
    );
    const refused = await check(dirtyTree);
    assert.equal(refused.code, 2, refused.output);
    assert.match(refused.output, /uncommitted changes/);

    const temporaries = ownTemporaries();
    const failed = await check(prWithOneOfEach(), {
      env: { ...temporaries.env, COMPUERTA_INSTALACION: "echo no network >&2; exit 1" },
    });
    assert.equal(failed.code, 2, failed.output);
    assert.match(failed.output, /Could not install the dependencies/);
    assert.deepEqual(temporaries.left(), []);
  });
});
