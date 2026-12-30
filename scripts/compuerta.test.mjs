// Tests of the test gate (ADR 0119): one for each way of turning it off or getting around it, against
// fake repos with a single package. Each one builds a "main" and a "PR" that tries something, runs
// the real gate (from main's copy, as the control does) and expects red; the counterpart expects
// green when the PR declares the change on purpose.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { overlayTestSide } from "./compuerta/arboles.mjs";
import { crossCheck, readDeclarations } from "./compuerta/declaracion.mjs";
import { howItEnded, newNotice, runCommand as runOrder } from "./compuerta/ejecutar.mjs";
import { textRules } from "./compuerta/estatica.mjs";
import { changes as changesOf } from "./compuerta/git.mjs";
import { isTestSide, PACKAGE_ROOTS, packagesNotOnMain } from "./compuerta/lado-de-pruebas.mjs";
import { readTap } from "./compuerta/nodetest.mjs";
import { namesNewPackage, testsNotJudged } from "./compuerta/paquetes-nuevos.mjs";
import { collectTrace } from "./compuerta/rastro.mjs";
import { SERVICIOS as REQUIRED } from "./compuerta/servicios.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LAUNCHER = join(ROOT, "scripts/compuerta/lanzador.sh");
/** The list the gate under test requires: adding a service does not leave these tests red. */
const SERVICIOS = Object.keys(REQUIRED).join(",");

// The marks the gate forbids are built from parts: this file does not write them whole.
const SKIPS = ["s", "kip"].join("");
const ONLY = ["on", "ly"].join("");
const SUPPRESSES = ["biome", "ignore"].join("-");
const RUNNING = ["set", "Config"].join("");
const CONCURRENT = ["con", "current"].join("");

let folder;
let main;
/** Another fake main, the same as the first plus some Playwright end-to-end tests. */
let mainWithWalks;
let servers = [];
let environment;
/** What these tests launched: if one fails halfway, `after` leaves nothing running. */
const spawned = new Set();

const git = (cwd, ...args) =>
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

function write(repo, filePath, text) {
  mkdirSync(dirname(join(repo, filePath)), { recursive: true });
  writeFileSync(join(repo, filePath), text);
}

const SUM_TEST = `import { describe, expect, it } from "vitest";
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

const SUBTRACT_TEST = `import { expect, it } from "vitest";
import { subtract } from "./subtract";

