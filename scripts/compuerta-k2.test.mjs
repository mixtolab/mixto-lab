// The pieces of K2 (ADR 0139): which lines depend on the clock, the load and their declarations. The
// whole gate is tested in `compuerta.test.mjs`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { startLoad } from "./compuerta/carga.mjs";
import { mask } from "./compuerta/codigo.mjs";
import { crossCheck, readDeclarations, useUnderLoadOnes } from "./compuerta/declaracion.mjs";
import { dependsOnClock } from "./compuerta/reloj.mjs";

const sort = (line) => dependsOnClock(line, mask(line));
const SLEEP_SQL = ["pg", "sleep"].join("_");

describe("which lines depend on the clock", () => {
  it("the waits and the measured times", () => {
    for (const line of [
      "await new Promise((r) => setTimeout(r, 150));",
      "setInterval(look, 10);",
      "await page.waitForTimeout(1300);",
      "await sleep(30);",
      "await delay (30);",
      'import { setTimeout as pause } from "node:timers/promises";',
      `await sql(\`select ${SLEEP_SQL}(2)\`);`,
      `const query = "select ${SLEEP_SQL}_for('1 s')";`,
    ]) {
      assert.equal(sort(line), "wait", line);
    }
    for (const line of [
      "const started = Date.now();",
      "expect(performance.now() - empezo).toBeLessThan(5_000);",
      "const t = process.hrtime.bigint();",
      "const ms = new Date().getTime() - started;",
    ]) {
      assert.equal(sort(line), "measured time", line);
    }
  });

  it("a limit, a comparison, a string or a comment do not count", () => {
    for (const line of [
      'it("slow", { timeout: 30_000 }, async () => {});',
      "expect(filas.length).toBeLessThan(10);",
      "await vi.waitFor(() => expect(ready).toBe(true));",
      "const notice = 'do not use setTimeout(r, 10) or Date.now()';",
      "// there used to be a sleep(30) and a Date.now()",
      `// ${SLEEP_SQL}(2) hung the test`,
      "const date = new Date(0).getTime();",
    ]) {
      assert.equal(sort(line), null, line);
    }
  });
});

describe("the load", () => {
  it("starts the processes asked for, stays whole while they live and on stopping it none is left", async () => {
    const load = await startLoad({ env: process.env });
    try {
      assert.equal(load.howMany, load.pids.length);
      assert.equal(load.intact(), true);
      process.kill(load.pids[0], "SIGKILL");
      await ended([load.pids[0]]);
      assert.equal(load.intact(), false);
    } finally {
      load.stopLoad();
    }
    await ended(load.pids);
    assert.deepEqual(load.pids.filter(aliveProcess), []);
  });

  it("if whoever started it dies with kill -9, the load processes end on their own", async () => {
    const folder = mkdtempSync(join(tmpdir(), "compuerta-carga-"));
    const script = join(folder, "padre.mjs");
    const moduleName = fileURLToPath(new URL("./compuerta/carga.mjs", import.meta.url));
    writeFileSync(
      script,
      `import { startLoad } from ${JSON.stringify(moduleName)};
const load = await startLoad({ env: process.env });
console.log(JSON.stringify(load.pids));
process.stdin.resume();
`,
    );
    const parent = spawn(process.execPath, [script], {
      env: { ...process.env, COMPUERTA_QUEMADORES: "2" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    try {
      const pids = await new Promise((resolve, reject) => {
        parent.stdout.once("data", (t) => resolve(JSON.parse(String(t))));
        parent.once("exit", () => reject(new Error("the parent exited before telling")));
      });
      assert.equal(pids.length, 2);
      assert.deepEqual(pids.filter(aliveProcess), pids);
      parent.kill("SIGKILL");
      await ended(pids);
      assert.deepEqual(pids.filter(aliveProcess), []);
    } finally {
      parent.kill("SIGKILL");
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("a load process that does not start is an error, not a run without load", async () => {
    // The setting is named through a variable: it is not a dependency of the turbo tasks.
    const setting = "COMPUERTA_QUEMADOR";
    const before = process.env[setting];
    process.env[setting] = join(tmpdir(), "no-existe-quemador.mjs");
    try {
      await assert.rejects(startLoad({ env: process.env }), /a load process exited/);
    } finally {
      if (before === undefined) delete process.env[setting];
      else process.env[setting] = before;
    }
  });
});

function aliveProcess(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits for the processes to end; if they do not, the caller's assertion says so. */
async function ended(pids) {
  for (let turn = 0; turn < 500 && pids.some(aliveProcess); turn += 1) {
    await new Promise((r) => setImmediate(() => setTimeout(r, 20)));
  }
}

describe("the declarations of a failure under load", () => {
  const text = (...lines) => `\`\`\`compuerta\n${lines.join("\n")}\n\`\`\`\n`;

  it("hold even if the test passes this time, if what they name ran under load", () => {
    const { declarations } = readDeclarations(
      text(
        "falla-con-carga: a.test.ts :: one | waits for a real answer",
        "falla-con-carga-archivo: b.test.ts | measures a real time",
        "falla-con-carga: c.test.ts :: did not run | waits for a real answer",
      ),
    );
    useUnderLoadOnes(declarations, {
      tests: new Set(["a.test.ts :: one"]),
      files: new Set(["a.test.ts", "b.test.ts"]),
    });
    const { unused } = crossCheck([], declarations);
    assert.equal(unused.length, 1);
    assert.match(unused[0], /c\.test\.ts :: did not run/);
  });

  it("another kind of declaration with no use is still an error even if its file ran", () => {
    const { declarations } = readDeclarations(text("reloj: a.test.ts | a long reason"));
    useUnderLoadOnes(declarations, { tests: new Set(), files: new Set(["a.test.ts"]) });
    assert.equal(crossCheck([], declarations).unused.length, 1);
  });
});
