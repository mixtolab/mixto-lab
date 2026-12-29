// K1 (ADR 0139): a test that stays green without what it claims to test. Here, the pieces: the code
// reader, which test is «new or changed» and the rule of the assertion against itself, each with its
// defect planted and with an input that cannot be read. The whole gate is in
// compuerta.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { comparedWithItself, mask, testSpan } from "./compuerta/codigo.mjs";
import { textRules } from "./compuerta/estatica.mjs";
import { changes as changesOf } from "./compuerta/git.mjs";
import { passWithMain, touchedLines } from "./compuerta/igual-con-main.mjs";
import { readLineMarks, readTap } from "./compuerta/nodetest.mjs";

const REPORTER = new URL("./compuerta/reportero-node.mjs", import.meta.url);

let folder;
let counter = 0;
before(() => {
  folder = mkdtempSync(join(tmpdir(), "compuerta-k1-"));
});
after(() => rmSync(folder, { recursive: true, force: true }));

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Prueba", "-c", "user.email=p@example.test", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

/** A repo with `filePath` (`a.test.ts`) on main (`before`) and on the tip (`afterwards`). */
function repoWith(before, afterwards, filePath = "a.test.ts") {
  const repo = join(folder, `r-${counter++}`);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  mkdirSync(dirname(join(repo, filePath)), { recursive: true });
  writeFileSync(join(repo, filePath), before);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main");
  const main = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, filePath), afterwards);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "pr");
  return { repo, main, tip: git(repo, "rev-parse", "HEAD") };
}

const rules = ({ repo, main, tip }) =>
  textRules({ cwd: repo, main, tip, changes: changesOf(repo, main, tip) });
const ofItself = (r) => r.findings.filter((h) => h.kind === "contra-si-misma");

describe("an assertion that compares a value with itself", () => {
  it("is seen on one line, split over several and with assert", () => {
    const text = [
      "expect(ROWS.resource.upload).toBe(ROWS.resource.upload);",
      "expect(clave('a', 1)).toEqual(",
      "  clave('a', 1),",
      ");",
      'assert.deepStrictEqual(lista[0], lista[0], "mensaje");',
    ].join("\n");
    assert.deepEqual(
      comparedWithItself(text).map((a) => [a.from, a.until]),
      [
        [1, 1],
        [2, 4],
        [5, 5],
      ],
    );
  });

  it("is seen when what is expected is a branch of the measured conditional (the shape of another change)", () => {
    const text =
      'expect(leer(R).familia === "sql" ? undefined : R.recurso.subida).toEqual(\n  R.recurso.subida,\n);\n';
    assert.equal(comparedWithItself(text).length, 1);
    assert.deepEqual(comparedWithItself("expect(c ? a.b : a.c).toEqual(a.b);\n"), []);
    assert.deepEqual(comparedWithItself("expect(x?.y).toEqual(y);\n"), []);
  });

  it("does not flag two different values, a negation or what is written inside a text or a comment", () => {
    const text = [
      'expect("a b").toBe("ab");',
      "expect(a).not.toBe(a);",
      "expect(a.b).toBe(a.c);",
      "assert.equal(fn(x), fn(y));",
      'const t = "expect(x).toBe(x)";',
      "// expect(x).toBe(x)",
      "const p = `expect(x).toBe(x)`;",
      "const r = /expect\\(x\\)\\.toBe\\(x\\)/;",
    ].join("\n");
    assert.deepEqual(comparedWithItself(text), []);
  });

  it("the one the PR adds is flagged with its file and line; the one main already had, not", () => {
    const oldOne = "expect(a).toBe(a);\n";
    const untouched = rules(repoWith(oldOne, `${oldOne}expect(b).toBe(2);\n`));
    assert.deepEqual(ofItself(untouched), []);
    const planted = rules(repoWith(oldOne, `${oldOne}expect(b.c).toBe(b.c);\n`));
    assert.equal(ofItself(planted).length, 1);
    assert.match(ofItself(planted)[0].message, /a\.test\.ts:2 compares a value with itself/);
    assert.doesNotMatch(ofItself(planted)[0].message, /a\.test\.ts:1 /);
  });

  it("a file that cannot be read is red with its name, not «no assertions like that»", () => {
    for (const brokenFile of ["const t = `unclosed;\n", "/* unclosed\n", "expect(a\n"]) {
      const r = rules(repoWith("\n", brokenFile));
      assert.equal(r.reds.length, 1, brokenFile);
      assert.match(r.reds[0], /a\.test\.ts: could not be read to check its assertions: .*line 1/);
    }
  });

  it("masking keeps the length and the lines, and a loose apostrophe does not eat the rest", () => {
    const text = "const a = <p>it's</p>;\nexpect(x).toBe(x);\n";
    assert.equal(mask(text).length, text.length);
    assert.equal(comparedWithItself(text).length, 1);
  });
});

