/**
 * The shape memory fits in the size (ADR 0175, «Tercera ronda» and «Cuarta ronda»). It runs the
 * measurement script (`shape-measure.ts --hilo --talla=<size> --cola`) in a separate process, with
 * the heaviest shape the document admits over the largest factory result (100,000 rows, some 50
 * MiB, each text its own), in as many threads at once as the size has and with its per-thread cap,
 * and with the queue full: other rows waiting up to the size's cap of rows in progress. It fails if
 * the process passes the memory that belongs to shapes in that size, or if a thread does not finish
 * well.
 *
 * What is looked at is memory, not time: the script's timer warning does not count here (with the
 * machine loaded it may pass its cap without memory changing). The data is made up.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APP_SERVER_MEMORY_MB, SIZE_MACHINES, SIZE_NAMES, type SizeName } from "@mixto/core";
import { describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./shape-measure.ts", import.meta.url));
const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm")).href;
/** Extra letters on each row: it takes the result to almost 50 MiB, the factory byte cap. */
const WIDEST_PAD = 430;
const PREFIX = "medida: ";

interface Summary {
  threads: number;
  memoryMb: number;
  rssMb: number;
  budgetMb: number;
  outOfMemory: number;
  crashed: number;
  rowsWeightMb: number;
  queueMb: number | null;
  jsonMb: number;
  threadHeapMb: number;
  tableMb: number;
}

function isSummary(value: unknown): value is Summary {
  return (
    typeof value === "object" &&
    value !== null &&
    [
      "threads",
      "memoryMb",
      "rssMb",
      "budgetMb",
      "outOfMemory",
      "crashed",
      "rowsWeightMb",
      "jsonMb",
      "threadHeapMb",
      "tableMb",
    ].every((key) => typeof Reflect.get(value, key) === "number")
  );
}

function measure(size: SizeName, extra: readonly string[] = ["--cola"]): Summary {
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      loader,
      SCRIPT,
      "Etc/GMT+3",
      "--hilo",
      `--talla=${size}`,
      `--relleno=${WIDEST_PAD}`,
      ...extra,
    ],
    { encoding: "utf8", maxBuffer: 1024 * 1024 },
  );
  const line = run.stdout
    .split("\n")
    .reverse()
    .find((text) => text.startsWith(PREFIX));
  if (line === undefined) {
    throw new Error(`The measure did not finish (${run.status}): ${run.stderr.slice(-2000)}`);
  }
  const summary: unknown = JSON.parse(line.slice(PREFIX.length));
  if (!isSummary(summary)) throw new Error(`The measure printed something unknown: ${line}`);
  return summary;
}

// One measurement per different machine: two sizes with the same machine measure the same (the
// first).
const machines = SIZE_NAMES.filter(
  (size, at) =>
    SIZE_NAMES.findIndex(
      (other) => JSON.stringify(SIZE_MACHINES[other]) === JSON.stringify(SIZE_MACHINES[size]),
    ) === at,
);

describe("la memoria de las formas cabe en cada talla", () => {
  for (const size of machines) {
    it(`talla ${size}: la forma más pesada, en todos sus hilos a la vez y con la cola llena, queda dentro del presupuesto`, () => {
      const machine = SIZE_MACHINES[size];
      const summary = measure(size);
      expect(summary).toMatchObject({
        threads: machine.shapeWorkers,
        memoryMb: machine.shapeWorkerMemoryMb,
        budgetMb: machine.appMemoryMb - APP_SERVER_MEMORY_MB,
        queueMb: machine.shapeRowsMb,
        // The shape fit in its thread: with the factory caps the memory one is not reached.
        outOfMemory: 0,
        crashed: 0,
      });
      // The queue was full: the process rows weighed almost the whole cap (at most a batch of a
      // thousand rows less).
      expect(summary.rowsWeightMb).toBeGreaterThan(machine.shapeRowsMb - 2);
      expect(summary.rowsWeightMb).toBeLessThanOrEqual(machine.shapeRowsMb);
      expect(summary.rssMb).toBeLessThanOrEqual(summary.budgetMb);
    }, 180_000);
  }
});

/**
 * The rule of ADR 0189: what the heaviest shape uses per byte of its rows does not go up again. The
 * rows are the same as above (100,000, some 50 MiB in JSON, each text its own), in two variants: the
 * usual one and `textos-distintos`, with a different `producto` on each row, in which the table
 * dictionary saves nothing. Each target goes red if the rows travel as before (`--viaje=filas`), except
 * that of the process with distinct texts (see below).
 *
 * - **The thread**, which does not depend on the machine load: the worst case fits in a thread whose
 *   cap is
 *   `thread` times the MiB of JSON of its rows. It needs 136 MiB (2.7 times) and 184 with distinct
 *   texts (3.7); with the previous rows, 208 (4.2).
 * - **The copy**: what the thread adds on copying, before applying the shape (what its heap grew and
 *   the table, which is outside the heap), is at most `copy` times. It measures up to 0.6 and 1.4 times; with the
 *   previous rows, 3.7 (the clone in the thread heap). What the code takes does not count.
 * - **The process**, with the factory values of the small one and no queue: at most `process` times.
 *   It measures 11.5 to 11.6 and, with distinct texts, 12.2 to 12.8; with the previous rows, 12.7 to 13.6.
 *   With distinct texts the target does not separate the two ways of travelling (the margin for the loaded
 *   machine eats the difference): there it takes care that it does not rise from today's.
 *
 * The three targets go per variant in `VARIANT_RULES`, with the MiB of JSON the rule assumes.
 */
const VARIANT_RULES = [
  { variant: "completo", jsonMb: 49.8, thread: 3, copy: 2, process: 12.5 },
  { variant: "textos-distintos", jsonMb: 49.9, thread: 4, copy: 2, process: 13.5 },
] as const;

describe("la memoria por byte de filas no vuelve a subir", () => {
  for (const rule of VARIANT_RULES) {
    const variant = `--variante=${rule.variant}`;
    it(`${rule.variant}: la forma más pesada cabe en un hilo de ${rule.thread} veces sus filas`, () => {
      const memoryMb = Math.floor(rule.thread * rule.jsonMb);
      const summary = measure("small", [`--memoria=${memoryMb}`, variant]);
      expect(summary.jsonMb).toBe(rule.jsonMb);
      expect(summary).toMatchObject({ memoryMb, outOfMemory: 0, crashed: 0 });
    }, 180_000);

    it(`${rule.variant}: lo que el hilo tiene recién copiado es a lo más ${rule.copy} veces sus filas`, () => {
      const summary = measure("small", ["--hasta=copia", variant]);
      expect(summary.jsonMb).toBe(rule.jsonMb);
      expect(summary).toMatchObject({ outOfMemory: 0, crashed: 0 });
      expect((summary.threadHeapMb + summary.tableMb) / summary.jsonMb).toBeLessThanOrEqual(
        rule.copy,
      );
    }, 180_000);

    it(`${rule.variant}: con la talla chica, el proceso suma a lo más ${rule.process} veces sus filas`, () => {
      const summary = measure("small", [variant]);
      expect(summary.jsonMb).toBe(rule.jsonMb);
      expect(summary).toMatchObject({
        memoryMb: SIZE_MACHINES.small.shapeWorkerMemoryMb,
        outOfMemory: 0,
        crashed: 0,
      });
      expect(summary.rssMb / summary.jsonMb).toBeLessThanOrEqual(rule.process);
    }, 180_000);
  }
});
