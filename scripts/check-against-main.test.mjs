// `check-against-main.mjs`: what it says before a pull request is opened has to be what the text rules
// and phases A and C of the test gate say in the CI, on the same fake repos the gate's tests use.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
  runCommand as runGate,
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

  it("says what the text of the change asks to declare, and what it cannot carry", async () => {
    const silenced = ["biome", "ignore"].join("-");
    const isolated = ["f", "it"].join("");
    const withText = (mark) =>
      buildPr((repo) => {
        write(
          repo,
          "packages/one/src/add.ts",
          `// ${silenced} lint/style/noVar: the reason\n` +
            "export const add = (a: number, b: number, c = 0): number => a + b + c;\n",
        );
        write(
          repo,
          "packages/one/src/add.test.ts",
          SUM_TEST.replace(
            "    expect(add(0, 5)).toBe(5);\n  });\n",
            "    expect(add(0, 5)).toBe(5);\n  });\n" +
              `  it("adds three", () => {\n    const ${mark} = (n: number) => add(1, 2, n);\n` +
              `    expect(${mark}(3)).toBe(6);\n  });\n`,
          ),
        );
      });
    const silence = "supresion: packages/one/src/add.ts";
    const asked = await check(withText("three"));
    assert.equal(asked.code, 1, asked.output);
    assert.ok(asked.output.includes(silence), asked.output);
    const answered = await check(withText("three"), { body: [`${silence} | a var is needed`] });
    assert.ok(!answered.output.includes(silence), answered.output);
    // The name of a mark isolates a test, whatever it is the name of: it is not declared, it is changed.
    const isolating = await check(withText(isolated), { body: [`${silence} | a var is needed`] });
    assert.equal(isolating.code, 1, isolating.output);
    assert.match(isolating.output, /isolates or leaves a test pending/);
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

/**
 * A base of its own with a file of four tests and a node:test one, and on top of it a change that
 * leaves the tests of the base failing in each way the gate tells apart: one by one, a whole file
 * (removed), node:test, and a file the branch does not touch, reached through a changed helper.
 */
function prThatChangesBehaviour() {
  const many = ["one", "two", "three", "four"]
    .map((name) => `it("${name}", () => {\n  expect(half(4)).toBe(2);\n});\n`)
    .join("");
  const nodeTest = (value) =>
    'import assert from "node:assert/strict";\nimport { test } from "node:test";\n' +
    'import { ANSWER } from "./answer.mjs";\n\n' +
    `test("the answer", () => {\n  assert.equal(ANSWER, ${value});\n});\n`;
  let base = "";
  const repo = buildPr((r) => {
    write(r, "packages/one/src/half.ts", "export const half = (n: number): number => n / 2;\n");
    write(
      r,
      "packages/one/src/many.test.ts",
      `import { expect, it } from "vitest";\nimport { half } from "./half";\n\n${many}`,
    );
    write(r, "scripts/answer.mjs", "export const ANSWER = 42;\n");
    write(r, "scripts/answer.test.mjs", nodeTest(42));
    git(r, "add", "-A");
    git(r, "commit", "-q", "-m", "the base");
    base = git(r, "rev-parse", "HEAD");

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
    write(r, "packages/one/src/half.ts", "export const half = (n: number): number => n / 4;\n");
    rmSync(join(r, "packages/one/src/many.test.ts"));
    write(r, "scripts/answer.mjs", "export const ANSWER = 43;\n");
    write(r, "scripts/answer.test.mjs", nodeTest(43));
    write(
      r,
      "packages/one/src/double.ts",
      "export const double = (n: number): number => n * 2 + 1;\n",
    );
    write(
      r,
      "packages/one/src/testing/helper.ts",
      'import { expect } from "vitest";\n\nexport function check(value: number, expected: number): void {\n' +
        "  expect(value).toBeGreaterThanOrEqual(expected);\n}\n",
    );
  });
  return { repo, base };
}

const CHANGED = [
  "cambia-conducta-archivo: packages/one/src/many.test.ts",
  "cambia-conducta: packages/one/src/add.test.ts :: add > adds two numbers",
  "cambia-conducta: packages/one/src/add.test.ts :: add > adds with zero",
  "cambia-conducta: packages/two/src/uses.test.ts :: the double goes through the helper",
  "cambia-conducta: scripts/answer.test.mjs :: the answer",
];

/** The lines of a change of behaviour that a run asks to paste. */
const asked = (output) =>
  [...output.matchAll(/^ *(cambia-conducta(?:-archivo)?: .+) \| <reason>$/gm)]
    .map((match) => match[1])
    .sort();

describe("the tests of the base with the branch's code, before opening a pull request", () => {
  it("asks for the same lines as the gate, and leaves the tree and no rubbish", async () => {
    const { repo, base } = prThatChangesBehaviour();
    const temporaries = ownTemporaries();
    const [r, gate] = await Promise.all([
      check(repo, { base, env: temporaries.env }),
      runGate(repo, { base }),
    ]);
    assert.equal(r.code, 1, r.output);
    assert.deepEqual(asked(r.output), CHANGED, r.output);
    assert.deepEqual(asked(gate.output), CHANGED, gate.output);
    // The removed file also needs `quita`, which this does not look at: it says so.
    assert.match(r.output, /tests that disappear \(`quita`\)/);
    assert.equal(git(repo, "status", "--porcelain"), "");
    assert.deepEqual(temporaries.left(), []);
  });

  it("leaves out what the description declares, and asks to remove what declares nothing", async () => {
    const { repo, base } = prThatChangesBehaviour();
    const declared = CHANGED.map((line) => `${line} | it is the change this asks for`);
    const elsewhere = "cambia-conducta-archivo: apps/web/e2e | it cannot be listed any more";
    const clean = await check(repo, { base, body: [...declared, elsewhere] });
    assert.equal(clean.code, 0, clean.output);
    assert.match(clean.output, /Nothing left to declare.*5 already declared/);
    assert.match(clean.output, /did not run what these lines are about.*\n.*apps\/web\/e2e/);
    const stale = "packages/one/src/subtract.test.ts :: subtracts two numbers";
    const over = await check(repo, {
      base,
      body: [...declared, `cambia-conducta: ${stale} | it is not true`],
    });
    assert.equal(over.code, 1, over.output);
    assert.ok(over.output.includes(`Unused declaration`), over.output);
    assert.ok(over.output.includes(stale), over.output);
  });

  it("runs them also when the branch only removes test files", async () => {
    const repo = buildPr((r) => {
      rmSync(join(r, "packages/one/src/subtract.test.ts"));
      write(
        r,
        "packages/one/src/subtract.ts",
        "export const subtract = (a: number, b: number): number => b - a;\n",
      );
    });
    const r = await check(repo);
    assert.equal(r.code, 1, r.output);
    assert.deepEqual(asked(r.output), [
      "cambia-conducta: packages/one/src/subtract.test.ts :: subtracts two numbers",
    ]);
  });

  it("asks for nothing it cannot know: a test of the base skipped or failing for a service", async () => {
    let base = "";
    const stored =
      'import { expect, it } from "vitest";\n\n' +
      'it.skipIf(!process.env.TEST_DATABASE_URL)("is stored", () => {\n  expect(1).toBe(1);\n});\n' +
      'it("is read", () => {\n  expect(String(process.env.TEST_REDIS_URL ?? "TEST_REDIS_URL is not set")).toBe("");\n});\n';
    const repo = buildPr((r) => {
      write(r, "packages/one/src/stored.test.ts", stored);
      git(r, "add", "-A");
      git(r, "commit", "-q", "-m", "the base");
      base = git(r, "rev-parse", "HEAD");
      write(r, "packages/one/src/stored.test.ts", `${stored}// later\n`);
    });
    // Set and not answering (port 0), as on a machine without them.
    const r = await check(repo, {
      base,
      env: {
        TEST_DATABASE_URL: "postgres://u:p@127.0.0.1:0/x",
        TEST_REDIS_URL: "redis://127.0.0.1:0",
      },
    });
    assert.deepEqual(asked(r.output), [], r.output);
    assert.equal(r.code, 0, r.output);
    assert.match(
      r.output,
      /stored\.test\.ts of the base: some of its tests did not really run here/,
    );
    assert.match(r.output, /Nothing left to declare in what was checked/);
  });
});
