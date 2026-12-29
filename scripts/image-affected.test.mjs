import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { decide, imageAffected } from "./image-affected.mjs";

const SCRIPT = fileURLToPath(new URL("./image-affected.mjs", import.meta.url));
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@ejemplo.test", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

function write(root, files) {
  for (const [filePath, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, filePath)), { recursive: true });
    writeFileSync(join(root, filePath), text);
  }
}

/** A repo with a base commit; `tip(files)` makes the change on a branch and returns its tip. */
function repo() {
  const root = mkdtempSync(join(tmpdir(), "image-affected-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  write(root, {
    "pnpm-lock.yaml": "lock: 1\n",
    "package.json": "{}\n",
    "apps/web/src/page.ts": "export {};\n",
    "apps/web/package.json": "{}\n",
    "packages/core/src/a.ts": "export {};\n",
    "packages/connector-one/src/index.ts": "export {};\n",
    "docs/note.md": "one\n",
    "deploy/server/Dockerfile": "FROM x\n",
  });
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  const base = git(root, "rev-parse", "HEAD");
  return {
    root,
    base,
    /** Changes files on a branch and returns its tip. */
    tip(files, remove = []) {
      git(root, "checkout", "-q", "-b", `branch-${Math.random().toString(36).slice(2)}`, base);
      write(root, files);
      for (const filePath of remove) rmSync(join(root, filePath));
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "change");
      return git(root, "rev-parse", "HEAD");
    },
  };
}

describe("decide: which files affect the image", () => {
  for (const file of [
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".npmrc",
    ".pnpmfile.cjs",
    "package.json",
    "apps/web/package.json",
    "packages/core/package.json",
    "deploy/server/Dockerfile",
    "deploy/dockerfile.test.mjs",
    "deploy/README.md",
    "deploy/server/image-connectors.test.mjs",
    "scripts/connectors-installed.cjs",
    "scripts/generate-connectors.mjs",
    "scripts/image-cases.mjs",
    "scripts/image-affected.mjs",
    "scripts/sbom.mjs",
    ".dockerignore",
    "turbo.json",
    "packages/connector-postgres/src/driver.ts",
    "packages/connector-postgres/imagen/caso.mjs",
    "packages/connector-new/package.json",
    // The serious one: what only the image builds.
    "packages/db/src/migrations/folder.ts",
    "packages/db/src/migrate.ts",
    "packages/core/src/a.ts",
    "apps/web/build-ops.mjs",
    "apps/web/next.config.ts",
    "apps/web/src/ops/reset-link.ts",
    "apps/web/src/ops/subfolder/other.ts",
    ".github/workflows/ci.yml",
    "biome.json",
    "new-kind/something.xyz",
  ]) {
    test(`${file}: yes`, () => {
      assert.equal(decide([file]).affects, true);
    });
  }

  for (const file of [
    "apps/web/src/server/query-run.ts",
    "apps/web/src/app/page.tsx",
    "apps/web/src/ops/reset-link.test.ts",
    "docs/note.md",
    "docs/connectors/guide.md",
    "docs/templates/file.txt",
    "README.md",
    "packages/db/README.md",
    "packages/db/src/migrate.test.ts",
    "packages/core/src/a.test.tsx",
    "scripts/image-affected.test.mjs",
    "apps/web/e2e/sign-in.spec.ts",
    "apps/web/e2e/fixtures.ts",
    ".github/CODEOWNERS",
    ".github/workflows/other.yml",
    "notes/pnpm-lock.yaml.md",
  ]) {
    test(`${file}: no`, () => {
      assert.equal(decide([file]).affects, false);
    });
  }

  test("a list with one that does and many that do not: yes, and it says which", () => {
    const result = decide(["apps/web/src/a.ts", "pnpm-lock.yaml", "docs/x.md"]);
    assert.equal(result.affects, true);
    assert.match(result.reasons.join("\n"), /pnpm-lock\.yaml/);
  });

  test("a name that only looks like a test is not exempt", () => {
    for (const f of [
      "packages/db/src/my.test.ts.bak",
      "packages/db/src/test-database.ts",
      "packages/db/src/xtest.ts",
    ]) {
      assert.equal(decide([f]).affects, true, f);
    }
  });

  test("no files: yes, and the reason says so (there is nothing to exempt)", () => {
    const result = decide([]);
    assert.equal(result.affects, true);
    assert.match(result.reasons.join("\n"), /no changed file/);
  });
});