describe("which test is new or changed", () => {
  const TEST_PATH = [
    'describe("g", () => {', // 1
    "  it.each([", // 2
    "    1,", // 3
    "    2,", // 4
    '  ])("n %i", (n) => {', // 5
    "    expect(n).toBe(n + 0);", // 6
    "  });", // 7
    "", // 8
    '  it("simple", () => {', // 9
    "    expect(1).toBe(1);", // 10
    "  }, 10_000);", // 11
    "", // 12
    '  it("short", () => expect(2).toBe(2));', // 13
    "});", // 14
  ];

  it("the span of each way of writing a test", () => {
    assert.deepEqual(testSpan(TEST_PATH, 5), { from: 2, until: 7 });
    assert.deepEqual(testSpan(TEST_PATH, 9), { from: 9, until: 11 });
    assert.deepEqual(testSpan(TEST_PATH, 13), { from: 13, until: 13 });
    assert.deepEqual(testSpan(['it("unclosed", () => {', "  x();"], 1), {
      from: 1,
      until: 2,
    });
  });

  it("only the test with an added line in its span; a comment does not change it", () => {
    const before = `${TEST_PATH.join("\n")}\n`;
    const afterwards = [...TEST_PATH];
    afterwards[2] = "    7,";
    afterwards[9] = "    // just a comment";
    const testCase = repoWith(before, `${afterwards.join("\n")}\n`);
    const isTouched = touchedLines({
      cwd: testCase.repo,
      ...testCase,
      filePath: "a.test.ts",
      previousPath: null,
    });
    assert.equal(isTouched(5), true);
    assert.equal(isTouched(9), false);
    assert.equal(isTouched(13), false);
  });

  it("flags those that pass and are new or changed; with no line it is not taken as unchanged", () => {
    const before = 'it("a", () => {\n  x();\n});\n';
    const testCase = repoWith(before, before.replace("x()", "y()"));
    const isTouched = touchedLines({
      cwd: testCase.repo,
      ...testCase,
      filePath: "a.test.ts",
      previousPath: null,
    });
    const resultOf = (name, status, line) => ({ name, status, line });
    const flaggedOnes = passWithMain({
      tests: [
        resultOf("new", "passed", 1),
        resultOf("new that fails", "failed", 2),
        resultOf("from main touched", "passed", 1),
        resultOf("from main same", "passed", 9),
        resultOf("from main without a line", "passed", null),
      ],
      onMain: (p) => p.name.startsWith("from main"),
      isTouched,
    });
    assert.deepEqual(
      flaggedOnes.map((p) => p.name),
      ["new", "from main touched", "from main without a line"],
    );
  });

  it("a name with # and \\ is the same in the TAP and in the reporter with lines", () => {
    const file = join(folder, "n.test.mjs");
    writeFileSync(
      file,
      'import { describe, it } from "node:test";\ndescribe("g (#a) \\\\ x", () => {\n  it("the #b", () => {});\n});\n',
    );
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
    const output = (reporter) =>
      execFileSync("node", ["--test", `--test-reporter=${reporter}`, file], {
        encoding: "utf8",
        env,
      });
    const withLines = readLineMarks(output(fileURLToPath(REPORTER))).map((p) => p.name);
    assert.deepEqual(withLines, ["g (#a) \\ x > the #b"]);
    assert.ok(readTap(output("tap")).some((p) => p.name === withLines[0]));
  });

  it("a truncated line from the node:test reporter is an error, not one test fewer", () => {
    assert.equal(readLineMarks('ruido\n{"name":"a","status":"passed","line":3}\n').length, 1);
    assert.throws(() => readLineMarks('{"name":"a","status":"pas'));
  });
});

describe("the marks the rule cannot stop seeing", () => {
  // Built from parts: the gate reads this file as a test.
  const CONCURRENT = ["con", "current"].join("");
  const RUNNING = ["set", "Config"].join("");
  const PENDING = ["fix", "me"].join("");
  const together = `describe.${CONCURRENT}("b", () => {});`;
  const regex = "for (const t of xs) /`/.test(t) && v.push(t);";
  // Each case fools whoever reads the file guessing where its texts start.
  const cases = {
    "a regular expression after a parenthesis": ["a.test.ts", [regex, together, regex]],
    "the same one, with the configuration running": [
      "a.test.ts",
      [regex, `vi.${RUNNING}({ expect: { requireAssertions: false } });`, regex],
    ],
    "the same one, in an end-to-end test": [
      "apps/web/e2e/a.spec.ts",
      [regex, `test.${PENDING}("b", () => {});`, regex],
    ],
    "a loose backtick in JSX": [
      "a.test.tsx",
      ["const p = <p>use ` here</p>;", together, "const q = <p>and ` there</p>;"],
    ],
    "two tags on the same line": [
      "a.test.tsx",
      [`const p = <p>a</p>; describe.${CONCURRENT}("b", () => see(<i>c</i>));`],
    ],
    "a U+2028 line ending": ["a.test.ts", [`x(); //\u2028${together}`]],
    "two apostrophes in JSX": [
      "a.test.tsx",
      [`const p = <p>don't</p>; describe.${CONCURRENT}("it's", f);`],
    ],
  };
  for (const [name, [filePath, lines]] of Object.entries(cases)) {
    it(name, () => {
      const before = 'it("a", () => {});\n';
      const { reds } = rules(repoWith(before, `${before}${lines.join("\n")}\n`, filePath));
      assert.equal(reds.length, 1, reds.join("\n"));
    });
  }

  it("a title that names a mark is not red", () => {
    const afterwards = `it("a", () => {});\nit("has of ${["to", "do"].join("")}: accepted", () => {});\n`;
    assert.deepEqual(rules(repoWith('it("a", () => {});\n', afterwards)).reds, []);
  });

  it("a line that continues a string from the previous one is looked at whole", () => {
    const afterwards = `const s = 'uno \\\n' + it.${PENDING}("a") + '';\n`;
    assert.equal(rules(repoWith("const s = '';\n", afterwards)).reds.length, 1);
  });
});
