/**
 * Azar con semilla, solo con aritmética de enteros de 32 bits. Con la misma semilla y la misma
 * clave sale la misma secuencia en cualquier equipo: no usa `Math.random` ni funciones de coma
 * flotante que cada motor puede aproximar distinto (ADR 0152).
 *
 * Cada parte de los datos (una tienda en un día, un producto) pide su propia secuencia con su clave.
 * Así el orden en que se generan las partes no cambia ningún valor, y no hace falta guardar nada
 * de una parte para generar otra.
 */

/** Resumen de 32 bits de un texto (FNV-1a sobre sus unidades UTF-16). */
function hashText(text: string, start: number): number {
  let hash = start >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export interface Rng {
  /** Un entero de 0 a 2^32 - 1. */
  next(): number;
  /** Un entero entre `min` y `max`, los dos incluidos. */
  int(min: number, max: number): number;
  /** Verdadero `perMil` veces de cada mil. */
  chance(perMil: number): boolean;
  pick<T>(items: readonly T[]): T;
  /** El índice de un peso, con probabilidad proporcional a su valor. */
  weighted(weights: readonly number[]): number;
}

/** La secuencia de la parte que nombran `parts`, dentro de la semilla `seed`. */
export function rngFor(seed: string, ...parts: readonly (string | number)[]): Rng {
  let state = hashText(seed, 0x811c9dc5);
  // El separador no puede salir de un número ni de las claves que usa el generador: así
  // `("a", "bc")` y `("ab", "c")` no dan la misma secuencia.
  for (const part of parts) state = hashText(`\u001f${part}`, state);

  const next = (): number => {
    // splitmix32.
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad) >>> 0;
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97) >>> 0;
    return (z ^ (z >>> 15)) >>> 0;
  };
  const int = (min: number, max: number): number => min + (next() % (max - min + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[next() % items.length];
    if (item === undefined) throw new Error("No se puede elegir de una lista vacía");
    return item;
  };
  const weighted = (weights: readonly number[]): number => {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let left = next() % total;
    for (const [index, weight] of weights.entries()) {
      if (left < weight) return index;
      left -= weight;
    }
    return weights.length - 1;
  };
  return { next, int, chance: (perMil) => next() % 1000 < perMil, pick, weighted };
}