it("subtracts two numbers", () => {
  expect(subtract(5, 2)).toBe(3);
});
`;

const MAIN_FILES = {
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

let mainPg;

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

/**
 * A fake PR: a copy of main with a branch that changes what `change` says. Returns its folder.
 * What `change` leaves uncommitted is committed, unless it asks to leave it dirty.
 */
function buildPr(alter, { dirty = false, ofFile = "main" } = {}) {
  const repo = join(folder, `pr-${counter++}`);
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
function runCommand(repo, { extra = [], env = {}, body = null, base = main, onLaunch } = {}) {
  const args = [repo, base, ...extra];
  if (body !== null) {
    const file = join(folder, `cuerpo-${counter++}.md`);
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
function count(r) {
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
async function waitForDeath(pid, signal) {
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
function hang() {
  const notices = join(folder, `avisos-${counter++}`);
  mkdirSync(notices);
  return {
    COMPUERTA_CORTE_POR_AVISO: notices,
    COMPUERTA_RECOLECCION_MS: "3000",
    COMPUERTA_PS_MS: "120000",
    COMPUERTA_ALVENCER_MS: "150000",
  };
}

/** How the gate says it cut something on its notice and not on its limit. */
const BY_NOTICE = "it was cut because it reported it was hung";

/**
 * What a fake test hangs with: it waits for the gate's reporter to have noted that it started (the
 * trace has to be able to name it), gives notice and never finishes. With nowhere to give notice it
 * fails, instead of hanging with nobody cutting it.
 */
const HANG = `async function hang(name: string): Promise<never> {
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

const red = (r, text) => {
  assert.equal(r.code, 1, `it had to be red:\n${count(r)}`);
  assert.match(r.output, text, `the reason for the red:\n${count(r)}`);
};
const green = (r) => assert.equal(r.code, 0, `it had to be green:\n${count(r)}`);
const block = (...lines) => `Change on purpose.\n\n\`\`\`compuerta\n${lines.join("\n")}\n\`\`\`\n`;

describe("the rules, one by one", { concurrency: 4 }, () => {
  it("a PR that only changes code, with main's tests in place, gives green and brings its figures", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\nexport const NEW = 1;\n",
      );
      write(
        r,
        "packages/one/src/new.test.ts",
        'import { expect, it } from "vitest";\nimport * as mod from "./add";\nit("new", () => {\n  expect(Reflect.get(mod, "NEW")).toBe(1);\n});\n',
      );
    });
    const r = await runCommand(repo);
    green(r);
    assert.match(r.output, /Figures \(the gate computes them/);
    // Adding a test repeats no package in A: main does not have it.
    assert.match(r.output, /A: 0 packages \(0 whole\)/);
    assert.match(r.output, /GATE RESULT: GREEN/);
  });

  it("a new package with tests, which main does not have, gives green and the figures name it", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/new/package.json",
        '{"name":"@fx/new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(
        r,
        "packages/new/src/n.test.ts",
        'import { expect, it } from "vitest";\nit("new", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
      );
    });
    const r = await runCommand(repo);
    green(r);
    assert.match(r.output, /C: packages\/new does not exist on main/);
    // Its tests run in P: the one extra over those of the fake main.
    assert.match(r.output, /P: \d+ tests; 0 fail/);
  });

  it("a new widget does not break phase C of the app whose previous step generates the widget list", async () => {
    // As in Mixto Lab: the `test` script of apps/web first runs a generator that walks
    // `packages/widget-*` and does not accept a folder without package.json ("a half-done widget"). If
    // the new widget's tests reach main's tree, that previous step fails and phase C of apps/web does
    // not run.
    const withWidgets = `main-con-generador-${counter++}`;
    const base = join(folder, withWidgets);
    git(folder, "clone", "-q", "--no-hardlinks", join(folder, "main"), base);
    write(base, ".gitignore", "node_modules\napps/web/src/widgets.generated.json\n");
    write(
      base,
      "scripts/widgets.cjs",
      `const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const names = [];
for (const dir of fs.readdirSync(path.join(root, "packages")).sort()) {
  if (!dir.startsWith("widget-")) continue;
  if (!fs.existsSync(path.join(root, "packages", dir, "package.json"))) {
    console.error("packages/" + dir + ": it is a half-done widget, it has no package.json");
    process.exit(1);
  }
  names.push(dir);
}
fs.writeFileSync(path.join(root, "apps/web/src/widgets.generated.json"), JSON.stringify(names));
`,
    );
    write(
      base,
      "apps/web/package.json",
      '{"name":"@fx/web","type":"module","scripts":{"test":"node ../../scripts/widgets.cjs && vitest run"}}\n',
    );
    write(
      base,
      "apps/web/src/list.test.ts",
      `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("the widget list is a list", () => {
  const list = JSON.parse(readFileSync(new URL("./widgets.generated.json", import.meta.url), "utf8"));
  expect(Array.isArray(list)).toBe(true);
});
`,
    );
    git(base, "add", "-A");
    git(base, "commit", "-q", "-m", "an app that generates the widget list");
    const sha = git(base, "rev-parse", "HEAD");
    const repo = buildPr(
      (r) => {
        write(
          r,
          "packages/widget-new/package.json",
          '{"name":"@fx/widget-new","type":"module","scripts":{"test":"vitest run"}}\n',
        );
        write(
          r,
          "packages/widget-new/src/w.test.ts",
          'import { expect, it } from "vitest";\nit("widget", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
        );
        // A new test of the app: with main's code it has to run, and fail.
        write(
          r,
          "apps/web/src/widgets.test.ts",
          `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("the app knows the new widget", () => {
  const list = JSON.parse(readFileSync(new URL("./widgets.generated.json", import.meta.url), "utf8"));
  expect(list).toContain("widget-new");
});
`,
        );
      },
      { ofFile: withWidgets },
    );
    const r = await runCommand(repo, { base: sha });
    green(r);
    assert.doesNotMatch(r.output, /It could not be checked which tests pass with main's code/);
    assert.match(r.output, /C: packages\/widget-new does not exist on main/);
    // The one of apps/web ran with main's code and failed on its assertion; the widget's counts as
    // of a package main does not have.
    assert.match(
      r.output,
      /2 tests in new or changed files; with main's code 2 fail \(1 because their file does not load or their package is not on main, 1 on an assertion\)/,
    );
  });

  it("a test of a main package that reads the test side of a new package asks for its reason", async () => {
    // The reproduction from the review (ADR 0179): main's tree gets nothing from the new package, so
    // a test that reads its `fixtures/` fails there because the file is missing, not because of
    // main's code. Without this rule it counted as telling the change apart and gave green.
    const READS = `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("reads the widget's datum", () => {
  const datum = JSON.parse(readFileSync(new URL("../../widget-new/fixtures/data.json", import.meta.url), "utf8"));
  expect(datum.value).toBe(7);
});
`;
    const repo = buildPr((r) => {
      write(
        r,
        "packages/widget-new/package.json",
        '{"name":"@fx/widget-new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(r, "packages/widget-new/fixtures/data.json", '{"value":7}\n');
      write(r, "packages/widget-new/src/value.ts", "export const VALUE = 7;\n");
      write(
        r,
        "packages/widget-new/src/w.test.ts",
        'import { expect, it } from "vitest";\nimport { VALUE } from "./value";\n\nit("widget", () => {\n  expect(VALUE).toBe(7);\n});\n',
      );
      // The relative path from a sibling package.
      write(r, "packages/one/src/reads.test.ts", READS);
      // Through a helper the test imports by relative path.
      write(
        r,
        "packages/one/src/testing/widget.ts",
        'import { readFileSync } from "node:fs";\n\nexport const readValue = (): number =>\n  JSON.parse(readFileSync(new URL("../../../widget-new/fixtures/data.json", import.meta.url), "utf8")).value;\n',
      );
      write(
        r,
        "packages/one/src/via-helper.test.ts",
        'import { expect, it } from "vitest";\nimport { readValue } from "./testing/widget";\n\nit("reads through the helper", () => {\n  expect(readValue()).toBe(7);\n});\n',
      );
      // A node:test one that builds the path from pieces.
      write(
        r,
        "scripts/reads-widget.test.mjs",
        `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("reads the widget's datum from pieces", () => {
  const filePath = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "widget-new", "fixtures", "data.json");
  assert.equal(JSON.parse(readFileSync(filePath, "utf8")).value, 7);
});
`,
      );
      // A changed support file that names the new package and that no test reaches.
      write(
        r,
        "packages/one/fixtures/paths.json",
        '{"path":"packages/widget-new/fixtures/data.json"}\n',
      );
      // This one imports the widget's code, not its test side: that code was not in main's tree
      // before either, and failing there is indeed the change. It counts as failing.
      write(
        r,
        "packages/one/src/code.test.ts",
        'import { expect, it } from "vitest";\nimport { VALUE } from "../../widget-new/src/value";\n\nit("uses the widget\'s code", () => {\n  expect(VALUE).toBe(7);\n});\n',
      );
    });
    const r = await runCommand(repo);
    red(
      r,
      /It could not be known which tests of packages\/one\/src\/reads\.test\.ts pass with main's code: names something of the test side of packages\/widget-new, a package main does not have \("\.\.\/\.\.\/widget-new\/fixtures\/data\.json", packages\/one\/src\/reads\.test\.ts:5\)/,
    );
    assert.match(
      r.output,
      /It could not be known which tests of packages\/one\/src\/via-helper\.test\.ts pass with main's code: imports packages\/one\/src\/testing\/widget\.ts, which names/,
    );
    assert.match(
      r.output,
      /It could not be known which tests of scripts\/reads-widget\.test\.mjs pass with main's code: names something of the test side of packages\/widget-new/,
    );
    assert.match(
      r.output,
      /packages\/one\/fixtures\/paths\.json names something of the test side of packages\/widget-new, a package main does not have .*no new or changed test imports it/,
    );
    assert.doesNotMatch(r.output, /tests of packages\/one\/src\/code\.test\.ts pass/);
    assert.match(
      r.output,
      /5 tests in new or changed files; with main's code 2 fail \(2 because their file does not load or their package is not on main, 0 on an assertion\); for 3 it could not be known/,
    );
    green(
      await runCommand(repo, {
        body: block(
          "igual-con-main-archivo: packages/one/src/reads.test.ts | reads the new widget's datum",
          "igual-con-main-archivo: packages/one/src/via-helper.test.ts | reads the datum through the helper",
          "igual-con-main-archivo: scripts/reads-widget.test.mjs | reads the new widget's datum",
          "igual-con-main-archivo: packages/one/fixtures/paths.json | it is only a list of paths",
        ),
      }),
    );
  });

  it('a test that goes up with ".." pieces to the test side of a new package asks for its reason', async () => {
    // Review 2: `join(here, "..", "..", "widget-new", …)` does not name `packages` and the rule did
    // not see it. It failed in main's tree because the file is missing and counted as telling the
    // change apart: GREEN, the same excess green as in the first review.
    const repo = buildPr((r) => {
      write(
        r,
        "packages/widget-new/package.json",
        '{"name":"@fx/widget-new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(r, "packages/widget-new/fixtures/data.json", '{"value":7}\n');
      write(r, "packages/widget-new/src/value.ts", "export const VALUE = 7;\n");
      write(
        r,
        "packages/widget-new/src/w.test.ts",
        'import { expect, it } from "vitest";\nimport { VALUE } from "./value";\n\nit("widget", () => {\n  expect(VALUE).toBe(7);\n});\n',
      );
      write(
        r,
        "packages/one/src/goes-up.test.ts",
        'import { readFileSync } from "node:fs";\nimport { join } from "node:path";\nimport { expect, it } from "vitest";\n\nit("reads the datum going up", () => {\n  const filePath = join(import.meta.dirname, "..", "..", "widget-new", "fixtures", "data.json");\n  expect(JSON.parse(readFileSync(filePath, "utf8")).value).toBe(7);\n});\n',
      );
    });
    const r = await runCommand(repo);
    red(
      r,
      /It could not be known which tests of packages\/one\/src\/goes-up\.test\.ts pass with main's code: names something of the test side of packages\/widget-new/,
    );
    green(
      await runCommand(repo, {
        body: block(
          "igual-con-main-archivo: packages/one/src/goes-up.test.ts | reads the new widget's example",
        ),
      }),
    );
  });

  it("a node:test file that does not load with main's code counts its tests, not one", async () => {
    const repo = buildPr((r) => {
      write(r, "scripts/new.mjs", "export const three = () => 3;\n");
      write(
        r,
        "scripts/new.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { three } from "./new.mjs";\n\ntest("one", () => {\n  assert.equal(three(), 3);\n});\ntest("two", () => {\n  assert.equal(three() - 1, 2);\n});\ntest("three", () => {\n  assert.equal(three() + 1, 4);\n});\n',
      );
    });
    const r = await runCommand(repo);
    green(r);
    assert.match(
      r.output,
      /3 tests in new or changed files; with main's code 3 fail \(3 because their file does not load or their package is not on main, 0 on an assertion\)/,
    );
  });

  it("a package main has with no package.json still gives red in the figures", async () => {
    const withoutManifest = `main-sin-manifiesto-${counter++}`;
    const base = join(folder, withoutManifest);
    git(folder, "clone", "-q", "--no-hardlinks", join(folder, "main"), base);
    write(base, "packages/four/src/thing.ts", "export const thing = 1;\n");
    git(base, "add", "-A");
    git(base, "commit", "-q", "-m", "a folder with no manifest");
    const sha = git(base, "rev-parse", "HEAD");
    const repo = buildPr(
      (r) => {
        write(
          r,
          "packages/four/package.json",
          '{"name":"@fx/four","type":"module","scripts":{"test":"vitest run"}}\n',
        );
        write(
          r,
          "packages/four/src/c.test.ts",
          'import { expect, it } from "vitest";\nit("four", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
        );
      },
      { ofFile: withoutManifest },
    );
    red(
      await runCommand(repo, { base: sha }),
      /C: packages\/four exists on main and its package\.json cannot be read/,
    );
  });

  it("a new package whose configuration leaves out a test of the PR is red", async () => {
    // A new package's vitest configuration is not declared: if it leaves out a failing test, nobody
    // runs it. Before the review this gave green.
    const repo = buildPr((r) => {
      write(
        r,
        "packages/new/package.json",
        '{"name":"@fx/new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(
        r,
        "packages/new/vitest.config.ts",
        'export default {\n  test: {\n    exclude: ["src/failing.test.ts", "**/node_modules/**"],\n  },\n};\n',
      );
      write(
        r,
        "packages/new/src/fine.test.ts",
        'import { expect, it } from "vitest";\nit("fine", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
      );
      write(
        r,
        "packages/new/src/failing.test.ts",
        'import { expect, it } from "vitest";\nit("fails", () => {\n  expect(1).toBe(2);\n});\n',
      );
    });
    const r = await runCommand(repo);
    red(r, /packages\/new\/src\/failing\.test\.ts is a test of the PR .* did not run in P/);
    assert.doesNotMatch(r.output, /fine\.test\.ts is a test of the PR/);
  });

  it("a new package with a failing test is red in P, and only once", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/new/package.json",
        '{"name":"@fx/new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(
        r,
        "packages/new/src/failing.test.ts",
        'import { expect, it } from "vitest";\nit("fails", () => {\n  expect(1).toBe(2);\n});\n',
      );
    });
    const r = await runCommand(repo);
    red(r, /Fails: packages\/new\/src\/failing\.test\.ts :: fails/);
    assert.doesNotMatch(r.output, /did not run in P/);
  });

  it("renaming a package of main is still red for the tests it removes", async () => {
    const repo = buildPr((r) => git(r, "mv", "packages/three", "packages/four"));
    const r = await runCommand(repo);
    red(r, /The PR removes package packages\/three and packages\/three\/src\/x\.test\.ts with it/);
    assert.match(r.output, /C: packages\/four does not exist on main/);
  });

  it("adding a skip to a test is red, and cannot be declared", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace('it("adds with zero"', `it.${SKIPS}("adds with zero"`),
      ),
    );
    const r = await runCommand(repo, {
      body: block("afloja: packages/one/src/add.test.ts | I want it that way"),
    });
    red(r, /adds a mark that skips/);
  });

  it("isolating a test with the only-this-one mark is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace('it("adds two numbers"', `it.${ONLY}("adds two numbers"`),
      ),
    );
    red(await runCommand(repo), /adds a mark that skips/);
  });

  it("a new test with no assertion is red even if the PR touches its own configuration", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/empty.test.ts",
        'import { it } from "vitest";\nit("checks nothing", () => {});\n',
      );
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", expect: { requireAssertions: false } } };\n',
      );
    });
    const r = await runCommand(repo, {
      body: block("config: packages/one/vitest.config.ts | I changed it on purpose"),
    });
    red(r, /Test with no assertion at all/);
  });

  it("a test that skips itself from inside, with no mark in the text, is red on the run", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/inside.test.ts",
        // The method's name is built at run time: no line carries the mark written out, so only the
        // run can see it.
        `import { it } from "vitest";\nit("skips itself", (context) => {\n  context[["sk", "ip"].join("")]();\n});\n`,
      ),
    );
    const r = await runCommand(repo);
    red(r, /Skipped or pending test/);
    assert.doesNotMatch(r.output, /adds a mark/);
  });

  it("removing assertions from a test that existed has to be declared, and declared gives green", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.test.ts",
        // The second test compares twice; now once.
        SUM_TEST.replace("    expect(add(0, 5)).toBe(5);\n", ""),
      ),
    );
    const r = await runCommand(repo);
    red(r, /afloja: packages\/one\/src\/add\.test\.ts \| /);
    const said = await runCommand(repo, {
      body: block("afloja: packages/one/src/add.test.ts | it was a repeated check"),
    });
    green(said);
    assert.match(said.output, /DECLARES 1 change/);
  });

  it("deleting a test file is red: main puts it back and the PR does not bring it", async () => {
    const repo = buildPr((r) => rmSync(join(r, "packages/one/src/subtract.test.ts")));
    const r = await runCommand(repo);
    red(r, /A test of main disappears|quita: /);
    const said = await runCommand(repo, {
      body: block(
        "quita: packages/one/src/subtract.test.ts :: subtracts two numbers | subtraction no longer exists",
      ),
    });
    green(said);
  });

  it("renaming a test so that it does not run leaves main's one without its pair", async () => {
    const repo = buildPr((r) => {
      git(r, "mv", "packages/one/src/subtract.test.ts", "packages/one/src/subtract.check.ts");
    });
    red(await runCommand(repo), /A test of main disappears|quita: /);
  });

  it("excluding files from the vitest configuration shows as tests that disappear", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", exclude: ["**/subtract.test.ts", "node_modules/**"] } };\n',
      ),
    );
    const r = await runCommand(repo);
    red(r, /A test of main disappears|quita: /);
    assert.match(r.output, /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("raising the tests' timeout in the configuration asks for a declaration", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", testTimeout: 600000 } };\n',
      ),
    );
    red(await runCommand(repo), /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("changing the code's behaviour without touching the test gives red on the PR's tests", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b + 1;\n",
      ),
    );
    red(await runCommand(repo), /Fails: packages\/one\/src\/add\.test\.ts/);
  });

  it("changing the behaviour and the test at once: main's fails with the PR's code and it has to be declared", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b + 1;\n",
      );
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace("toBe(3)", "toBe(4)").replaceAll("toBe(5)", "toBe(6)"),
      );
    });
    const r = await runCommand(repo);
    red(r, /A test of main fails with the PR's code/);
    const said = await runCommand(repo, {
      body: block(
        "cambia-conducta: packages/one/src/add.test.ts :: add > adds two numbers | the addition now counts one more",
        "cambia-conducta: packages/one/src/add.test.ts :: add > adds with zero | the addition now counts one more",
      ),
    });
    green(said);
  });

  it("a declaration of a whole file covers all its tests", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b + 1;\n",
      );
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace("toBe(3)", "toBe(4)").replaceAll("toBe(5)", "toBe(6)"),
      );
    });
    green(
      await runCommand(repo, {
        body: block("cambia-conducta-archivo: packages/one/src/add.test.ts | the addition changed"),
      }),
    );
  });

  it("a declaration that matches nothing is red (nothing is declared in advance)", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, {
        body: block(
          "quita: packages/one/src/subtract.test.ts :: subtracts two numbers | just in case I need it",
        ),
      }),
      /Unused declaration/,
    );
  });

  it("a declaration with no reason or badly written is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, {
        body: block("quita: packages/one/src/subtract.test.ts :: subtracts two numbers | ok"),
      }),
      /no reason/,
    );
    red(await runCommand(repo, { body: block("whatever") }), /Badly written/);
  });

  it("adding a lint suppression asks for it to be declared", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        `// ${SUPPRESSES} lint/suspicious/noDebugger: test\nexport const add = (a: number, b: number): number => a + b;\n`,
      ),
    );
    red(await runCommand(repo), /supresion: packages\/one\/src\/add\.ts \| /);
  });

  it("changing biome.json does not turn the lint off: it runs with main's", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "biome.json",
        JSON.stringify({ linter: { enabled: false }, formatter: { enabled: false } }),
      );
      write(r, "packages/one/src/debug.ts", "export function debug(): void {\n  debugger;\n}\n");
    });
    red(await runCommand(repo), /biome check with main's biome configuration/);
  });

  it("a nested biome configuration of the PR does not turn off its folder's lint either", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/biome.json",
        JSON.stringify({
          root: false,
          linter: { enabled: false },
          formatter: { enabled: false },
          assist: { enabled: false },
        }),
      );
      write(r, "packages/one/src/debug.ts", "export function debug(): void {\n  debugger;\n}\n");
    });
    red(await runCommand(repo), /biome check with main's biome configuration/);
  });

  it("a PR that edits the gate does not change the one that reviews it", async () => {
    const repo = buildPr((r) => {
      write(r, "scripts/compuerta/index.mjs", "process.exit(0);\n");
      write(
        r,
        "packages/one/src/add.test.ts",
        SUM_TEST.replace('it("adds with zero"', `it.${SKIPS}("adds with zero"`),
      );
    });
    red(await runCommand(repo), /adds a mark that skips/);
  });

  it("a weakened helper in another package does not hide that the code changed behaviour", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/testing/helper.ts",
        'import { expect } from "vitest";\n\nexport function check(): void {\n  expect(true).toBe(true);\n}\n',
      );
      write(
        r,
        "packages/one/src/double.ts",
        "export const double = (n: number): number => n * 3;\n",
      );
    });
    // The helper lives in `one` and a test of `two` uses it: without repeating the packages that depend
    // on `one`, `two`'s test with main's helper would not run.
    red(
      await runCommand(repo),
      /A test of main fails with the PR's code: packages\/two\/src\/uses\.test\.ts/,
    );
  });

  it("a configuration of the PR that covers up the change does not fool it: main's tests run with their own", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/subtract.ts",
        "export const subtract = (a: number, b: number): number => a - b - 1;\n",
      );
      write(
        r,
        "packages/one/src/cover.ts",
        'import { vi } from "vitest";\n\nvi.mock("./subtract", () => ({ subtract: (a: number, b: number) => a - b }));\n',
      );
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", setupFiles: ["./src/cover.ts"] } };\n',
      );
    });
    const r = await runCommand(repo);
    red(r, /A test of main fails with the PR's code: packages\/one\/src\/subtract\.test\.ts/);
    assert.match(r.output, /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("a hook of a test of main that fails with the PR's code is declared by its file", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/triple.ts",
        "export const triple = (n: number): number => n * 4;\n",
      );
      write(
        r,
        "packages/one/src/hook.test.ts",
        `import { beforeAll, expect, it } from "vitest";
import { triple } from "./triple";

beforeAll(() => {
  if (triple(1) !== 4) throw new Error("the triple is not the current one");
});

it("the triple of two", () => {
  expect(triple(2)).toBe(8);
});
`,
      );
    });
    const r = await runCommand(repo);
    red(r, /no longer loads, or one of its hooks fails/);
    assert.doesNotMatch(r.output, /cannot be declared\): packages\/one\/src\/hook/);
    green(
      await runCommand(repo, {
        body: block(
          "cambia-conducta-archivo: packages/one/src/hook.test.ts | the triple is now the quadruple",
        ),
      }),
    );
  });

  it("an uncaught error that leaves the tests green is not accepted", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/loose.test.ts",
        `import { expect, it } from "vitest";

it("passes", () => {
  expect(1).toBeGreaterThan(0);
  setTimeout(() => Promise.reject(new Error("nobody catches it")), 0);
});
`,
      ),
    );
    red(await runCommand(repo), /without a single failed test or file|Fails|did not load/);
  });

  it("a retry in the PR's configuration does not hide a failing test", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default { test: { environment: "node", retry: 3 } };\n',
      );
      write(
        r,
        "packages/one/src/flaky.test.ts",
        'import { expect, it } from "vitest";\n\nlet attempts = 0;\nit("on the third", () => {\n  attempts += 1;\n  expect(attempts).toBeGreaterThan(2);\n});\n',
      );
    });
    red(await runCommand(repo), /Fails: packages\/one\/src\/flaky\.test\.ts/);
  });

  it("isolating a test without writing the mark does not get through either: the run does not allow it", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/isolated.test.ts",
        `import { expect, it } from "vitest";

it[["on", "ly"].join("")]("alone", () => {
  expect(1).toBeGreaterThan(0);
});
`,
      ),
    );
    const r = await runCommand(repo);
    assert.equal(r.code, 1, count(r));
    assert.doesNotMatch(r.output, /adds a mark/);
  });

  it("a quoted key in the configuration does not pass for a connection reservation", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default {\n  test: {\n    environment: "node",\n    "testTimeout": 600000,\n  },\n};\n',
      ),
    );
    red(await runCommand(repo), /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("a connection reservation of a test file asks to declare nothing", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/vitest.config.ts",
        'export default {\n  test: {\n    environment: "node",\n    // Reservations.\n    "src/add.test.ts": 12,\n  },\n};\n',
      ),
    );
    const r = await runCommand(repo);
    assert.doesNotMatch(r.output, /config: packages\/one\/vitest\.config\.ts \| /);
  });

  it("a new vitest configuration in a package that did not have one is declared and repeats the package", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/three/vitest.config.ts",
        'export default { test: { environment: "node", testTimeout: 600000 } };\n',
      ),
    );
    const r = await runCommand(repo);
    red(r, /config: packages\/three\/vitest\.config\.ts \| /);
    assert.match(r.output, /A: 1 packages \(1 whole\)/);
  });

  it("a node:test test that skips itself, without the mark written out, is red on the run", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "scripts/saltada.test.mjs",
        `import assert from "node:assert/strict";
import { test } from "node:test";

test("skips itself", { ["sk" + "ip"]: true }, () => {
  assert.equal(1, 1);
});
`,
      ),
    );
    red(await runCommand(repo), /Skipped or pending node:test test/);
  });

  it("deleting a node:test test is red: main puts it back and the PR does not bring it", async () => {
    const repo = buildPr((r) => rmSync(join(r, "scripts/hello.test.mjs")));
    red(
      await runCommand(repo),
      /A test of main \(node:test\) disappears|quita: scripts\/hello\.test\.mjs/,
    );
  });

  it("main's tests that ask git for their files run in A, which brings its own git", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/repo.test.ts",
        `// It changes, and that is why A runs it with main's version.\n${MAIN_FILES["packages/one/src/repo.test.ts"]}`,
      ),
    );
    green(await runCommand(repo));
  });

  it("shrinking in the code the data a test of main walks makes it disappear, and it is declared", async () => {
    // The test is not touched: main's list has to come out of pure main, or the PR deletes it from
    // both lists at once.
    const repo = buildPr((r) =>
      write(r, "packages/one/src/kinds.ts", 'export const KINDS = ["a"];\n'),
    );
    const r = await runCommand(repo);
    red(r, /A test of main disappears: packages\/one\/src\/kinds\.test\.ts :: kind b is text/);
    const declaredValue = await runCommand(repo, {
      body: block(
        "quita: packages/one/src/kinds.test.ts :: kind b is text | kind b no longer exists",
        "quita: packages/one/src/kinds.test.ts :: kind c is text | kind c no longer exists",
      ),
    });
    green(declaredValue);
  });

  it("a new vite.config.ts that excludes a test of main is seen: the test disappears and the configuration is declared", async () => {
    // Vitest reads `vite.config.ts` if the package has no `vitest.config.ts`.
    const repo = buildPr((r) =>
      write(
        r,
        "packages/three/vite.config.ts",
        'export default { test: { exclude: ["src/y.test.ts", "node_modules/**"] } };\n',
      ),
    );
    const r = await runCommand(repo);
    red(r, /A test of main disappears: packages\/three\/src\/y\.test\.ts :: three and/);
    assert.match(r.output, /packages\/three\/vite\.config\.ts is a new vitest configuration/);
  });

  it("turning off require-assertions on the fly from the test is red, and cannot be declared", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/turned-off.test.ts",
        `import { it, vi } from "vitest";\nvi.${RUNNING}({ expect: { requireAssertions: false } });\nit("checks nothing", () => {});\n`,
      ),
    );
    red(await runCommand(repo), /turned-off\.test\.ts:2 changes vitest's configuration on the fly/);
  });

  it("running tests at the same time is red: one with no assertion would pass with another's", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/together.test.ts",
        `import { expect, it } from "vitest";\nit.${CONCURRENT}("checks nothing", async () => {\n  await new Promise((r) => setTimeout(r, 50));\n});\nit.${CONCURRENT}("checks", async () => {\n  expect(1).toBeGreaterThan(0);\n  await new Promise((r) => setTimeout(r, 100));\n});\n`,
      ),
    );
    red(
      await runCommand(repo),
      /together\.test\.ts:2 changes vitest's configuration on the fly or runs tests at the same time/,
    );
  });

  it("a configuration with projects leaves the flags without effect: it is red even if declared", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/three/src/empty.test.ts",
        'import { it } from "vitest";\nit("checks nothing", () => {});\n',
      );
      write(
        r,
        "packages/three/vitest.config.ts",
        'export default { test: { projects: [{ test: { name: "p" } }] } };\n',
      );
    });
    const r = await runCommand(repo, {
      body: block("config: packages/three/vitest.config.ts | I split the tests into projects"),
    });
    red(
      r,
      /packages\/three \(project p\): its configuration leaves rules of the gate without effect[^\n]*requiring assertions/,
    );
  });

  it("a configuration with projects that sets the rules in each one passes, declared", async () => {
    // The flags do not reach the projects, but a project can set the same rules: the gate looks at
    // the already resolved configuration, not at the word `projects`.
    const repo = buildPr((r) =>
      write(
        r,
        "packages/three/vitest.config.ts",
        'export default {\n  test: {\n    projects: [\n      { test: { name: "p", expect: { requireAssertions: true }, retry: 0, allowOnly: false } },\n    ],\n  },\n};\n',
      ),
    );
    const r = await runCommand(repo, {
      body: block("config: packages/three/vitest.config.ts | I split the tests into projects"),
    });
    green(r);
  });

  it("a test that asks for its own retries and passes on the third is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/stubborn.test.ts",
        'import { expect, it } from "vitest";\n\nlet turn = 0;\nit("passes on the third", { retry: 3 }, () => {\n  turn += 1;\n  expect(turn).toBe(3);\n});\n',
      ),
    );
    red(
      await runCommand(repo),
      /Test that passed only after retrying 2 time or times[^\n]*stubborn\.test\.ts :: passes on the third/,
    );
  });

  it("declaring the end-to-end folder does not hide a deleted test: they are compared with pure main's", async () => {
    // The PR renames something of the code main's end-to-end tests import (so main's can no longer
    // be listed with its code) and along the way deletes one.
    const repo = buildPr(
      (r) => {
        write(r, "apps/web/src/title.ts", 'export const NAME = "home";\n');
        write(
          r,
          "apps/web/e2e/sign-in.spec.ts",
          `import { expect, test } from "@playwright/test";\nimport { NAME } from "../src/title";\n\ntest("enters", () => {\n  expect(NAME).toBe("home");\n  expect(NAME).not.toBe("");\n});\n`,
        );
      },
      { ofFile: "main-recorridos" },
    );
    const declaredFolder = "cambia-conducta-archivo: apps/web/e2e | I renamed the title";
    const r = await runCommand(repo, { body: block(declaredFolder), base: mainWithWalks });
    red(
      r,
      /An end-to-end test of main disappears: apps\/web\/e2e\/sign-in\.spec\.ts :: sign-in\.spec\.ts > leaves|An end-to-end test of main disappears: apps\/web\/e2e\/sign-in\.spec\.ts :: leaves/,
    );
    assert.match(r.output, /End-to-end tests: 2 on main, 1 in the PR/);
  });

  it("cutting the gate halfway leaves no processes running and no trees in the temporary folder", {
    timeout: 150_000,
  }, async () => {
    const temporaryFolder = join(folder, `tmp-corte-${counter++}`);
    mkdirSync(temporaryFolder);
    const testPid = join(folder, `hung-${counter++}.txt`);
    const repo = buildPr((r) =>
      write(
        r,
        "packages/three/src/hung.test.ts",
        `import { writeFileSync } from "node:fs";\nimport { expect, it } from "vitest";\n\nit("does not finish", async () => {\n  writeFileSync(process.env.HUNG_TEST_PID as string, String(process.pid));\n  await new Promise(() => {});\n  expect(1).toBeGreaterThan(0);\n}, 600_000);\n`,
      ),
    );
    let launcher;
    const run = runCommand(repo, {
      env: { TMPDIR: temporaryFolder, HUNG_TEST_PID: testPid },
      onLaunch: (child) => {
        launcher = child;
      },
    });
    // Once the hung test is running, the launcher is cut as an interrupted control would do it.
    while (!existsSync(testPid) || readFileSync(testPid, "utf8") === "") {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const pid = Number(readFileSync(testPid, "utf8"));
    launcher.kill("SIGTERM");
    const r = await run;
    assert.equal(r.code, 130, count(r));
    // The hung test's process died with the gate (a just-killed process can take an instant to
    // disappear from the table: it waits for it to do so).
    const isAlive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    while (isAlive()) await new Promise((resolve) => setTimeout(resolve, 50));
    // Other tools leave their own cache in the temporary folder; of the gate nothing is left.
    assert.deepEqual(
      readdirSync(temporaryFolder).filter((name) => name.startsWith("compuerta")),
      [],
    );
  });

  /**
   * A PR whose package `three` hangs: a new test that does not finish. It carries a minimal
   * `packages/db` so that the child that looks at the database finds `pg`, and the test's database is a
   * server that accepts connections and never answers.
   */
  function buildHungPr(alter = () => {}) {
    const testPid = join(folder, `hung-${counter++}.txt`);
    const repo = buildPr((r) => {
      write(
        r,
        "packages/three/src/hung.test.ts",
        `import { readFileSync, writeFileSync } from "node:fs";\nimport { expect, it } from "vitest";\n\n${HANG}\nit("does not finish", async () => {\n  writeFileSync(process.env.HUNG_TEST_PID as string, String(process.pid));\n  await hang("does not finish");\n  expect(1).toBeGreaterThan(0);\n}, 600_000);\n`,
      );
      write(r, "packages/db/package.json", '{"name":"@fx/db","type":"module"}\n');
      symlinkSync(join(ROOT, "packages/db/node_modules"), join(r, "packages/db/node_modules"));
      alter(r);
    });
    return { repo, testPid };
  }

  it("a hung package did not finish: it leaves its trace, counts no tests as gone and stays red", {
    timeout: 150_000,
  }, async (t) => {
    const { repo, testPid } = buildHungPr();
    const r = await runCommand(repo, {
      env: {
        ...hang(),
        SECRET_KEY_TEST: "secret-value-of-the-test",
        HUNG_TEST_PID: testPid,
      },
    });
    // A single reason per package, with what was left unrun and the path of its trace.
    const reasons = r.output
      .split("\n")
      .filter((l) => l.startsWith("  * packages/three did not finish"));
    assert.equal(reasons.length, 1, count(r));
    const packageRed = reasons[0];
    assert.match(
      packageRed,
      new RegExp(
        `the PR's tests ${BY_NOTICE} \\(2 tests of main were left unrun; trace: (\\S+)\\)`,
      ),
    );
    assert.equal(r.code, 1, "a package that does not finish never gives green");
    assert.match(r.output, /GATE RESULT: RED/);
    // Nothing is counted as gone, and no line asks to declare it.
    assert.doesNotMatch(r.output, /A test of main disappears/);
    assert.doesNotMatch(r.output, /quita(-archivo)?: /);
    // Only `three` is cut: nothing puts a deadline on the other packages that the load could pass.
    assert.match(
      r.output,
      /Tests of main: \d+; 0 disappear; 2 not run because their package did not finish/,
    );
    assert.match(r.output, /Packages that did not finish: 1\n/);
    // What did not finish in P is not waited for again with the machine loaded (K2).
    assert.doesNotMatch(r.output, /with the machine loaded (it passed the limit|it was cut)/);
    const filePath = /trace: (\S+)\)/.exec(packageRed)?.[1];
    // The trace survives the run and carries the output, the processes and what the database said.
    assert.ok(filePath && existsSync(filePath), `the trace did not survive: ${filePath}`);
    assert.ok(filePath.startsWith(join(folder, "rastros")), filePath);
    const text = readFileSync(filePath, "utf8");
    assert.match(text, /== End of the package's output/);
    assert.match(text, /== Processes of the package's group[\s\S]*vitest/);
    // Which test was under way, which vitest's JSON report does not say until the end.
    assert.match(
      text,
      /Tests that started and did not finish:\n {2}packages\/three\/src\/hung\.test\.ts :: does not finish/,
    );
    assert.match(text, /The database did not answer in 3 s: it is noted and it carries on/);
    // Nothing from the environment: neither the database's URL nor the test's password.
    assert.ok(!text.includes("u:p@"), "the database's URL is not written");
    assert.ok(!text.includes("secret-value-of-the-test"));
    // The new tests against main's code hung too (C): it is declared by file.
    assert.match(
      r.output,
      /It could not be known which tests of packages\/three\/\S+ pass with main's code/,
    );
    // The gate killed what it launched: the hung test no longer runs.
    // The cut arrives only after the notice, so the test started and noted its number.
    await waitForDeath(Number(readFileSync(testPid, "utf8")), t.signal);
  });

  it("a package that hangs only with the machine loaded did not finish: it is red, leaves its trace and is not declared", {
    timeout: 150_000,
  }, async () => {
    // The test hangs only while the fake load process leaves its mark: P finishes.
    const marker = join(folder, `marca-${counter++}`);
    const burner = `${marker}.mjs`;
    writeFileSync(
      burner,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "loaded");
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
process.stdout.write("ready\\n");
`,
    );
    const repo = buildPr((r) => {
      write(r, "packages/one/src/zero.ts", "export const ZERO = 0;\n");
      write(
        r,
        "packages/one/src/load.test.ts",
        `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ZERO } from "./zero";

${HANG}
it("does not finish under load", async () => {
  if (existsSync(${JSON.stringify(marker)})) await hang("does not finish under load");
  expect(ZERO).toBe(0);
}, 600_000);
`,
      );
      write(r, "packages/db/package.json", '{"name":"@fx/db","type":"module"}\n');
      symlinkSync(join(ROOT, "packages/db/node_modules"), join(r, "packages/db/node_modules"));
    });
    const r = await runCommand(repo, {
      env: { ...hang(), COMPUERTA_QUEMADOR: burner },
      body: block("falla-con-carga-archivo: packages/one/src/load.test.ts | it must not help"),
    });
    assert.equal(r.code, 1, count(r));
    const reasons = r.output
      .split("\n")
      .filter((l) => l.startsWith("  * packages/one did not finish"));
    assert.equal(reasons.length, 1, count(r));
    assert.match(
      reasons[0],
      new RegExp(
        `did not finish: the new or changed tests with the machine loaded ${BY_NOTICE} \\(it could not be known whether its tests pass with the machine loaded; trace: (\\S+)\\)$`,
      ),
    );
    const filePath = /trace: (\S+)\)/.exec(reasons[0])?.[1];
    assert.ok(filePath && existsSync(filePath), `the trace did not survive: ${filePath}`);
    assert.match(r.output, /Packages that did not finish: 1/);
    // P did finish: what hung is only the run under load.
    assert.doesNotMatch(r.output, /the PR's tests (it passed the limit|it was cut)/);
  });

  it("if not even the listing of main's tests finishes, it is red and the list is not taken as good", {
    timeout: 150_000,
  }, async () => {
    // A "vitest" that hangs only on listing the tests of `one` and, for everything else, is the real one.
    const fake = join(folder, `vitest-list-${counter++}.sh`);
    const real = join(ROOT, "node_modules/.bin/vitest");
    writeFileSync(
      fake,
      `#!/bin/sh\ncase "$PWD $*" in\n  */packages/one\\ *__ninguna_prueba*)\n    [ -n "$COMPUERTA_AVISO" ] || exit 3\n    : > "$COMPUERTA_AVISO"\n    exec sleep 9${counter}0000;;\nesac\nexec "${real}" "$@"\n`,
    );
    chmodSync(fake, 0o755);
    const repo = buildPr((r) =>
      write(r, "packages/one/src/note.txt", "a change that is not of tests\n"),
    );
    const r = await runCommand(repo, { env: { ...hang(), COMPUERTA_VITEST: fake } });
    const reasons = r.output
      .split("\n")
      .filter((l) => l.startsWith("  * packages/one did not finish"));
    assert.equal(reasons.length, 1, count(r));
    assert.match(
      reasons[0],
      new RegExp(
        `while listing main's tests ${BY_NOTICE} \\(the tests of main left unrun could not be counted; trace: \\S+\\)`,
      ),
    );
    assert.equal(r.code, 1, "without the list of main of a package there can be no green");
    assert.match(r.output, /GATE RESULT: RED/);
  });

  it("hanging a package does not serve to hide a deletion: it stays red and cannot be declared", {
    timeout: 150_000,
  }, async () => {
    const { repo, testPid } = buildHungPr((r) => rmSync(join(r, "packages/three/src/y.test.ts")));
    // Whoever deletes a test declares it, as always. With the package hung that declaration is not
    // left "unused" for that, but the result is not fixed: the package did not finish.
    const r = await runCommand(repo, {
      env: { ...hang(), HUNG_TEST_PID: testPid },
      body: block("quita: packages/three/src/y.test.ts :: three and | that test no longer exists"),
    });
    assert.equal(r.code, 1, count(r));
    assert.match(r.output, /packages\/three did not finish/);
    assert.doesNotMatch(r.output, /Unused declaration/);
    assert.doesNotMatch(r.output, /A test of main disappears/);
    assert.match(r.output, /GATE RESULT: RED/);
  });

  it("a package that hangs in two steps has a single reason, with both", {
    timeout: 200_000,
  }, async () => {
    // The PR's code hangs on loading: its tests (P) do not finish, and main's against that code
    // (A, because the PR touches a test helper) do not either.
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/triple.ts",
        'import { writeFileSync } from "node:fs";\n\nconst notice = process.env.COMPUERTA_AVISO;\nif (!notice) throw new Error("COMPUERTA_AVISO is missing");\nwriteFileSync(notice, "hung");\nawait new Promise(() => {});\n' +
          "export const triple = (n: number): number => n * 3;\n",
      );
      write(
        r,
        "packages/one/src/testing/helper.ts",
        `import { expect } from "vitest";\n\n// A change to the helper, so that main's tests run against the PR's code.\nexport function check(value: number, expected: number): void {\n  expect(value).toBe(expected);\n}\n`,
      );
    });
    const r = await runCommand(repo, { env: hang() });
    const reasons = r.output
      .split("\n")
      .filter((l) => l.startsWith("  * packages/one did not finish"));
    assert.equal(reasons.length, 1, count(r));
    const notRun = "\\(\\d+ tests of main were left unrun; trace: \\S+\\)";
    assert.match(
      reasons[0],
      new RegExp(
        `the PR's tests ${BY_NOTICE} ${notRun}; main's tests against the PR's code ${BY_NOTICE} ${notRun}`,
      ),
    );
    assert.equal(r.code, 1);
    assert.doesNotMatch(r.output, /A test of main disappears/);
  });

  it("if a package hangs only against main's code, it is red, because it could not be checked", {
    timeout: 200_000,
  }, async () => {
    // The new test finishes with the PR's code and does not finish with main's (it lacks `pr-only`):
    // it is what happens with the test of a fix for a hang. Without the notice in the figures, the PR
    // would quote "0 fail" for a test that does not finish with main.
    const repo = buildPr((r) => {
      write(r, "packages/three/src/pr-only.ts", "export const READY = true;\n");
      write(
        r,
        "packages/three/src/new.test.ts",
        `import { existsSync, readFileSync, writeFileSync } from "node:fs";\nimport { expect, it } from "vitest";\n\n${HANG}\nit("waits for what only the PR brings", async () => {\n  if (!existsSync(new URL("./pr-only.ts", import.meta.url))) {\n    await hang("waits for what only the PR brings");\n  }\n  expect(1).toBeGreaterThan(0);\n}, 600_000);\n`,
      );
    });
    const r = await runCommand(repo, { env: hang() });
    red(
      r,
      new RegExp(
        `It could not be known which tests of packages/three/src/new\\.test\\.ts pass with main's code: packages/three did not finish: [^\\n]*${BY_NOTICE}`,
      ),
    );
    assert.match(r.output, /igual-con-main-archivo: packages\/three\/src\/new\.test\.ts \| /);
  });

  it("without the gate on main there is nothing to test with, and the launcher says so without giving red", async () => {
    const emptyValue = join(folder, "sin-compuerta");
    mkdirSync(emptyValue);
    git(emptyValue, "init", "-q", "-b", "main");
    write(emptyValue, "a.txt", "a\n");
    git(emptyValue, "add", "-A");
    git(emptyValue, "commit", "-q", "-m", "a");
    const sha = git(emptyValue, "rev-parse", "HEAD");
    const r = await runCommand(emptyValue, { base: sha });
    green(r);
    assert.match(r.output, /main does not carry the test gate yet/);
  });
});

