// The list of sensitive paths (docs/templates/sensitive-routes.md) decides which PR does not enter main without
// its own review. These tests run the command as it is written there, over sample files
// of the repo.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIST_FILE = "docs/templates/sensitive-routes.txt";
const doc = readFileSync(join(ROOT, "docs/templates/sensitive-routes.md"), "utf8");
const expressions = readFileSync(join(ROOT, LIST_FILE), "utf8").split("\n").filter(Boolean);

/** A changed (M), added (A) or deleted (D) file, as `git diff --name-status` prints it. */
const changed = (filePath) => ["M", filePath];
const added = (filePath) => ["A", filePath];
const deleted = (filePath) => ["D", filePath];

/**
 * What has to come out flagged, by table row (its "What it protects" column): at least one
 * file for each path the row names. Whoever adds a sensitive path adds its sample here.
 */
const FLAGGED = {
  "The connector contract and its suite": [
    changed("packages/connectors/src/connector.ts"),
    changed("packages/connectors/src/conformance/checks.ts"),
    deleted("packages/connectors/src/connector.test.ts"),
  ],
  "Permissions and data access": [
    changed("packages/core/src/permissions.ts"),
    changed("packages/core/src/data-access.ts"),
    changed("packages/core/src/agent-output.ts"),
    changed("packages/core/src/data-model.ts"),
    changed("packages/core/src/data-model-question.test.ts"),
    changed("packages/core/src/permissions.matrix.test.ts"),
  ],
  Secrets: [
    changed("packages/core/src/secrets.ts"),
    changed("packages/platform/src/secrets/reseal.ts"),
    changed("packages/platform/src/secrets/reseal.test.ts"),
  ],
  "Saved documents and their version": [
    changed("packages/core/src/documents.ts"),
    changed("packages/core/src/documents-problems.test.ts"),
    changed("packages/core/schemas/theme.v2.json"),
    changed("packages/core/factory-themes/v4.json"),
  ],
  "The page and widget contracts": [
    changed("packages/core/src/page-document.ts"),
    changed("packages/core/src/page-document.test.ts"),
    changed("packages/core/src/widget-option-patterns.ts"),
    changed("packages/widgets/src/manifest.ts"),
    changed("packages/widgets/src/testing/schemas/bar.v1.json"),
  ],
  "The agents' tool contract": [
    changed("packages/tools/src/run.ts"),
    changed("packages/tools/src/suite.test.ts"),
  ],
  "The door for external agents": [
    changed("apps/web/src/server/agent-door/door.ts"),
    changed("apps/web/src/server/agent-tools/README.md"),
    changed("apps/web/src/app/api/mcp/route.ts"),
  ],
  "SQL written by the user": [
    changed("packages/query/src/compile.ts"),
    changed("packages/query/src/malicious.test.ts"),
  ],
  "Each connector's adapters": [changed("packages/connector-postgres/src/session.ts")],
  "What connectors share": [changed("packages/source-kit/src/service-account.ts")],
  "The warehouse with an isolated role": [
    changed("packages/platform/src/materialization/isolation.ts"),
    changed("packages/platform/src/materialization/postgres.test.ts"),
  ],
  "Migrations and their lock": [
    changed("packages/db/src/migrate.ts"),
    changed("packages/db/src/migrate-journal.test.ts"),
  ],
  "The engine and data output in the app": [
    changed("apps/web/src/server/query-run.ts"),
    changed("apps/web/src/server/data-access.ts"),
    changed("apps/web/src/server/agent-data.ts"),
    changed("apps/web/src/server/access.ts"),
  ],
  "Session, members and guards of the app": [
    changed("apps/web/src/server/auth/policy.ts"),
    changed("apps/web/src/server/auth/auth.test.ts"),
    changed("apps/web/src/server/members.ts"),
    changed("apps/web/src/server/invitations.ts"),
    changed("apps/web/src/server/request-guard.ts"),
    changed("apps/web/src/server/sign-in-settings.ts"),
    changed("apps/web/src/proxy.ts"),
  ],
  "Secrets and network of connections": [
    changed("apps/web/src/server/connections.ts"),
    changed("apps/web/src/server/secrets.ts"),
    changed("apps/web/src/server/connection-vault.ts"),
    changed("apps/web/src/server/connector-network.ts"),
  ],
  "Which connectors the app and its image carry": [
    changed(".pnpmfile.cjs"),
    changed("scripts/connectors-installed.cjs"),
    changed("scripts/generate-connectors.mjs"),
    changed("scripts/image-affected.mjs"),
  ],
  "The test gate and what holds it up": [
    changed("scripts/compuerta/index.mjs"),
    changed("scripts/compuerta.test.mjs"),
    changed("scripts/compuerta-k1.test.mjs"),
    changed(".github/workflows/ci.yml"),
    changed("biome.json"),
    changed("turbo.json"),
    changed("apps/web/playwright.config.ts"),
    changed("packages/db/src/test-gate.ts"),
    changed("packages/db/src/test-gate.test.ts"),
    changed("packages/platform/src/testing/clock.ts"),
    changed("packages/connectors/src/testing/services.ts"),
    changed("deploy/direct-call.mjs"),
    changed("deploy/direct-call.test.mjs"),
  ],
  "How the app resolves its imports": [
    changed("apps/web/tsconfig.json"),
    changed("tsconfig.base.json"),
    changed("apps/web/next.config.ts"),
  ],
  "The engine, the cache and the queue": [
    changed("apps/web/src/server/query-jobs.ts"),
    changed("apps/web/src/server/cache-settings.ts"),
    changed("apps/web/src/server/prewarm.ts"),
    changed("apps/web/src/server/saved-copy.ts"),
    deleted("apps/web/src/server/saved-datasets.test.ts"),
    changed("apps/web/src/server/dataset-chain.ts"),
    added("apps/web/src/server/chain-view.ts"),
    changed("apps/web/src/server/query-jobs.test.ts"),
    changed("packages/platform/src/result-cache/result-cache.ts"),
    changed("packages/platform/src/cache/redis.ts"),
    changed("packages/platform/src/cache/redis.test.ts"),
  ],
  "Publishing pages and the shape engine": [
    changed("apps/web/src/server/pages.ts"),
    changed("apps/web/src/server/page-references.ts"),
    changed("apps/web/src/server/page-shape-check.ts"),
    changed("apps/web/src/server/page-viewer.ts"),
    changed("apps/web/src/server/page-data.ts"),
    deleted("apps/web/src/server/page-data.test.ts"),
    changed("apps/web/src/server/shape-runner.ts"),
    changed("apps/web/src/server/shape-worker.ts"),
    changed("apps/web/src/app/api/w/[slug]/pages/[pageId]/versions/[versionId]/publish/route.ts"),
    changed("apps/web/src/app/api/w/[slug]/pages/route.ts"),
    deleted("apps/web/src/server/pages.test.ts"),
  ],
  "Saved data models": [
    changed("apps/web/src/server/data-models.ts"),
    changed("apps/web/src/server/model-query.ts"),
    changed("apps/web/src/server/page-models.ts"),
    changed("apps/web/src/app/api/w/[slug]/models/route.ts"),
  ],
  "Images from another origin": [
    changed("apps/web/src/server/image-fetch.ts"),
    changed("apps/web/src/server/image-fetch.test.ts"),
    changed("apps/web/src/server/page-images.ts"),
    deleted("apps/web/src/server/page-images.test.ts"),
    changed("scripts/test-widgets-in-build.mjs"),
    changed("apps/web/src/server/image-fetch-slots.ts"),
    changed("apps/web/e2e/origen-de-imagenes.ts"),
    changed("apps/web/e2e/serve.ts"),
  ],
};

