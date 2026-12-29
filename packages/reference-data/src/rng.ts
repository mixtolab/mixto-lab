/**
 * Seeded randomness, with 32-bit integer arithmetic only. With the same seed and the same key the
 * same sequence comes out on any machine: it does not use `Math.random` or floating point functions
 * that each engine may approximate differently (ADR 0152).
 *
 * Each part of the data (a store on a day, a product) asks for its own sequence with its key. That
 * way the order in which the parts are generated changes no value, and there is no need to keep
 * anything of one part to generate another.
 */

/** 32-bit digest of a text (FNV-1a over its UTF-16 units). */
function hashText(text: string, start: number): number {
  let hash = start >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export interface Rng {
  /** An integer from 0 to 2^32 - 1. */
  next(): number;
  /** An integer between `min` and `max`, both included. */
  int(min: number, max: number): number;
  /** True `perMil` times out of every thousand. */
  chance(perMil: number): boolean;
  pick<T>(items: readonly T[]): T;
  /** The index of a weight, with probability proportional to its value. */
  weighted(weights: readonly number[]): number;
}

/** The sequence of the part `parts` name, inside seed `seed`. */
export function rngFor(seed: string, ...parts: readonly (string | number)[]): Rng {
  let state = hashText(seed, 0x811c9dc5);
  // The separator cannot come from a number or from the keys the generator uses: that way
  // `("a", "bc")` and `("ab", "c")` do not give the same sequence.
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
