/**
 * The cost with which the app transforms a password (ADR 0096). It lives apart from
 * `password-hash.ts`, importing nothing, so that the watcher of the real cost in tests (ADR 0207)
 * reads it without loading `password-hash.ts`: a module loaded by the test startup stays cached and
 * the `vi.mock` of the small cost would no longer replace it.
 */

/** scrypt parameters. `ln` is the base 2 logarithm of N. */
export interface ScryptCost {
  ln: number;
  r: number;
  p: number;
}

/**
 * The cost every new password is born with. Raising it does not require migrating (see
 * `password-hash.ts`).
 */
export const SCRYPT_COST: ScryptCost = { ln: 17, r: 8, p: 1 };

/** The work of scrypt grows with N·r·p (and its memory, 128·r·N bytes, with N·r). */
export const scryptWork = (cost: ScryptCost): number => 2 ** cost.ln * cost.r * cost.p;
