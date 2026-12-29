// Tests of `deploy/server/install.sh` when updating, without Docker or git: `docker` and `git` are
// swapped for test commands put first on the PATH. What they look at is what the script says
// when the version does not start: which backup it names and which version it leaves noted in `.env`
// (ADR 0061, "Changes from the review"); and that it does not go on if another container reaches the database or if
// something else is still connected to it (ADR 0064, decision of 20-Nov-2026).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const SCRIPT = join(import.meta.dirname, "server", "install.sh");

/**
 * The installation's containers that are still running when updating, besides the database: the
 * proxy and the backup. Each line: id|name|project|service|one-off|running.
 */
const OWN_CONTAINERS = [
  "c-proxy|/mixto-proxy-1|mixto|proxy|False|true",
  "c-backup|/mixto-backup-1|mixto|backup|False|true",
];

/** The date of the last migration of each made-up version: the new one carries one more. */
const OLD = { version: "aaaaaaaaaaaa", lastMigration: 1000 };
const NEW = { version: "bbbbbbbbbbbb", lastMigration: 2000 };

/**
 * Sets up a test installation: the copy of the script, the code's migration journal and an
 * `.env` of an installation that already exists. The state goes in files the test changes:
 * `code-version` (what git answers), `base-last` (the last migration the database recorded),
 * `build-fails` and `up-fails` (if present, that command fails), `closed-backups` (if present, the
 * backup folders are left without permission for whoever runs the script, as on a Linux machine, where
 * they belong to the backup service's user), `sessions` (what the database answers when asked
 * who is still connected; without the file, the question fails) and `containers` (the containers that
 * are on the database's network, besides it: one line `id|name|project|service|one-off|running`
 * for each; without the file, Docker does not answer). Each command to Docker is noted in
 * `docker-calls`.
 */
