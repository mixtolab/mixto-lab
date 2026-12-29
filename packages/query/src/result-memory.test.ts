/**
 * `resultMemoryBytes` is a ceiling: with rows of each shape, the count does not fall below what
 * they take in the heap (ADR 0175, «Cambios de la revisión (tercera)»). What is looked at is
 * memory, not time: each case cleans the heap before and after building its rows and compares the
 * difference. The data is made up.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { JsonValue, Row } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import { resultMemoryBytes } from "./result-memory";

setFlagsFromString("--expose-gc");
const collect: unknown = runInNewContext("gc");
if (typeof collect !== "function") throw new Error("The garbage collector is not exposed");
const gc = (): void => {
  collect();
  collect();
};

/** What `count` rows built with `make` take in the heap, and the count of those rows. */
function weigh(count: number, make: (i: number) => Row): { real: number; counted: number } {
  gc();
  const before = process.memoryUsage().heapUsed;
  const rows = Array.from({ length: count }, (_, i) => make(i));
  gc();
  const real = process.memoryUsage().heapUsed - before;
  return { real, counted: resultMemoryBytes({ rows }) };
}

/** An own text, like those a source or the cache decodes. */
const own = (text: string): string => Buffer.from(text, "latin1").toString("latin1");

/**
 * A row built with `push`, as a reader that does not know how many columns are coming builds it.
 */
const pushed = (values: readonly Row[number][]): Row => {
  const row: Row[number][] = [];
  for (const value of values) row.push(value);
  return row;
};

const CASES: readonly [string, number, (i: number) => Row][] = [
  ["textos propios y números", 20_000, (i) => [own(`Tienda ${i}`), own(`Producto ${i}`), i / 7, i]],
  ["textos que no son ASCII", 20_000, (i) => [own(`Año ${i}`) + "€", `ñandú ${i}`]],
  ["una fila con un entero, armada con push", 20_000, (i) => pushed([i])],
  ["una fila de tres nulos, armada con push", 20_000, () => pushed([null, null, null])],
  ["una fila de 60 nulos, armada con push", 5_000, () => pushed(Array(60).fill(null))],
  [
    "un json de arreglos anidados",
    5_000,
    () => [JSON.parse(`${"[".repeat(50)}0${"]".repeat(50)}`)],
  ],
  ["un json de objetos vacíos", 5_000, () => [JSON.parse(`[${Array(40).fill("{}").join(",")}]`)]],
  ["un json con claves que no se repiten", 5_000, (i) => [JSON.parse(`{"k${i}":0}`)]],
  [
    "un json con muchas claves",
    50,
    () => [JSON.parse(`{${Array.from({ length: 2000 }, (_, j) => `"k${j}":1.5`).join(",")}}`)],
  ],
];

describe("resultMemoryBytes queda por encima de lo que ocupan las filas", () => {
  for (const [name, count, make] of CASES) {
    it(name, () => {
      const { real, counted } = weigh(count, make);
      expect(real).toBeGreaterThan(0);
      expect(counted).toBeGreaterThanOrEqual(real);
    });
  }

  it("un json muy hondo se cuenta sin agotar la pila", () => {
    const deep: JsonValue = JSON.parse(`${"[".repeat(100_000)}${"]".repeat(100_000)}`);
    expect(resultMemoryBytes({ rows: [[deep]] })).toBeGreaterThan(100_000 * 48);
  });
});
