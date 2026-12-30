// What the end-to-end tests of the test gate share (ADR 0119): fake repos with a single package. Each test
// builds a "main" and a "PR" that tries something, runs the real gate (from main's copy, as the control
// does) and expects red; the counterpart expects green when the PR declares the change on purpose.
//
// Importing it prepares the fake main before the tests of the file, and removes everything after them.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { SERVICIOS as REQUIRED } from "../servicios.mjs";

export const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const LAUNCHER = join(ROOT, "scripts/compuerta/lanzador.sh");
/** The list the gate under test requires: adding a service does not leave these tests red. */
const SERVICIOS = Object.keys(REQUIRED).join(",");

// The marks the gate forbids are built from parts: this file does not write them whole.
export const SKIPS = ["s", "kip"].join("");
export const ONLY = ["on", "ly"].join("");
export const SUPPRESSES = ["biome", "ignore"].join("-");
export const RUNNING = ["set", "Config"].join("");
export const CONCURRENT = ["con", "current"].join("");

export let folder;
export let main;
/** Another fake main, the same as the first plus some Playwright end-to-end tests. */
export let mainWithWalks;
let servers = [];
export let environment;
/** What these tests launched: if one fails halfway, `after` leaves nothing running. */
const spawned = new Set();

export const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Prueba",
      GIT_AUTHOR_EMAIL: "prueba@example.test",
      GIT_COMMITTER_NAME: "Prueba",
      GIT_COMMITTER_EMAIL: "prueba@example.test",
    },
  }).trim();

export function write(repo, filePath, text) {
  mkdirSync(dirname(join(repo, filePath)), { recursive: true });
  writeFileSync(join(repo, filePath), text);
}

export const SUM_TEST = `import { describe, expect, it } from "vitest";
import { add } from "./add";

describe("add", () => {
  it("adds two numbers", () => {
    expect(add(1, 2)).toBe(3);
  });
  it("adds with zero", () => {
    expect(add(5, 0)).toBe(5);
    expect(add(0, 5)).toBe(5);
  });
});
`;

export const SUBTRACT_TEST = `import { expect, it } from "vitest";
import { subtract } from "./subtract";

it("subtracts two numbers", () => {
  expect(subtract(5, 2)).toBe(3);
});
`;

export const MAIN_FILES = {
  "package.json": '{"name":"fx","private":true,"type":"module"}\n',
  ".gitignore": "node_modules\n",
  "biome.json": JSON.stringify({
    linter: { rules: { recommended: false, suspicious: { noDebugger: "error" } } },
    formatter: { enabled: false },
    assist: { enabled: false },
  }),
  "packages/one/package.json":
    '{"name":"@fx/one","type":"module","scripts":{"test":"vitest run"}}\n',
  "packages/one/vitest.config.ts":
    'export default {\n  test: {\n    environment: "node",\n  },\n};\n',
  "packages/one/src/add.ts": "export const add = (a: number, b: number): number => a + b;\n",
  "packages/one/src/add.test.ts": SUM_TEST,
  "packages/one/src/subtract.ts":
    "export const subtract = (a: number, b: number): number => a - b;\n",
  "packages/one/src/subtract.test.ts": SUBTRACT_TEST,
  // A test helper in one package, used by a test of another (like `@mixto/db/testing`).
  "packages/one/src/testing/helper.ts": `import { expect } from "vitest";

export function check(value: number, expected: number): void {
  expect(value).toBe(expected);
}
`,
  // A test that asks git for the repo's files: the gate's trees bring their git.
  "packages/one/src/repo.test.ts": `import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("git knows the repo's files", () => {
  expect(execFileSync("git", ["ls-files"], { encoding: "utf8" })).toContain("package.json");
});
`,
  "packages/one/src/double.ts": "export const double = (n: number): number => n * 2;\n",
  "packages/one/src/triple.ts": "export const triple = (n: number): number => n * 3;\n",
  // A node:test test, like those of scripts/ and deploy/.
  "scripts/hello.test.mjs": `import assert from "node:assert/strict";
import { test } from "node:test";

test("hello", () => {
  assert.equal(1, 1);
});
`,
  // A package with no vitest configuration.
  "packages/three/package.json":
    '{"name":"@fx/three","type":"module","scripts":{"test":"vitest run"}}\n',
  "packages/three/src/x.test.ts":
    'import { expect, it } from "vitest";\n\nit("three", () => {\n  expect(3).toBe(3);\n});\n',
  "packages/three/src/y.test.ts":
    'import { expect, it } from "vitest";\n\nit("three and", () => {\n  expect(3).toBe(3);\n});\n',
  // A test that registers once for each datum of the code (like those of each type or connector).
  "packages/one/src/kinds.ts": 'export const KINDS = ["a", "b", "c"];\n',
  "packages/one/src/kinds.test.ts": `import { expect, it } from "vitest";
import { KINDS } from "./kinds";

it.each(KINDS)("kind %s is text", (kind) => {
  expect(typeof kind).toBe("string");
});
`,
  "packages/two/package.json":
    '{"name":"@fx/two","type":"module","scripts":{"test":"vitest run"},"dependencies":{"@fx/one":"workspace:*"}}\n',
  "packages/two/vitest.config.ts": 'export default { test: { environment: "node" } };\n',
  "packages/two/src/uses.test.ts": `import { it } from "vitest";
import { double } from "../../one/src/double";
import { check } from "../../one/src/testing/helper";

it("the double goes through the helper", () => {
  check(double(2), 4);
});
`,
  // A test with a hook that looks at the code before running.
  "packages/one/src/hook.test.ts": `import { beforeAll, expect, it } from "vitest";
import { triple } from "./triple";

beforeAll(() => {
  if (triple(1) !== 3) throw new Error("the triple is not the usual one");
});

it("the triple of two", () => {
  expect(triple(2)).toBe(6);
});
`,
};

