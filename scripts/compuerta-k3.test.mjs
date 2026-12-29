// K3 of the gate (ADR 0139): no leftovers and no port outside its file. Single pieces; the
// end-to-end run is in `compuerta.test.mjs`.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runCommand, watchGroups } from "./compuerta/ejecutar.mjs";
import { WHERE_PORTS_GO, writesAPort } from "./compuerta/puertos.mjs";
import { readDatabaseSnapshot, readProcesses, SNAPSHOT_PREFIX } from "./compuerta/residuos.mjs";

describe("a written port", () => {
  it("is seen in its forms, and neither the free port nor one that is computed is seen", () => {
    // Built from parts: this test writes no port.
    const n = 4000 + 321;
    for (const line of [
      `fetch("http://localhost:${n}/x")`,
      `const url = "postgres://u:p@127.0.0.1:${n}/b";`,
      `createServer({ port: ${n} })`,
      `servidor.listen(${n}, "127.0.0.1");`,
      `export const FLOWS_SMTP_PORT = ${n};`,
      `env: { SMTP_PORT: "${n}" },`,
      `const port = ${n};`,
      `spawn("next", ["start", "--port", "${n}"]);`,
    ]) {
      assert.equal(writesAPort(line), true, line);
    }
    for (const line of [
      `servidor.listen(0, "127.0.0.1");`,
      "const url = `http://localhost:$" + "{port}/x`;",
      "const port = server.address().port;",
      `{ viewport: { width: ${n} } }`,
      `const reports = ${n};`,
      `const support = ${n};`,
    ]) {
      assert.equal(writesAPort(line), false, line);
    }
  });

  it("the file that may write them is the one the end-to-end tests' turn reads", () => {
    assert.equal(WHERE_PORTS_GO, "apps/web/e2e/env.ts");
  });
});

describe("what cannot be read is not taken as empty", () => {
  it("a process list with a line that is not from ps is an error", () => {
    assert.throws(
      () => readProcesses("  12 12 node a\nps: illegal option\n"),
      /I do not understand/,
    );
  });

  it("a database snapshot with no answer, with an error or incomplete is an error", () => {
    assert.throws(() => readDatabaseSnapshot(""), /in time/);
    assert.throws(
      () => readDatabaseSnapshot(`${SNAPSHOT_PREFIX}{"error":"no permission"}`),
      /no permission/,
    );
    assert.throws(
      () => readDatabaseSnapshot(`${SNAPSHOT_PREFIX}{"databases":[]}`),
      /does not carry/,
    );
  });
});

describe("the processes a command leaves", () => {
  it("notes the one still in its group when the command finishes", async () => {
    const folder = mkdtempSync(join(tmpdir(), "compuerta-k3-"));
    const script = join(folder, "deja.mjs");
    writeFileSync(
      script,
      'import { spawn } from "node:child_process";\n' +
        `const h = spawn(process.execPath, ["-e", 'require("node:net").createServer().listen(0)'], { stdio: "ignore" });\n` +
        "console.log(h.pid);\nh.unref();\n",
    );
    const watcher = watchGroups();
    let loose = null;
    try {
      const r = await runCommand(process.execPath, [script], { cwd: folder, env: process.env });
      loose = Number(r.output.trim());
      const { aliveOnes, errors } = watcher.stopLoad();
      assert.deepEqual(errors, []);
      assert.deepEqual(
        aliveOnes.map((v) => v.pid),
        [loose],
      );
    } finally {
      watcher.stopLoad();
      // It is a process this test started, and it is still alive: its number did not pass to another.
      if (loose !== null) process.kill(loose, "SIGKILL");
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
