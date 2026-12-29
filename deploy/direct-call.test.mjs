// Scripts run only when they are called, also when called through a link.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELPER = "deploy/direct-call.mjs";

test("a script knows it was called, also through a link, and that it was not if imported", () => {
  const dir = mkdtempSync(join(tmpdir(), "called-"));
  try {
    mkdirSync(join(dir, "real"));
    copyFileSync(join(ROOT, HELPER), join(dir, "real", "direct-call.mjs"));
    writeFileSync(
      join(dir, "real", "script.mjs"),
      `import { calledDirectly } from "./direct-call.mjs";
if (calledDirectly(import.meta.url)) console.log("ran");
`,
    );
    writeFileSync(join(dir, "real", "other.mjs"), `import "./script.mjs";\n`);
    symlinkSync(join(dir, "real"), join(dir, "folder"));
    symlinkSync(join(dir, "real", "script.mjs"), join(dir, "shortcut.mjs"));
    const runCommand = (...args) => {
      const r = spawnSync(process.execPath, args, { encoding: "utf8", cwd: dir });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    assert.equal(runCommand(join(dir, "real", "script.mjs")), "ran");
    assert.equal(
      runCommand(join(dir, "folder", "script.mjs")),
      "ran",
      "through a link to the folder",
    );
    assert.equal(runCommand(join(dir, "shortcut.mjs")), "ran", "through a link to the file");
    assert.equal(runCommand(join(dir, "real", "other.mjs")), "", "imported by another script");
    const importsIt = `import(${JSON.stringify(join(dir, "real", "script.mjs"))})`;
    assert.equal(runCommand("-e", importsIt), "", "without a script path");
    assert.equal(runCommand("-e", importsIt, "not-a-file"), "", "with any argument");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no script compares `argv[1]` on its own", () => {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "*.mjs",
      "*.cjs",
      "*.js",
      "*.ts",
    ],
    { cwd: ROOT, encoding: "utf8" },
  )
    .split("\0")
    .filter((f) => f !== "" && f !== HELPER && f !== "deploy/direct-call.test.mjs");
  assert.ok(files.includes("scripts/check-agnostic.mjs"));
  // A package does not import outside its folder: it can ask all the same, with the resolved path.
  const resolved = /process\.argv\[1\] && realpathSync\(process\.argv\[1\]\) === /g;
  const bad = files.filter((file) => {
    let text = readFileSync(join(ROOT, file), "utf8");
    if (/^(apps|packages)\//.test(file)) text = text.replace(resolved, "");
    // `import.meta.main` does not exist before Node 24.2 and it would do nothing there either.
    return /process\.argv\[1\]|import\.meta\.main\b/.test(text);
  });
  assert.deepEqual(bad, [], `use \`calledDirectly\` of ${HELPER}`);
});
