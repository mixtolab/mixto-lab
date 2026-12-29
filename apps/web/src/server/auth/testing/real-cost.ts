/**
 * The test files that transform with the app's cost, what counts as the app's cost and the watcher
 * counter (ADR 0207). It is read by `real-cost-watch.ts`, which fails any other file that does it.
 * It has no effects on loading: a test can import it.
 */
import { SCRYPT_COST, scryptWork } from "../password-cost";

/** The files that transform with the app's cost, and why. Outside here, small cost. */
export const REAL_COST: Record<string, string> = {
  "server/auth/password-hash.test.ts": "prueba el costo, el formato y el rehash de lo guardado",
  "server/auth/password-storage.test.ts":
    "prueba que cada lugar que guarda una contraseña usa el costo de la app (bloque 4)",
  "server/auth/password-queue-copies.test.ts":
    "carga dos copias reales del módulo con vi.resetModules: un vi.mock reemplazaría lo que prueba",
};

/**
 * Whether a call to scrypt does work of the app's cost: at least half that of `SCRYPT_COST`. It is
 * measured against the app's cost and not against the small one, so raising the small one does not
 * switch off the watcher.
 *
 * Why half: every operation with the app's cost has at least one such call. Transforming is one
 * call with all the work. Comparing does the work of one of today's in one or two calls (what is
 * saved and the padding of `fill`, which add at least that work), and of two addends that reach a
 * total, one is at least half. With the old format, for example, they are 1/4 and 3/4.
 */
export const isRealCostWork = (work: number): boolean => 2 * work >= scryptWork(SCRYPT_COST);

/** The watcher counter: one per process, in `globalThis`, even if the setup runs in each file. */
export interface RealCostWatch {
  /** The calls to scrypt with work of the app's cost since the test file started. */
  expensive: number;
}

const holder = globalThis as typeof globalThis & { __mixtoRealCostWatch?: RealCostWatch };

/** The counter `real-cost-watch.ts` set, or null if it did not run. */
export const realCostWatch = (): RealCostWatch | null => holder.__mixtoRealCostWatch ?? null;

/** Only `real-cost-watch.ts` uses it, once per process. */
export function keepRealCostWatch(watch: RealCostWatch): void {
  holder.__mixtoRealCostWatch = watch;
}
