import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { commandsIn, GENERATED, guideParts, pathsIn, reviewGuides } from "./check-guides.mjs";

const SCRIPT = fileURLToPath(new URL("./check-guides.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const folders = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const BASE = {
  "package.json": JSON.stringify({ scripts: { test: "x", "check:all": "x" } }),
  "apps/web/package.json": JSON.stringify({ name: "@invented/web", scripts: { start: "x" } }),
  "packages/connector-one/package.json": JSON.stringify({
    name: "@invented/connector-one",
    scripts: { test: "x" },
  }),
  "packages/connector-one/src/config.ts": [
    "// VARIABLE_ONLY_COMMENTED is no longer read",
    "export const a = process.env.VARIABLE_THAT_IS_READ;",
  ].join("\n"),
  "packages/connector-one/src/config.test.ts": 'const b = "VARIABLE_ONLY_IN_TEST";\n',
};
const OK = [
  "# Guide",
  "",
  "Run `pnpm check:all` and look at `packages/connector-one/src/config.ts:2` with",
  "`VARIABLE_THAT_IS_READ=1`. See [the other](other.md#part).",
  "",
  "```sh",
  "pnpm --filter @invented/web start   # or pnpm whatever",
  "pnpm install --frozen-lockfile && pnpm test",
  "```",
].join("\n");

/** An invented copy of the repo: the base, the guide `docs/g/guide.md` and whatever is added. */
function repo(guide = OK, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "mixto-guides-"));
  folders.push(root);
  const files = { ...BASE, "docs/g/other.md": "Other.\n", "docs/g/guide.md": guide, ...extra };
  for (const [filePath, text] of Object.entries(files)) {
    if (text === null) continue;
    mkdirSync(dirname(join(root, filePath)), { recursive: true });
    writeFileSync(join(root, filePath), text);
  }
  return root;
}

const ONLY = {
  guides: { files: [], folders: ["docs/g"] },
  exceptions: new Map(),
  generated: new Map(),
};
const review = (guide, extra, options) => reviewGuides(repo(guide, extra), { ...ONLY, ...options });
/** The problems of the guide that matches with one more line (the tenth). */
const withLine = (line) => review(`${OK}\n${line}`).problems;

test("what the repo's guides name exists, and all four kinds were looked at", () => {
  const { looked, problems } = reviewGuides(ROOT);
  assert.deepEqual(problems, []);
  assert.ok(looked.guides >= 7);
  for (const howMany of Object.values(looked)) assert.ok(howMany > 0);
});