describe("imageAffected: with real commits", () => {
  test("a PR that changes the lockfile: yes", () => {
    const r = repo();
    const tip = r.tip({ "pnpm-lock.yaml": "lock: 2\n" });
    assert.equal(imageAffected(r.base, tip, r.root).affects, true);
  });

  test("a PR that only changes app code, tests and documents: no", () => {
    const r = repo();
    const tip = r.tip({
      "apps/web/src/page.ts": "export const x = 1;\n",
      "packages/core/src/a.test.ts": "export const y = 2;\n",
      "docs/note.md": "two\n",
    });
    assert.equal(imageAffected(r.base, tip, r.root).affects, false);
  });

  test("moving the migrations folder into a deeper file of packages/db/src: yes", () => {
    const r = repo();
    const tip = r.tip({
      "packages/db/src/migrations/folder.ts": "export const MIGRATIONS_DIR = '';\n",
      "packages/db/src/migrate.ts": "export {};\n",
    });
    assert.equal(imageAffected(r.base, tip, r.root).affects, true);
  });

  test("a PR that changes build-ops, next.config or ci.yml: yes", () => {
    const r = repo();
    for (const file of [
      "apps/web/build-ops.mjs",
      "apps/web/next.config.ts",
      ".github/workflows/ci.yml",
    ]) {
      const tip = r.tip({ [file]: "x\n" });
      assert.equal(imageAffected(r.base, tip, r.root).affects, true, file);
    }
  });

  test("a PR that changes the app and also a package: yes", () => {
    const r = repo();
    const tip = r.tip({ "apps/web/src/page.ts": "x\n", "packages/core/src/a.ts": "y\n" });
    assert.equal(imageAffected(r.base, tip, r.root).affects, true);
  });

  test("a PR that adds a connector folder: yes", () => {
    const r = repo();
    const tip = r.tip({ "packages/connector-new/imagen/caso.mjs": "export {};\n" });
    assert.equal(imageAffected(r.base, tip, r.root).affects, true);
  });

  test("a PR that deletes a connector: yes", () => {
    const r = repo();
    const tip = r.tip({}, ["packages/connector-one/src/index.ts"]);
    assert.equal(imageAffected(r.base, tip, r.root).affects, true);
  });

  test("moving the lockfile to another folder counts too (a rename shows both names)", () => {
    const r = repo();
    const tip = r.tip({ "otra/lock.yaml": "lock: 1\n" }, ["pnpm-lock.yaml"]);
    assert.equal(imageAffected(r.base, tip, r.root).affects, true);
  });

  test("a change in a package.json of an app package: yes", () => {
    const r = repo();
    const tip = r.tip({ "apps/web/package.json": '{"a":1}\n' });
    assert.equal(imageAffected(r.base, tip, r.root).affects, true);
  });

  test("what main changed after the branch split does not count against the branch", () => {
    const r = repo();
    const tip = r.tip({ "docs/nota.md": "rama\n" });
    // main moves on with a lockfile change the branch does not carry.
    git(r.root, "checkout", "-q", "main");
    write(r.root, { "pnpm-lock.yaml": "lock: 9\n" });
    git(r.root, "commit", "-qam", "main moves on");
    const newBase = git(r.root, "rev-parse", "HEAD");
    assert.equal(imageAffected(newBase, tip, r.root).affects, false);
  });

  test("equal base and head: yes (no changes to look at, it runs just in case)", () => {
    const r = repo();
    assert.equal(imageAffected(r.base, r.base, r.root).affects, true);
  });

  test("base and head the wrong way round, with a change in a package: yes", () => {
    const r = repo();
    const tip = r.tip({ "packages/core/src/a.ts": "export const y = 2;\n" });
    // The wrong way round, the "head" is an ancestor of the "base" and git shows no file.
    assert.equal(imageAffected(tip, r.base, r.root).affects, true);
  });

  test("a commit that changes no file: yes", () => {
    const r = repo();
    git(r.root, "checkout", "-q", "-b", "rama-vacia", r.base);
    git(r.root, "commit", "-q", "--allow-empty", "-m", "empty");
    assert.equal(imageAffected(r.base, git(r.root, "rev-parse", "HEAD"), r.root).affects, true);
  });

  test("when in doubt, yes: a commit it cannot find, missing arguments, something that is not a repo", () => {
    const r = repo();
    const missingRef = "0123456789abcdef0123456789abcdef01234567";
    assert.equal(imageAffected(missingRef, r.base, r.root).affects, true);
    assert.equal(imageAffected(r.base, missingRef, r.root).affects, true);
    assert.equal(
      imageAffected("0000000000000000000000000000000000000000", r.base, r.root).affects,
      true,
    );
    assert.equal(imageAffected("", r.base, r.root).affects, true);
    assert.equal(imageAffected(r.base, undefined, r.root).affects, true);
    assert.equal(imageAffected("--output=x", r.base, r.root).affects, true);
    const withoutRepo = mkdtempSync(join(tmpdir(), "imagen-afectada-sin-repo-"));
    roots.push(withoutRepo);
    assert.equal(imageAffected("a", "b", withoutRepo).affects, true);
  });

  test("the first push of a branch: against the empty tree everything is new, and the reason says so", () => {
    const r = repo();
    const emptyValue = git(r.root, "hash-object", "-t", "tree", "/dev/null");
    const result = imageAffected(emptyValue, r.base, r.root);
    assert.equal(result.affects, true);
    assert.match(result.reasons.join("\n"), /may go into the image/);
  });
});

describe("the script from the command line", () => {
  const runCommand = (cwd, ...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8" });

  test("writes a single line, `yes` or `no`, and the reasons go apart", () => {
    const r = repo();
    const withLockfile = r.tip({ "pnpm-lock.yaml": "lock: 3\n" });
    const yes = runCommand(r.root, r.base, withLockfile);
    assert.equal(yes.status, 0);
    assert.equal(yes.stdout, "yes\n");
    assert.match(yes.stderr, /pnpm-lock\.yaml/);

    const appOnly = r.tip({ "apps/web/src/page.ts": "export const z = 3;\n" });
    const no = runCommand(r.root, r.base, appOnly);
    assert.equal(no.status, 0);
    assert.equal(no.stdout, "no\n");
  });

  test("no arguments or commits that do not exist: yes", () => {
    const r = repo();
    assert.equal(runCommand(r.root).stdout, "yes\n");
    assert.equal(runCommand(r.root, "nothing", "nobody").stdout, "yes\n");
  });

  test("with the same commit twice, or base and head the wrong way round: yes", () => {
    const r = repo();
    const tip = r.tip({ "packages/core/src/a.ts": "export const y = 2;\n" });
    assert.equal(runCommand(r.root, r.base, r.base).stdout, "yes\n");
    const reversed = runCommand(r.root, tip, r.base);
    assert.equal(reversed.stdout, "yes\n");
    assert.match(reversed.stderr, /no changed file/);
  });
});
