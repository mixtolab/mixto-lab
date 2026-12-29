/**
 * No app test file starts a thread compiling TypeScript (ADR 0263): that compilation fell inside
 * the deadline of the first test that used the thread, and of the one that followed each ended
 * thread. With the test gate load it passed 5 s and the test was cut.
 *
 * The guard looks at the text: a file that starts threads cannot name the `tsx` loader between
 * quotes. The child processes that do use it are in files without threads.
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCES = fileURLToPath(new URL("../../", import.meta.url));
/** The tests and what lives next to them. */
const TEST_CODE = /\.test\.tsx?$|(^|\/)testing\/.*\.tsx?$/;
const STARTS_THREADS =
  /\bworkerOptions\b|\bexecArgv\b|\bnew Worker\(|\bShapeRunner\b|\bWorkerPool\b/;
/** The loader between quotes, alone or with a subpath. */
const NAMES_LOADER = /["']tsx(\/[\w-]+)*["']/;

const compilesInThread = (text: string) => STARTS_THREADS.test(text) && NAMES_LOADER.test(text);

/** The name of the loader, assembled here so that this file does not give itself away. */
const TSX = ["t", "s", "x"].join("");

describe("los hilos de las pruebas", () => {
  it("la guarda ve las formas de pasarle el cargador a un hilo, y no un proceso hijo", () => {
    for (const thread of [
      `new Worker(file, { execArgv: ["--import", "${TSX}"] })`,
      `workerOptions: { execArgv: ["--import", require.resolve("${TSX}/esm")] }`,
      `const loader = resolve('${TSX}'); new ShapeRunner({ loader })`,
      `import { register } from "${TSX}/esm/api"; new WorkerPool(options)`,
    ]) {
      expect(compilesInThread(thread), thread).toBe(true);
    }
    expect(compilesInThread(`spawn(process.execPath, ["--import", "${TSX}", script])`)).toBe(false);
  });

  it("parten compilados: ninguna prueba les pasa el cargador de TypeScript", async () => {
    const files = (await readdir(SOURCES, { recursive: true })).filter((file) =>
      TEST_CODE.test(file),
    );
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      if (compilesInThread(await readFile(`${SOURCES}${file}`, "utf8"))) offenders.push(file);
    }
    expect(offenders, "Use compiledWorker (server/testing/compiled-worker.ts)").toEqual([]);
  });
});
