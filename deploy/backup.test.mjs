// Tests of `deploy/server/backup.sh` without Postgres or Docker: the commands it uses (`pg_dump`,
// `psql`, `date`, `sleep`) are swapped for test ones put first on the PATH. That way the clock can
// be moved forward and a backup made to fail on purpose. The rest (`tar`,
// `sha256sum`, `find`) is the system's. It only runs on Linux, where the service runs.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const SERVER = join(import.meta.dirname, "server");
const SCRIPT = join(SERVER, "backup.sh");
const skip = process.platform !== "linux";
const LAST_MIGRATION = "1700000000000";

const epoch = (iso) => String(Math.floor(Date.parse(iso) / 1000));

/** Sets up a working folder with the test commands and says how to run the backup there. */
function setup({ now }) {
  const root = mkdtempSync(join(tmpdir(), "mixto-backup-"));
  const bin = join(root, "bin");
  const backups = join(root, "backups");
  const files = join(root, "files");
  mkdirSync(bin);
  mkdirSync(join(files, "exports"), { recursive: true });
  mkdirSync(join(files, ".tmp"));
  writeFileSync(join(files, "exports", "report.txt"), "made-up content\n");
  writeFileSync(join(files, ".tmp", "leftover"), "interrupted write\n");
  writeFileSync(join(root, "now"), epoch(now));

  const realDate = execFileSync("sh", ["-c", "command -v date"], { encoding: "utf8" }).trim();
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  // The clock is the one in the `now` file.
  stub("date", `exec ${realDate} -d "@$(cat "${root}/now")" "$@"`);
  // Sleeping moves the clock forward a fixed step. On reaching `end`, it stops the service.
  stub(
    "sleep",
    `now=$(( $(cat "${root}/now") + $(cat "${root}/step") ))
echo "$now" >"${root}/now"
echo "$1" >>"${root}/sleeps"
if [ "$now" -ge "$(cat "${root}/end")" ]; then kill "$PPID"; fi`,
  );
  // It fails as many times as `dump-failures` says, leaving the file half made; then it writes.
  stub(
    "pg_dump",
    `for arg in "$@"; do case "$arg" in --file=*) out="\${arg#--file=}" ;; esac; done
left=$(cat "${root}/dump-failures" 2>/dev/null || echo 0)
if [ "$left" -gt 0 ]; then
  echo $((left - 1)) >"${root}/dump-failures"
  printf 'half made' >"$out"
  exit 1
fi
printf 'made-up database' >"$out"`,
  );
  stub(
    "psql",
    `case "$*" in
  *to_regclass*) if [ -f "${root}/not-migrated" ]; then echo f; else echo t; fi ;;
  *) echo ${LAST_MIGRATION} ;;
esac`,
  );

  const run = (args, env = {}) =>
    spawnSync("/bin/sh", [SCRIPT, ...args], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_DIR: backups,
        FILES_DIR: files,
        MIXTO_VERSION: "test-version",
        ...env,
      },
    });
  /** Runs the daily service with the clock moving `stepSeconds` forward per wait, until `until`. */
  const runLoop = ({ stepSeconds, until, env }) => {
    writeFileSync(join(root, "step"), String(stepSeconds));
    writeFileSync(join(root, "end"), epoch(until));
    return run(["loop"], env);
  };
  const published = () =>
    existsSync(backups) ? readdirSync(backups).filter((name) => name.startsWith("mixto-")) : [];
  return {
    root,
    backups,
    run,
    runLoop,
    published,
    cleanup: () => rmSync(root, { recursive: true }),
  };
}

describe("the server mode scripts", () => {
  it("have no syntax errors", () => {
    for (const name of ["install.sh", "backup.sh", "restore.sh"]) {
      const check = spawnSync("sh", ["-n", join(SERVER, name)], { encoding: "utf8" });
      assert.equal(check.status, 0, `${name}: ${check.stderr}`);
    }
  });
});

