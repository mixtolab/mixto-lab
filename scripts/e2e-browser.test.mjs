// The walks' browser (ADR 0260): the image is the one of the repo's Playwright version and
// the server running inside is the one the lockfile installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { IMAGE, serverFolder } from "./e2e-browser.mjs";
import { FILTER } from "./linux-screenshots.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => readFileSync(join(ROOT, file), "utf8");

test("the image is the one of the app's @playwright/test version, pinned by its digest", () => {
  const version = JSON.parse(read("apps/web/package.json")).devDependencies["@playwright/test"];
  assert.match(
    IMAGE,
    new RegExp(
      `^mcr\\.microsoft\\.com/playwright:v${version.replaceAll(".", "\\.")}-noble@sha256:[0-9a-f]{64}$`,
    ),
    "on upgrading Playwright the tag and the digest are changed, and the screenshots are looked at",
  );
});

test("the container's server is the playwright-core of the same version", () => {
  const version = JSON.parse(read("apps/web/package.json")).devDependencies["@playwright/test"];
  const pkg = JSON.parse(readFileSync(join(serverFolder(), "package.json"), "utf8"));
  assert.equal(pkg.name, "playwright-core");
  assert.equal(pkg.version, version);
});

test("CI brings up that browser before the walks", () => {
  const ci = read(".github/workflows/ci.yml");
  const starts = ci.indexOf("node scripts/e2e-browser.mjs");
  assert.ok(starts > 0, "CI does not bring up the walks' browser");
  assert.ok(starts < ci.indexOf("pnpm --filter @mixto/web test:e2e"));
});

test("`pnpm capturas:linux` reaches every walk that has screenshots", () => {
  const folders = readdirSync(join(ROOT, "apps/web/e2e")).filter((n) => n.endsWith("-snapshots"));
  assert.ok(folders.length > 0);
  assert.deepEqual(
    folders.filter((n) => !n.startsWith(FILTER)),
    [],
    "there are screenshots the command does not retake: widen its filter",
  );
  assert.match(read("package.json"), /"capturas:linux": "node scripts\/linux-screenshots\.mjs"/);
});

test("if the browser does not start, the error also carries what the container wrote as error", () => {
  // A fake `docker`: the container starts, writes the reason on its error output and dies.
  const dir = mkdtempSync(join(tmpdir(), "docker-de-mentira-"));
  try {
    writeFileSync(
      join(dir, "docker"),
      `#!/bin/sh
case "$1" in
  run) echo abc123 ;;
  logs) echo "starting"; echo "reason: there is no shared memory" >&2 ;;
  inspect) echo false ;;
  rm) echo "$3" >> "${join(dir, "removed")}" ;;
esac
`,
    );
    chmodSync(join(dir, "docker"), 0o755);
    // It is called through a link: the script has to run all the same (on macOS `/var` is one).
    symlinkSync(join(ROOT, "scripts"), join(dir, "guiones"));
    const r = spawnSync(process.execPath, [join(dir, "guiones", "e2e-browser.mjs")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, GITHUB_ENV: "" },
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /starting/);
    assert.match(r.stderr, /reason: there is no shared memory/);
    assert.equal(readFileSync(join(dir, "removed"), "utf8"), "abc123\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