/** What the main with Playwright end-to-end tests adds (only the test that compares them uses it). */
const WALK_FILES = {
  "apps/web/package.json": '{"name":"@fx/web","type":"module"}\n',
  "apps/web/playwright.config.ts": 'export default { testDir: "./e2e" };\n',
  "apps/web/src/title.ts": 'export const TITLE = "home";\n',
  "apps/web/e2e/sign-in.spec.ts": `import { expect, test } from "@playwright/test";
import { TITLE } from "../src/title";

test("enters", () => {
  expect(TITLE).toBe("home");
});

test("leaves", () => {
  expect(TITLE).not.toBe("");
});
`,
};

/** How long `after` waits for a cut launcher to finish. It is a net: it decides no test. */
const CUT_TIMEOUT_MS = 60_000;

/** Cuts a launcher and waits for it to close. If it does not, kills it and stops waiting for its output. */
function cutLauncher(child) {
  return new Promise((resolve) => {
    const safetyNet = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      resolve();
    }, CUT_TIMEOUT_MS);
    child.once("close", () => {
      clearTimeout(safetyNet);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

/** A server that accepts connections, so that the gate sees the service answers. */
function tcpServer(answer) {
  return new Promise((resolve) => {
    const server = createTcpServer((socket) => {
      socket.on("data", () => answer && socket.write(answer));
      socket.on("error", () => {});
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function httpServer() {
  return new Promise((resolve) => {
    const server = createHttpServer((_, answer) => answer.end("ok"));
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

export let mainPg;

before(async () => {
  folder = mkdtempSync(join(tmpdir(), "compuerta-prueba-"));
  const [pg, redis, s3, pg17, mysql, mariadb, sqlserver, mongodb] = await Promise.all([
    tcpServer(null),
    tcpServer("+PONG\r\n"),
    httpServer(),
    tcpServer(null),
    tcpServer(null),
    tcpServer(null),
    tcpServer(null),
    tcpServer(null),
  ]);
  servers = [pg, redis, s3, pg17, mysql, mariadb, sqlserver, mongodb];
  const port = (server) => server.address().port;
  environment = {
    ...process.env,
    MIXTO_TEST_REQUIRE_SERVICES: SERVICIOS,
    TEST_DATABASE_URL: `postgres://u:p@127.0.0.1:${port(pg)}/x`,
    TEST_REDIS_URL: `redis://127.0.0.1:${port(redis)}`,
    TEST_S3_ENDPOINT: `http://127.0.0.1:${port(s3)}`,
    TEST_S3_REGION: "us-east-1",
    TEST_S3_BUCKET: "prueba",
    TEST_S3_ACCESS_KEY_ID: "a",
    TEST_S3_SECRET_ACCESS_KEY: "b",
    TEST_PG17_URL: `postgres://u:p@127.0.0.1:${port(pg17)}/x`,
    TEST_MYSQL_URL: `mysql://u:p@127.0.0.1:${port(mysql)}`,
    TEST_MARIADB_URL: `mysql://u:p@127.0.0.1:${port(mariadb)}`,
    TEST_SQLSERVER_URL: `sqlserver://u:p@127.0.0.1:${port(sqlserver)}`,
    TEST_MONGODB_URL: `mongodb://u:p@127.0.0.1:${port(mongodb)}`,
    COMPUERTA_INSTALACION:
      `ln -s ${join(ROOT, "node_modules")} node_modules && ` +
      `{ [ ! -d apps/web ] || ln -s ${join(ROOT, "apps/web/node_modules")} apps/web/node_modules; }`,
    COMPUERTA_BIOME: join(ROOT, "node_modules/.bin/biome"),
    COMPUERTA_PLAYWRIGHT: join(ROOT, "apps/web/node_modules/.bin/playwright"),
    COMPUERTA_LIMITE_MS: "180000",
    // The end-to-end tests do not really load the machine: a process that takes nothing up.
    COMPUERTA_QUEMADORES: "1",
    COMPUERTA_QUEMADOR: join(folder, "quemador-falso.mjs"),
    // No test writes traces into the cache folder of whoever runs them.
    COMPUERTA_RASTROS: join(folder, "rastros"),
  };

  writeFileSync(
    environment.COMPUERTA_QUEMADOR,
    'process.stdin.on("end", () => process.exit(0));\nprocess.stdin.resume();\nprocess.stdout.write("ready\\n");\n',
  );

  // The fake main: a package with tests, and the real gate inside.
  const base = join(folder, "main");
  mkdirSync(base);
  git(base, "init", "-q", "-b", "main");
  for (const [filePath, text] of Object.entries(MAIN_FILES)) write(base, filePath, text);
  cpSync(join(ROOT, "scripts/compuerta"), join(base, "scripts/compuerta"), { recursive: true });
  git(base, "add", "-A");
  git(base, "commit", "-q", "-m", "main");
  main = git(base, "rev-parse", "HEAD");

  const withWalks = join(folder, "main-recorridos");
  git(folder, "clone", "-q", "--no-hardlinks", base, withWalks);
  for (const [filePath, text] of Object.entries(WALK_FILES)) {
    write(withWalks, filePath, text);
  }
  git(withWalks, "add", "-A");
  git(withWalks, "commit", "-q", "-m", "main with end-to-end tests");
  mainWithWalks = git(withWalks, "rev-parse", "HEAD");
  mainPg = buildMainWithPg();
});

after(async () => {
  // With SIGTERM, and not SIGKILL: the launcher passes it on to the gate, which kills what it launched.
  // Killing only the launcher left it running on its own with its tests hung.
  await Promise.all([...spawned].map(cutLauncher));
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  rmSync(folder, { recursive: true, force: true });
});

let counter = 0;
/** A number no other folder or file of these tests has. */
export const next = () => counter++;

/**
 * A fake PR: a copy of main with a branch that changes what `change` says. Returns its folder.
 * What `change` leaves uncommitted is committed, unless it asks to leave it dirty.
 */
export function buildPr(alter, { dirty = false, ofFile = "main" } = {}) {
  const repo = join(folder, `pr-${next()}`);
  git(folder, "clone", "-q", "--no-hardlinks", join(folder, ofFile), repo);
  git(repo, "checkout", "-q", "-b", "pr");
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  if (existsSync(join(repo, "apps/web"))) {
    symlinkSync(join(ROOT, "apps/web/node_modules"), join(repo, "apps/web/node_modules"));
  }
  alter(repo);
  if (!dirty) {
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "pr");
  }
  return repo;
}

/** Runs the launcher (which takes the gate from main) and waits. */
export function runCommand(
  repo,
  { extra = [], env = {}, body = null, base = main, onLaunch } = {},
) {
  const args = [repo, base, ...extra];
  if (body !== null) {
    const file = join(folder, `cuerpo-${next()}.md`);
    writeFileSync(file, body);
    args.push("--cuerpo", file);
  }
  return new Promise((resolve) => {
    const child = spawn("sh", [LAUNCHER, ...args], { env: { ...environment, ...env } });
    spawned.add(child);
    onLaunch?.(child);
    let output = "";
    child.stdout.on("data", (t) => {
      output += t;
    });
    child.stderr.on("data", (t) => {
      output += t;
    });
    child.on("close", (code) => {
      spawned.delete(child);
      resolve({ code, output });
    });
  });
}

/**
 * What a failure shows of a run: all the reasons for the red and then the end. The cause is among
 * the first reasons, and with only the end of the output it was lost: of one failure it was never
 * known why P's vitest left no tests.
 */
export function count(r) {
  const reasons = r.output.split("\n").filter((line) => line.startsWith("  * "));
  return [
    `reasons for the red (${reasons.length}):`,
    ...reasons.map((reason) => reason.slice(0, 600)),
    "--- end of the output:",
    r.output.slice(-3000),
  ].join("\n");
}

const stillAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits for a process to disappear: a just-killed one can take an instant to go. */
export async function waitForDeath(pid, signal) {
  while (stillAlive(pid) && !signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(!stillAlive(pid), `process ${pid} was still alive`);
}

/**
 * The environment of the tests that hang something on purpose (ADR 0170). The cut is not given by a
 * short limit, which on a loaded machine also cuts what is not hung: the notice of what hung gives
 * it. The limit stays that of all these tests, as a net. The database of these tests never answers,
 * so its collection deadline decides nothing; `ps` does answer, and that is why it has a separate
 * and generous one.
 */
export function hang() {
  const notices = join(folder, `avisos-${next()}`);
  mkdirSync(notices);
  return {
    COMPUERTA_CORTE_POR_AVISO: notices,
    COMPUERTA_RECOLECCION_MS: "3000",
    COMPUERTA_PS_MS: "120000",
    COMPUERTA_ALVENCER_MS: "150000",
  };
}

/** How the gate says it cut something on its notice and not on its limit. */
export const BY_NOTICE = "it was cut because it reported it was hung";

/**
 * What a fake test hangs with: it waits for the gate's reporter to have noted that it started (the
 * trace has to be able to name it), gives notice and never finishes. With nowhere to give notice it
 * fails, instead of hanging with nobody cutting it.
 */
export const HANG = `async function hang(name: string): Promise<never> {
  const notice = process.env.COMPUERTA_AVISO;
  if (!notice) throw new Error("COMPUERTA_AVISO is missing");
  const noted = (): boolean =>
    readFileSync(process.env.COMPUERTA_REPORTE ?? "", "utf8")
      .split("\\n")
      .some((l) => l.includes('"prueba-inicio"') && l.includes(JSON.stringify(name)));
  while (!noted()) await new Promise((r) => setTimeout(r, 20));
  writeFileSync(notice, "hung");
  return new Promise(() => {});
}
`;

export const red = (r, text) => {
  assert.equal(r.code, 1, `it had to be red:\n${count(r)}`);
  assert.match(r.output, text, `the reason for the red:\n${count(r)}`);
};
export const green = (r) => assert.equal(r.code, 0, `it had to be green:\n${count(r)}`);
export const block = (...lines) =>
  `Change on purpose.\n\n\`\`\`compuerta\n${lines.join("\n")}\n\`\`\`\n`;

function buildMainWithPg() {
  const destination = join(folder, "main-pg");
  if (existsSync(destination)) return git(destination, "rev-parse", "HEAD");
  git(folder, "clone", "-q", "--no-hardlinks", join(folder, "main"), destination);
  const filePath = "packages/one/package.json";
  const pkg = JSON.parse(readFileSync(join(destination, filePath), "utf8"));
  pkg.devDependencies = { ...pkg.devDependencies, pg: "*" };
  write(destination, filePath, `${JSON.stringify(pkg, null, 2)}\n`);
  git(destination, "add", "-A");
  git(destination, "commit", "-q", "-m", "main with pg");
  return git(destination, "rev-parse", "HEAD");
}
