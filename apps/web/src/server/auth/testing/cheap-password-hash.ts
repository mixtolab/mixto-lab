/**
 * El transformador de contraseñas con un costo chico, para las pruebas que cuentan intentos o
 * cruzan sesiones (ADR 0096). Es el mismo código y el mismo formato que en la app
 * (`createPasswordHasher`); cambia solo el costo: N = 2^10 en vez de 2^17.
 *
 * Por qué: esas pruebas hacen decenas de entradas seguidas (30 fallos desde una dirección, por
 * ejemplo). Con el costo de la app, la más lenta tardaba unos 9 s contra un plazo de 30 s: poco
 * margen para una máquina cargada. Lo que prueban (la cuenta de intentos, el orden de los candados)
 * no depende del costo. El costo de la app lo prueban `password-hash.test.ts` y
 * `password-storage.test.ts`, que no usan esto, y los recorridos de punta a punta.
 *
 * Se usa así, al comienzo del archivo de prueba:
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
