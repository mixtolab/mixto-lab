/**
 * The password transformer with a small cost, for the tests that count attempts or cross sessions
 * (ADR 0096). It is the same code and the same format as in the app (`createPasswordHasher`); only
 * the cost changes: N = 2^10 instead of 2^17.
 *
 * Why: those tests do dozens of sign-ins in a row (30 failures from one address, for example). With
 * the app's cost, the slowest took some 9 s against a 30 s deadline: little margin for a loaded
 * machine. What they test (the attempt count, the lock order) does not depend on the cost. The
 * app's cost is tested by `password-hash.test.ts` and `password-storage.test.ts`, which do not use
 * this, and the end-to-end walkthroughs.
 *
 * It is used like this, at the start of the test file:
 *
 *   vi.mock("./password-hash", async (importOriginal) =>
 *     (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
 *   );
 */
import type * as PasswordHash from "../password-hash";

export const CHEAP_COST: PasswordHash.ScryptCost = { ln: 10, r: 8, p: 1 };

export function withCheapCost(real: typeof PasswordHash): typeof PasswordHash {
  const cheap = real.createPasswordHasher(CHEAP_COST);
  return {
    ...real,
    SCRYPT_COST: CHEAP_COST,
    hashPassword: cheap.hashPassword,
    verifyPassword: cheap.verifyPassword,
    needsRehash: cheap.needsRehash,
  };
}