/** What the list leaves out. */
const UNFLAGGED = [
  // What `sensitive-routes.md` says is left out on purpose.
  changed("apps/web/src/server/datasets.ts"),
  changed("apps/web/src/server/files.ts"),
  // Neighbours of the pages row: a page's request and its preference do not decide what is
  // published or what is seen.
  changed("apps/web/src/server/page-api.ts"),
  changed("apps/web/src/server/page-preference.ts"),
  changed("apps/web/src/app/api/health/route.ts"),
  changed("apps/web/vitest.config.ts"),
  // Neighbours of a sensitive path: the expression cannot widen to reach them.
  changed("packages/core/src/errors.ts"),
  changed("packages/db/src/client.ts"),
  changed("apps/web/package.json"),
  changed("scripts/check-deps.mjs"),
  // Neighbour of the images row: the finder's test.
  changed("scripts/test-widgets-in-build.test.mjs"),
  // Neighbours of the images harness: the other files of the walks.
  changed("apps/web/e2e/env.ts"),
  changed("apps/web/e2e/imagenes-de-otro-origen.spec.ts"),
];

/** What the status of the change decides: an added test does not count; a changed or deleted one does. */
const BY_STATUS = [
  { change: added("packages/core/src/page-document.test.ts"), marker: false },
  { change: changed("packages/core/src/page-document.test.ts"), marker: true },
  { change: deleted("packages/core/src/page-document.test.ts"), marker: true },
  { change: added("packages/platform/src/testing/clock.ts"), marker: false },
  { change: changed("packages/platform/src/testing/clock.ts"), marker: true },
  { change: deleted("packages/platform/src/testing/clock.ts"), marker: true },
  { change: added("packages/core/src/page-document.ts"), marker: true },
];