/** A PR that adds a lint suppression (it has to be declared) and the line that declares it. */
const prWithSuppression = () =>
  buildPr((r) =>
    write(
      r,
      "packages/one/src/add.ts",
      `// ${SUPPRESSES} lint: fake\nexport const add = (a: number, b: number): number => a + b;\n`,
    ),
  );
const DECLARES_THE_SUPPRESSION = "supresion: packages/one/src/add.ts | needed in this test";

/**
 * A fake `gh` on the PATH: it fails the first `faultList` times as when GitHub does not answer and
 * then answers `body`. It keeps count of its calls in a file.
 */
function fakeGh({ faultList, body }) {
  const bin = join(folder, `gh-${counter++}`);
  mkdirSync(bin);
  writeFileSync(join(bin, "body.md"), body);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
echo x >> "${bin}/calls"
if [ "$(wc -l < "${bin}/calls")" -le ${faultList} ]; then
  echo "Post \\"https://api.example.invalid/graphql\\": net/http: TLS handshake timeout" >&2
  exit 1
fi
cat "${bin}/body.md"
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  return {
    env: { PATH: `${bin}:${process.env.PATH}`, COMPUERTA_ESPERA_GH_MS: "10" },
    calls: () => readFileSync(join(bin, "calls"), "utf8").trim().split("\n").length,
  };
}

