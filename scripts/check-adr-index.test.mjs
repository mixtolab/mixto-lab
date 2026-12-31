import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { reviewAdrIndex } from "./check-adr-index.mjs";

const SCRIPT = fileURLToPath(new URL("./check-adr-index.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const folders = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A made-up copy of the repo with these files (relative path → text). */
function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "mixto-adr-"));
  folders.push(root);
  write(root, files);
  return root;
}

function write(root, files) {
  for (const [filePath, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, filePath)), { recursive: true });
    writeFileSync(join(root, filePath), text);
  }
}

const decision = (number, body = "") =>
  `# ${number}. Decision ${number}\n\nDate: 2026-01-02. Status: accepted.\n${body}`;
const README = { "docs/adr/README.md": "# Technical decisions\n\nThe folder is the list.\n" };
const BOTH = {
  ...README,
  "docs/adr/0001-one.md": decision("0001"),
  "docs/adr/0002-another.md": decision("0002"),
};
const problems = (files) => reviewAdrIndex(repo(files)).problems;

test("the repo's decisions are in order, and they were looked at", () => {
  const result = reviewAdrIndex(ROOT);
  assert.deepEqual(result.problems, []);
  assert.ok(result.files > 0);
});

test("decisions with no table flag nothing, even if numbers are missing", () => {
  const result = reviewAdrIndex(repo({ ...BOTH, "docs/adr/0007-later.md": decision("0007") }));
  assert.equal(result.files, 3);
  assert.deepEqual(result.problems, []);
});

test("two branches that each add a decision merge one after the other without a conflict", () => {
  const root = repo(BOTH);
  const git = (...args) => {
    const run = spawnSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      // Nothing of the machine's configuration: neither its hooks nor its signing.
      { cwd: root, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } },
    );
    assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stdout}${run.stderr}`);
    return run.stdout;
  };
  git("init", "--quiet", "--initial-branch=main");
  git("add", ".");
  git("commit", "--quiet", "-m", "base");
  for (const [branch, number] of [
    ["first", "0003"],
    ["second", "0004"],
  ]) {
    git("switch", "--quiet", "-c", branch, "main");
    write(root, { [`docs/adr/${number}-${branch}.md`]: decision(number) });
    // Adding the decision asks for nothing else: the check is already green.
    assert.deepEqual(reviewAdrIndex(root).problems, []);
    git("add", ".");
    git("commit", "--quiet", "-m", branch);
    // What the branch had to edit to add its decision: its own file and nothing else.
    assert.equal(git("diff", "--name-only", "main").trim(), `docs/adr/${number}-${branch}.md`);
  }
  git("switch", "--quiet", "main");
  git("merge", "--quiet", "--no-ff", "-m", "one", "first");
  git("merge", "--quiet", "--no-ff", "-m", "two", "second");
  assert.equal(reviewAdrIndex(root).files, 4);
  assert.deepEqual(reviewAdrIndex(root).problems, []);
});

test("a repeated number goes red and names both decisions", () => {
  const marked = problems({ ...BOTH, "docs/adr/0002-repeated.md": decision("0002") });
  assert.equal(marked.length, 1);
  assert.match(
    marked[0],
    /^docs\/adr\/0002-repeated\.md:1: two decisions use the number 0002: this one and 0002-another\.md\./,
  );
});

test("a decision without title, date or status goes red", () => {
  const cases = [
    ["Date: 2026-01-02. Status: accepted.\n", /has no title/],
    ["# 0002 Without the dot\n\nDate: 2026-01-02. Status: accepted.\n", /has no title/],
    ["# 0009. Another number\n\nDate: 2026-01-02. Status: accepted.\n", /heading says 0009/],
    ["# 0002. T\n\nStatus: accepted.\n", /has no `Date/],
    ["# 0002. T\n\nDate: soon. Status: accepted.\n", /has no `Date/],
    ["# 0002. T\n\nDate: 2026-01-02.\n", /has no `Status/],
    ["# 0002. T\n\n## Context\n\nDate: 2026-01-02. Status: accepted.\n", /has no `Date/],
  ];
  for (const [text, expected] of cases) {
    assert.match(problems({ ...BOTH, "docs/adr/0002-another.md": text })[0], expected, text);
  }
});

test("the ways the decisions already write their date and status are understood", () => {
  for (const head of [
    "- State: accepted\n- Date: 2026-12-30",
    "Date: 30-Dec-2026. Status: proposed.",
    "Date: 2026-01-02. Task 9 of F9b.\nStatus: accepted.",
  ]) {
    const files = { ...BOTH, "docs/adr/0002-another.md": `# 0002. T\n\n${head}\n` };
    assert.deepEqual(problems(files), [], head);
  }
  const dotted = "# 0002 · T\n\nDate: 2026-01-02. Status: ok.\n";
  assert.deepEqual(problems({ ...BOTH, "docs/adr/0002-another.md": dotted }), []);
});

