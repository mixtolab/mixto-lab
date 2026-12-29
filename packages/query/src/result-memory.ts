/**
 * How much memory the rows of a result take up at most on V8's heap, in bytes (ADR 0175, «Cuarta
 * ronda» and «Cambios de la revisión (tercera)»). It is what a shape request weighs while it is in
 * the thread pool: its rows live in the process memory from when they arrive until the request ends,
 * whether it waits or runs.
 *
 * It is not the exact count (V8 does not give it) but a ceiling with what V8 uses on a 64-bit
 * machine without pointer compression, which is how Node runs. Each value counts for the most it can
 * take up:
 * - An array (a row, or an array inside a `json` value) counts its header and the room it may have
 *   reserved on growing: whoever builds it with `push` leaves up to half plus 16 empty slots. From
 *   outside it cannot be seen how many were reserved, so they are always counted.
 * - A text, its header and a letter per byte if it is ASCII, two if not.
 * - A number, its box (a small integer does not use it).
 * - An object inside a `json` value, its header, its own slots and a hidden class of its own (if its
 *   keys do not repeat between rows, each one has its own), and for each key, its text and its entry
 *   in the hidden class or in the dictionary. `result-memory.test.ts` compares it with the real
 *   heap, with rows of each shape, and `packages/query/src/measure/shape-measure.ts` measures it
 *   with the worst case.
 *
 * It looks at each value once, without recursion (a deep `json` does not exhaust the stack) and
 * without copying anything.
 */
import type { CommonValue, JsonValue, Row } from "@mixto/connectors";

/** The header of an array (32) and that of its list of slots (16). */
const ARRAY_BYTES = 48;
/** Each slot of an array's list: a pointer. */
const SLOT_BYTES = 8;
/** The header of a text (16) plus what is lost on rounding its length to 8. */
const STRING_BYTES = 24;
/**
 * A number in its box. A small integer does not use it: counting it always leaves the count above.
 */
const NUMBER_BYTES = 16;
/** An object: its header (24), its 4 own slots (32) and a hidden class of its own (72). */
const OBJECT_BYTES = 128;
/** Each key of an object, besides its text: its slot and its entry in the class or the dictionary. */
const PROPERTY_BYTES = 56;
/** The list of columns and the outer array, above. */
const BASE_BYTES = 4096;

const NOT_ASCII = /[\u0080-￿]/;

/** The most the list of an array of `length` slots built with `push` takes up. */
function arrayBytes(length: number): number {
  return ARRAY_BYTES + SLOT_BYTES * (length + (length >> 1) + 16);
}

function stringBytes(value: string): number {
  return STRING_BYTES + (NOT_ASCII.test(value) ? 2 * value.length : value.length);
}

/** A value without what it has inside: what is inside goes to `pending`. */
function ownBytes(value: CommonValue | JsonValue, pending: (CommonValue | JsonValue)[]): number {
  if (typeof value === "string") return stringBytes(value);
  if (typeof value === "number") return NUMBER_BYTES;
  if (value === null || typeof value === "boolean") return 0;
  if (Array.isArray(value)) {
    for (const item of value) pending.push(item);
    return arrayBytes(value.length);
  }
  let bytes = OBJECT_BYTES;
  for (const [key, item] of Object.entries(value)) {
    bytes += PROPERTY_BYTES + stringBytes(key);
    pending.push(item);
  }
  return bytes;
}

export function resultMemoryBytes(input: { readonly rows: readonly Row[] }): number {
  let bytes = BASE_BYTES + arrayBytes(input.rows.length);
  const pending: (CommonValue | JsonValue)[] = [];
  for (const row of input.rows) {
    bytes += arrayBytes(row.length);
    for (const value of row) {
      pending.push(value);
      for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        bytes += ownBytes(next, pending);
      }
    }
  }
  return bytes;
}
