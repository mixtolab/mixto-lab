import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  APP_SERVER_MEMORY_MB,
  SIZE_MACHINES,
  SIZE_NAMES,
  SIZE_TARGETS,
  type SizeMachine,
  type SizeTarget,
} from "./size-targets";

/** Fila de la tabla del documento para cada medida. */
const ROWS: Record<keyof SizeTarget, string> = {
  concurrentUsers: "Personas a la vez",
  pages: "Páginas",
  rowsPerQuery: "Filas por consulta",
  schedulesPerHour: "Programaciones por hora",
  ownStoreGb: "Almacén propio (GB)",
};

const DOC = new URL("../../../docs/metas-de-tamano.md", import.meta.url);

/** Lee una tabla de tres tallas del documento, por su título: medida → [chica, mediana, grande]. */
function documentTable(text: string, title = "## Las tres tallas"): Map<string, number[]> {
  const section = text.split(title)[1]?.split("\n## ")[0] ?? "";
  const table = new Map<string, number[]>();
  for (const line of section.split("\n")) {
    const cells = line
      .split("|")
      .map((c) => c.trim())
      .filter((c) => c !== "");
    if (cells.length !== 4 || ["Medida", "Memoria"].includes(cells[0] ?? "")) continue;
    if (cells[0]?.startsWith("---")) continue;
    const [name, ...values] = cells;
    if (name)
      table.set(
        name,
        values.map((v) => Number(v.replace(/\s/g, ""))),
      );
  }
  return table;
}

describe("metas de tamaño", () => {
  it("las tres tallas tienen las cinco medidas, en enteros positivos", () => {
    for (const size of SIZE_NAMES) {
      const target = SIZE_TARGETS[size];
      expect(Object.keys(target).sort()).toEqual(Object.keys(ROWS).sort());
      for (const value of Object.values(target)) {
        expect(Number.isInteger(value) && value > 0).toBe(true);
      }
    }
  });

  it("cada talla es más grande que la anterior en todas las medidas", () => {
    for (const key of Object.keys(ROWS) as (keyof SizeTarget)[]) {
      const [small, medium, large] = SIZE_NAMES.map((s) => SIZE_TARGETS[s][key]);
      expect(small, key).toBeLessThan(medium ?? 0);
      expect(medium, key).toBeLessThan(large ?? 0);
    }
  });

  it("el documento dice exactamente los mismos números", () => {
    const table = documentTable(readFileSync(DOC, "utf8"));
    expect([...table.keys()].sort()).toEqual(Object.values(ROWS).sort());
    for (const [key, row] of Object.entries(ROWS) as [keyof SizeTarget, string][]) {
      expect(table.get(row), row).toEqual(SIZE_NAMES.map((s) => SIZE_TARGETS[s][key]));
    }
  });

  it("no se pueden cambiar al correr", () => {
    expect(Object.isFrozen(SIZE_TARGETS)).toBe(true);
    for (const size of SIZE_NAMES) expect(Object.isFrozen(SIZE_TARGETS[size])).toBe(true);
  });
});

/** Fila de la tabla «La memoria de una instancia» para cada número de `SIZE_MACHINES`. */
const MACHINE_ROWS: Record<keyof SizeMachine, string> = {
  appMemoryMb: "Memoria de la app (MiB)",
  shapeWorkers: "Hilos de formas",
  shapeWorkerMemoryMb: "Memoria de cada hilo (MiB)",
  shapeRowsMb: "Filas de los pedidos en curso (MiB)",
};

describe("la memoria de una instancia", () => {
  it("el documento dice exactamente los mismos números", () => {
    const text = readFileSync(DOC, "utf8");
    const table = documentTable(text, "## La memoria de una instancia");
    expect([...table.keys()].sort()).toEqual(Object.values(MACHINE_ROWS).sort());
    for (const [key, row] of Object.entries(MACHINE_ROWS) as [keyof SizeMachine, string][]) {
      expect(table.get(row), row).toEqual(SIZE_NAMES.map((s) => SIZE_MACHINES[s][key]));
    }
    expect(text).toContain(`**De esa memoria, ${APP_SERVER_MEMORY_MB} MiB son del servidor`);
  });

  it("ninguna talla da a sus hilos y a las filas en curso, sumados, más memoria que la que le deja a las formas", () => {
    for (const size of SIZE_NAMES) {
      const machine = SIZE_MACHINES[size];
      expect(
        machine.shapeWorkers * machine.shapeWorkerMemoryMb + machine.shapeRowsMb,
        size,
      ).toBeLessThanOrEqual(machine.appMemoryMb - APP_SERVER_MEMORY_MB);
    }
  });

  it("no se pueden cambiar al correr", () => {
    expect(Object.isFrozen(SIZE_MACHINES)).toBe(true);
    for (const size of SIZE_NAMES) expect(Object.isFrozen(SIZE_MACHINES[size])).toBe(true);
  });
});
