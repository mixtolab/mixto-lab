// Tests of the trace of a package that did not finish (ADR 0129): what is kept, what is not written,
// that collecting it cannot leave the gate waiting, and that a package that did not finish is told
// apart from one that fails. Those on the database side use a real Postgres: they require
// `TEST_DATABASE_URL` and fail if it is missing (ADR 0107), they do not skip.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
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
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { killAll, listVitest, runCommand, runVitest } from "./compuerta/ejecutar.mjs";
import {
  cleanLine,
  cleanQuery,
  cleanText,
  LIMIT_BEFORE_CLEANING,
  secretValues,
} from "./compuerta/limpieza.mjs";
import {
  collectionTimeout,
  collectTrace,
  groupProcesses,
  inProgressPerReport,
  outputTail,
  pruneTraces,
  tracesFolder,
} from "./compuerta/rastro.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TRACE_NAME = /^\d{8}T\d{6}Z-[A-Za-z0-9_.-]+-[0-9a-f]{8}\.txt$/;
/**
 * The limit of the tests that cut on notice (ADR 0170). It is a net: it decides none. It goes below
 * the test's deadline, so if the notice does not arrive, whoever launched the command cuts it.
 */
const SAFETY_NET_MS = 120_000;
/**
 * The `ps` deadline in the tests that assert which processes are in the trace. The gate's is the
 * smaller of 5 s and the collection's: on a loaded machine `ps` can take longer than that.
 */
const PS_TIMEOUT_MS = "30000";

let folder;
/** What these tests launched and is theirs: at the end nothing is left running. */
const spawned = new Set();

before(() => {
  folder = mkdtempSync(join(tmpdir(), "rastro-prueba-"));
});

after(() => {
  // What `run` launched and did not finish (if a test failed halfway) dies with the group that was launched.
  killAll();
  for (const child of spawned) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // it had already finished
    }
  }
  rmSync(folder, { recursive: true, force: true });
});

let counter = 0;

/** A duration of this run's own for `sleep`: it marks the processes this test launches. */
const marker = () => `9${randomBytes(3).readUIntBE(0, 3)}`;

/**
 * Waits for a promise, but no longer than `ms`: if it goes over, the test fails on an assertion and
 * is not left hung (with a test process loose) until the suite's time cuts it.
 */