test("each path not looked for because it is generated is in .gitignore", () => {
  const patterns = readFileSync(join(ROOT, ".gitignore"), "utf8")
    .split("\n")
    .filter((l) => l !== "" && !/^[#!]/.test(l))
    .map((l) => l.replace(/\/$/, ""));
  for (const filePath of GENERATED.keys()) {
    assert.ok(
      patterns.some((p) => filePath === p || (!p.includes("/") && filePath.endsWith(`/${p}`))),
      filePath,
    );
  }
});

test("a guide that matches flags nothing", () => {
  assert.deepEqual(review(OK), {
    looked: { guides: 2, paths: 2, commands: 4, variables: 1 },
    problems: [],
  });
});

test("a path or a link that does not exist is named with its line", () => {
  assert.deepEqual(withLine("Look at `packages/connector-one/src/no-more.ts`."), [
    "docs/g/guide.md:10: the path `packages/connector-one/src/no-more.ts` does not exist",
  ]);
  assert.deepEqual(withLine("See [the deleted one](deleted.md)."), [
    "docs/g/guide.md:10: the link `deleted.md` leads nowhere",
  ]);
  assert.deepEqual(
    withLine("With `<something>`, `packages/connector-<id>/src/config.ts` works."),
    [],
  );
  assert.match(withLine("And `packages/source-<id>`.")[0], /guide\.md:10: the path/);
});

test("a span's line is its own even if the paragraph starts earlier", () => {
  assert.match(
    withLine("A paragraph\nthat goes on and names `scripts/no.mjs`.")[0],
    /guide\.md:11:/,
  );
});

test("a command that is not a script or a package that does not exist gives red", () => {
  const cases = [
    ["`pnpm check:none`", /there is no `check:none` script in the root package\.json/],
    ["`pnpm --filter @invented/web measure`", /the package has no `measure` script/],
    ["`pnpm -s --filter @invented/nobody exec x`", /there is no package with that name/],
    ["`DATUM=1 pnpm run check:none`", /there is no `check:none` script/],
  ];
  for (const [line, expected] of cases) {
    const problems = withLine(line);
    assert.equal(problems.length, 1, line);
    assert.match(problems[0], expected);
    assert.match(problems[0], /^docs\/g\/guide\.md:10: /);
  }
  assert.deepEqual(withLine("`pnpm --filter @invented/connector-<id> test`, with pnpm 10"), []);
});

test("a variable left only in a comment, a test or a document gives red", () => {
  for (const name of ["VARIABLE_DELETED", "VARIABLE_ONLY_COMMENTED", "VARIABLE_ONLY_IN_TEST"]) {
    assert.deepEqual(withLine(`Set \`${name}\`.`), [
      `docs/g/guide.md:10: the variable \`${name}\` does not appear in the repo's code`,
    ]);
  }
});

test("what is only in a .env, in its example or in the end-to-end output does not count", () => {
  const guide = `${OK}\n\`VARIABLE_LOCAL\``;
  const missing = [
    "docs/g/guide.md:10: the variable `VARIABLE_LOCAL` does not appear in the repo's code",
  ];
  for (const filePath of ["apps/web/.env", "apps/web/.env.local", "apps/web/test-results/a.txt"]) {
    assert.deepEqual(review(guide, { [filePath]: "VARIABLE_LOCAL=1" }).problems, missing, filePath);
  }
  // An example file is documentation: a variable left only there is no longer read.
  const example = { "deploy/x/serverless.env.example": "# VARIABLE_LOCAL=" };
  assert.deepEqual(review(guide, example).problems, missing);
});

test("prose without code backticks is not looked at", () => {
  assert.deepEqual(withLine("Before, pnpm none read VARIABLE_DELETED in scripts/no.mjs"), []);
});

test("a broken guide never comes out green", () => {
  assert.deepEqual(withLine("```sh\npnpm test"), ["docs/g/guide.md:10: unclosed code block"]);
  assert.deepEqual(withLine("A `loose backtick"), ["docs/g/guide.md:10: unclosed code backtick"]);
});

test("what cannot be read or is empty gives red", () => {
  const withoutGuide = review(OK, {}, { guides: { files: ["docs/no.md"], folders: ["docs/g"] } });
  assert.match(withoutGuide.problems[0], /^docs\/no\.md:1: could not be read: ENOENT/);
  const withoutFolder = review(OK, {}, { guides: { files: [], folders: ["docs/g", "docs/h"] } });
  assert.match(withoutFolder.problems[0], /^docs\/h:1: could not be read: ENOENT/);
  const empty = review(
    OK,
    { "docs/h/note.txt": "x" },
    {
      guides: { files: [], folders: ["docs/g", "docs/h"] },
    },
  );
  assert.deepEqual(empty.problems, ["docs/h:1: it has no guide at all"]);
  // A guide that is a folder is not read either, not even as root.
  const folder = review(
    OK,
    { "docs/x.md/y": "" },
    {
      guides: { files: ["docs/x.md"], folders: ["docs/g"] },
    },
  );
  assert.match(folder.problems[0], /^docs\/x\.md:1: could not be read: EISDIR/);
  const brokenFile = review(OK, { "package.json": "{" });
  assert.match(brokenFile.problems[0], /package\.json:1: could not be read/);
  const nothing = review("Only prose.\n");
  assert.ok(nothing.problems.includes("docs/g/guide.md:1: nothing was looked at of: paths"));
});

test("an exception holds only in its guide, and one nobody uses gives red", () => {
  const exceptions = new Map([["docs/g/guide.md", new Map([["scripts/example.mjs", "reason"]])]]);
  const line = `${OK}\n\`scripts/example.mjs\``;
  assert.deepEqual(review(line, {}, { exceptions }).problems, []);
  assert.match(
    review(line, { "docs/g/other.md": "`scripts/example.mjs`" }, { exceptions }).problems[0],
    /^docs\/g\/other\.md:1: the path/,
  );
  assert.deepEqual(review(OK, {}, { exceptions }).problems, [
    "docs/g/guide.md:1: the exception for `scripts/example.mjs` is no longer needed: remove it",
  ]);
});

test("what is generated is not looked for on disk, present or not, and what nobody names gives red", () => {
  const generated = new Map([["deploy/output", "created on installing"]]);
  const guide = `${OK}\n\`deploy/output/datum\``;
  assert.deepEqual(review(guide, {}, { generated }).problems, []);
  assert.deepEqual(review(guide, { "deploy/output/datum": "" }, { generated }).problems, []);
  assert.match(review(OK, {}, { generated }).problems[0], /remove it from GENERATED/);
  assert.match(
    review(`${OK}\n\`deploy/outputs\``, {}, { generated }).problems[0],
    /the path `deploy\/outputs` does not exist/,
  );
});

test("how the parts of a guide are read", () => {
  assert.deepEqual(pathsIn("node scripts/a.mjs <base> ./packages/b/ apps/c.ts:3-9."), [
    "scripts/a.mjs",
    "packages/b/",
    "apps/c.ts",
  ]);
  assert.deepEqual(commandsIn("pnpm lint && pnpm --filter=@x/y test; echo pnpm"), [
    { pkg: null, script: "lint" },
    { pkg: "@x/y", script: "test" },
    { pkg: null, script: null },
  ]);
  assert.deepEqual(guideParts("a ``with ` inside`` b").code, [{ line: 1, text: "with ` inside" }]);
});

test("the script exits with 1 if the guides do not match", () => {
  const wrong = spawnSync(process.execPath, [SCRIPT], { cwd: repo(), encoding: "utf8" });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /docs\/installation\.md:1: could not be read/);
  const ok = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: "utf8" });
  assert.equal(ok.status, 0);
});
