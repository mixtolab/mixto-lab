/**
 * Los archivos de prueba que transforman con el costo de la app, qué cuenta como costo de la app y
 * el contador del vigía (ADR 0207). Lo lee `real-cost-watch.ts`, que falla cualquier otro
 * archivo que lo haga. No tiene efectos al cargarse: lo puede importar una prueba.
 */
import { SCRYPT_COST, scryptWork } from "../password-cost";

/** Los archivos que transforman con el costo de la app, y por qué. Fuera de aquí, costo chico. */
export const REAL_COST: Record<string, string> = {
  "server/auth/password-hash.test.ts": "prueba el costo, el formato y el rehash de lo guardado",
  "server/auth/password-storage.test.ts":
    "prueba que cada lugar que guarda una contraseña usa el costo de la app (bloque 4)",
  "server/auth/password-queue-copies.test.ts":
    "carga dos copias reales del módulo con vi.resetModules: un vi.mock reemplazaría lo que prueba",
};

/**
 * Si una llamada a scrypt hace trabajo del costo de la app: al menos la mitad del de
 * `SCRYPT_COST`. Se mide contra el costo de la app y no contra el chico, para que subir el chico
 * no apague al vigía.
 *
 * Por qué la mitad: toda operación con el costo de la app tiene al menos una llamada así.
 * Transformar es una llamada con todo el trabajo. Comparar hace el trabajo de una de hoy en una o
 * dos llamadas (lo guardado y el relleno de `fill`, que suman al menos ese trabajo), y de dos
 * sumandos que llegan a un total, uno es por lo menos la mitad. Con el formato viejo, por
 * ejemplo, son 1/4 y 3/4.
 */
export const isRealCostWork = (work: number): boolean => 2 * work >= scryptWork(SCRYPT_COST);

/** El contador del vigía: uno por proceso, en `globalThis`, aunque el arranque corra en cada archivo. */
export interface RealCostWatch {
  /** Las llamadas a scrypt con trabajo del costo de la app desde que empezó el archivo de prueba. */
  expensive: number;
}

const holder = globalThis as typeof globalThis & { __mixtoRealCostWatch?: RealCostWatch };

/** El contador que puso `real-cost-watch.ts`, o nulo si no corrió. */
export const realCostWatch = (): RealCostWatch | null => holder.__mixtoRealCostWatch ?? null;

/** Lo usa solo `real-cost-watch.ts`, una vez por proceso. */
export function keepRealCostWatch(watch: RealCostWatch): void {
  holder.__mixtoRealCostWatch = watch;
}