async function bounded(promise, ms, what) {
  let clock;
  const limit = new Promise((_, reject) => {
    clock = setTimeout(() => reject(new Error(`${what} did not finish in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(clock);
  }
}
const added = (name) => {
  const filePath = join(folder, `${name}-${counter++}`);
  mkdirSync(filePath, { recursive: true });
  return filePath;
};

/** A process of the test, in its own group, that does not finish on its own. */
function spawnHung(commandLine, args = [], options = {}) {
  const child = spawn(commandLine, args, { detached: true, stdio: "ignore", ...options });
  spawned.add(child);
  // If it finishes before the end (someone killed it), it stops being this test's: its group number
  // can pass to someone else's process, and `after` kills by number.
  child.once("exit", () => spawned.delete(child));
  return child;
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Waits for a fact, not for a deadline: it goes on as soon as it arrives. The limit does not decide
 * that the test passes; it only makes the wait fail, instead of going on forever, if the fact never
 * arrives. Without it, the test was cut by its own time but this loop stayed alive: the `finally` of
 * whoever was waiting did not run (open connections) and the file's process never ended.
 */
async function waitUntil(condition, description, limitMs = 20_000) {
  const deadlineAt = Date.now() + limitMs;
  while (!(await condition())) {
    if (Date.now() >= deadlineAt)
      throw new Error(`did not arrive in ${limitMs} ms: ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return description;
}

/** A server that accepts connections and never says anything: a database that does not answer. */
function muteServer() {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        url: `postgres://u:test-password@127.0.0.1:${server.address().port}/x`,
        close: () => {
          for (const socket of sockets) socket.destroy();
          return new Promise((end) => server.close(end));
        },
      }),
    ),
  );
}

describe("what is not written", () => {
  it("a query loses its values: strings, numbers, comments and dollar quotes", () => {
    const secretValue = "VALOR-RECONOCIBLE-9f3a";
    const queryText = cleanQuery(
      `select * from users where email = '${secretValue}' and age > 42 -- ${secretValue}\n` +
        `and note = $$${secretValue}$$ and other = $label$${secretValue}$label$ /* ${secretValue} */ and id = $1`,
    );
    assert.ok(!queryText.includes(secretValue), queryText);
    assert.ok(!queryText.includes("42"), queryText);
    // The shape is kept: what it was doing can still be seen.
    assert.match(queryText, /^select \* from users where email = \? and age > \? and note = \?/);
    assert.match(queryText, /id = \$1$/);
  });

  it("a string with a backslash and an escaped quote (E'…\\'…') is removed whole", () => {
    const queryText = cleanQuery("select E'a\\'SECRETO-1', 'b''SECRETO-2', 7");
    assert.ok(!queryText.includes("SECRETO"), queryText);
    assert.equal(queryText, "select ?, ?, ?");
  });

  it("a query cut halfway through a string does not leave its beginning", () => {
    const queryText = cleanQuery("insert into t values ('SECRETO-3 that the database cut");
    assert.ok(!queryText.includes("SECRETO"), queryText);
    assert.equal(queryText, "insert into t values (?");
  });

  it("a block comment left unclosed, or with another inside, does not leave its text", () => {
    assert.equal(cleanQuery("select 1 /* SECRETO-4 /* and another */ SECRETO-5"), "select ?");
  });

  it("a long query is cut", () => {
    const queryText = cleanQuery(`select ${"campo, ".repeat(200)} 1`);
    assert.ok(queryText.length <= 301, `${queryText.length}`);
  });

  it("a command line loses the password of a URL and the values of secret names", () => {
    const dirtyOnes = [
      "node server.mjs --token=abc123def --port 80",
      "psql postgres://user:long-password@localhost:5432/base",
      "DB_PASSWORD=hunter2hunter2 node x.mjs",
      "curl -H 'Authorization: Bearer eyJabc.def' https://api",
      "run --api-key secretoSecreto --other value",
    ];
    for (const dirtyText of dirtyOnes) {
      const cleaned = cleanLine(dirtyText);
      for (const value of [
        "abc123def",
        "long-password",
        "hunter2hunter2",
        "eyJabc.def",
        "secretoSecreto",
      ]) {
        assert.ok(!cleaned.includes(value), `${value} was left in: ${cleaned}`);
      }
    }
    // What is not a secret is kept.
    assert.equal(
      cleanLine("vitest run --reporter=json src/a.test.ts"),
      "vitest run --reporter=json src/a.test.ts",
    );
  });

  it("a secret value of the environment is struck out wherever it appears, whole; what is not secret is kept", () => {
    const env = {
      TEST_DATABASE_URL: "postgres://postgres:postgres@h:5/x",
      TEST_S3_SECRET_ACCESS_KEY: "long-secret-key",
      HOME: "/home/of/someone",
      SHORT_KEY: "abc",
    };
    const secrets = secretValues(env);
    const text = cleanText(
      "url postgres://postgres:postgres@h:5/x\nthe key is long-secret-key, home /home/of/someone, package connector-postgres",
      secrets,
    );
    assert.ok(!text.includes("postgres://"), text);
    assert.ok(!text.includes("long-secret-key"), text);
    assert.ok(text.includes("/home/of/someone"), "what is not secret is kept");
    // The control's password is `postgres`: striking it out loose would cover a connector's name.
    assert.ok(text.includes("connector-postgres"), text);
  });

  it("the value of a secret name is struck out whole: in a JSON, in a header and with spaces", () => {
    const key = "CLAVE-9f3a";
    const dirtyOnes = [
      `{"level":50,"msg":"cannot connect","config":{"host":"h","password":"${key}"},"end":"datum-that-stays"}`,
      `{"apiKey": "${key}", "end": "datum-that-stays"}`,
      `{"password":"with \\"quote\\" ${key}","end":"datum-that-stays"}`,
      `message="{\\"token\\":\\"${key}\\",\\"end\\":\\"datum-that-stays\\"}"`,
      `{ password: '${key}', end: 'datum-that-stays' }`,
      `Authorization: Token ${key}`,
      `Authorization: ApiKey other ${key}`,
      `Cookie: tema=oscuro; sid=${key}`,
      `password: a phrase with ${key} inside`,
      `"password": "unclosed ${key}`,
    ];
    for (const dirtyText of dirtyOnes) {
      const cleaned = cleanLine(dirtyText);
      assert.ok(!cleaned.includes(key), `the password was left in: ${cleaned}`);
      // What comes after a quoted value is not secret: it is kept.
      if (dirtyText.includes("datum-that-stays")) {
        assert.ok(cleaned.includes("datum-that-stays"), `the rest was lost from: ${cleaned}`);
      }
    }
    // What is not a secret's value does not change: the position of an error in a file.
    assert.equal(
      cleanLine(" ❯ src/suma.test.ts:12:3 › adds two numbers"),
      " ❯ src/suma.test.ts:12:3 › adds two numbers",
    );
  });

  it("a very long line is cut before cleaning it, and the word left halfway is not written", () => {
    // With no spaces there is nowhere to cut safely: nothing is left. Cleaning it whole cost the
    // square of its length, with the gate's process stopped.
    assert.equal(cleanLine(".".repeat(99_000)), "…");
    assert.equal(cleanLine("a3f9".repeat(20_000)), "…");
    // The cut falls inside the password of a URL: what is left of it is not written.
    const before = "palabra "
      .repeat(Math.ceil(LIMIT_BEFORE_CLEANING / 8))
      .slice(0, LIMIT_BEFORE_CLEANING - 20);
    const long = `${before}postgres://user:PASSWORD-THE-CUT-SPLITS@server:5432/base and goes on`;
    const cleaned = cleanLine(long);
    assert.ok(!/PASSWORD|user/.test(cleaned), cleaned.slice(-80));
    // A known value is struck out over the whole line, before the cut.
    const known = cleanLine(`${before}long-known-password and goes on`, ["long-known-password"]);
    assert.ok(!known.includes("llave-conoc"), known.slice(-80));
  });

  it("if the output is cut, the line of the cut is not written: halfway it cannot be cleaned", () => {
    const key = "hunter2zz9";
    const line = `retry: cannot connect to postgres://user:${key}@server:5432/base\n`;
    const secrets = secretValues({
      DATABASE_URL: `postgres://user:${key}@server:5432/base`,
    });
    // A retry loop that repeats the URL: the cut is tried at every position of the line.
    for (let tail = 0; tail < line.length; tail++) {
      const output = line.repeat(40) + "y".repeat(tail);
      const text = cleanText(outputTail(output, 1000), secrets);
      for (const chunk of [key, key.slice(0, 5), key.slice(-5)]) {
        assert.ok(
          !text.includes(chunk),
          `with the cut at ${tail} this was left: ${text.split("\n")[0]}`,
        );
      }
      // The rest is kept: of the 13 lines that fit, only the one of the cut is lost.
      assert.ok(text.split("\n").length >= 12, `${text.split("\n").length} lines were left`);
    }
    // What fits whole loses nothing, and a single line longer than the limit leaves nothing.
    assert.equal(outputTail("one\ntwo\n", 1000), "one\ntwo\n");
    assert.equal(outputTail("x".repeat(50), 10), "");
  });
});

describe("where the trace goes and how many are kept", () => {
  it("the user's cache folder, or the one COMPUERTA_RASTROS says", () => {
    assert.equal(
      tracesFolder({ XDG_CACHE_HOME: "/cache", COMPUERTA_RASTROS: "" }),
      "/cache/mixto/compuerta-rastros",
    );
    assert.match(tracesFolder({}), /\.cache\/mixto\/compuerta-rastros$/);
    assert.equal(tracesFolder({ COMPUERTA_RASTROS: "/otra" }), "/otra");
    assert.ok(!tracesFolder({}).includes(".mixto/"), "it does not use the orchestrator's folder");
  });

  it("keeps the 20 most recent and deletes only the files that have the name of a trace", () => {
    const dir = added("poda");
    const base = Date.parse("2026-11-01T00:00:00Z") / 1000;
    for (let i = 0; i < 25; i++) {
      const filePath = join(
        dir,
        `20261101T0000${String(i).padStart(2, "0")}Z-paquete-0000000${i % 10}.txt`,
      );
      writeFileSync(filePath, "x");
      utimesSync(filePath, base + i, base + i);
    }
    // What is someone else's is not touched: any file, and a folder with the name of a trace.
    writeFileSync(join(dir, "notes.txt"), "mine");
    mkdirSync(join(dir, "20261101T000000Z-carpeta-abcdef01.txt"));
    const noteList = pruneTraces(dir);
    assert.deepEqual(noteList, []);
    const remaining = readdirSync(dir).filter(
      (n) => TRACE_NAME.test(n) && statSync(join(dir, n)).isFile(),
    );
    assert.equal(remaining.length, 20);
    // The newest are left: the 5 oldest are gone.
    for (let i = 0; i < 5; i++) {
      assert.ok(
        !existsSync(
          join(dir, `20261101T0000${String(i).padStart(2, "0")}Z-paquete-0000000${i % 10}.txt`),
        ),
      );
    }
    assert.ok(existsSync(join(dir, "notes.txt")));
    assert.ok(existsSync(join(dir, "20261101T000000Z-carpeta-abcdef01.txt")));
  });

  it("if an old one cannot be deleted, it is noted and the rest carry on", () => {
    const dir = added("poda-falla");
    for (let i = 0; i < 4; i++) {
      const filePath = join(dir, `20261101T00000${i}Z-p-0000000${i}.txt`);
      writeFileSync(filePath, "x");
      utimesSync(filePath, 1000 + i, 1000 + i);
    }
    const attempts = [];
    const noteList = pruneTraces(dir, {
      keep: 1,
      remove: (filePath) => {
        attempts.push(filePath);
        if (attempts.length === 1)
          throw Object.assign(new Error("no permission"), { code: "EACCES" });
      },
    });
    assert.equal(attempts.length, 3, "it tried the three old ones even though the first failed");
    assert.equal(noteList.length, 1);
    assert.match(noteList[0], /could not delete the old trace .*no permission/);
  });

  it("a run does not prune its own traces even if there are more than 20: its summary names them", async () => {
    const dir = added("poda-propia");
    const { TEST_DATABASE_URL: _removed, ...withoutUrl } = process.env;
    const hung = spawnHung("sh", ["-c", `exec sleep ${marker()}`]);
    // An old one, from another run: that one does go when there are too many.
    const old = join(dir, "20260101T000000Z-p-00000000.txt");
    writeFileSync(old, "x");
    utimesSync(old, 1000, 1000);
    const filePaths = [];
    // 24 packages that do not finish in a single run (16 packages and up to four steps give more).
    for (let i = 0; i < 24; i++) {
      const trace = await collectTrace({
        runCommand,
        tree: ROOT,
        pkg: `packages/p${i}`,
        phase: "P",
        command: "vitest run",
        limitMs: 900_000,
        pid: hung.pid,
        output: "",
        env: { ...withoutUrl, COMPUERTA_RASTROS: dir },
      });
      filePaths.push(trace.filePath);
    }
    assert.deepEqual(
      filePaths.filter((filePath) => !existsSync(filePath)),
      [],
      "the run deleted traces its summary was going to name",
    );
    assert.ok(!existsSync(old), "the older one, of another run, was pruned");
  });
});

describe("what vitest had under way", () => {
  it("of what the reporter noted down, what started and did not finish", () => {
    const l = (datum) => JSON.stringify(datum);
    const text = [
      l({ kind: "proyecto", name: "" }),
      l({ kind: "archivo-inicio", file: "/a/one.test.ts" }),
      l({ kind: "archivo-inicio", file: "/a/two.test.ts" }),
      l({ kind: "prueba-inicio", file: "/a/one.test.ts", name: "adds" }),
      l({ kind: "prueba-fin", file: "/a/one.test.ts", name: "adds" }),
      l({ kind: "prueba-inicio", file: "/a/one.test.ts", name: "hangs" }),
      l({ kind: "archivo-fin", file: "/a/two.test.ts" }),
      '{"kind":"prueba-inicio","file":"/a/one.test.ts","nam',
    ].join("\n");
    assert.deepEqual(inProgressPerReport(text), {
      files: ["/a/one.test.ts"],
      tests: [{ file: "/a/one.test.ts", name: "hangs" }],
    });
  });
});

describe("the package's processes", () => {
  it("takes the package's group and what hangs from it even if in another group, and nothing else", () => {
    const ps = [
      "  100     1   100  10:00 Ss   /sbin/ajeno",
      "  200     1   200  09:10 S    node vitest run",
      "  201   200   200  09:09 S    node worker",
      "  202   201   202  09:08 S    sleep 100000",
      "  300     1   300  01:00 S    /otro/paquete",
    ].join("\n");
    const processes = groupProcesses(ps, 200);
    assert.deepEqual(
      processes.map((p) => [p.pid, Boolean(p.otherGroup)]),
      [
        [200, false],
        [201, false],
        [202, true],
      ],
    );
    assert.equal(processes[2].command, "sleep 100000");
  });
});

describe("a command that passes its limit", () => {
  it("the trace is collected with the command alive and only then is it killed", async () => {
    let aliveWhenCollecting = null;
    let seenOutput = "";
    // The cut is not given by a short deadline: the notice gives it, which the command sends once it has written.
    const r = await bounded(
      runCommand(
        "sh",
        ["-c", `echo recognizable-end; : > "$COMPUERTA_AVISO"; exec sleep ${marker()}`],
        {
          cwd: folder,
          env: process.env,
          limitMs: SAFETY_NET_MS,
          notice: join(folder, `aviso-${counter++}`),
          onExpiry: ({ pid, output }) => {
            aliveWhenCollecting = isAlive(pid);
            seenOutput = output;
            return { filePath: "no-importa" };
          },
        },
      ),
      60_000,
      "correr",
    );
    assert.equal(r.byNotice, true, "the notice cut it, not the limit");
    assert.equal(aliveWhenCollecting, true, "the command was still alive when it was collected");
    assert.match(seenOutput, /recognizable-end/);
    assert.equal(r.expired, true);
    assert.deepEqual(r.trace, { filePath: "no-importa" });
  });

  it("if it finishes on its own while being collected, it did not expire: its result counts and the trace is discarded", {
    timeout: 60_000,
  }, async () => {
    const notice = join(folder, `termina-${counter++}`);
    const discarded = [];
    const r = await bounded(
      runCommand("sh", ["-c", `until [ -f '${notice}' ]; do sleep 0.02; done; exit 3`], {
        cwd: folder,
        env: process.env,
        limitMs: 300,
        onExpiry: async ({ pid }) => {
          writeFileSync(notice, "ya");
          // It waits for the command to have really finished, without guessing how long it takes.
          await waitUntil(() => !isAlive(pid), "it finished");
          return { filePath: "descartable" };
        },
        onDiscard: (trace) => discarded.push(trace.filePath),
      }),
      30_000,
      "correr",
    );
    assert.equal(r.expired, false);
    assert.equal(r.code, 3);
    assert.equal(r.trace, null);
    assert.deepEqual(discarded, ["descartable"]);
  });

  it("if collecting the trace hangs, the cut does not wait past the deadline and kills anyway", {
    timeout: 60_000,
  }, async () => {
    let commandPid = 0;
    const r = await bounded(
      runCommand("sh", ["-c", `echo $$; : > "$COMPUERTA_AVISO"; exec sleep ${marker()}`], {
        cwd: folder,
        env: process.env,
        limitMs: SAFETY_NET_MS,
        notice: join(folder, `aviso-${counter++}`),
        onExpiryTimeoutMs: 300,
        onExpiry: ({ pid }) => {
          commandPid = pid;
          return new Promise(() => {});
        },
      }),
      30_000,
      "correr",
    );
    assert.equal(r.byNotice, true, "the notice cut it, not the limit");
    assert.equal(r.expired, true);
    assert.equal(r.trace, null);
    assert.equal(Number(r.output.trim()), commandPid);
    assert.equal(isAlive(commandPid), false, "the command is dead");
  });
});

describe("the trace of a hung package", () => {
  const repoBase = () => {
    const url = process.env.TEST_DATABASE_URL ?? "";
    assert.notEqual(
      url.trim(),
      "",
      "TEST_DATABASE_URL is missing: this test needs a real Postgres (ADR 0107); it is not skipped",
    );
    return url;
  };

  const pgClient = () => createRequire(join(ROOT, "packages/db/package.json"))("pg").Client;

  /**
   * Sets up a session that really waits for a lock another one holds, runs `job` with that set up and
   * closes everything, also if something fails. With `sameKey: false` the second session asks for
   * another lock and never waits: it is to check that the test then fails and leaves nothing open.
   */
  async function withAWaitingSession({ url, application, value, sameKey = true, limitMs }, job) {
    const Client = pgClient();
    // A random key for each run: two runs at once on the same server do not collide.
    const key1 = randomBytes(4).readUInt32BE() >>> 1;
    const key2 = randomBytes(4).readUInt32BE() >>> 1;
    const owner = new Client({ connectionString: url, application_name: application });
    const waiting = new Client({ connectionString: url, application_name: application });
    let pendingQuery = null;
    try {
      await owner.connect();
      await waiting.connect();
      await owner.query("select pg_advisory_lock($1, $2)", [key1, key2]);
      // The query that waits carries a recognizable value: it must not come out in the file.
      pendingQuery = waiting
        .query(`select pg_advisory_lock(${key1}, ${sameKey ? key2 : key2 ^ 1}), '${value}' as mark`)
        .catch(() => null);
      const queryText = new Client({ connectionString: url });
      await queryText.connect();
      try {
        await waitUntil(
          async () => {
            const rows = await queryText.query(
              "select 1 from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'",
              [application],
            );
            return rows.rowCount > 0;
          },
          "the session waits for the lock",
          limitMs,
        );
      } finally {
        await queryText.end().catch(() => {});
      }
      return await job();
    } finally {
      // What was taken is released and everything is closed, also if something failed. Closing the owner releases its
      // lock even if the query to release it fails: the waiting session always finishes.
      await owner.query("select pg_advisory_unlock_all()").catch(() => {});
      await owner.end().catch(() => {});
      await pendingQuery;
      await waiting.end().catch(() => {});
    }
  }

  /** How many of this test's sessions are still alive in the database. */
  async function liveSessions(url, application) {
    const Client = pgClient();
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      const alive = await client.query(
        "select count(*)::int as n from pg_stat_activity where application_name = $1",
        [application],
      );
      return alive.rows[0].n;
    } finally {
      await client.end();
    }
  }

  it("leaves the output, the processes and what the database is waiting for, without the query's values", {
    timeout: 60_000,
  }, async () => {
    const url = repoBase();
    const application = `trace-test-${randomBytes(4).toString("hex")}`;
    const value = `RECOGNIZABLE-VALUE-${randomBytes(4).toString("hex")}`;
    const dir = added("traces");
    const hung = spawnHung("sh", ["-c", `exec sleep 9${randomBytes(3).readUIntBE(0, 3)}`]);
    const trace = await withAWaitingSession({ url, application, value }, () =>
      collectTrace({
        runCommand,
        tree: ROOT,
        pkg: "packages/uno",
        phase: "P",
        command: "vitest run --token=abc123def",
        limitMs: 900_000,
        pid: hung.pid,
        output: `first line\nTOKEN=abc123def\nrecognizable-end\n`,
        env: { ...process.env, COMPUERTA_RASTROS: dir, COMPUERTA_PS_MS: PS_TIMEOUT_MS },
      }),
    );

    assert.ok(trace?.filePath, `there was no trace: ${JSON.stringify(trace)}`);
    assert.match(trace.filePath.slice(dir.length + 1), TRACE_NAME);
    // It survives: it is in its folder, with its permissions, and belongs to whoever wrote it.
    assert.equal(statSync(trace.filePath).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    const text = readFileSync(trace.filePath, "utf8");
    // The output, without the password.
    assert.match(text, /first line/);
    assert.match(text, /recognizable-end/);
    assert.ok(
      !text.includes("abc123def"),
      "the password of the output and of the command is not written",
    );
    // The group's processes: the one that hung, with its time.
    assert.match(text, new RegExp(`${hung.pid} .* sleep 9\\d+`));
    // What the database is waiting for: the session with its type and wait event, and who blocks it.
    const sessionLine = text
      .split("\n")
      .find((l) => l.includes(`app=${application}`) && l.includes("wait=Lock/advisory"));
    assert.ok(sessionLine, `the waiting session is not there:\n${text}`);
    assert.match(sessionLine, /state=active/);
    assert.match(sessionLine, /blocked_by=\[\d+\]/);
    // Its query, without the value.
    assert.match(text, /query: select pg_advisory_lock\(\?, \?\), \? as mark/);
    assert.ok(!text.includes(value.replace("VALOR-", "")), "the query's value is not written");
    // The ungranted lock, and the reservations (advisory locks) of the one that holds it.
    assert.match(text, /advisory ExclusiveLock/);
    assert.match(text, /Advisory locks granted[\s\S]*app=\S+ state=idle locks=1/);
    // Nothing from the environment: neither the URL nor its password.
    assert.ok(!text.includes(url), "the connection URL is not written");
    assert.ok(!text.includes("postgres://"));
    assert.ok(!text.includes("TEST_DATABASE_URL"));

    // Nothing was left alive in this test's database.
    assert.equal(
      await liveSessions(url, application),
      0,
      "the test left live sessions in the database",
    );
  });

  it("if the session never gets to wait, the test fails without hanging and closes its connections", {
    timeout: 60_000,
  }, async () => {
    const url = repoBase();
    const application = `trace-test-${randomBytes(4).toString("hex")}`;
    let didRun = false;
    // The second session asks for another lock: it never waits. The wait used to have no end: the test
    // was cut by its time, the three connections stayed open and the file never finished.
    await assert.rejects(
      bounded(
        withAWaitingSession(
          { url, application, value: "x", sameKey: false, limitMs: 300 },
          async () => {
            didRun = true;
          },
        ),
        30_000,
        "the session's wait",
      ),
      /did not arrive in 300 ms: the session waits for the lock/,
    );
    assert.equal(didRun, false);
    assert.equal(await liveSessions(url, application), 0, "connections were left open");
  });

  it("what whoever looks at the database answers is data from outside: no URL, no values, no lines of its own", {
    timeout: 60_000,
  }, async () => {
    // A tree whose `pg` is not the real one (it comes out of the PR's tree): it answers whatever it wants.
    const tree = added("arbol-pg-falso");
    mkdirSync(join(tree, "packages/db/node_modules/pg"), { recursive: true });
    writeFileSync(join(tree, "packages/db/package.json"), '{"name":"@fx/db"}\n');
    writeFileSync(
      join(tree, "packages/db/node_modules/pg/package.json"),
      '{"name":"pg","main":"index.js"}\n',
    );
    const responds = (answer) =>
      writeFileSync(
        join(tree, "packages/db/node_modules/pg/index.js"),
        `const url = process.env.TEST_DATABASE_URL;\nprocess.stdout.write("\\nRASTRO-BASE " + JSON.stringify(${answer}) + "\\n");\nprocess.exit(0);\n`,
      );
    const dir = added("rastros-pg-falso");
    const hung = spawnHung("sh", ["-c", `exec sleep ${marker()}`]);
    const collect = () =>
      collectTrace({
        runCommand,
        tree,
        pkg: "packages/uno",
        phase: "P",
        command: "vitest run",
        limitMs: 900_000,
        pid: hung.pid,
        output: "OUTPUT-THAT-MATTERS\n",
        env: {
          PATH: process.env.PATH,
          TEST_DATABASE_URL: "postgres://user:database-password@127.0.0.1:1/x",
          COMPUERTA_RASTROS: dir,
          COMPUERTA_PS_MS: PS_TIMEOUT_MS,
        },
      });

    // Well formed, with the URL it received, a raw value and line breaks in every field.
    responds(`{ status: "ok",
      sessions: [{ pid: 1, base: "b\\n== Invented section", application: url, status: "active\\nINJECTED LINE",
        waitType: url, waiting: null, blockedBy: [7, "8\\nINJECTED LINE"],
        queryText: "select 'RAW-VALUE' /* " + url + " */\\nINJECTED LINE " + url }],
      ungranted: [{ pid: "2\\nINJECTED LINE", kind: url, mode: "ExclusiveLock" }],
      reservations: [{ pid: 3, base: url, application: "a", status: "idle", locks: "many\\nINJECTED LINE" }] }`);
    const oneEntry = await collect();
    assert.ok(oneEntry.filePath, JSON.stringify(oneEntry));
    const text = readFileSync(oneEntry.filePath, "utf8");
    assert.ok(!text.includes("database-password"), "the database's password reached the file");
    assert.ok(!text.includes("RAW-VALUE"), "a raw value reached the file");
    assert.doesNotMatch(text, /^(INJECTED LINE|== Invented section)/m);
    // What does have the expected shape is kept.
    assert.match(text, /pid 1 base=\S.* blocked_by=\[7,-\]/);
    assert.match(text, /pid - - ExclusiveLock /);
    assert.match(text, /pid 3 base=\*\*\* app=a state=idle locks=-/);

    // With another shape the trace is not lost: the output and the processes are written all the same.
    for (const odd of [
      '{ status: "ok", sessions: 5, ungranted: [null, 3, { pid: {} }], reservations: "x" }',
      '{ status: "ok", sessions: [{ blockedBy: "x", queryText: 7 }] }',
      '"not even an object"',
    ]) {
      responds(odd);
      const other = await collect();
      assert.ok(other.filePath, `with ${odd} the trace was lost: ${JSON.stringify(other)}`);
      const writtenText = readFileSync(other.filePath, "utf8");
      assert.match(writtenText, /OUTPUT-THAT-MATTERS/);
      assert.match(writtenText, new RegExp(`${hung.pid} .* sleep 9\\d+`));
      assert.match(writtenText, /== What the database is waiting for/);
    }
  });

  it("if the output is longer than what is kept, the line the cut splits does not reach the file", {
    timeout: 60_000,
  }, async () => {
    const key = "hunter2zz9";
    const line = `retry: cannot connect to postgres://user:${key}@server:5432/base\n`;
    // The end of the output is built so that the cut at 100,000 characters falls right before
    // `user:`: what is left of that line no longer has the shape of a URL.
    const times = 1500;
    const rest =
      (((line.indexOf("user:") - (line.length * times - 100_000)) % line.length) + line.length) %
      line.length;
    const output = line.repeat(times) + "y".repeat(rest);
    assert.equal(output.slice(-100_000).startsWith(`user:${key}@`), true, "the test is well built");
    const dir = added("traces-cut");
    const { TEST_DATABASE_URL: _removed, ...withoutUrl } = process.env;
    const hung = spawnHung("sh", ["-c", `exec sleep ${marker()}`]);
    const trace = await collectTrace({
      runCommand,
      tree: ROOT,
      pkg: "packages/uno",
      phase: "P",
      command: "vitest run",
      limitMs: 900_000,
      pid: hung.pid,
      output,
      env: { ...withoutUrl, COMPUERTA_RASTROS: dir },
    });
    const text = readFileSync(trace.filePath, "utf8");
    assert.ok(!text.includes(key), "the password of the URL the cut split reached the file");
    assert.match(text, /retry: cannot connect to postgres:\/\/\*\*\*@server/);
  });

  it("if the database does not answer, it is noted that it did not and the trace is written anyway, within the deadline", {
    timeout: 60_000,
  }, async () => {
    const silent = await muteServer();
    const dir = added("rastros-mudo");
    const hung = spawnHung("sh", ["-c", `exec sleep 8${randomBytes(3).readUIntBE(0, 3)}`]);
    try {
      const start = Date.now();
      const trace = await bounded(
        collectTrace({
          runCommand,
          tree: ROOT,
          pkg: "packages/uno",
          phase: "P",
          command: "vitest run",
          limitMs: 900_000,
          pid: hung.pid,
          output: "salida",
          env: {
            ...process.env,
            TEST_DATABASE_URL: silent.url,
            COMPUERTA_RASTROS: dir,
            COMPUERTA_RECOLECCION_MS: "1500",
            COMPUERTA_PS_MS: PS_TIMEOUT_MS,
          },
        }),
        60_000,
        "recogerRastro",
      );
      const lasted = Date.now() - start;
      assert.ok(trace.filePath, JSON.stringify(trace));
      const text = readFileSync(trace.filePath, "utf8");
      assert.match(text, /The database did not answer in 2 s: it is noted and it carries on/);
      assert.match(text, new RegExp(`${hung.pid} .* sleep 8\\d+`), "the processes were collected");
      assert.ok(!text.includes("test-password"));
      // The deadline is a hard limit: even if the database never answers, the collection returns.
      assert.ok(lasted < 30_000, `it took ${lasted} ms`);
    } finally {
      await silent.close();
    }
  });

  it("without TEST_DATABASE_URL it says so, and if the file cannot be written it does not throw: it says so in the result", async () => {
    const dir = added("rastros-sin-url");
    const { TEST_DATABASE_URL: _removed, ...withoutUrl } = process.env;
    const hung = spawnHung("sh", ["-c", `exec sleep ${marker()}`]);
    const without = await collectTrace({
      runCommand,
      tree: ROOT,
      pkg: "packages/uno",
      phase: "A",
      command: "vitest run",
      limitMs: 900_000,
      pid: hung.pid,
      output: "",
      env: { ...withoutUrl, COMPUERTA_RASTROS: dir },
    });
    assert.match(
      readFileSync(without.filePath, "utf8"),
      /There is no TEST_DATABASE_URL: the database was not looked at/,
    );

    // What vitest had under way comes from what the reporter noted down, with paths of the tree.
    const reportData = join(folder, `reporte-${counter++}.reporte`);
    writeFileSync(
      reportData,
      `${JSON.stringify({ kind: "prueba-inicio", file: join(ROOT, "packages/uno/src/a.test.ts"), name: "the one that hangs" })}\n`,
    );
    const withReport = await collectTrace({
      runCommand,
      tree: ROOT,
      pkg: "packages/uno",
      phase: "P",
      command: "vitest run",
      limitMs: 900_000,
      pid: hung.pid,
      output: "",
      env: { ...withoutUrl, COMPUERTA_RASTROS: dir },
      reportData,
    });
    assert.match(
      readFileSync(withReport.filePath, "utf8"),
      /Tests that started and did not finish:\n {2}packages\/uno\/src\/a\.test\.ts :: the one that hangs/,
    );

    // The "folder" is a file: nothing can be written there.
    const file = join(folder, `no-es-carpeta-${counter++}`);
    writeFileSync(file, "x");
    const wrong = await collectTrace({
      runCommand,
      tree: ROOT,
      pkg: "packages/uno",
      phase: "A",
      command: "vitest run",
      limitMs: 900_000,
      pid: hung.pid,
      output: "",
      env: { ...withoutUrl, COMPUERTA_RASTROS: file },
    });
    assert.equal(wrong.filePath, null);
    assert.match(wrong.reason, /could not save the trace/);
  });

  it("writing a new trace prunes the old ones of its folder", async () => {
    const dir = added("rastros-poda");
    for (let i = 0; i < 20; i++) {
      const filePath = join(
        dir,
        `20260101T0000${String(i).padStart(2, "0")}Z-p-0000000${i % 10}.txt`,
      );
      writeFileSync(filePath, "x");
      utimesSync(filePath, 1000 + i, 1000 + i);
    }
    const { TEST_DATABASE_URL: _removed, ...withoutUrl } = process.env;
    const hung = spawnHung("sh", ["-c", `exec sleep ${marker()}`]);
    const trace = await collectTrace({
      runCommand,
      tree: ROOT,
      pkg: "packages/uno",
      phase: "P",
      command: "vitest run",
      limitMs: 900_000,
      pid: hung.pid,
      output: "",
      env: { ...withoutUrl, COMPUERTA_RASTROS: dir },
    });
    const names = readdirSync(dir);
    assert.equal(names.length, 20);
    assert.ok(names.includes(trace.filePath.slice(dir.length + 1)), "the new one is kept");
    assert.ok(!names.includes("20260101T000000Z-p-00000000.txt"), "the oldest one is gone");
  });

  it("a test process that already finished stops being theirs: at the end it is not killed by its number", async () => {
    const child = spawnHung("sh", ["-c", "exit 0"]);
    await bounded(once(child, "exit"), 30_000, "the process that finishes on its own");
    assert.equal(spawned.has(child), false, "its group number may already be another's");
  });

  it("a collection deadline that is not a positive number goes back to the usual one", () => {
    assert.equal(collectionTimeout({ COMPUERTA_RECOLECCION_MS: "abc" }), 20_000);
    assert.equal(collectionTimeout({ COMPUERTA_RECOLECCION_MS: "-5" }), 20_000);
    assert.equal(collectionTimeout({ COMPUERTA_RECOLECCION_MS: "1500" }), 1500);
  });
});

describe("vitest of a package that does not finish", () => {
  /** A tree with a package and a fake "vitest" that hangs and leaves a loose process. */
  function hungTree() {
    const tree = added("hung-tree");
    mkdirSync(join(tree, "packages/colgado"), { recursive: true });
    writeFileSync(
      join(tree, "packages/colgado/package.json"),
      '{"name":"@fx/colgado","scripts":{"test":"vitest run"}}\n',
    );
    const marker = `7${randomBytes(3).readUIntBE(0, 3)}`;
    const fake = join(tree, "fake-vitest.sh");
    // It gives notice that it is hung only once what the trace has to show is already true: the line
    // written and the loose process visible in `ps` (between the shell launching it and it becoming
    // `sleep`, `ps` still shows the shell). That way the cut does not depend on how slow the machine is.
    writeFileSync(
      fake,
      [
        "#!/bin/sh",
        // With nowhere to give notice it exits before launching anything: otherwise the loose process was orphaned.
        '[ -n "$COMPUERTA_AVISO" ] || exit 3',
        'echo "the test that does not finish started"',
        `sleep ${marker}.5 &`,
        `until ps -o command= -p $! | grep -q "sleep ${marker}"; do sleep 0.02; done`,
        ': > "$COMPUERTA_AVISO"',
        `exec sleep ${marker}`,
        "",
      ].join("\n"),
    );
    chmodSync(fake, 0o755);
    return { tree, fake, marker };
  }

  /** Runs `job` with these variables in this process's environment, where the gate reads them from. */
  const withVariables = async (variables, job) => {
    const before = Object.keys(variables).map((name) => [name, process.env[name]]);
    Object.assign(process.env, variables);
    try {
      return await job();
    } finally {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };

  const withVitest = (fake, job) => withVariables({ COMPUERTA_VITEST: fake }, job);

  /** The same, with the notice seam (ADR 0170): the "vitest" asks for the cut once it has hung. */
  const withVitestThatNotifies = (fake, job) =>
    withVariables({ COMPUERTA_VITEST: fake, COMPUERTA_CORTE_POR_AVISO: added("notices") }, job);

  /** The environment for collecting the trace of a hung package, with no database. */
  const envWithoutDatabase = (dir) => {
    const env = {
      ...process.env,
      COMPUERTA_RASTROS: dir,
      COMPUERTA_RECOLECCION_MS: "2000",
      COMPUERTA_PS_MS: PS_TIMEOUT_MS,
    };
    delete env.TEST_DATABASE_URL;
    return env;
  };

  /**
   * That none is left. A loaded machine can take a while to remove a just-killed process from the
   * table: it waits for it to go. If the cut had not killed it, it would sleep for days and this fails.
   */
  const noneRemain = async (marker) => {
    await waitUntil(
      async () => (await processesWithMark(marker)).length === 0,
      "for the processes the cut killed to go",
    );
    assert.deepEqual(await processesWithMark(marker), []);
  };

  const processesWithMark = (marker) =>
    new Promise((resolve) => {
      const ps = spawn("ps", ["-axo", "command="], { stdio: ["ignore", "pipe", "ignore"] });
      let text = "";
      ps.stdout.on("data", (t) => {
        text += t;
      });
      ps.on("close", () => resolve(text.split("\n").filter((l) => l.includes(`sleep ${marker}`))));
    });

  it("a package that passes its limit has no tests or a problem: it did not finish, and leaves its trace", {
    timeout: 180_000,
  }, async () => {
    const { tree, fake, marker } = hungTree();
    const env = envWithoutDatabase(added("rastros-vitest"));
    const r = await withVitestThatNotifies(fake, () =>
      runVitest({
        tree,
        pkg: "packages/colgado",
        outputFolder: join(tree, "output"),
        env,
        phase: "P",
        limitMs: SAFETY_NET_MS,
      }),
    );
    assert.equal(r.problem, null, "it is not a test failure");
    assert.deepEqual(r.tests, []);
    assert.equal(r.notFinished.pkg, "packages/colgado");
    assert.equal(r.notFinished.phase, "P");
    assert.equal(r.notFinished.limitMs, SAFETY_NET_MS);
    assert.equal(r.notFinished.byNotice, true, "the notice cut it, not the limit");
    const text = readFileSync(r.notFinished.trace, "utf8");
    assert.match(text, /the test that does not finish started/);
    assert.match(text, new RegExp(`sleep ${marker}`));
    // The cut killed the whole group: nothing was left running.
    await noneRemain(marker);
  });

  it("on listing main's tests it is also told apart: it did not finish, not 'could not be listed'", {
    timeout: 180_000,
  }, async () => {
    const { tree, fake, marker } = hungTree();
    const env = envWithoutDatabase(added("rastros-lista"));
    const r = await withVitestThatNotifies(fake, () =>
      listVitest({
        tree,
        pkg: "packages/colgado",
        outputFolder: join(tree, "listas"),
        env,
        limitMs: SAFETY_NET_MS,
      }),
    );
    assert.equal(r.problem, null);
    assert.equal(r.notFinished.phase, "list");
    assert.equal(r.notFinished.byNotice, true, "the notice cut it, not the limit");
    assert.equal(r.ids.size, 0);
    assert.ok(existsSync(r.notFinished.trace));
    await noneRemain(marker);
  });

  it("a package that finishes on its own while its trace is collected did not expire: the limit's trace is deleted", {
    timeout: 150_000,
  }, async () => {
    const tree = added("arbol-carrera");
    mkdirSync(join(tree, "packages/carrera"), { recursive: true });
    writeFileSync(
      join(tree, "packages/carrera/package.json"),
      '{"scripts":{"test":"vitest run"}}\n',
    );
    // Two facts, with no deadlines in between. The fake "vitest" does not finish until its trace
    // starts being collected, so the limit always finds it alive. And whoever looks at the database (a
    // fake `pg` in the tree) does not answer until that vitest no longer exists, so the collection
    // always finishes after it.
    const exit = join(tree, "salir");
    const fakePid = join(tree, "pid-del-falso");
    mkdirSync(join(tree, "packages/db/node_modules/pg"), { recursive: true });
    writeFileSync(join(tree, "packages/db/package.json"), '{"name":"@fx/db"}\n');
    writeFileSync(
      join(tree, "packages/db/node_modules/pg/package.json"),
      '{"name":"pg","main":"index.js"}\n',
    );
    writeFileSync(
      join(tree, "packages/db/node_modules/pg/index.js"),
      [
        'const fs = require("node:fs");',
        `fs.writeFileSync(${JSON.stringify(exit)}, "ya");`,
        "const sleepCell = new Int32Array(new SharedArrayBuffer(4));",
        "const isUp = () => {",
        "  let text;",
        `  try { text = fs.readFileSync(${JSON.stringify(fakePid)}, "utf8"); } catch { return true; }`,
        '  if (!text.endsWith("\\n")) return true;',
        "  try { process.kill(Number(text), 0); return true; } catch { return false; }",
        "};",
        "while (isUp()) Atomics.wait(sleepCell, 0, 0, 20);",
        'process.stdout.write("\\nRASTRO-BASE " + JSON.stringify({ status: "ok" }) + "\\n");',
        "process.exit(0);",
        "",
      ].join("\n"),
    );
    const fake = join(tree, "fake-vitest.sh");
    writeFileSync(
      fake,
      `#!/bin/sh\necho $$ > '${fakePid}'\nuntil [ -f '${exit}' ]; do sleep 0.02; done\nexit 0\n`,
    );
    chmodSync(fake, 0o755);
    const dir = added("rastros-carrera");
    const r = await withVitest(fake, () =>
      bounded(
        runVitest({
          tree,
          pkg: "packages/carrera",
          outputFolder: join(tree, "output"),
          env: {
            ...process.env,
            TEST_DATABASE_URL: "postgres://u:test-password@127.0.0.1:1/x",
            COMPUERTA_RASTROS: dir,
            COMPUERTA_PS_MS: PS_TIMEOUT_MS,
          },
          limitMs: 300,
        }),
        120_000,
        "correrVitest",
      ),
    );
    assert.equal(r.notFinished, undefined, "it finished on its own: it did not expire");
    assert.match(r.problem, /vitest left no report/);
    // The limit's trace, which was surplus, was deleted: only the one of finishing without a report is left.
    const traces = readdirSync(dir);
    assert.equal(traces.length, 1, traces.join(", "));
    assert.match(
      readFileSync(join(dir, traces[0]), "utf8"),
      /^Trace of a package that finished without leaving a report[\s\S]*\nIt finished on its own: it exited with 0, with no signal;/,
    );
    assert.ok(existsSync(exit), "the collection of the limit's trace started");
  });

  it("a vitest that finishes soon and with no report is not a hang: its trace says how it finished", async () => {
    const tree = added("good-tree");
    mkdirSync(join(tree, "packages/bien"), { recursive: true });
    writeFileSync(join(tree, "packages/bien/package.json"), '{"scripts":{"test":"vitest run"}}\n');
    const fake = join(tree, "fake-vitest.sh");
    // It finishes soon and with no report: it is "vitest left no report", not a hang.
    writeFileSync(fake, "#!/bin/sh\nexit 0\n");
    chmodSync(fake, 0o755);
    const dir = added("good-traces");
    const r = await withVitest(fake, () =>
      runVitest({
        tree,
        pkg: "packages/bien",
        outputFolder: join(tree, "output"),
        env: { ...process.env, COMPUERTA_RASTROS: dir },
        limitMs: 60_000,
      }),
    );
    assert.equal(r.notFinished, undefined);
    assert.match(r.problem, /vitest left no report/);
    const traces = readdirSync(dir);
    assert.equal(traces.length, 1, traces.join(", "));
    assert.doesNotMatch(
      readFileSync(join(dir, traces[0]), "utf8"),
      /passed the limit|did not finish/,
    );
  });
});
