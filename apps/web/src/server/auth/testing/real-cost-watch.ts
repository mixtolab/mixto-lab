/**
 * The real cost of the hash, only where the cost is tested (ADR 0207). It runs before each test
 * file of `apps/web` (`setupFiles` in `vitest.config.ts`), and goes first in the list.
 *
 * It watches scrypt itself, not `password-hash.ts`: it counts each call to `scrypt` or `scryptSync`
 * with work of the app's cost (`isRealCostWork`, in `real-cost.ts`). It replaces nothing, so it
 * does not change what a file that loads real copies of the module tests either. When the file
 * ends, if it transformed with the app's cost and is not in `REAL_COST`, it fails and says what to
 * do.
 *
 * That the watcher does not go mute is demanded by `password-hash.test.ts`: it transforms with the
 * app's cost and asks to see the counter rise, with `scrypt` and with `scryptSync`. If
 * `password-hash.ts` stopped using scrypt of `node:crypto`, that test goes red.
 *
 * Why it goes first: vitest runs the setup `afterAll`s backwards and stops running the following
 * ones as soon as one throws. First in the list, its own runs at the end: even if it fails, the
 * connection gate already released its reservation and gave its report.
 *
 * What it does not see: a child process. Today the children launched in the tests read the cost
 * from what is saved, which is the small one (`session-cap-processes.test.ts`), or do not transform
 * (`reset-link`).
 */
import type * as Crypto from "node:crypto";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { relative } from "node:path";
import { afterAll, expect } from "vitest";
import { SRC } from "./password-writers";
import {
  isRealCostWork,
  keepRealCostWatch,
  REAL_COST,
  type RealCostWatch,
  realCostWatch,
} from "./real-cost";

/** The work (N·r·p) of a call to scrypt, with Node's values when not said. */
function workOf(options: unknown): number {
  const given = typeof options === "object" && options !== null ? options : {};
  const read = (...keys: string[]) => {
    for (const key of keys) {
      const value: unknown = Reflect.get(given, key);
      if (typeof value === "number") return value;
    }
    return undefined;
  };
  // Node's values when not said: N = 16384, r = 8, p = 1.
  return (
    (read("N", "cost") ?? 16384) *
    (read("r", "blockSize") ?? 8) *
    (read("p", "parallelization") ?? 1)
  );
}

/** Puts the counter over scrypt only once per process, even if this file runs in each. */
function install(): RealCostWatch {
  const existing = realCostWatch();
  if (existing) return existing;
  const watch: RealCostWatch = { expensive: 0 };
  const crypto = createRequire(import.meta.url)("node:crypto") as typeof Crypto;
  for (const name of ["scrypt", "scryptSync"]) {
    const original: unknown = Reflect.get(crypto, name);
    if (typeof original !== "function") throw new Error(`node:crypto has no ${name}`);
    Reflect.set(crypto, name, function (this: unknown, ...args: unknown[]) {
      // Both ask for (password, salt, length, options); in `scrypt` the options may be missing.
      if (isRealCostWork(workOf(args[3]))) watch.expensive += 1;
      return Reflect.apply(original, this, args);
    });
  }
  // `import { scrypt } from "node:crypto"` sees the change from here.
  syncBuiltinESMExports();
  keepRealCostWatch(watch);
  return watch;
}

const watch = install();
// At zero here and not in a `beforeAll`: this setup runs before loading each test file, so it also
// counts what is transformed on loading it.
watch.expensive = 0;

afterAll(() => {
  const file = relative(SRC, expect.getState().testPath ?? "")
    .split("\\")
    .join("/");
  if (watch.expensive === 0 || file in REAL_COST) return;
  throw new Error(
    `${file} transformó ${watch.expensive} veces con el costo de la app sin estar para probarlo. ` +
      'Ponle al comienzo el vi.mock("…/password-hash") de testing/cheap-password-hash.ts; si el ' +
      "archivo está para probar el costo, súmalo a REAL_COST en testing/real-cost.ts con su " +
      "porqué (ADR 0207).",
  );
});
