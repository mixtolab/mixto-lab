// The loaded machine (K2, ADR 0139): one CPU process per core while the new or changed test files
// run.
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setting } from "./ejecutar.mjs";

const BURNER = join(dirname(fileURLToPath(import.meta.url)), "quemador.mjs");
/** How long to wait for all the load processes to be running. */
const STARTUP_TIMEOUT_MS = 30_000;

/**
 * Starts the load processes and waits for all of them to report they are running. If any of them
 * does not get there, kills the others and throws: without load nobody can say it ran under
 * load. Returns `{ howMany, intact(), stopLoad() }`; `intact()` says whether all are still alive.
 */
export async function startLoad({ env, timeoutMs = STARTUP_TIMEOUT_MS } = {}) {
  const howMany = Number(setting("COMPUERTA_QUEMADORES", String(availableParallelism())));
  if (!Number.isInteger(howMany) || howMany < 1) {
    throw new Error(`COMPUERTA_QUEMADORES is not a number of processes: ${howMany}`);
  }
  const script = setting("COMPUERTA_QUEMADOR", BURNER);
  const children = [];
  const stopLoad = () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  };
  const readyOnes = Array.from({ length: howMany }, () => {
    const child = spawn(process.execPath, [script], { env, stdio: ["pipe", "pipe", "ignore"] });
    children.push(child);
    child.stdin.on("error", () => {});
    return new Promise((resolve, reject) => {
      child.stdout.once("data", resolve);
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`a load process exited (${code})`)));
    });
  });
  let clock;
  const deadline = new Promise((_, reject) => {
    clock = setTimeout(
      () => reject(new Error(`the load did not start within ${timeoutMs / 1000} s`)),
      timeoutMs,
    );
  });
  try {
    await Promise.race([Promise.all(readyOnes), deadline]);
  } catch (error) {
    stopLoad();
    throw error;
  } finally {
    clearTimeout(clock);
  }
  return {
    howMany,
    pids: children.map((h) => h.pid),
    intact: () => children.every((h) => h.exitCode === null && h.signalCode === null),
    stopLoad,
  };
}
