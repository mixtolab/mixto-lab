import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { APART, decide, walksAffected } from "./walks-affected.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = join(ROOT, "scripts/walks-affected.mjs");
const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter(Boolean);

describe("decide: which changes the walks cannot see", () => {
  for (const file of [
    "docs/adr/0001-a.md",
    "docs/brand/logo/mark.svg",
    "README.md",
    "apps/desktop/news.json",
    "apps/chart-gallery/scripts/build.ts",
  ]) {
    it(`${file}: no`, () => assert.equal(decide([file]).affects, false));
  }

  for (const file of [
    "apps/web/src/app/page.tsx",
    "apps/web/e2e/entrance.spec.ts",
    "apps/web/README.md",
    "packages/widget-table/src/index.ts",
    "packages/connector-postgres/README.md",
    "packages/db/drizzle/0001.sql",
    "scripts/generate-connectors.mjs",
    ".github/workflows/ci.yml",
    ".github/test-services.yaml",
    "pnpm-lock.yaml",
    "package.json",
    "apps/desktop-two/a.ts",
    "new-kind/something.xyz",
  ]) {
    it(`${file}: yes`, () => assert.equal(decide([file]).affects, true));
  }

  it("one file that they may see is enough", () => {
    assert.equal(decide(["docs/a.md", "apps/web/src/a.ts"]).affects, true);
  });

  it("with no changed file they run", () => {
    assert.equal(decide([]).affects, true);
  });
});

describe("walksAffected: with real commits", () => {
  const repo = mkdtempSync(join(tmpdir(), "walks-affected-"));
  after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.invalid", ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
  const commit = (file) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), `${file}\n`);
    git("add", "-A");
    git("commit", "-q", "-m", file);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const base = commit("apps/web/a.ts");
  const news = commit("apps/desktop/news.json");
  const code = commit("packages/a/b.ts");

  it("only the desktop app: no", () =>
    assert.equal(walksAffected(base, news, repo).affects, false));
  it("with code too: yes", () => assert.equal(walksAffected(base, code, repo).affects, true));
  it("a commit that is not there: yes", () => {
    assert.equal(walksAffected(base, "0".repeat(40), repo).affects, true);
    assert.equal(walksAffected("", news, repo).affects, true);
    assert.equal(walksAffected("--output=x", news, repo).affects, true);
  });
  it("the command writes `no` and nothing else", () => {
    const out = execFileSync(process.execPath, [SCRIPT, base, news], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(out, "no\n");
  });
});

// What is left aside has to stay aside: the day the web app uses it, it stops being true.
describe("nothing the web app is built from uses what is left aside", () => {
  const manifests = tracked
    .filter((file) => /^(apps|packages)\/[^/]+\/package\.json$/.test(file))
    .map((file) => ({
      folder: dirname(file),
      json: JSON.parse(readFileSync(join(ROOT, file), "utf8")),
    }));
  const names = manifests
    .filter(({ folder }) => APART.includes(`${folder}/`))
    .map(({ json }) => json.name);

  it("the list names packages that exist", () => {
    for (const folder of APART) assert.ok(existsSync(join(ROOT, folder, "package.json")), folder);
    assert.equal(names.length, APART.length);
  });

  it("no other package depends on them", () => {
    for (const { folder, json } of manifests) {
      const used = Object.keys({ ...json.dependencies, ...json.devDependencies });
      assert.deepEqual(
        used.filter((name) => names.includes(name)),
        [],
        folder,
      );
    }
  });

  it("no source of the web app or of a package reaches into them", () => {
    const folders = APART.map((folder) => folder.split("/")[1]).join("|");
    const reaches = new RegExp(`(\\.\\./|apps/)(${folders})/`);
    const found = tracked
      .filter((file) => /^(apps\/web|packages\/[^/]+)\/.*\.(m?[jt]sx?|json|css)$/.test(file))
      .filter((file) => !/\.(test|spec)\./.test(file))
      .filter((file) => reaches.test(readFileSync(join(ROOT, file), "utf8")));
    assert.deepEqual(found, []);
  });
});
