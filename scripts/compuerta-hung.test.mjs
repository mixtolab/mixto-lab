// The test gate from start to end (ADR 0119): what is cut, hangs or leaves no report.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { howItEnded, newNotice, runCommand as runOrder } from "./compuerta/ejecutar.mjs";
import { collectTrace } from "./compuerta/rastro.mjs";
import {
  BY_NOTICE,
  block,
  buildPr,
  count,
  folder,
  git,
  green,
  HANG,
  hang,
  next,
  ROOT,
  red,
  runCommand,
  waitForDeath,
  write,
} from "./compuerta/testing/gate.mjs";

describe("the rules, one by one", { concurrency: 4 }, () => {
  it("cutting the gate halfway leaves no processes running and no trees in the temporary folder", {
    timeout: 150_000,
  }, async () => {
    const temporaryFolder = join(folder, `tmp-corte-${next()}`);
    mkdirSync(temporaryFolder);
    const testPid = join(folder, `hung-${next()}.txt`);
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
    const testPid = join(folder, `hung-${next()}.txt`);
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
    const marker = join(folder, `marca-${next()}`);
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
    const fake = join(folder, `vitest-list-${next()}.sh`);
    const real = join(ROOT, "node_modules/.bin/vitest");
    writeFileSync(
      fake,
      `#!/bin/sh\ncase "$PWD $*" in\n  */packages/one\\ *__ninguna_prueba*)\n    [ -n "$COMPUERTA_AVISO" ] || exit 3\n    : > "$COMPUERTA_AVISO"\n    exec sleep 9${next()}0000;;\nesac\nexec "${real}" "$@"\n`,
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
    const fake = join(folder, `vitest-colgado-${next()}.sh`);
    writeFileSync(fake, `#!/bin/sh\nexec sleep 8${next()}0000\n`, { mode: 0o755 });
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
      COMPUERTA_RASTROS: join(folder, `rastros-ps-${next()}`),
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
