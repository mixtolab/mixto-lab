/**
 * `ownText` gives an equal text that does not retain the chunk it came from (ADR 0181). What is
 * looked at is memory, not time. The data is made up.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { ownText, SLICED_MIN_CHARS } from "./own-text";

setFlagsFromString("--expose-gc");
const collect: unknown = runInNewContext("gc");
if (typeof collect !== "function") throw new Error("The garbage collector is not exposed");
const gc = (): void => {
  collect();
  collect();
};

const CHUNKS = 200;
const CHUNK_CHARS = 64 * 1024;

/** A flat chunk, different from the others. */
const chunkOf = (index: number): string =>
  Buffer.from(`${index}:${"abcdefghij".repeat(CHUNK_CHARS / 10)}`, "latin1").toString("latin1");

/**
 * What keeping a piece of `length` characters of each of `CHUNKS` chunks and releasing the chunks
 * retains in the heap. `copy` is what is done with the piece before keeping it.
 */
function retainedBy(length: number, copy: (piece: string) => string): number {
  gc();
  const before = process.memoryUsage().heapUsed;
  const kept: string[] = [];
  for (let index = 0; index < CHUNKS; index += 1) {
    kept.push(copy(chunkOf(index).slice(100, 100 + length)));
  }
  gc();
  const bytes = process.memoryUsage().heapUsed - before;
  expect(kept).toHaveLength(CHUNKS);
  return bytes;
}

const ALL_CHUNKS_BYTES = CHUNKS * CHUNK_CHARS;
const same = (piece: string): string => piece;

describe("ownText", () => {
  it("un pedazo de 13 caracteres o más retiene su trozo, y una copia no", () => {
    // If this count changed, V8 moved the length from which it cuts as a view (`SLICED_MIN_CHARS`).
    expect(retainedBy(SLICED_MIN_CHARS, same)).toBeGreaterThan(ALL_CHUNKS_BYTES / 2);
    expect(retainedBy(SLICED_MIN_CHARS, ownText)).toBeLessThan(ALL_CHUNKS_BYTES / 20);
  });

  it("un pedazo más corto que ese largo no retiene su trozo, así que no hace falta copiarlo", () => {
    expect(retainedBy(SLICED_MIN_CHARS - 1, same)).toBeLessThan(ALL_CHUNKS_BYTES / 20);
  });

  it("la copia es el mismo texto, con cualquier contenido", () => {
    const samples = [
      "",
      "corto",
      "un texto largo, con acentos: canción, año, pingüino",
      "emoji 😀 de dos mitades, seguido de más texto",
      // Lone pair halves: they are not well-formed text and the copy does not change them.
      `mitad suelta \ud83d al medio de un texto largo ${"x".repeat(20)}`,
      `mitad suelta al final de un texto largo ${"x".repeat(20)}\ude00`,
      `con "comillas", barra \\, salto\n y tabulación\t, y un control \u0001 ${"x".repeat(20)}`,
      `nulo \u0000 adentro de un texto largo ${"x".repeat(20)}`,
      "x".repeat(100_000),
    ];
    for (const text of samples) {
      const copy = ownText(text);
      expect(copy).toBe(text);
      expect(copy.length).toBe(text.length);
      expect([...copy].map((char) => char.codePointAt(0))).toEqual(
        [...text].map((char) => char.codePointAt(0)),
      );
    }
  });

  it("un texto latino queda de un byte por letra, como el que cuenta resultMemoryBytes", () => {
    const COPIES = 2_000;
    const LETTERS = 5_000;
    gc();
    const before = process.memoryUsage().heapUsed;
    const kept = Array.from({ length: COPIES }, (_, i) => ownText(`${"a".repeat(LETTERS)}${i}`));
    gc();
    const bytes = process.memoryUsage().heapUsed - before;
    expect(kept).toHaveLength(COPIES);
    // At one byte per letter it is 10 MB; at two, 20.
    expect(bytes).toBeLessThan(COPIES * LETTERS * 1.2);
  });
});
