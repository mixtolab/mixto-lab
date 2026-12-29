// The walks' ports (ADR 0235): each run takes its own, two at once
// do not step on each other and what it launches dies with it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { describe, it } from "node:test";
import { GUARDIA as WATCHDOG } from "../apps/web/e2e/lanzar.ts";
import {
  VARIABLE_DE_PUERTOS as PORTS_VARIABLE,
  reservarPuertos as reservePorts,
  puertosDeLaCorrida as runPorts,
} from "../apps/web/e2e/puertos.ts";
import { withoutComments } from "./compuerta/estatica.mjs";
import { writesAPort } from "./compuerta/puertos.mjs";

const MODULE = new URL("../apps/web/e2e/puertos.ts", import.meta.url).href;
const names = (howMany) => Array.from({ length: howMany }, (_, i) => `n${i}`);

/** Another run: a process that takes its ports among `candidates` and holds them until it dies. */
async function run(howMany, candidates) {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { reservarPuertos: reservePorts } = await import(${JSON.stringify(MODULE)});
       try {
         const { puertos: ports } = await reservePorts(${JSON.stringify(names(howMany))}, ${JSON.stringify(candidates)});
         console.log(JSON.stringify(Object.values(ports)));
       } catch (error) {
         console.log(JSON.stringify(error.message));
       }
       process.stdin.resume();`,
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const [line] = await once(createInterface({ input: child.stdout }), "line");
  const close = async (handshake = "SIGKILL") => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill(handshake);
    await exited;
  };
  return { given: JSON.parse(line), close };
}

/** Six numbers that are free now, so that two runs have to compete for them. */
async function sixFree() {
  const { puertos: ports, liberar: release } = await reservePorts(names(6));
  await release();
  return Object.values(ports);
}

describe("the ports of a run", () => {
  it("two runs at once do not pick the same one, even if nobody listens on them yet", async () => {
    const candidates = await sixFree();
    const [first, second] = await Promise.all([run(3, candidates), run(3, candidates)]);
    try {
      // Either each took three, or one was left without enough; never a repeated one.
      const givenPorts = [first.given, second.given].filter(Array.isArray).flat();
      assert.equal(new Set(givenPorts).size, givenPorts.length);
      assert.ok(givenPorts.length >= 3);
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  });

  it("those of a live run are not given, and those of one that died without notice are given again", async () => {
    const candidates = await sixFree();
    const alive = await run(6, candidates);
    try {
      await assert.rejects(reservePorts(["a"], candidates), /no hay 1 puertos libres/);
    } finally {
      await alive.close("SIGKILL");
    }
    const { puertos: ports, liberar: release } = await reservePorts(names(6), candidates);
    assert.deepEqual(Object.values(ports), candidates);
    await release();
  });

  it("skips the one another program already uses, whether it listens on one address or on all", async () => {
    for (const address of ["127.0.0.1", "0.0.0.0"]) {
      const [busy, free] = await sixFree();
      const other = createServer();
      await new Promise((resolve) => other.listen(busy, address, resolve));
      try {
        const { puertos: ports, liberar: release } = await reservePorts(["a"], [busy, free]);
        assert.equal(ports.a, free, address);
        await release();
      } finally {
        await new Promise((resolve) => other.close(resolve));
      }
    }
  });

  it("they stay in the environment for the processes the run launches", async () => {
    const before = process.env[PORTS_VARIABLE];
    delete process.env[PORTS_VARIABLE];
    try {
      const firstOnes = await runPorts(["a", "b"]);
      assert.deepEqual(await runPorts(["a", "b"]), firstOnes);
      await assert.rejects(runPorts(["c"]), /quítala/);
    } finally {
      if (before === undefined) delete process.env[PORTS_VARIABLE];
      else process.env[PORTS_VARIABLE] = before;
    }
  });

  it("env.ts writes none", () => {
    const source = readFileSync(new URL("../apps/web/e2e/env.ts", import.meta.url), "utf8");
    const written = withoutComments(source).split("\n").filter(writesAPort);
    // What is left written is Postgres's factory address, which is not the walks'.
    assert.deepEqual(
      written.filter((line) => !line.includes("postgres://")),
      [],
    );
  });
});

describe("the app the walks launch", () => {
  it("dies if whoever launched it is killed without notice", async () => {
    // The parent launches a child that would not exit on its own, with the watchdog, and says its process number.
    const child = `process.stdout.write("ready\\n"); setInterval(() => {}, 1000);`;
    const parent = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { spawn } from "node:child_process";
         spawn(process.execPath, ["--import", ${JSON.stringify(WATCHDOG)}, "-e", ${JSON.stringify(child)}], {
           stdio: ["ignore", "inherit", "inherit", "ipc"],
         });`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    // Parent and child hold the output: it closes once neither is left.
    const closed = once(parent.stdout, "end");
    await once(createInterface({ input: parent.stdout }), "line");
    parent.kill("SIGKILL");
    await closed;
  });
});