function setup({ running, code, base }) {
  const root = mkdtempSync(join(tmpdir(), "mixto-install-"));
  const server = join(root, "deploy", "server");
  const meta = join(root, "packages", "db", "drizzle", "meta");
  const bin = join(root, "bin");
  mkdirSync(server, { recursive: true });
  mkdirSync(meta, { recursive: true });
  mkdirSync(bin);
  copyFileSync(SCRIPT, join(server, "install.sh"));
  writeFileSync(
    join(server, ".env"),
    `SITE_ADDRESS='bi.example.test'\nAPP_URL='https://bi.example.test'\nMIXTO_VERSION='${running.version}'\n`,
  );

  const state = (name, value) => writeFileSync(join(root, name), `${value}\n`);
  /** The code of this copy: what git answers and the journal of its migrations. */
  const checkout = ({ version, lastMigration }) => {
    state("code-version", version);
    const entries = [500, lastMigration].map((when, idx) => ({
      idx,
      version: "7",
      when,
      tag: `000${idx}_invented`,
      breakpoints: true,
    }));
    writeFileSync(join(meta, "_journal.json"), JSON.stringify({ entries }, null, 2));
  };
  checkout(code);
  state("base-last", base.lastMigration);
  state("clock", 0);
  state("sessions", "0|");
  state("containers", OWN_CONTAINERS.join("\n"));

  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub(
    "git",
    `case "$*" in
  *--short*) cat "${root}/code-version" ;;
esac`,
  );
  // What Docker does in an update, with just enough: the backup records the version of
  // `.env` and the last migration of the database, and building and starting fail if the test asks for it.
  stub(
    "docker",
    `if [ "$1" != compose ]; then
  # What the script asks Docker without going through compose: which networks the database is on, which
  # containers are on them and what each one is.
  printf 'docker %s\n' "$*" >>"${root}/docker-calls"
  [ -f "${root}/containers" ] || exit 1
  for last in "$@"; do :; done
  case "$1" in
    inspect)
      if [ "$last" = database-container ]; then
        echo "mixto|database-network "
      else
        line="$(grep "^$last|" "${root}/containers")" || exit 1
        echo "\${line#*|}"
      fi
      ;;
    network) echo "database-container $(cut -d'|' -f1 "${root}/containers" | tr '\n' ' ')" ;;
  esac
  exit 0
fi
shift
printf '%s\n' "$*" >>"${root}/docker-calls"
case "$*" in
  "ps -a -q db" | "ps -q db") echo database-container ;;
  exec*psql*)
    cat >/dev/null
    [ -f "${root}/sessions" ] || exit 2
    cat "${root}/sessions"
    ;;
  run*"backup now antes-de-actualizar")
    tick=$(( $(cat "${root}/clock") + 1 ))
    echo "$tick" >"${root}/clock"
    dir="backups/mixto-2026010\${tick}T000000Z-antes-de-actualizar"
    mkdir -p "$dir"
    version="$(sed -n "s/^MIXTO_VERSION='\\(.*\\)'$/\\1/p" .env)"
    printf '{"format":1,"createdAt":"x","mixtoVersion":"%s","lastMigrationAt":%s,"database":"database.dump","files":"files.tar.gz"}\\n' \\
      "$version" "$(cat "${root}/base-last")" >"$dir/manifest.json"
    [ ! -f "${root}/closed-backups" ] || chmod 000 "$dir"
    ;;
  run*"ops/check-config.mjs") [ ! -f "${root}/check-fails" ] ;;
  run*"--entrypoint sh backup -c"*)
    [ ! -f "${root}/reading-fails" ] || exit 1
    # A command inside the backup service: it sees the folder as /backups and can open everything.
    for last in "$@"; do :; done
    [ ! -f "${root}/closed-backups" ] || chmod 700 backups/mixto-*
    status=0
    sh -c "$(printf '%s' "$last" | sed "s|/backups|backups|g")" || status=$?
    [ ! -f "${root}/closed-backups" ] || chmod 000 backups/mixto-*
    exit "$status"
    ;;
  build*) [ ! -f "${root}/build-fails" ] ;;
  up*--build*) [ ! -f "${root}/build-fails" ] && [ ! -f "${root}/up-fails" ] ;;
  up*--remove-orphans*) [ ! -f "${root}/up-fails" ] ;;
esac`,
  );

  const install = () =>
    spawnSync("/bin/sh", [join(server, "install.sh")], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}` },
    });
  return {
    checkout,
    install,
    /** Makes building the image or starting the version fail (or stop failing). */
    fails: (what, yes = true) => {
      if (yes) state(`${what}-fails`, 1);
      else rmSync(join(root, `${what}-fails`), { force: true });
    },
    migrateBaseTo: ({ lastMigration }) => state("base-last", lastMigration),
    /** What the database answers when asked who is still connected; `null`: the question fails. */
    sessions: (answer) => {
      if (answer === null) rmSync(join(root, "sessions"), { force: true });
      else state("sessions", answer);
    },
    /**
     * The containers that are on the database's network besides the installation's; `null`:
     * Docker does not answer.
     */
    containers: (others) => {
      if (others === null) rmSync(join(root, "containers"), { force: true });
      else state("containers", [...OWN_CONTAINERS, ...others].join("\n"));
    },
    /** The commands to Docker of the last time the script ran, and noting starts over. */
    dockerCalls: () => {
      const file = join(root, "docker-calls");
      const calls = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
      rmSync(file, { force: true });
      return calls;
    },
    /** From here on, whoever runs the script cannot open the backup folders. */
    closeBackups: () => state("closed-backups", 1),
    version: () => /^MIXTO_VERSION='(.*)'$/m.exec(readFileSync(join(server, ".env"), "utf8"))?.[1],
    backups: () =>
      existsSync(join(server, "backups")) ? readdirSync(join(server, "backups")).sort() : [],
    manifest: (name) => {
      chmodSync(join(server, "backups", name), 0o700);
      return JSON.parse(readFileSync(join(server, "backups", name, "manifest.json")));
    },
    cleanup: () => {
      const backups = join(server, "backups");
      for (const name of existsSync(backups) ? readdirSync(backups) : []) {
        chmodSync(join(backups, name), 0o700);
      }
      rmSync(root, { recursive: true });
    },
  };
}

/** An installation that ran the previous version and updated well to the new one. */
function updatedToNew() {
  const t = setup({ running: OLD, code: NEW, base: OLD });
  const update = t.install();
  assert.equal(update.status, 0, update.stderr);
  t.migrateBaseTo(NEW);
  return t;
}

/** What the script names as the backup to restore, if it names any. */
const named = (stderr) => [...stderr.matchAll(/mixto-[0-9TZ]+-antes-de-actualizar/g)].map(String);

/** The commands that change something: back up, build, start the version, migrate. */
const changes = (calls) =>
  // `build app` is the trial image of the configuration: it does not change the installation.
  calls.filter((call) => /backup now|^build$|--remove-orphans|migrate/.test(call));

describe("install.sh when updating", () => {
  it("if the new version does not accept the configuration, it does not stop the app or change anything", () => {
    const t = setup({ running: OLD, code: NEW, base: OLD });
    try {
      t.fails("check");
      const update = t.install();
      assert.equal(update.status, 1);
      assert.match(update.stderr, /does not accept this configuration/);
      const calls = t.dockerCalls();
      assert.deepEqual(
        calls.filter((call) => /^stop|^up /.test(call)),
        [],
      );
      assert.deepEqual(changes(calls), []);
      assert.deepEqual(t.backups(), []);
      assert.equal(t.version(), OLD.version);
    } finally {
      t.cleanup();
    }
  });

  it("the check goes before stopping the app", () => {
    const t = setup({ running: OLD, code: NEW, base: OLD });
    try {
      const update = t.install();
      assert.equal(update.status, 0, update.stderr);
      const calls = t.dockerCalls();
      const at = (pattern) => calls.findIndex((call) => pattern.test(call));
      assert.ok(at(/ops\/check-config\.mjs$/) >= 0);
      assert.ok(at(/ops\/check-config\.mjs$/) < at(/^stop app scheduler$/));
    } finally {
      t.cleanup();
    }
  });

  describe("before changing anything, it checks that no instance is left: neither a container that reaches the database nor an open session", () => {
    it("if nobody is left, it goes on: it asks after stopping the app and before the backup", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        const update = t.install();
        assert.equal(update.status, 0, update.stderr);
        const calls = t.dockerCalls();
        const at = (pattern) => calls.findIndex((call) => pattern.test(call));
        assert.ok(at(/^stop app scheduler$/) < at(/^exec -T db psql/));
        assert.ok(at(/^up -d --wait db$/) < at(/^exec -T db psql/));
        assert.ok(at(/^exec -T db psql/) < at(/backup now antes-de-actualizar/));
        // The containers are looked at with the app already stopped, before the sessions.
        assert.ok(at(/^up -d --wait db$/) < at(/^docker network inspect/));
        assert.ok(at(/^docker network inspect/) < at(/^exec -T db psql/));
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });

    it("if another container reaches the database, it does not go on even with no open connection, says which and changes nothing", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        // An instance brought up with `docker compose run` and another with `docker run --network`. Without
        // traffic they drop their connections: the database sees neither of them right now.
        t.containers([
          "c-oneoff|/mixto-app-run-1a2b3c|mixto|app|True|true",
          "c-manual|/manual-instance||||true",
        ]);
        t.sessions("0|");
        const update = t.install();
        assert.equal(update.status, 1);
        assert.match(
          update.stderr,
          /another container can still reach the database: manual-instance mixto-app-run-1a2b3c/,
        );
        assert.match(update.stderr, /Nothing was changed/);
        assert.deepEqual(changes(t.dockerCalls()), []);
        assert.deepEqual(t.backups(), []);
        assert.equal(t.version(), OLD.version);

        // A service of the installation brought up one-off (a manual backup, for example) also
        // counts: it is not the one the script expects to find.
        t.containers(["c-backup-oneoff|/mixto-backup-run-9f|mixto|backup|True|true"]);
        assert.match(t.install().stderr, /can still reach the database: mixto-backup-run-9f/);
        // And one of another installation on the same network, even if its service has the same name.
        t.containers(["c-other|/other-proxy-1|other|proxy|False|true"]);
        assert.match(t.install().stderr, /can still reach the database: other-proxy-1/);
        assert.equal(t.version(), OLD.version);

        // With them stopped, the same command goes on. A container that no longer runs does not count.
        t.containers(["c-oneoff|/mixto-app-run-1a2b3c|mixto|app|True|false"]);
        const again = t.install();
        assert.equal(again.status, 0, again.stderr);
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });

    it("if it cannot ask which containers reach the database, it does not go on and changes nothing", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        t.containers(null);
        const update = t.install();
        assert.equal(update.status, 1);
        assert.match(update.stderr, /Could not check which containers can reach the database/);
        assert.deepEqual(changes(t.dockerCalls()), []);
        assert.deepEqual(t.backups(), []);
        assert.equal(t.version(), OLD.version);
      } finally {
        t.cleanup();
      }
    });

    it("if a session is left, it does not go on, says which and changes nothing", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        t.sessions(
          "1|pid 4242 (user mixto, application none, connected since 2026-01-01 00:00:00+00, idle)",
        );
        const update = t.install();
        assert.equal(update.status, 1);
        assert.match(update.stderr, /still connected to the database: pid 4242 \(user mixto/);
        assert.match(update.stderr, /run \.\/install\.sh again/);
        assert.deepEqual(changes(t.dockerCalls()), []);
        assert.deepEqual(t.backups(), []);
        assert.equal(t.version(), OLD.version);

        // With that instance stopped, the same command goes on.
        t.sessions("0|");
        assert.equal(t.install().status, 0);
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });

    it("if it cannot ask, or the database does not answer a number, it does not go on and changes nothing", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        for (const answer of [null, "", "some|odd"]) {
          t.sessions(answer);
          const update = t.install();
          assert.equal(update.status, 1);
          assert.match(update.stderr, /Could not check that nothing else is connected/);
          assert.deepEqual(changes(t.dockerCalls()), []);
          assert.deepEqual(t.backups(), []);
          assert.equal(t.version(), OLD.version);
        }
      } finally {
        t.cleanup();
      }
    });
  });

  it("an update that goes well backs up first and notes the new version", () => {
    const t = updatedToNew();
    try {
      assert.equal(t.version(), NEW.version);
      assert.deepEqual(
        t.backups().map((name) => t.manifest(name).mixtoVersion),
        [OLD.version],
      );
    } finally {
      t.cleanup();
    }
  });

  it("an update that does not start leaves the previous version noted and names the backup just taken", () => {
    const t = setup({ running: OLD, code: NEW, base: OLD });
    try {
      t.fails("up");
      const update = t.install();
      assert.equal(update.status, 1);
      assert.equal(t.version(), OLD.version);
      assert.deepEqual(named(update.stderr), t.backups());
      assert.match(update.stderr, /To go back to the version that was running/);
    } finally {
      t.cleanup();
    }
  });

  // Going back as in docs/deployment/restore.md: the code goes back to the previous version and
  // `migrate` refuses, because the database carries a migration that version does not have (ADR 0061).
  describe("going back: the earlier code on the database the new version migrated", () => {
    it("names the backup from before updating, not the one it has just taken, and says it is expected", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("up");
        const back = t.install();
        assert.equal(back.status, 1);
        const [beforeUpdate, justTaken] = t.backups();
        assert.equal(t.manifest(beforeUpdate).mixtoVersion, OLD.version);
        assert.equal(t.manifest(justTaken).mixtoVersion, NEW.version);
        assert.deepEqual(named(back.stderr), [beforeUpdate]);
        assert.match(back.stderr, /expected/);
        assert.match(back.stderr, /restore\.sh --replace/);
      } finally {
        t.cleanup();
      }
    });

    it("reads the records through the backup service: it works even if it cannot open those folders", () => {
      const t = setup({ running: OLD, code: NEW, base: OLD });
      try {
        t.closeBackups();
        assert.equal(t.install().status, 0);
        t.migrateBaseTo(NEW);
        t.checkout(OLD);
        t.fails("up");
        const back = t.install();
        assert.equal(back.status, 1);
        const [beforeUpdate] = t.backups();
        assert.deepEqual(named(back.stderr), [beforeUpdate]);
        assert.match(back.stderr, /expected/);
        assert.match(back.stderr, new RegExp(`newer version \\(${NEW.version}\\)`));
        assert.equal(t.version(), OLD.version);
      } finally {
        t.cleanup();
      }
    });

    it("leaves this code's version noted, which is the one that runs on restoring", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("up");
        t.install();
        assert.equal(t.version(), OLD.version);
      } finally {
        t.cleanup();
      }
    });

    it("run twice without restoring, it does not name the backup it took over the new database", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("up");
        t.install();
        const again = t.install();
        assert.equal(again.status, 1);
        const [beforeUpdate, , overNewBase] = t.backups();
        // The third records this code's version, but its database is the new version's.
        assert.equal(t.manifest(overNewBase).mixtoVersion, OLD.version);
        assert.equal(t.manifest(overNewBase).lastMigrationAt, NEW.lastMigration);
        assert.deepEqual(named(again.stderr), [beforeUpdate]);
        assert.equal(t.version(), OLD.version);
        // The noted version is already this one: it does not present it as "a newer version".
        assert.doesNotMatch(again.stderr, new RegExp(`newer version \\(${OLD.version}\\)`));
        assert.match(again.stderr, /expected/);
      } finally {
        t.cleanup();
      }
    });

    it("with two backups of this version, it names the newest", () => {
      // There, back (restoring) and there again: two backups taken with the previous version remain.
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.migrateBaseTo(OLD);
        assert.equal(t.install().status, 0);
        t.checkout(NEW);
        assert.equal(t.install().status, 0);
        t.migrateBaseTo(NEW);

        t.checkout(OLD);
        t.fails("up");
        const back = t.install();
        const ofOld = t.backups().filter((name) => t.manifest(name).mixtoVersion === OLD.version);
        assert.equal(ofOld.length, 2);
        assert.deepEqual(named(back.stderr), [ofOld[1]]);
      } finally {
        t.cleanup();
      }
    });

    it("if no backup is of this version, it says so and names none", () => {
      const t = updatedToNew();
      try {
        // Another earlier version, with the same migrations, of which there is no backup.
        t.checkout({ version: "cccccccccccc", lastMigration: OLD.lastMigration });
        t.fails("up");
        const back = t.install();
        assert.equal(back.status, 1);
        assert.deepEqual(named(back.stderr), []);
        assert.match(back.stderr, /none is named/);
        assert.match(back.stderr, /mixtoVersion/);
        // The version is noted all the same: the image of this code is the one that was built.
        assert.equal(t.version(), "cccccccccccc");
      } finally {
        t.cleanup();
      }
    });

    it("if it cannot read the records, it says so, names none and the noted version goes back", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("up");
        t.fails("reading");
        const back = t.install();
        assert.equal(back.status, 1);
        assert.deepEqual(named(back.stderr), []);
        assert.match(back.stderr, /could not be read/);
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });

    it("if the image does not get built, the noted version is still the one that was there", () => {
      const t = updatedToNew();
      try {
        t.checkout(OLD);
        t.fails("build");
        const back = t.install();
        assert.equal(back.status, 1);
        // The image is still the new version's, and so is the database.
        assert.equal(t.version(), NEW.version);
      } finally {
        t.cleanup();
      }
    });
  });
});