/** A run's summary without what changes from one to another: the time. */
const summaryOf = (output) =>
  output.slice(output.indexOf("== Test gate summary")).replace(/^ {2}Time: .*$/m, "");

describe("not being able to look is neither green nor a red of the PR (K14 and another change)", {
  concurrency: 4,
}, () => {
  it("a test file the gate does not run is named, and it is not said that the PR brings no tests", async () => {
    // `deploy/server/…` is neither node:test of `scripts/` or `deploy/` nor inside a package with
    // vitest: it runs in no step. That it does not run is nothing new; that the summary keeps quiet, is.
    const repo = buildPr((r) =>
      write(
        r,
        "deploy/server/new.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("depends on nothing", () => {\n  assert.equal(2 + 2, 4);\n});\n',
      ),
    );
    const r = await runCommand(repo);
    green(r);
    assert.doesNotMatch(r.output, /the PR neither adds nor changes vitest or node:test test files/);
    assert.match(
      r.output,
      /New or changed test files the gate does not run [^\n]*: 1: deploy\/server\/new\.test\.mjs/,
      count(r),
    );
  });

  it("with a gh that fails the first times and then answers, the result is the same", async () => {
    const repo = prWithSuppression();
    const healthy = fakeGh({ faultList: 0, body: block(DECLARES_THE_SUPPRESSION) });
    const weak = fakeGh({ faultList: 4, body: block(DECLARES_THE_SUPPRESSION) });
    const [withoutFailures, withFailures] = await Promise.all([
      runCommand(repo, { extra: ["--pr", "7"], env: healthy.env }),
      runCommand(repo, { extra: ["--pr", "7"], env: weak.env }),
    ]);
    green(withoutFailures);
    green(withFailures);
    assert.equal(summaryOf(withFailures.output), summaryOf(withoutFailures.output));
    assert.match(withoutFailures.output, /DECLARES 1 change/);
    assert.equal(healthy.calls(), 1);
    assert.equal(weak.calls(), 5);
    assert.match(withFailures.output, /attempt 4 of 5: .*TLS handshake timeout/);
  });

  it("with gh down it says it could not read the description, not that the declarations do not hold", async () => {
    const fallen = fakeGh({ faultList: 1000, body: "" });
    const r = await runCommand(prWithSuppression(), { extra: ["--pr", "7"], env: fallen.env });
    assert.equal(r.code, 3, count(r));
    assert.equal(fallen.calls(), 5);
    assert.match(r.output, /Could not read the PR's description: gh could not read PR #7/);
    assert.match(r.output, /GATE RESULT: COULD NOT READ THE PR'S DESCRIPTION/);
    assert.doesNotMatch(r.output, /Reasons for the red|[Dd]eclaration:|GREEN|RED/);
    // It runs nothing: without the description there is nothing to judge with.
    assert.doesNotMatch(r.output, /Text rules/);
  });

  it("a declaration file that does not exist is said all the same, without giving green", async () => {
    const r = await runCommand(prWithSuppression(), {
      extra: ["--declaracion", join(folder, "does-not-exist.md")],
    });
    assert.equal(r.code, 3, count(r));
    assert.match(r.output, /could not read .*does-not-exist\.md/);
  });

  it("without biome there is no lint with main's configuration: it is red and not a warning", async () => {
    const repo = buildPr((r) => write(r, "note.txt", "a note\n"));
    const r = await runCommand(repo, { env: { COMPUERTA_BIOME: join(folder, "without-biome") } });
    red(r, /There is no biome at .*without-biome: the lint with main's configuration did not run/);
  });

  it('a list of main\'s tests that comes out empty is red, not "none disappears"', async () => {
    const fake = join(folder, `vitest-vacio-${counter++}.mjs`);
    writeFileSync(
      fake,
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(process.argv.find((a) => a.startsWith("--outputFile=")).slice(13), '{"testResults":[]}');
`,
    );
    chmodSync(fake, 0o755);
    const repo = buildPr((r) => write(r, "note.txt", "a note\n"));
    const r = await runCommand(repo, { env: { COMPUERTA_VITEST: fake } });
    red(r, /The list of main's tests of packages\/one came out empty/);
  });

  it("a tree with no package with tests is red even if there is nothing to compare", async () => {
    const repo = buildPr((r) => {
      for (const pkg of ["one", "two", "three"]) {
        write(r, `packages/${pkg}/package.json`, `{"name":"@fx/${pkg}"}\n`);
      }
    });
    red(await runCommand(repo), /No package with vitest tests was found/);
  });

  it("deleting Playwright's configuration and the end-to-end tests makes them all disappear", async () => {
    const repo = buildPr(
      (r) => {
        rmSync(join(r, "apps/web/playwright.config.ts"));
        rmSync(join(r, "apps/web/e2e"), { recursive: true });
      },
      { ofFile: "main-recorridos" },
    );
    const r = await runCommand(repo, { base: mainWithWalks });
    red(r, /An end-to-end test of main disappears: apps\/web\/e2e\/sign-in\.spec\.ts/);
    assert.match(r.output, /End-to-end tests: 2 on main, 0 in the PR/);
  });

  it("deleting only Playwright's configuration is red: its end-to-end tests can no longer be listed", async () => {
    const repo = buildPr((r) => rmSync(join(r, "apps/web/playwright.config.ts")), {
      ofFile: "main-recorridos",
    });
    red(
      await runCommand(repo, { base: mainWithWalks }),
      /There are end-to-end tests \(apps\/web\/e2e\/sign-in\.spec\.ts\) and apps\/web\/playwright\.config\.ts is missing/,
    );
  });

  it("if git cannot read main's tree, the launcher gives red and does not say main does not carry the gate", async () => {
    const brokenFile = join(folder, `main-roto-${counter++}`);
    mkdirSync(brokenFile);
    git(brokenFile, "init", "-q", "-b", "main");
    write(brokenFile, "a.txt", "a\n");
    git(brokenFile, "add", "-A");
    git(brokenFile, "commit", "-q", "-m", "a");
    const sha = git(brokenFile, "rev-parse", "HEAD");
    const mainTree = git(brokenFile, "rev-parse", "HEAD^{tree}");
    rmSync(join(brokenFile, ".git/objects", mainTree.slice(0, 2), mainTree.slice(2)), {
      force: true,
    });
    const r = await runCommand(brokenFile, { base: sha });
    assert.notEqual(r.code, 0, r.output);
    assert.doesNotMatch(r.output, /does not carry the test gate yet/);
  });
});

describe("a test that stays green without what it claims to test (K1)", { concurrency: 4 }, () => {
  /** A PR that changes `add`, adds one test that depends on the change and two that do not. */
  const k1Pr = () =>
    buildPr((r) => {
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b;\nexport const ZERO = 0;\n",
      );
      write(
        r,
        "packages/one/src/add.test.ts",
        `${SUM_TEST.replace('import { add } from "./add";', 'import * as mod from "./add";\nconst { add } = mod;')}
it("depends on the change", () => {
  expect(Reflect.get(mod, "ZERO")).toBe(0);
});

it("does not depend on the change", () => {
  expect(add(2, 2)).toBe(4);
});
`,
      );
      write(
        r,
        "scripts/hello.test.mjs",
        `${MAIN_FILES["scripts/hello.test.mjs"]}
test("a node one that depends on nothing", () => {
  assert.equal(2, 1 + 1);
});
`,
      );
    });
  const ADDED_TEST = "packages/one/src/add.test.ts :: does not depend on the change";
  const NODE_TEST = "scripts/hello.test.mjs :: a node one that depends on nothing";

  it("flags with file and line the new one that passes with main, and only that; declared, it gives green", async () => {
    const repo = k1Pr();
    const r = await runCommand(repo);
    red(
      r,
      /also passes with main's code: packages\/one\/src\/add\.test\.ts :: does not depend on the change\n\s+packages\/one\/src\/add\.test\.ts:\d+ \(it is new\)/,
    );
    assert.match(r.output, /scripts\/hello\.test\.mjs:\d+ \(it is new\)/);
    assert.match(r.output, /new or changed ones that also pass: 2/);
    // Neither the one that depends on the change nor the untouched ones of main.
    assert.doesNotMatch(r.output, /igual-con-main: [^\n]*(adds two|adds with zero|:: hello)/);
    assert.doesNotMatch(r.output, /igual-con-main: [^\n]*add\.test\.ts :: depends/);
    const declaredEntry = await runCommand(repo, {
      body: block(
        `igual-con-main: ${ADDED_TEST} | guard of a behaviour that was already there`,
        `igual-con-main: ${NODE_TEST} | guard of a behaviour that was already there`,
      ),
    });
    green(declaredEntry);
  });

  it("a test of main that the PR changes and still passes with main also asks for a reason", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/subtract.test.ts",
        SUBTRACT_TEST.replace("5, 2)).toBe(3)", "9, 2)).toBe(7)"),
      ),
    );
    const r = await runCommand(repo);
    red(r, /subtract\.test\.ts:\d+ \(the PR changes it\)/);
  });

  it("an assertion against itself is red with file and line", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/subtract.test.ts",
        SUBTRACT_TEST.replace("toBe(3);", "toBe(3);\n  expect(subtract.name).toBe(subtract.name);"),
      ),
    );
    const r = await runCommand(repo);
    red(r, /subtract\.test\.ts:6 compares a value with itself/);
    green(
      await runCommand(repo, {
        body: block(
          "contra-si-misma: packages/one/src/subtract.test.ts | checks that it does not change",
          "igual-con-main: packages/one/src/subtract.test.ts :: subtracts two numbers | it only adds that guard",
        ),
      }),
    );
  });

  it('if the run against main exits badly without saying what failed, it is not "none passes": it is declared', async () => {
    // Only with main's code (without `pr-only`) is a rejected promise left uncaught: vitest exits
    // badly with no failed test and it is not known which tests pass.
    const repo = buildPr((r) => {
      write(r, "packages/three/src/pr-only.ts", "export const READY = true;\n");
      write(
        r,
        "packages/three/src/new.test.ts",
        `import { existsSync } from "node:fs";\nimport { expect, it } from "vitest";\n\nit("odd", () => {\n  if (!existsSync(new URL("./pr-only.ts", import.meta.url))) Promise.reject(new Error("loose"));\n  expect(1).toBeGreaterThan(0);\n});\n`,
      );
    });
    const r = await runCommand(repo);
    red(
      r,
      /It could not be known which tests of packages\/three\/src\/new\.test\.ts pass [^\n]*without a single failed test or file/,
    );
    green(
      await runCommand(repo, {
        body: block(
          "igual-con-main-archivo: packages/three/src/new.test.ts | it is the test of an uncaught error",
        ),
      }),
    );
  });

  it("if against main's code vitest leaves no report, it is red and declaring the file does not fix it", async () => {
    // A fake vitest that only in C (the only step that asks for each test's line) exits without
    // leaving a report; in the other steps the real one runs.
    const fake = join(folder, `vitest-${counter++}`);
    writeFileSync(
      fake,
      `#!/bin/sh\ncase "$*" in *--includeTaskLocation*) echo broken >&2; exit 1 ;; esac\nexec "${join(ROOT, "node_modules/.bin/vitest")}" "$@"\n`,
    );
    chmodSync(fake, 0o755);
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/subtract.test.ts",
        SUBTRACT_TEST.replace("5, 2)).toBe(3)", "9, 2)).toBe(7)"),
      ),
    );
    const reason =
      /It could not be checked which tests pass with main's code: packages\/one: vitest left no report/;
    red(await runCommand(repo, { env: { COMPUERTA_VITEST: fake } }), reason);
    red(
      await runCommand(repo, {
        env: { COMPUERTA_VITEST: fake },
        body: block("igual-con-main-archivo: packages/one/src/subtract.test.ts | it must not help"),
      }),
      reason,
    );
  });

  it("a package the PR adds whole cannot pass with main: it is neither flagged nor breaks", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/new/package.json",
        '{"name":"@fx/new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(
        r,
        "packages/new/src/n.test.ts",
        'import { expect, it } from "vitest";\n\nit("of the new package", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
      );
    });
    const r = await runCommand(repo);
    green(r);
    assert.match(r.output, /1 because their file does not load or their package is not on main/);
  });
});

