/**
 * El tope de memoria de un hilo con un proceso que arrancó con el suyo (ADR 0231). Corre en otro
 * proceso, porque el argumento se lee al arrancar.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const HELPER = new URL("./worker-heap.ts", import.meta.url).href;

/** El tope en MB que ve un hilo de 64 MB, en un proceso arrancado con `flag`. */
async function threadLimit(flag: string, honor: boolean): Promise<number> {
  const script = `
    const { Worker } = await import("node:worker_threads");
    const { honorThreadMemoryLimits } = await import(${JSON.stringify(HELPER)});
    if (${honor}) honorThreadMemoryLimits();
    const worker = new Worker(
      'process.getBuiltinModule("node:worker_threads").parentPort.postMessage(process.getBuiltinModule("node:v8").getHeapStatistics().heap_size_limit)',
      { eval: true, resourceLimits: { maxOldGenerationSizeMb: 64 } },
    );
    worker.on("message", (bytes) => console.log(Math.round(bytes / 1048576)));
  `;
  const { stdout } = await run(process.execPath, [flag, "--input-type=module", "-e", script], {
    env: { ...process.env, NODE_OPTIONS: "" },
  });
  return Number(stdout.trim());
}

describe("el tope de memoria de un hilo", () => {
  it.each(["--max-old-space-size=2048", "--max-heap-size=2048"])(
    "vale aunque el proceso arranque con %s",
    async (flag) => {
      // Sin esto el hilo se queda con la cifra del proceso: es lo que se arregla.
      expect(await threadLimit(flag, false)).toBeGreaterThanOrEqual(2048);
      expect(await threadLimit(flag, true)).toBeLessThan(512);
    },
    30_000,
  );
});
