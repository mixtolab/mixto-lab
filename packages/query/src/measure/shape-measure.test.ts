/**
 * La memoria de las formas cabe en la talla (ADR 0175, «Tercera ronda» y «Cuarta ronda»). Corre el
 * guion de medida (`shape-measure.ts --hilo --talla=<talla> --cola`) en un proceso aparte, con la
 * forma más pesada que el documento admite sobre el resultado más grande de fábrica (100.000 filas,
 * unos 50 MiB, cada texto suyo), en tantos hilos a la vez como tiene la talla y con su tope por
 * hilo, y con la cola llena: otras filas esperando hasta el tope de filas en curso de la talla.
 * Falla si el proceso pasa la memoria que le toca a las formas en esa talla, o si un hilo no
 * termina bien.
 *
 * Lo que se mira es memoria, no tiempo: el aviso del temporizador del guion no cuenta aquí (con la
 * máquina cargada puede pasar su tope sin que cambie la memoria). Los datos son inventados.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APP_SERVER_MEMORY_MB, SIZE_MACHINES, SIZE_NAMES, type SizeName } from "@mixto/core";
import { describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./shape-measure.ts", import.meta.url));
const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm")).href;
/** Letras de más en cada fila: lleva el resultado a casi 50 MiB, el tope de fábrica de bytes. */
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

// Una medida por máquina distinta: dos tallas con la misma máquina miden lo mismo (la primera).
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
        // La forma cupo en su hilo: con los topes de fábrica no se llega al de memoria.
        outOfMemory: 0,
        crashed: 0,
      });
      // La cola estaba llena: las filas del proceso pesaban casi todo el tope (a lo más una tanda
      // de mil filas menos).
      expect(summary.rowsWeightMb).toBeGreaterThan(machine.shapeRowsMb - 2);
      expect(summary.rowsWeightMb).toBeLessThanOrEqual(machine.shapeRowsMb);
      expect(summary.rssMb).toBeLessThanOrEqual(summary.budgetMb);
    }, 180_000);
  }
});

/**
 * La regla del ADR 0189: lo que la forma más pesada usa por cada byte de sus filas no
 * vuelve a subir. Las filas son las mismas de arriba (100.000, unos 50 MiB en JSON, cada texto suyo),
 * en dos variantes: la de siempre y `textos-distintos`, con un `producto` distinto en cada fila, en la
 * que el diccionario de la tabla no ahorra nada. Cada meta da rojo si las filas viajan como antes
 * (`--viaje=filas`), salvo la del proceso con textos distintos (ver abajo).
 *
 * - **El hilo**, que no depende de la carga de la máquina: el peor caso cabe en un hilo cuyo tope es
 *   `thread` veces los MiB de JSON de sus filas. Necesita 136 MiB (2,7 veces) y 184 con textos
 *   distintos (3,7); con las filas de antes, 208 (4,2).
 * - **La copia**: lo que el hilo suma al copiar, antes de aplicar la forma (lo que creció su montón y
 *   la tabla, que está fuera del montón), es a lo más `copy` veces. Mide hasta 0,6 y 1,4 veces; con las
 *   filas de antes, 3,7 (el clon en el montón del hilo). Lo que ocupa el código no cuenta.
 * - **El proceso**, con los valores de fábrica de la chica y sin cola: a lo más `process` veces.
 *   Mide 11,5 a 11,6 y, con textos distintos, 12,2 a 12,8; con las filas de antes, 12,7 a 13,6.
 *   Con textos distintos la meta no separa las dos maneras de viajar (el margen para la máquina
 *   cargada se come la diferencia): ahí cuida que no suba de lo de hoy.
 *
 * Las tres metas van por variante en `VARIANT_RULES`, con los MiB de JSON que la regla supone.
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