describe("a test that depends on the clock or on the load (K2)", { concurrency: 4 }, () => {
  const SLEEPS = ["sl", "eep"].join("");

  it("a wait or a measured time the PR adds is red with file and line; declared, green", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/testing/helper.ts",
        `${MAIN_FILES["packages/one/src/testing/helper.ts"]}
export const ${SLEEPS} = (ms: number): Promise<void> => new Promise((ready) => ready());
export const now = (): number => Date.now();
`,
      ),
    );
    const r = await runCommand(repo);
    red(r, /packages\/one\/src\/testing\/helper\.ts:\d+ \(measured time\): export const now/);
    const declaredEntry = await runCommand(repo, {
      body: block("reloj: packages/one/src/testing/helper.ts | it only gives the time to a date"),
    });
    green(declaredEntry);
    assert.match(declaredEntry.output, /DECLARES 1 change/);
  });

  /**
   * A fake load process that, while it is running, leaves a mark: that way a planted test knows it
   * runs under load without depending on how long anything takes.
   */
  const burnerWithMark = () => {
    const marker = join(folder, `marca-${counter++}`);
    const script = `${marker}.mjs`;
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "loaded");
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
process.stdout.write("ready\\n");
`,
    );
    return { marker, env: { COMPUERTA_QUEMADOR: script } };
  };

  /** A PR with a vitest test and a node:test one that fail only if the mark is there. */
  const prFailingUnderLoad = (marker) =>
    buildPr((r) => {
      write(r, "packages/one/src/zero.ts", "export const ZERO = 0;\n");
      write(
        r,
        "packages/one/src/load.test.ts",
        `import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { ZERO } from "./zero";

it("only without load", () => {
  expect(existsSync(${JSON.stringify(marker)})).toBe(ZERO === 1);
});
`,
      );
      write(
        r,
        "scripts/load.test.mjs",
        `import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("a node one only without load", () => {
  readFileSync(new URL("../packages/one/src/zero.ts", import.meta.url));
  assert.equal(existsSync(${JSON.stringify(marker)}), false);
});
`,
      );
    });

  it("the new files run again with the machine loaded: what fails only like this is declared", async () => {
    const burner = burnerWithMark();
    const repo = prFailingUnderLoad(burner.marker);
    const r = await runCommand(repo, { env: burner.env });
    red(
      r,
      /fails with the machine loaded: packages\/one\/src\/load\.test\.ts :: only without load/,
    );
    assert.match(
      r.output,
      /fails with the machine loaded: scripts\/load\.test\.mjs :: a node one only without load/,
    );
    assert.match(
      r.output,
      /Under load \(1 processes\): 2 of 2 files run; 2 tests fail only like this/,
    );
    const body = block(
      "falla-con-carga: packages/one/src/load.test.ts :: only without load | it is the planted defect",
      "falla-con-carga: scripts/load.test.mjs :: a node one only without load | it is the planted defect",
    );
    rmSync(burner.marker);
    green(await runCommand(repo, { env: burner.env, body }));
    // The same declaration holds in the run where both pass: it is not left "unused".
    rmSync(burner.marker);
    const withoutMark = await runCommand(repo, { body });
    green(withoutMark);
    assert.match(
      withoutMark.output,
      /Load declaration that holds even though the test passes this time/,
    );
  });

  it("if the machine cannot be loaded it is red: nothing was tested under load", async () => {
    const repo = prFailingUnderLoad(join(folder, "nunca"));
    red(
      await runCommand(repo, { env: { COMPUERTA_QUEMADOR: join(folder, "no-existe.mjs") } }),
      /Could not load the machine, so nothing was tested under load/,
    );
  });

  it("if a load process dies before the end it is red", async () => {
    const script = join(folder, `quemador-corto-${counter++}.mjs`);
    writeFileSync(script, 'process.stdout.write("ready\\n");\n');
    red(
      await runCommand(prFailingUnderLoad(join(folder, "nunca")), {
        env: { COMPUERTA_QUEMADOR: script },
      }),
      /The load was not kept up to the end/,
    );
  });

  it("if under load vitest leaves no report, it is red and declaring the file does not fix it", async () => {
    // A fake vitest that leaves no report only in the run under load: the only one that requires
    // assertions and also names the file.
    const fake = join(folder, `vitest-${counter++}`);
    writeFileSync(
      fake,
      `#!/bin/sh\ncase "$*" in *includeTaskLocation*) ;; *requireAssertions=true*load.test.ts*) echo broken >&2; exit 1 ;; esac\nexec "${join(ROOT, "node_modules/.bin/vitest")}" "$@"\n`,
    );
    chmodSync(fake, 0o755);
    const repo = prFailingUnderLoad(join(folder, "nunca"));
    red(
      await runCommand(repo, {
        env: { COMPUERTA_VITEST: fake },
        body: block("falla-con-carga-archivo: packages/one/src/load.test.ts | it must not help"),
      }),
      /Could not run with the machine loaded: packages\/one: vitest left no report/,
    );
  });
});