/** The command of "How to look", without the two lines that ask git for the changes. */
function documentFilter() {
  const block = [...doc.matchAll(/```sh\n([\s\S]*?)```/g)]
    .map((m) => m[1])
    .find((b) => b.includes(LIST_FILE));
  assert.ok(block, "sensitive-routes.md no longer brings the command");
  const lines = block.trimEnd().split("\n");
  const diff = lines.findIndex((l) => l.startsWith("git diff --name-status "));
  assert.ok(diff >= 0, "the command no longer starts from `git diff --name-status`");
  return lines
    .slice(diff + 1)
    .join("\n")
    .replace(/^\s*\|/, "");
}

const temporaryFolder = mkdtempSync(join(tmpdir(), "sensitive-routes-"));
after(() => rmSync(temporaryFolder, { recursive: true, force: true }));

/** The paths of `changes` the command flags, with `list` as the file of expressions. */
function flaggedOnes(changes, list = LIST_FILE) {
  const filter = documentFilter();
  const r = spawnSync("sh", ["-c", filter.replace(LIST_FILE, '"$1"'), "sh", list], {
    cwd: ROOT,
    input: changes.map((c) => `${c.join("\t")}\n`).join(""),
    encoding: "utf8",
    timeout: 10_000,
  });
  // `grep` exits 1 when it flags nothing; any other exit is a command that did not run.
  assert.ok(r.status === 0 || r.status === 1, `the command failed: ${r.error ?? r.stderr}`);
  assert.equal(r.stderr, "");
  return r.stdout.split("\n").filter(Boolean);
}

const filePaths = (changes) => changes.map(([, filePath]) => filePath);

/**
 * The paths a table row names between backticks to say they are left out.
 * The test requires the row to keep naming them, them to name some file and none to be flagged.
 */
const NAMED_OUTSIDE = {
  "The test gate and what holds it up": ["*/*/vitest.config.ts"],
};

