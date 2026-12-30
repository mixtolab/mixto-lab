// The test gate from start to end: what a test leaves behind (its pieces are in `compuerta-k3.test.mjs`),
// and the gate in several machines (ADR 0301; its pieces are in `compuerta-reparto.test.mjs`).
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { SERVICIOS as REQUIRED } from "./compuerta/servicios.mjs";
import {
  block,
  buildPr,
  count,
  folder,
  green,
  mainPg,
  next,
  red,
  runCommand,
  write,
} from "./compuerta/testing/gate.mjs";

// A main that declares `pg`: with it the gate looks at the databases (the tests' snapshot is fake).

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
    const pids = join(folder, `sueltos-${next()}.txt`);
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
    const pids = join(folder, `sueltos-${next()}.txt`);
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
    const script = join(folder, `foto-${next()}.mjs`);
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
    const docker = join(folder, `docker-${next()}`);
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
    const silent = join(folder, `mudo-${next()}.mjs`);
    writeFileSync(silent, 'import { createServer } from "node:net";\ncreateServer().listen(0);\n');
    const fail = join(folder, `falla-${next()}`);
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
    const target = join(folder, `partes-${next()}`);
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
    const mark = join(folder, `marca-${next()}`);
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
    const target = join(folder, `partes-${next()}`);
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