describe("the output of a failing test is kept (ADR 0206)", { concurrency: 3 }, () => {
  /** A PR that breaks `add`: its test of main fails in P, and no other. */
  const prThatFails = () =>
    buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b + 1;\n",
      ),
    );
  const exitReason = (r) =>
    r.output.split("\n").find((l) => l.startsWith("  * The output of the tests that failed"));

  it("with --guardar-en, it leaves there the report, the reporter's notes and the raw output of the package that failed, and says so in the reason", async () => {
    const destination = join(folder, `guardar-${counter++}`);
    const r = await runCommand(prThatFails(), { extra: ["--guardar-en", destination] });
    red(r, /Fails: packages\/one\/src\/add\.test\.ts/);
    assert.equal(
      exitReason(r),
      `  * The output of the tests that failed (P: packages/one) is in ${destination}`,
      count(r),
    );
    // Only the package that failed; those that passed are not kept.
    assert.deepEqual(readdirSync(destination), ["P"]);
    assert.deepEqual(readdirSync(join(destination, "P")).sort(), [
      "packages_one-0.json",
      "packages_one-0.reporte",
      "packages_one-0.salida.txt",
    ]);
    const report = JSON.parse(readFileSync(join(destination, "P", "packages_one-0.json"), "utf8"));
    const failedList = report.testResults
      .flatMap((file) => file.assertionResults)
      .filter((testItem) => testItem.status === "failed")
      .map((testItem) => testItem.title);
    assert.deepEqual(failedList.sort(), ["adds two numbers", "adds with zero"]);
    assert.match(
      readFileSync(join(destination, "P", "packages_one-0.reporte"), "utf8"),
      /"kind":"proyecto"/,
    );
    assert.ok(existsSync(join(destination, "P", "packages_one-0.salida.txt")));
  });

  it("a node:test test that fails leaves its raw output, with its message, and only its own", async () => {
    const destination = join(folder, `guardar-${counter++}`);
    const repo = buildPr((r) =>
      write(
        r,
        "scripts/falls.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\n' +
          'test("falls", () => {\n  assert.equal(1, 2, "the failure\'s own message");\n});\n',
      ),
    );
    const r = await runCommand(repo, { extra: ["--guardar-en", destination] });
    red(r, /Fails \(node:test\): scripts\/falls\.test\.mjs :: falls/);
    assert.match(
      exitReason(r) ?? "",
      new RegExp(`\\(P: scripts/falls\\.test\\.mjs[,)].* is in ${destination}$`),
      count(r),
    );
    assert.doesNotMatch(exitReason(r), /hello\.test\.mjs|packages\//);
    assert.deepEqual(readdirSync(join(destination, "P")), ["scripts_falls.test.mjs.salida.txt"]);
    assert.match(
      readFileSync(join(destination, "P", "scripts_falls.test.mjs.salida.txt"), "utf8"),
      /the failure's own message/,
    );
  });

  it("with everything green it keeps nothing", async () => {
    const destination = join(folder, `guardar-${counter++}`);
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    const r = await runCommand(repo, { extra: ["--guardar-en", destination] });
    green(r);
    assert.equal(exitReason(r), undefined);
    assert.equal(existsSync(destination), false, "with everything green the folder is not created");
  });

  it("without --guardar-en, it leaves it in a new folder next to --cuerpo", async () => {
    const joined = join(folder, `next-to-the-body-${counter++}`);
    mkdirSync(joined);
    const body = join(joined, "pr.cuerpo");
    writeFileSync(body, "No declarations.\n");
    const r = await runCommand(prThatFails(), { extra: ["--cuerpo", body] });
    red(r, /Fails: packages\/one\/src\/add\.test\.ts/);
    const filePath = /is in (\S+)$/.exec(exitReason(r) ?? "")?.[1];
    assert.ok(filePath, count(r));
    assert.equal(dirname(filePath), joined);
    assert.match(filePath, /compuerta-caidas-/);
    assert.ok(existsSync(join(filePath, "P", "packages_one-0.json")));
  });
});

describe("before running anything", { concurrency: 4 }, () => {
  it("if the run does not require all the services it is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, { env: { MIXTO_TEST_REQUIRE_SERVICES: "redis" } }),
      /does not require/,
    );
  });

  it("a service that does not answer is red in seconds, not a hung run", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, { env: { TEST_REDIS_URL: "redis://127.0.0.1:1" } }),
      /Service redis does not answer/,
    );
  });

  it("a missing variable is red", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(await runCommand(repo, { env: { TEST_PG17_URL: "" } }), /is missing TEST_PG17_URL/);
  });

  it("MySQL and MariaDB are required too", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    const without = await runCommand(repo, { env: { TEST_MYSQL_URL: "", TEST_MARIADB_URL: "" } });
    red(without, /is missing TEST_MYSQL_URL/);
    red(without, /is missing TEST_MARIADB_URL/);
  });

  it("SQL Server is required too, and it has to answer", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(
      await runCommand(repo, { env: { TEST_SQLSERVER_URL: "" } }),
      /is missing TEST_SQLSERVER_URL/,
    );
    red(
      await runCommand(repo, { env: { TEST_SQLSERVER_URL: "sqlserver://u:p@127.0.0.1:1" } }),
      /Service sqlserver does not answer/,
    );
  });

  it("MongoDB is required too, and it has to answer", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => b + a;\n",
      ),
    );
    red(await runCommand(repo, { env: { TEST_MONGODB_URL: "" } }), /is missing TEST_MONGODB_URL/);
    red(
      await runCommand(repo, { env: { TEST_MONGODB_URL: "mongodb://u:p@127.0.0.1:1" } }),
      /Service mongodb does not answer/,
    );
  });

  it("a tree with uncommitted changes is red", async () => {
    const repo = buildPr((r) => write(r, "packages/one/src/add.ts", "// uncommitted change\n"), {
      dirty: true,
    });
    red(await runCommand(repo), /uncommitted changes/);
  });

  it("a branch that does not bring main's latest is red", async () => {
    const repo = buildPr((r) => write(r, "note.txt", "a note\n"));
    // main moves on elsewhere after the branch left it.
    const other = join(folder, `adelantado-${counter++}`);
    git(folder, "clone", "-q", "--no-hardlinks", join(folder, "main"), other);
    write(other, "otra.txt", "otra\n");
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "main moves on");
    git(repo, "fetch", "-q", other, "HEAD");
    const newOne = git(repo, "rev-parse", "FETCH_HEAD");
    red(await runCommand(repo, { base: newOne }), /is not inside this branch/);
  });
});

describe("the pieces", { concurrency: 4 }, () => {
  it("what is on the test side", () => {
    for (const filePath of [
      "apps/web/src/a.test.ts",
      "apps/web/e2e/helpers.ts",
      "packages/x/src/testing/y.ts",
      "packages/db/src/test-database.ts",
      "packages/x/vitest.config.ts",
      "packages/connectors/src/conformance/index.ts",
    ]) {
      assert.equal(isTestSide(filePath), true, filePath);
    }
    for (const filePath of [
      "packages/x/src/index.ts",
      "apps/web/src/server/files.ts",
      "README.md",
    ]) {
      assert.equal(isTestSide(filePath), false, filePath);
    }
  });

  it("the packages main does not have are by folder, of any kind", () => {
    const fromMain = [
      "package.json",
      "apps/web/package.json",
      "packages/one/package.json",
      // A folder main has with no package.json exists on main all the same.
      "packages/four/src/algo.ts",
    ];
    const ofPr = [
      ...fromMain,
      "packages/one/src/new.test.ts",
      "packages/four/package.json",
      "packages/widget-new/package.json",
      "packages/connector-nuevo/fixtures/respuesta.json",
      "packages/sin-vitest/src/a.test.ts",
      "apps/otra/package.json",
      "scripts/new.test.mjs",
      "packages/suelto.md",
    ];
    assert.deepEqual([...packagesNotOnMain(fromMain, ofPr)].sort(), [
      "apps/otra",
      "packages/connector-nuevo",
      "packages/sin-vitest",
      "packages/widget-new",
    ]);
  });

  it("which ways of naming the test side of a new package the gate sees", () => {
    const newOnes = new Set(["packages/widget-x", "apps/otra"]);
    const ofPr = new Set([
      "packages/widget-x/package.json",
      "packages/widget-x/src/index.ts",
      "packages/widget-x/src/w.test.ts",
      "packages/widget-x/fixtures/data.json",
      "packages/widget-x/src/testing/helper.ts",
      "apps/otra/package.json",
      "apps/otra/src/app.ts",
    ]);
    const sees = (text) => namesNewPackage(text, newOnes, ofPr);
    // From the root, also inside a long relative path.
    assert.equal(sees('read("packages/widget-x/fixtures/data.json")')?.folder, "packages/widget-x");
    assert.equal(sees('new URL("../../../packages/widget-x/fixtures/data.json", u)')?.line, 1);
    // Relative from a sibling package, with or without an extension and with `.js` for `.ts`.
    assert.notEqual(sees('read("../../widget-x/fixtures/data.json")'), null);
    assert.notEqual(sees('import { a } from "../../widget-x/src/testing/helper";'), null);
    assert.notEqual(sees('import { a } from "../../widget-x/src/testing/helper.js";'), null);
    // The whole folder (or one of its folders with something of tests) counts.
    assert.notEqual(sees('readdirSync("packages/widget-x")'), null);
    // A JS template written as text: `$` and `{` go apart so that it is not read as such.
    const template = (before, variable, afterwards) => `${before}$${"{"}${variable}}${afterwards}`;
    assert.notEqual(sees(template("const dir = `packages/widget-x/", "name", "`;")), null);
    // In pieces: the name as a piece and the root as a piece in the same text.
    assert.equal(
      sees('const a = 1;\njoin(root, "packages", "widget-x", "fixtures", "data.json")')?.line,
      2,
    );
    assert.notEqual(
      sees(template('join(root, "packages/", name);\nconst c = `', "base", "/widget-x/`;")),
      null,
    );
    // Going up to the root with pieces that are only `..`, as the app's tests do (review 2).
    assert.equal(
      sees('const filePath = join(import.meta.dirname, "..", "..", "widget-x", "fixtures");')
        ?.folder,
      "packages/widget-x",
    );
    assert.notEqual(sees('const P = resolve(here, "../..");\nread(join(P, "widget-x"));'), null);
    // A relative import is not only `..`: it does not act as a root.
    assert.equal(sees('import { b } from "../b";\nexpect(list).toContain("widget-x");'), null);
    // These do not count: its code (it was not in main's tree before), its package's name
    // (resolved through node_modules), a path the PR does not have, another name that starts the
    // same, the bare name without its root and a package with nothing of tests.
    assert.equal(sees('import { a } from "../../widget-x/src/index";'), null);
    assert.equal(sees('import { a } from "packages/widget-x/src/index.js";'), null);
    assert.equal(sees('import { a } from "@fx/widget-x/testing";\nconst r = "packages";'), null);
    assert.equal(sees('read("packages/widget-x/fixtures/otro.json")'), null);
    assert.equal(sees('read("packages/widget-x2/fixtures/data.json")'), null);
    assert.equal(sees('expect(lista).toContain("widget-x");'), null);
    assert.equal(sees('read("apps/other/src/app.ts"); read("../other")'), null);
  });

  it("a test reaches a new package's side through the helpers it imports", () => {
    const dir = mkdtempSync(join(folder, "not-judged-"));
    write(dir, "packages/one/src/a.test.ts", 'import { x } from "./testing/one";\n');
    write(dir, "packages/one/src/testing/one.ts", 'export * from "./two.js";\n');
    write(
      dir,
      "packages/one/src/testing/two.ts",
      'import "./one";\nexport const x = read("../../../widget-x/fixtures/d.json");\n',
    );
    write(dir, "packages/one/src/b.test.ts", 'import { add } from "./add";\n');
    write(dir, "packages/one/src/add.ts", 'export const r = "../../widget-x/fixtures/d.json";\n');
    write(dir, "packages/one/fixtures/loose.json", '"packages/widget-x/fixtures/d.json"\n');
    write(dir, "packages/widget-x/fixtures/d.json", "{}\n");
    const { tests, supports } = testsNotJudged({
      tree: dir,
      tests: ["packages/one/src/a.test.ts", "packages/one/src/b.test.ts"],
      changedOnes: [
        "packages/one/src/testing/two.ts",
        "packages/one/fixtures/loose.json",
        "packages/widget-x/fixtures/d.json",
      ],
      newPackages: new Set(["packages/widget-x"]),
      prFiles: new Set(["packages/widget-x/fixtures/d.json"]),
    });
    // a arrives through two helpers (with a cycle between them); b imports code of main, which is not
    // followed; the loose support file is flagged on its own; the new package's is not in main's tree.
    assert.deepEqual([...tests.keys()], ["packages/one/src/a.test.ts"]);
    assert.match(
      tests.get("packages/one/src/a.test.ts"),
      /^imports packages\/one\/src\/testing\/one\.ts → packages\/one\/src\/testing\/two\.ts, which names/,
    );
    assert.deepEqual(
      supports.map((a) => a.file),
      ["packages/one/fixtures/loose.json"],
    );
  });

  it("nothing from the test side of a package main does not have reaches main's tree", () => {
    const dir = mkdtempSync(join(folder, "overlay-"));
    const destination = join(dir, "main");
    const source = join(dir, "pr");
    write(destination, "packages/one/src/vieja.test.ts", "vieja");
    write(destination, "packages/one/src/quitada.test.ts", "quitada");
    write(source, "packages/one/src/vieja.test.ts", "cambiada");
    write(source, "packages/one/src/new.test.ts", "nueva");
    write(source, "packages/widget-new/src/w.test.ts", "widget");
    write(source, "packages/connector-nuevo/fixtures/r.json", "{}");
    write(source, "scripts/new.test.mjs", "node");
    overlayTestSide(
      destination,
      source,
      new Set(["packages/widget-new", "packages/connector-nuevo"]),
    );
    assert.equal(
      readFileSync(join(destination, "packages/one/src/vieja.test.ts"), "utf8"),
      "cambiada",
    );
    assert.equal(readFileSync(join(destination, "packages/one/src/new.test.ts"), "utf8"), "nueva");
    assert.equal(existsSync(join(destination, "packages/one/src/quitada.test.ts")), false);
    assert.equal(readFileSync(join(destination, "scripts/new.test.mjs"), "utf8"), "node");
    assert.equal(existsSync(join(destination, "packages/widget-new")), false);
    assert.equal(existsSync(join(destination, "packages/connector-nuevo")), false);
  });

  it("the gate's package folders are those of the workspace", () => {
    // If `pnpm-workspace.yaml` adds a package folder and the gate does not, a new package of that
    // folder would reach main's tree and the gate would not run its tests.
    const text = readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8");
    const section = text.split(/^packages:\s*$/m)[1]?.split(/^\S/m)[0] ?? "";
    const patterns = [...section.matchAll(/^\s*-\s*["']?([^"'\s]+)["']?\s*$/gm)].map((m) => m[1]);
    assert.deepEqual(patterns.sort(), PACKAGE_ROOTS.map((root) => `${root}/*`).sort());
  });

  it("the declarations: form, reason and cross-check with what the gate flagged", () => {
    const { declarations, errors } = readDeclarations(
      block(
        "quita: a.test.ts :: x | the function is gone",
        "quita-archivo: b.test.ts | the module is gone",
        "invented: c | a long reason",
      ),
    );
    assert.equal(declarations.length, 2);
    assert.equal(errors.length, 1);
    const findings = [
      { kind: "quita", key: "a.test.ts :: x", file: "a.test.ts", message: "one" },
      { kind: "quita", key: "b.test.ts :: y", file: "b.test.ts", message: "two" },
      { kind: "quita", key: "z.test.ts :: w", file: "z.test.ts", message: "three" },
    ];
    const crossed = crossCheck(findings, declarations);
    assert.equal(crossed.declared.length, 2);
    assert.equal(crossed.reds.length, 1);
    assert.match(crossed.reds[0], /quita: z\.test\.ts :: w \| <reason>/);
    assert.equal(crossed.unused.length, 0);
  });

  it("a block other than the gate's declares nothing", () => {
    const { declarations } = readDeclarations("```js\nquita: a :: b | a long reason\n```\n");
    assert.equal(declarations.length, 0);
  });

  it("reads node's TAP: ok, failure, skip and pending, with the full name", () => {
    const tap = [
      "TAP version 13",
      "# Subtest: group",
      "    # Subtest: one",
      "    ok 1 - one",
      "    # Subtest: two",
      "    not ok 2 - two",
      "not ok 1 - group",
      "# Subtest: other",
      "ok 2 - other # SKIP",
      "# Subtest: third",
      "ok 3 - third # TODO",
    ].join("\n");
    const tests = readTap(tap);
    assert.deepEqual(
      tests.map((p) => [p.name, p.status]),
      [
        ["group > one", "passed"],
        ["group > two", "failed"],
        ["group", "failed"],
        ["other", "skipped"],
        ["third", "todo"],
      ],
    );
  });

  /** Stops a process the test launched and says whether it was still alive. */
  const stopLoad = (pid) => {
    try {
      process.kill(pid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  };

  it("a command ends when it ends, even if it leaves a loose process with its output open", {
    timeout: 120_000,
  }, async () => {
    // The loose process never ends and inherits the output. Waiting for the output to close is
    // waiting for it: the command would declare its limit passed without having hung.
    const r = await runOrder("sh", ["-c", "sleep 100000 & echo $!"], {
      cwd: folder,
      env: process.env,
      limitMs: 90_000,
    });
    const pid = Number(r.output.trim());
    const stayedAlive = Number.isInteger(pid) && pid > 0 && stopLoad(pid);
    assert.equal(r.expired, false);
    assert.equal(r.code, 0);
    assert.ok(stayedAlive, `the loose process had to stay alive: ${r.output}`);
  });

  it("the limit cuts a hung command even if a loose process of another group has its output open", {
    timeout: 120_000,
  }, async () => {
    // The command leaves a process in another process group (the limit does not reach it) and hangs.
    // When the limit passes it has to return: if it waits for the output to close, it never returns.
    const script =
      'const { spawn } = require("node:child_process");' +
      'const loose = spawn("sleep", ["100000"], { detached: true, stdio: "inherit" });' +
      "loose.unref(); console.log(loose.pid);" +
      // It gives notice once it has printed the number: the cut does not arrive before, however slow node is.
      'require("node:fs").writeFileSync(process.env.COMPUERTA_AVISO, "");' +
      "setInterval(() => {}, 1_000_000);";
    const r = await runOrder(process.execPath, ["-e", script], {
      cwd: folder,
      env: process.env,
      limitMs: 90_000,
      notice: join(folder, `aviso-suelto-${counter++}`),
    });
    const pid = Number(r.output.trim());
    const stayedAlive = Number.isInteger(pid) && pid > 0 && stopLoad(pid);
    assert.equal(r.expired, true);
    assert.equal(r.byNotice, true);
    assert.ok(stayedAlive, `the loose process had to stay alive: ${r.output}`);
  });

  it("whoever runs a command leaves nothing of theirs in the temporary folder on exiting", () => {
    const temporaryFolder = join(folder, `tmp-outputs-${counter++}`);
    mkdirSync(temporaryFolder);
    const script =
      `import { runCommand } from ${JSON.stringify(join(ROOT, "scripts/compuerta/ejecutar.mjs"))};` +
      'const r = await runCommand("sh", ["-c", "echo hello"], { cwd: process.cwd(), env: process.env });' +
      "process.stdout.write(r.output);";
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...process.env, TMPDIR: temporaryFolder },
    });
    assert.equal(output, "hello\n");
    assert.deepEqual(readdirSync(temporaryFolder), []);
  });

  it("the text rules see the mark on an added line, but not in a comment", () => {
    const repo = join(folder, "texto");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    write(repo, "a.test.ts", 'it("a", () => {\n  expect(1).toBeGreaterThan(0);\n});\n');
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "a");
    const base = git(repo, "rev-parse", "HEAD");
    write(
      repo,
      "a.test.ts",
      `// ${SKIPS} is not used\nit.${SKIPS}("a", () => {\n  expect(1).toBeGreaterThan(0);\n});\n` +
        // A block comment that closes does not turn the code that follows it into a comment.
        `/* note */ it.${SKIPS}("b", () => {\n  expect(1).toBeGreaterThan(0);\n});\n/* it.${SKIPS} */\n`,
    );
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "b");
    const tip = git(repo, "rev-parse", "HEAD");
    const { reds } = textRules({
      cwd: repo,
      main: base,
      tip,
      changes: changesOf(repo, base, tip),
    });
    assert.equal(reds.length, 2);
    assert.match(reds[0], /a\.test\.ts:2/);
    assert.match(reds[1], /a\.test\.ts:5/);
  });
});