/** The repo's files, as git sees them. */
const FILES = (() => {
  const r = spawnSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 0, `git ls-files failed: ${r.error ?? r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
})();

/** The rows of the table of "The list" of `text`: their name and the paths of their "Paths" cell. */
function tableRows(text) {
  const table = text.split("\n## The list\n")[1]?.split("\n## ")[0] ?? "";
  return table
    .split("\n")
    .filter((l) => l.startsWith("| "))
    .map((l) => l.split("|"))
    .map(([, row, cell]) => ({
      row: row.trim(),
      filePaths: [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]),
    }))
    .filter(({ row }) => row !== "What it protects" && !/^-+$/.test(row));
}

/**
 * The files a path of the table names. Every path starts at the repo's root: `*` is any
 * piece of a name, and a path ending in `/` is everything below it.
 */
function names_(filePath) {
  const body = filePath.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
  return new RegExp(`^${body}${filePath.endsWith("/") ? "" : "$"}`);
}

/**
 * What does not add up between the table of `text` and the list `list`, as "row: what". Each path of the
 * table has a sample in its row, and every file of the repo it names comes out flagged; what is named
 * outside stays in its row and is not flagged.
 */
function reviewTable(text, list = LIST_FILE) {
  const flagged = new Set(flaggedOnes(FILES.map(changed), list));
  const out = [];
  const rows = tableRows(text);
  for (const { row, filePaths: named } of rows) {
    if (named.length === 0) out.push(`${row}: names no path`);
    const samples = filePaths(FLAGGED[row] ?? []);
    const outside = NAMED_OUTSIDE[row] ?? [];
    for (const filePath of named) {
      const files = FILES.filter((file) => names_(filePath).test(file));
      if (files.length === 0) out.push(`${row}: ${filePath} names no file`);
      if (outside.includes(filePath)) {
        for (const a of files.filter((a) => flagged.has(a))) out.push(`${row}: ${a} is flagged`);
        continue;
      }
      if (!samples.some((m) => names_(filePath).test(m)))
        out.push(`${row}: ${filePath} without a sample`);
      for (const a of files.filter((a) => !flagged.has(a))) out.push(`${row}: ${a} not flagged`);
    }
  }
  for (const [row, outside] of Object.entries(NAMED_OUTSIDE)) {
    const named = rows.find((f) => f.row === row)?.filePaths ?? [];
    for (const filePath of outside.filter((r) => !named.includes(r))) {
      out.push(`${row}: no longer names ${filePath}`);
    }
  }
  return out;
}

/** `doc` with the row that starts with `row` replaced by `change`. */
function withRow(row, change) {
  const line = doc.split("\n").find((l) => l.startsWith(`| ${row} `));
  assert.ok(line, `the table no longer brings the row "${row}"`);
  const newOne = doc.replace(line, change(line));
  assert.notEqual(newOne, doc, "the change did not change the table");
  return newOne;
}

const PERMISSIONS = "Permissions and data access";
const GATE = "The test gate and what holds it up";

test("every row of the table has its sample files, and no sample is left over", () => {
  const rows = tableRows(doc).map(({ row }) => row);
  assert.deepEqual(Object.keys(FLAGGED).sort(), rows.sort());
});

test("everything the table names comes out flagged and has its sample", () => {
  // A path that was only in a cell, with no expression or sample, was looked at by nobody.
  assert.deepEqual(reviewTable(doc), []);
});

test("a new path in the table, without its sample, goes red even if it already has an expression", () => {
  // This rule does not read the list for the sample: even if the path already has its expression (for example,
  // as another alternative of `(permissions|data-access|…)`, which "every line is necessary" does not see),
  // without a sample it goes red.
  const roles = "`packages/core/src/roles*`";
  const inRow = withRow(PERMISSIONS, (l) =>
    l.replace("`packages/core/src/data-access*`", `$&, ${roles}`),
  );
  const list = join(temporaryFolder, "con-roles.txt");
  writeFileSync(
    list,
    readFileSync(join(ROOT, LIST_FILE), "utf8").replace("|documents)", "|documents|roles)"),
  );
  for (const withList of [LIST_FILE, list]) {
    assert.deepEqual(reviewTable(inRow, withList), [
      `${PERMISSIONS}: packages/core/src/roles* names no file`,
      `${PERMISSIONS}: packages/core/src/roles* without a sample`,
    ]);
  }
  const newRow = withRow(PERMISSIONS, (l) => `${l}\n| A new row | ${roles} |`);
  assert.deepEqual(reviewTable(newRow), [
    "A new row: packages/core/src/roles* names no file",
    "A new row: packages/core/src/roles* without a sample",
  ]);
  const withoutPaths = withRow(PERMISSIONS, (l) => `${l}\n| A row without paths | text |`);
  assert.deepEqual(reviewTable(withoutPaths), ["A row without paths: names no path"]);
});

test("a path wider than its expression goes red with what it leaves unflagged", () => {
  // `data*` matches the sample of `data-access.ts`, but it also names the rest of core that
  // starts with `data` and is not in the list: the datasets and whatever comes.
  const wide = withRow(PERMISSIONS, (l) =>
    l.replace("`packages/core/src/data-access*`", "`packages/core/src/data*`"),
  );
  const unflagged = FILES.filter((a) => /^packages\/core\/src\/data(?!-access|-model)/.test(a));
  assert.ok(unflagged.length > 0, "core no longer has other files starting with data");
  assert.deepEqual(
    reviewTable(wide),
    unflagged.map((a) => `${PERMISSIONS}: ${a} not flagged`),
  );
  // A loose name starts at the root: a file of another folder does not satisfy it.
  const loose = withRow("Session, members and guards of the app", (l) =>
    l.replace("`apps/web/src/proxy.ts`", "`policy.ts`"),
  );
  assert.deepEqual(reviewTable(loose), [
    "Session, members and guards of the app: policy.ts names no file",
    "Session, members and guards of the app: policy.ts without a sample",
  ]);
});

test("what is named outside goes red if it leaves the table or if it becomes flagged", () => {
  const withoutOutside = withRow(GATE, (l) =>
    l.replace("`*/*/vitest.config.ts`", "vitest.config.ts"),
  );
  assert.deepEqual(reviewTable(withoutOutside), [`${GATE}: no longer names */*/vitest.config.ts`]);
  const list = join(temporaryFolder, "with-vitest.txt");
  writeFileSync(
    list,
    `${readFileSync(join(ROOT, LIST_FILE), "utf8")}^apps/web/vitest\\.config\\.ts$\n`,
  );
  assert.deepEqual(reviewTable(doc, list), [`${GATE}: apps/web/vitest.config.ts is flagged`]);
});

test("each form of path of the table names its own and not its neighbour", () => {
  assert.ok(names_("packages/core/src/permissions*").test("packages/core/src/permissions.ts"));
  assert.ok(!names_("packages/core/src/permissions*").test("packages/core/src/permissions/a.ts"));
  assert.ok(names_("packages/query/src/").test("packages/query/src/a/b.ts"));
  assert.ok(!names_("packages/query/src/").test("packages/query/srcx/a.ts"));
  assert.ok(names_("*/*/playwright.config.*").test("apps/web/playwright.config.ts"));
  assert.ok(!names_("turbo.json").test("apps/web/turbo.json"));
  assert.ok(!names_("turbo.json").test("turbo.jsonc"));
});

test("every sample file exists: one that moves does not leave its sample behind", () => {
  const all = filePaths([...Object.values(FLAGGED).flat(), ...UNFLAGGED]);
  all.push(...filePaths(BY_STATUS.map((c) => c.change)));
  assert.deepEqual(
    all.filter((filePath) => !existsSync(join(ROOT, filePath))),
    [],
  );
});

for (const [row, changes] of Object.entries(FLAGGED)) {
  test(`flags: ${row}`, () => {
    assert.deepEqual(flaggedOnes(changes), filePaths(changes));
  });
}

test("what the list leaves out is not flagged", () => {
  assert.deepEqual(flaggedOnes(UNFLAGGED), []);
});

test("an added test does not count; a changed or deleted one does", () => {
  for (const { change, marker } of BY_STATUS) {
    assert.deepEqual(flaggedOnes([change]), marker ? [change[1]] : [], change.join(" "));
  }
});

test("every line of the list is necessary: without it, a sample is left unflagged", () => {
  const samples = Object.values(FLAGGED).flat();
  const noEffect = expressions.filter((_, removedOne) => {
    const list = join(temporaryFolder, "list.txt");
    writeFileSync(
      list,
      expressions
        .filter((_, i) => i !== removedOne)
        .join("\n")
        .concat("\n"),
    );
    return flaggedOnes(samples, list).length === samples.length;
  });
  // A line here is a new path without its sample, or one that another expression already covers.
  assert.deepEqual(noEffect, []);
});