test("a link to a decision that does not exist is named with its line", () => {
  const body = [
    "",
    "[there](0001-one.md), [a part](./0001-one.md#why) and [from the root](/docs/adr/0001-one.md).",
    "An example in code is not a link: `[x](0009-none.md)`.",
    "```md",
    "[x](0009-none.md)",
    "```",
    "[gone](0009-none.md) and [misplaced](docs/adr/0001-one.md).",
    "",
  ].join("\n");
  assert.deepEqual(problems({ ...BOTH, "docs/adr/0002-another.md": decision("0002", body) }), [
    "docs/adr/0002-another.md:10: links to a decision that does not exist: 0009-none.md",
    "docs/adr/0002-another.md:10: links to a decision that does not exist: docs/adr/0001-one.md",
  ]);
});

test("a row written back in the README goes red with its line", () => {
  for (const row of [
    "| 0002 | Another | F0 · 2 |",
    "| [0002](0002-another.md) | Another |",
    "0002 | Another | F0 · 2 |",
  ]) {
    const files = { ...BOTH, "docs/adr/README.md": `# Decisions\n\n${row}\n` };
    assert.match(problems(files)[0], /^docs\/adr\/README\.md:3: remove this row/, row);
  }
});

test("a README or a folder that cannot be read go red", () => {
  const { "docs/adr/README.md": _, ...noReadme } = BOTH;
  assert.match(problems(noReadme)[0], /could not be looked at: ENOENT/);
  assert.match(problems({ "other.txt": "" })[0], /could not be looked at: ENOENT/);
  assert.ok(problems(README).includes("docs/adr:1: no ADR was found"));
});

test("a file with another name in the folder goes red", () => {
  assert.deepEqual(problems({ ...BOTH, "docs/adr/draft.md": "x" }), [
    "docs/adr/draft.md:1: is not named `NNNN-topic.md`",
  ]);
});

test("the script exits with 1 and names the file; in green it says how much it looked at", () => {
  const run = (files, ...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo(files), encoding: "utf8" });
  const wrong = run({ ...BOTH, "docs/adr/0002-another.md": "x" });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /docs\/adr\/0002-another\.md:1: has no title/);
  const ok = run(BOTH);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /2 files/);
});

test("--list makes the table from the files", () => {
  const phased = "# 0002. A \\ b | c\n\nPhase and task: F0 · 2\n\nDate: 2026-01-02. Status: ok.\n";
  const list = spawnSync(process.execPath, [SCRIPT, "--list"], {
    cwd: repo({ ...BOTH, "docs/adr/0002-another.md": phased }),
    encoding: "utf8",
  });
  assert.equal(list.status, 0);
  assert.deepEqual(list.stdout.trim().split("\n").slice(2), [
    "| 0001 | Decision 0001 | 2026-01-02 |  |",
    "| 0002 | A \\ b \\| c | 2026-01-02 | F0 · 2 |",
  ]);
});