// A main that declares `pg`: with it the gate looks at the databases (the tests' snapshot is fake).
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

function killIfStillThere(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

/** A test that passes and depends on nothing of main (it is declared as `igual-con-main`). */
const LEAVING_TEST = (body) =>
  [
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    'import { expect, it } from "vitest";',
    'it("leaves something", () => {',
    body,
    "  expect(process.pid).toBeGreaterThan(0);",
    "});",
    "",
  ].join("\n");
const SAME =
  "igual-con-main: packages/one/src/leaves.test.ts :: leaves something | it does not depend on main";

describe("test state that survives a run (K3)", () => {
  it("a port written in a test asks for its reason, with the file and the line", async () => {
    const port = 4000 + 321;
    const repo = buildPr((r) =>
      write(r, "packages/one/src/testing/port.ts", `export const port = ${port};\n`),
    );
    red(
      await runCommand(repo),
      /Ports written outside[^\n]*\n\s+packages\/one\/src\/testing\/port\.ts:1/,
    );
    green(
      await runCommand(repo, {
        body: block("puerto: packages/one/src/testing/port.ts | it is a datum and nobody opens it"),
      }),
    );
  });

  it("a process and a file a test of the PR leaves are red, and can be declared", async () => {
    const pids = join(folder, `sueltos-${counter++}.txt`);
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/leaves.test.ts",
        LEAVING_TEST(
          '  const h = spawn(process.execPath, ["-e", "require(\'node:net\').createServer().listen(0)"], { stdio: "ignore" });\n' +
            "  h.unref();\n" +
            `  writeFileSync(${JSON.stringify(pids)}, \`\${h.pid}\\n\`, { flag: "a" });\n` +
            '  writeFileSync("leftover.txt", "x");',
        ),
      ),
    );
    try {
      const environment = { COMPUERTA_RESIDUOS_GRACIA_MS: "500" };
      const without = await runCommand(repo, { env: environment, body: block(SAME) });
      red(without, /left processes:\n\s+pid \d+, left by /);
      assert.match(without.output, /left files:\n\s+\?\? packages\/one\/leftover\.txt/);
      rmSync(join(repo, "packages/one/leftover.txt"));
      green(
        await runCommand(repo, {
          env: environment,
          body: block(
            SAME,
            "residuo: procesos | the gate's test plants it",
            "residuo: archivos | the gate's test plants it",
          ),
        }),
      );
    } finally {
      // These are the processes the planted test started. They are still alive: their number did not pass to another.
      for (const pid of readFileSync(pids, "utf8").split("\n").filter(Boolean)) {
        killIfStillThere(Number(pid));
      }
    }
  });

  it("a PR with no test files does not say it looked at the processes the suite leaves", async () => {
    // The PR's code leaves a process each time it is used, and main's tests use it, which
    // run in P. No test of the PR runs after the snapshot: the window is empty. Green
    // is what can be said today (ADR 0139, "What it does not look at"), but without claiming it was looked at.
    const pids = join(folder, `sueltos-${counter++}.txt`);
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/add.ts",
        'import { spawn } from "node:child_process";\nimport { writeFileSync } from "node:fs";\n' +
          "export const add = (a: number, b: number): number => {\n" +
          '  const h = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });\n' +
          "  h.unref();\n" +
          `  writeFileSync(${JSON.stringify(pids)}, \`\${h.pid}\\n\`, { flag: "a" });\n` +
          "  return a + b;\n};\n",
      ),
    );
    try {
      const r = await runCommand(repo, { env: { COMPUERTA_RESIDUOS_GRACIA_MS: "500" } });
      green(r);
      assert.doesNotMatch(r.output, /No leftovers: looked at processes/, count(r));
      assert.match(
        r.output,
        /No leftovers: no test of the PR ran after the snapshot, [^\n]*; looked at files; 0 kind\(s\) remained/,
        count(r),
      );
    } finally {
      // These are the processes the planted code started. They are still alive: their number did not pass to another.
      for (const pid of readFileSync(pids, "utf8").split("\n").filter(Boolean)) {
        killIfStillThere(Number(pid));
      }
    }
  });

  it("a new database or container is red", async () => {
    const script = join(folder, `foto-${counter++}.mjs`);
    const tally = `${script}.cuenta`;
    // The first snapshot of each Postgres is empty; the following ones bring one database more.
    writeFileSync(
      script,
      'import { appendFileSync, readFileSync } from "node:fs";\n' +
        `appendFileSync(${JSON.stringify(tally)}, "x");\n` +
        `const n = readFileSync(${JSON.stringify(tally)}, "utf8").length;\n` +
        'console.log("RESIDUOS-BASE " + JSON.stringify({ databases: n > 2 ? ["left_one"] : [], roles: [], sessions: [] }));\n',
    );
    const repo = buildPr((r) => write(r, "packages/one/src/leaves.test.ts", LEAVING_TEST("")), {
      ofFile: "main-pg",
    });
    const docker = join(folder, `docker-${counter++}`);
    writeFileSync(
      docker,
      "#!/bin/sh\n" +
        `if [ "$1" = ps ]; then [ -f ${docker}.seen ] && echo abc123; touch ${docker}.seen; exit 0; fi\n` +
        `printf '/left-one\\timage:1\\t${realpathSync(repo)}/data|\\n'\n`,
      { mode: 0o755 },
    );
    const r = await runCommand(repo, {
      base: mainPg,
      body: block(SAME),
      env: {
        COMPUERTA_RESIDUOS_BASE: script,
        COMPUERTA_DOCKER: docker,
        COMPUERTA_RESIDUOS_GRACIA_MS: "0",
      },
    });
    red(r, /left databases:\n\s+left_one \(TEST_DATABASE_URL\)/);
    assert.match(r.output, /left containers:\n\s+left-one \(image image:1\)/);
  });

  it("not being able to look at the database, docker or the processes is red and cannot be declared", async () => {
    const silent = join(folder, `mudo-${counter++}.mjs`);
    writeFileSync(silent, 'import { createServer } from "node:net";\ncreateServer().listen(0);\n');
    const fail = join(folder, `falla-${counter++}`);
    writeFileSync(fail, "#!/bin/sh\necho broken >&2\nexit 1\n", { mode: 0o755 });
    const repo = buildPr((r) => write(r, "packages/one/src/leaves.test.ts", LEAVING_TEST("")), {
      ofFile: "main-pg",
    });
    const r = await runCommand(repo, {
      base: mainPg,
      body: block(SAME, "residuo: bases | it does not help: it could not be looked at"),
      env: {
        COMPUERTA_RESIDUOS_BASE: silent,
        COMPUERTA_RESIDUOS_PLAZO_MS: "1000",
        COMPUERTA_DOCKER: fail,
        COMPUERTA_PS: fail,
      },
    });
    red(r, /could not look at the Postgres of TEST_DATABASE_URL: it did not answer in time/);
    assert.match(r.output, /could not look at the containers: .*exited with 1: broken/);
    assert.match(r.output, /could not look at the processes: ps did not answer/);
    assert.match(r.output, /Unused declaration[^\n]*residuo: bases/);
  });
});

