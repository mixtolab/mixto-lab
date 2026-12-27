/**
 * Ningún archivo de pruebas de la app arranca un hilo compilando TypeScript (ADR 0263): esa
 * compilación caía dentro del plazo de la primera prueba que usaba el hilo, y de la que seguía a
 * cada hilo terminado. Con la carga de la compuerta pasaba los 5 s y la prueba se cortaba.
 *
 * La guarda mira el texto: un archivo que arranca hilos no puede nombrar el cargador de `tsx` entre
 * comillas. Los procesos hijos que sí lo usan están en archivos sin hilos.
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCES = fileURLToPath(new URL("../../", import.meta.url));
/** Las pruebas y lo que vive junto a ellas. */
const TEST_CODE = /\.test\.tsx?$|(^|\/)testing\/.*\.tsx?$/;
const STARTS_THREADS =
  /\bworkerOptions\b|\bexecArgv\b|\bnew Worker\(|\bShapeRunner\b|\bWorkerPool\b/;
/** El cargador entre comillas, solo o con una subruta. */
const NAMES_LOADER = /["']tsx(\/[\w-]+)*["']/;

const compilesInThread = (text: string) => STARTS_THREADS.test(text) && NAMES_LOADER.test(text);

/** El nombre del cargador, armado aquí para que este archivo no se delate solo. */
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
