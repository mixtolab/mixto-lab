/**
 * Cuánta memoria ocupan a lo más las filas de un resultado en el montón de V8, en bytes (ADR 0175,
 * «Cuarta ronda» y «Cambios de la revisión (tercera)»). Es lo que pesa un pedido de formas mientras
 * está en el grupo de hilos: sus filas viven en la memoria del proceso desde que llegan hasta que el
 * pedido termina, espere o corra.
 *
 * No es la cuenta exacta (V8 no la da) sino un techo con lo que V8 usa en una máquina de 64 bits
 * sin compresión de punteros, que es como corre Node. Cada valor cuenta por lo más que puede ocupar:
 * - Un arreglo (una fila, o un arreglo dentro de un valor `json`) cuenta su cabecera y el lugar que
 *   pudo reservar al crecer: quien lo arma con `push` deja hasta la mitad más 16 lugares vacíos. De
 *   afuera no se ve cuántos reservó, así que se cuentan siempre.
 * - Un texto, su cabecera y una letra por byte si es ASCII, dos si no.
 * - Un número, su caja (un entero chico no la usa).
 * - Un objeto dentro de un valor `json`, su cabecera, sus lugares propios y una clase oculta suya
 *   (si sus claves no se repiten entre filas, cada uno tiene la suya), y por cada clave, su texto y
 *   su entrada en la clase oculta o en el diccionario.
 * Lo compara con el montón de verdad `result-memory.test.ts`, con filas de cada forma, y lo mide
 * `packages/query/src/measure/shape-measure.ts` con el peor caso.
 *
 * Mira cada valor una vez, sin recursión (un `json` hondo no agota la pila) y sin copiar nada.
 */
import type { CommonValue, JsonValue, Row } from "@mixto/connectors";

/** La cabecera de un arreglo (32) y la de su lista de lugares (16). */
const ARRAY_BYTES = 48;
/** Cada lugar de la lista de un arreglo: un puntero. */
const SLOT_BYTES = 8;
/** La cabecera de un texto (16) más lo que se pierde al redondear su largo a 8. */
const STRING_BYTES = 24;
/** Un número en su caja. Un entero chico no la usa: contarla siempre deja la cuenta por encima. */
const NUMBER_BYTES = 16;
/** Un objeto: su cabecera (24), sus 4 lugares propios (32) y una clase oculta suya (72). */
const OBJECT_BYTES = 128;
/** Cada clave de un objeto, además de su texto: su lugar y su entrada en la clase o el diccionario. */
const PROPERTY_BYTES = 56;
/** La lista de columnas y el arreglo de afuera, por encima. */
const BASE_BYTES = 4096;

const NOT_ASCII = /[\u0080-￿]/;

/** Lo más que ocupa la lista de un arreglo de `length` lugares armado con `push`. */
function arrayBytes(length: number): number {
  return ARRAY_BYTES + SLOT_BYTES * (length + (length >> 1) + 16);
}

function stringBytes(value: string): number {
  return STRING_BYTES + (NOT_ASCII.test(value) ? 2 * value.length : value.length);
}

/** Un valor sin lo que tiene adentro: lo de adentro va a `pending`. */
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