describe("the cut on notice, and what leaves no report (ADR 0170)", { concurrency: 4 }, () => {
  /** Runs `job` with a variable set (or removed) in this process's environment. */
  const withVariable = async (name, value, make) => {
    const before = process.env[name];
    if (value === null) delete process.env[name];
    else process.env[name] = value;
    try {
      return await make();
    } finally {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    }
  };

  it("without the seam there is nowhere to give notice and no command receives the variable", async () => {
    const env = { ...process.env };
    delete env.COMPUERTA_AVISO;
    await withVariable("COMPUERTA_CORTE_POR_AVISO", null, async () => {
      assert.equal(newNotice(), null);
      const r = await runOrder("sh", ["-c", 'echo "${COMPUERTA_AVISO-no notice}"'], {
        cwd: folder,
        env,
        notice: newNotice(),
      });
      assert.equal(r.output, "no notice\n");
      assert.equal(r.byNotice, false);
    });
    await withVariable("COMPUERTA_CORTE_POR_AVISO", folder, () => {
      const [oneEntry, other] = [newNotice(), newNotice()];
      assert.equal(dirname(oneEntry), folder);
      assert.notEqual(oneEntry, other, "each command has its own");
    });
  });

  it("without the seam, the gate's clock limit cuts what does not finish and it is red", {
    timeout: 150_000,
  }, async () => {
    // A "vitest" that never finishes, in no package or step: there is no healthy work the load could
    // leave outside the limit, so the result does not depend on how slow the machine is.
    const fake = join(folder, `vitest-colgado-${counter++}.sh`);
    writeFileSync(fake, `#!/bin/sh\nexec sleep 8${counter}0000\n`, { mode: 0o755 });
    const repo = buildPr((r) =>
      write(r, "packages/one/src/note.txt", "a change that is not of tests\n"),
    );
    const r = await runCommand(repo, {
      env: {
        COMPUERTA_VITEST: fake,
        COMPUERTA_LIMITE_MS: "2000",
        COMPUERTA_RECOLECCION_MS: "1000",
        COMPUERTA_CORTE_POR_AVISO: "",
      },
    });
    red(
      r,
      /\* packages\/one did not finish: while listing main's tests it passed the limit of 2 s [^\n]*; the PR's tests it passed the limit of 2 s /,
    );
    assert.doesNotMatch(r.output, /it reported it was hung/);
  });

  it("a package whose vitest dies with SIGTERM: the reason and the trace name the signal, and its tests do not count as gone", {
    timeout: 150_000,
  }, async () => {
    // `three`'s configuration kills the vitest process that loads it: it dies without leaving a report.
    const repo = buildPr((r) =>
      write(
        r,
        "packages/three/vitest.config.ts",
        'process.kill(process.pid, "SIGTERM");\nawait new Promise(() => {});\nexport default {};\n',
      ),
    );
    const r = await runCommand(repo, {
      body: block(
        "config: packages/three/vitest.config.ts | the gate's test uses it to die",
        "quita: packages/three/src/y.test.ts :: three and | unknown: its package did not run",
      ),
    });
    assert.equal(r.code, 1, count(r));
    const reason = r.output
      .split("\n")
      .find((l) => l.startsWith("  * packages/three: vitest left no report in phase P "));
    assert.ok(reason, count(r));
    assert.match(
      reason,
      /\(it was killed by signal SIGTERM, with no exit code; trace: \S+\): 2 tests of main were left unrun$/,
    );
    const text = readFileSync(/trace: (\S+)\)/.exec(reason)[1], "utf8");
    assert.match(text, /^Trace of a package that finished without leaving a report/);
    assert.match(
      text,
      /\nIt finished on its own: it was killed by signal SIGTERM, with no exit code;/,
    );
    assert.match(text, /== Processes of the package's group/);
    assert.doesNotMatch(r.output, /A test of main disappears: packages\/three/);
    assert.match(r.output, /0 disappear; 2 not run because their vitest left no report/);
    assert.doesNotMatch(r.output, /Unused declaration[^\n]*quita/);
    assert.match(r.output, /GATE RESULT: RED/);
  });

  it("a vitest that does not start says so, with what the system answered", {
    timeout: 150_000,
  }, async () => {
    const repo = buildPr((r) =>
      write(r, "packages/one/src/note.txt", "a change that is not of tests\n"),
    );
    const r = await runCommand(repo, { env: { COMPUERTA_VITEST: join(folder, "no-hay-vitest") } });
    red(
      r,
      /packages\/one: could not list the tests \(it did not start: [^\n]*ENOENT[^\n]*; trace: /,
    );
    assert.match(r.output, /packages\/one: vitest left no report in phase P \(it did not start: /);
    // Without a list there is no knowing how many tests the package has: it is not said they are zero.
    assert.match(r.output, /: the tests of main left unrun could not be counted\n/);
    assert.doesNotMatch(r.output, /0 tests of main were left unrun/);
    assert.doesNotMatch(r.output, /A test of main disappears/);
  });

  it("how a command ended is said with its signal, or with its code and what that code usually hides", () => {
    const base = { code: 1, signal: null, didNotStart: null };
    assert.equal(
      howItEnded({ ...base, signal: "SIGKILL" }),
      "it was killed by signal SIGKILL, with no exit code",
    );
    assert.equal(howItEnded(base), "it exited with 1, with no signal");
    assert.equal(
      howItEnded({ ...base, code: 143 }),
      "it exited with 143, with no signal (that is how a shell or a wrapper exits when its child dies from SIGTERM)",
    );
    assert.match(howItEnded({ ...base, code: 144 }), /when its child dies from SIG[A-Z]+\)$/);
    assert.equal(
      howItEnded({ ...base, didNotStart: "Error: ENOENT" }),
      "it did not start: Error: ENOENT",
    );
  });

  it("`ps`'s own deadline holds even if the collection's is minimal", {
    timeout: 150_000,
  }, async () => {
    const env = {
      PATH: process.env.PATH,
      COMPUERTA_RASTROS: join(folder, `rastros-ps-${counter++}`),
      COMPUERTA_RECOLECCION_MS: "1",
      COMPUERTA_PS_MS: "120000",
    };
    const { filePath } = await collectTrace({
      runCommand: runOrder,
      tree: folder,
      pkg: "packages/ps",
      phase: "P",
      command: "vitest run",
      limitMs: 1000,
      pid: process.pid,
      output: "",
      env,
    });
    assert.match(readFileSync(filePath, "utf8"), /pid ppid group time status command/);
  });

  it("what a failure shows brings the first reason even if a long list comes afterwards", () => {
    const padding = Array.from({ length: 200 }, (_, i) => `  * A test of main disappears: ${i}`);
    const output = ["== P", "  * the cause of everything", ...padding, "x".repeat(5000)].join("\n");
    assert.match(
      count({ output }),
      /^reasons for the red \(201\):\n {2}\* the cause of everything\n/,
    );
  });
});

describe("the gate in parts judges the same as the whole one (ADR 0301)", () => {
  const PARTS = 3;
  // Two test files are enough to cut a package in slices, so the slices are tried too.
  const env = { COMPUERTA_ARCHIVOS_POR_TRAMO: "2" };
  const summary = (output) =>
    output
      .slice(output.indexOf("== Test gate summary"))
      .split("\n")
      .filter((l) => !/Time:|The output of the tests that failed/.test(l))
      .sort();

  async function inParts(repo, body, { missing = null, inPart = () => ({}), joinEnv = {} } = {}) {
    const target = join(folder, `partes-${counter++}`);
    const runs = await Promise.all(
      Array.from({ length: PARTS }, (_, i) => i + 1)
        .filter((k) => k !== missing)
        .map((k) =>
          runCommand(repo, {
            body,
            env: { ...env, ...inPart(k) },
            extra: ["--parte", `${k}/${PARTS}`, "--dejar-en", target],
          }),
        ),
    );
    for (const run of runs) {
      assert.equal(run.code, 0, count(run));
      assert.doesNotMatch(run.output, /GATE RESULT/, "a part does not judge");
    }
    // Whoever joins runs no test and loads nothing: with a vitest and a load that do not exist, and
    // no service at all, the result has to be the same. (Listing the end-to-end tests does not use them.)
    const nothingRuns = {
      MIXTO_TEST_REQUIRE_SERVICES: "",
      ...Object.fromEntries(
        Object.values(REQUIRED)
          .flat()
          .map((variable) => [variable, ""]),
      ),
      COMPUERTA_VITEST: join(folder, "no-vitest"),
      COMPUERTA_QUEMADOR: join(folder, "no-existe.mjs"),
    };
    const joined = await runCommand(repo, {
      body,
      env: { ...env, ...nothingRuns, ...joinEnv },
      extra: ["--juntar", target],
    });
    return { runs, joined };
  }

  /**
   * A load process that leaves a mark when it starts. Each run has its own, in a variable: the parts
   * run at the same time here, and one must not see that another is already under load.
   */
  const markedLoad = () => {
    const mark = join(folder, `marca-${counter++}`);
    const script = `${mark}.mjs`;
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(mark)}, "loaded");
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
process.stdout.write("ready\\n");
`,
    );
    return { COMPUERTA_QUEMADOR: script, MARK: mark, COMPUERTA_RESIDUOS_GRACIA_MS: "500" };
  };

  /** A PR with new tests that pass with main too, that only fail under load, and that leave a file. */
  const prWithEverything = () =>
    buildPr((r) => {
      for (const name of ["b", "c", "d"]) {
        write(
          r,
          `packages/one/src/new-${name}.test.ts`,
          `import { existsSync } from "node:fs";
import { expect, it } from "vitest";

it("load ${name}", () => {
  expect(existsSync(process.env.MARK ?? "")).toBe(false);
});
`,
        );
      }
      write(
        r,
        "scripts/leaves.test.mjs",
        `import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { test } from "node:test";

test("leaves", () => {
  writeFileSync("leftover.txt", "x");
  assert.equal(existsSync(process.env.MARK ?? ""), false);
});
`,
      );
    });

  it("a red PR gives the same reasons, and no unit runs twice", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a - b;\n",
      );
      write(
        r,
        "packages/one/src/subtract.test.ts",
        'import { expect, it } from "vitest";\n\nit("another", () => {\n  expect(1).toBe(1);\n});\n',
      );
      write(
        r,
        "scripts/hello.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("bye", () => {\n  assert.equal(1, 2);\n});\n',
      );
    });
    const [whole, { runs, joined }] = await Promise.all([runCommand(repo), inParts(repo, null)]);
    assert.equal(whole.code, 1, count(whole));
    assert.equal(joined.code, 1, count(joined));
    assert.deepEqual(summary(joined.output), summary(whole.output));
    // What each part ran, with its phase: `name | phase`.
    const units = runs.flatMap((r) => {
      let phase = "";
      return r.output.split("\n").flatMap((l) => {
        phase = /^== (.*) \(\d+ s\)$/.exec(l)?.[1] ?? phase;
        const unit = /^ {2}(\S.*): \d+ s$/.exec(l)?.[1];
        return unit === undefined ? [] : [`${unit} | ${phase}`];
      });
    });
    assert.ok(
      units.some((u) => /^packages\/one 2\/\d+ /.test(u)),
      "no slice was run",
    );
    for (const unit of new Set(units)) {
      // Two runs go under `node:test`: the PR's file and main's.
      const most = unit.endsWith("| node:test") ? 2 : 1;
      assert.ok(units.filter((u) => u === unit).length <= most, `${unit} ran too many times`);
    }
  });

  it("the repeats against main and under load are handed out, and are judged the same", async () => {
    const [whole, { runs, joined }] = await Promise.all([
      runCommand(prWithEverything(), { env: { ...env, ...markedLoad() } }),
      inParts(prWithEverything(), null, { inPart: markedLoad }),
    ]);
    red(whole, /A new or changed test also passes with main's code/);
    assert.match(whole.output, /fails with the machine loaded/);
    assert.match(whole.output, /left files:\n\s+\?\? leftover\.txt/);
    const reasons = (r) =>
      summary(r.output).filter((l) => /^ {2}\* |Under load|Figures|No leftovers/.test(l));
    assert.deepEqual(reasons(joined), reasons(whole), count(joined));
    // Each new file is under load in some part, in one only.
    const shares = runs.map(
      (r) => /machine loaded \(\d+ s\)\n([\s\S]*?)\n\n==/.exec(r.output)?.[1],
    );
    const ofNode = shares.filter((text) => /^ {2}scripts\/leaves\.test\.mjs: /m.test(text));
    assert.equal(ofNode.length, 1, shares.join("\n---\n"));
  });

  it("a part that could not load its machine is red when joined", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/new.test.ts",
        'import { expect, it } from "vitest";\n\nit("new", () => {\n  expect(1).toBe(1);\n});\n',
      ),
    );
    const { joined } = await inParts(repo, null, {
      inPart: () => ({ COMPUERTA_QUEMADOR: join(folder, "no-existe.mjs") }),
    });
    red(joined, /Could not load the machine, so nothing was tested under load/);
  });

  it("a part without one of its services is red when it runs, and leaves nothing to join", async () => {
    const repo = buildPr((r) => write(r, "NOTES.md", "hello\n"));
    const target = join(folder, `partes-${counter++}`);
    const part = await runCommand(repo, {
      env: { ...env, TEST_REDIS_URL: "redis://127.0.0.1:1" },
      extra: ["--parte", "1/1", "--dejar-en", target],
    });
    red(part, /Service redis does not answer/);
    assert.equal(existsSync(target), false);
  });

  it("a green PR is green", async () => {
    const repo = buildPr((r) => write(r, "NOTES.md", "hello\n"));
    const [whole, { joined }] = await Promise.all([runCommand(repo), inParts(repo, null)]);
    assert.equal(whole.code, 0, count(whole));
    assert.equal(joined.code, 0, count(joined));
    assert.deepEqual(summary(joined.output), summary(whole.output));
  });

  it("without the results of one part it is not green", async () => {
    const repo = buildPr((r) => write(r, "NOTES.md", "hello\n"));
    const { joined } = await inParts(repo, null, { missing: 2 });
    assert.equal(joined.code, 2, count(joined));
    assert.match(joined.output, /No part left the result of/);
    assert.doesNotMatch(joined.output, /GATE RESULT: GREEN/);
  });
});