describe("un respaldo", { skip }, () => {
  it("leaves a complete folder, with its hashes, that only the administrator can read", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      const result = t.run(["now", "before-testing"]);
      assert.equal(result.status, 0, result.stderr);
      const name = "mixto-20260310T150405Z-before-testing";
      assert.deepEqual(t.published(), [name]);
      const folder = join(t.backups, name);
      assert.deepEqual(readdirSync(folder).sort(), [
        "SHA256SUMS",
        "database.dump",
        "files.tar.gz",
        "manifest.json",
      ]);
      assert.equal(statSync(folder).mode & 0o777, 0o700);
      for (const file of readdirSync(folder)) {
        assert.equal(statSync(join(folder, file)).mode & 0o777, 0o600, file);
      }
      const sums = spawnSync("sha256sum", ["-c", "--quiet", "SHA256SUMS"], { cwd: folder });
      assert.equal(sums.status, 0);
      const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
      assert.equal(manifest.lastMigrationAt, Number(LAST_MIGRATION));
      assert.equal(manifest.mixtoVersion, "test-version");
      // The files go; the leftovers of interrupted writes do not.
      const listed = execFileSync("tar", ["-tzf", join(folder, "files.tar.gz")], {
        encoding: "utf8",
      });
      assert.match(listed, /exports\/report\.txt/);
      assert.doesNotMatch(listed, /\.tmp/);
      assert.match(result.stdout, /"msg":"backup.done"/);
    } finally {
      t.cleanup();
    }
  });

  it("if copying the database fails, nothing is published and it ends with an error", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      writeFileSync(join(t.root, "dump-failures"), "1");
      const result = t.run(["now", "antes-de-actualizar"]);
      assert.notEqual(result.status, 0);
      assert.deepEqual(t.published(), []);
      // The half-made folder is not left either.
      assert.deepEqual(readdirSync(t.backups), []);
      assert.match(result.stdout, /"msg":"backup.failed"/);
      assert.doesNotMatch(result.stdout, /"msg":"backup.done"/);
    } finally {
      t.cleanup();
    }
  });

  it("of a database that has not migrated yet comes out with the migration at zero", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      writeFileSync(join(t.root, "not-migrated"), "");
      const result = t.run(["now"]);
      assert.equal(result.status, 0, result.stderr);
      const [name] = t.published();
      const manifest = JSON.parse(readFileSync(join(t.backups, name, "manifest.json"), "utf8"));
      assert.equal(manifest.lastMigrationAt, 0);
    } finally {
      t.cleanup();
    }
  });

  it("rejects a label with other characters", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      const result = t.run(["now", "../outside"]);
      assert.notEqual(result.status, 0);
      assert.deepEqual(t.published(), []);
    } finally {
      t.cleanup();
    }
  });

  it("deletes the daily ones older than the days asked and keeps the labeled ones", () => {
    const t = setup({ now: "2026-03-10T15:04:05Z" });
    try {
      const old = new Date(Date.now() - 5 * 24 * 60 * 60_000);
      for (const name of ["mixto-20260301T030000Z", "mixto-20260301T020000Z-antes-de-actualizar"]) {
        mkdirSync(join(t.backups, name), { recursive: true });
        utimesSync(join(t.backups, name), old, old);
      }
      const result = t.run(["now"], { BACKUP_KEEP_DAYS: "3" });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(t.published().sort(), [
        "mixto-20260301T020000Z-antes-de-actualizar",
        "mixto-20260310T150405Z",
      ]);
    } finally {
      t.cleanup();
    }
  });
});

describe("el respaldo diario", { skip }, () => {
  it("backs up once a day, even if no look falls on the exact minute", () => {
    // It starts at 09:40 with no backup of today (the service was not running at 03:00): it backs up on
    // coming back. The next day, the first look from 03:00 falls at 03:03.
    const t = setup({ now: "2026-03-10T09:40:00Z" });
    try {
      t.runLoop({ stepSeconds: 420, until: "2026-03-11T12:00:00Z", env: { BACKUP_TIME: "03:00" } });
      assert.deepEqual(t.published().sort(), ["mixto-20260310T094000Z", "mixto-20260311T030300Z"]);
      assert.equal(readFileSync(join(t.backups, ".last-daily"), "utf8").trim(), "2026-03-11");
    } finally {
      t.cleanup();
    }
  });

  it("does not back up before the hour", () => {
    const t = setup({ now: "2026-03-10T00:10:00Z" });
    try {
      t.runLoop({ stepSeconds: 420, until: "2026-03-10T02:59:00Z", env: { BACKUP_TIME: "03:00" } });
      assert.deepEqual(t.published(), []);
    } finally {
      t.cleanup();
    }
  });

  it("if it fails, it retries the same day and notes the day only once it comes out well", () => {
    const t = setup({ now: "2026-03-10T03:07:00Z" });
    try {
      writeFileSync(join(t.root, "dump-failures"), "2");
      const result = t.runLoop({
        stepSeconds: 600,
        until: "2026-03-10T06:00:00Z",
        env: { BACKUP_TIME: "03:00" },
      });
      // It failed at 03:07 and at 03:17; it came out at 03:27 and was not repeated.
      assert.deepEqual(t.published(), ["mixto-20260310T032700Z"]);
      assert.equal(result.stdout.match(/"msg":"backup.failed"/g)?.length, 2);
      // After each failure it waits the ten minutes of the retry, not the usual look.
      const sleeps = readFileSync(join(t.root, "sleeps"), "utf8").trim().split("\n");
      assert.deepEqual(sleeps.slice(0, 3), ["600", "600", "20"]);
    } finally {
      t.cleanup();
    }
  });
});
