/**
 * El costo real del hash, solo donde se prueba el costo (ADR 0207). Corre antes de cada
 * archivo de prueba de `apps/web` (`setupFiles` en `vitest.config.ts`), y va primero en la lista.
 *
 * Mira scrypt mismo, no `password-hash.ts`: cuenta cada llamada a `scrypt` o `scryptSync` con
 * trabajo del costo de la app (`isRealCostWork`, en `real-cost.ts`). No reemplaza nada, así que
 * tampoco cambia lo que prueba un archivo que carga copias reales del módulo. Al terminar el
 * archivo, si transformó con el costo de la app y no está en `REAL_COST`, falla y dice qué hacer.
 *
 * Que el vigía no quede mudo lo exige `password-hash.test.ts`: transforma con el costo de la app y
 * pide ver subir el contador, con `scrypt` y con `scryptSync`. Si `password-hash.ts` dejara de
 * usar scrypt de `node:crypto`, esa prueba da rojo.
 *
 * Por qué va primero: vitest corre los `afterAll` de los arranques al revés y deja de correr los
 * que siguen apenas uno lanza. Primero en la lista, el suyo corre al final: aunque falle, la
 * compuerta de conexiones ya soltó su reserva y dio su informe.
 *
 * Lo que no ve: un proceso hijo. Hoy los hijos que se lanzan en las pruebas leen el costo de lo
 * guardado, que es el chico (`session-cap-processes.test.ts`), o no transforman (`reset-link`).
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

/** El trabajo (N·r·p) de una llamada a scrypt, con los valores de Node cuando no se dicen. */
function workOf(options: unknown): number {
  const given = typeof options === "object" && options !== null ? options : {};
  const read = (...keys: string[]) => {
    for (const key of keys) {
      const value: unknown = Reflect.get(given, key);
      if (typeof value === "number") return value;
    }
    return undefined;
  };
  // Los valores de Node cuando no se dicen: N = 16384, r = 8, p = 1.
  return (
    (read("N", "cost") ?? 16384) *
    (read("r", "blockSize") ?? 8) *
    (read("p", "parallelization") ?? 1)
  );
}

/** Pone el contador sobre scrypt una sola vez por proceso, aunque este archivo corra en cada uno. */
function install(): RealCostWatch {
  const existing = realCostWatch();
  if (existing) return existing;
  const watch: RealCostWatch = { expensive: 0 };
  const crypto = createRequire(import.meta.url)("node:crypto") as typeof Crypto;
  for (const name of ["scrypt", "scryptSync"]) {
    const original: unknown = Reflect.get(crypto, name);
    if (typeof original !== "function") throw new Error(`node:crypto has no ${name}`);
    Reflect.set(crypto, name, function (this: unknown, ...args: unknown[]) {
      // Los dos piden (contraseña, sal, largo, opciones); en `scrypt` las opciones pueden faltar.
      if (isRealCostWork(workOf(args[3]))) watch.expensive += 1;
      return Reflect.apply(original, this, args);
    });
  }
  // `import { scrypt } from "node:crypto"` ve el cambio desde aquí.
  syncBuiltinESMExports();
  keepRealCostWatch(watch);
  return watch;
}

const watch = install();
// En cero aquí y no en un `beforeAll`: este arranque corre antes de cargar cada archivo de prueba,
// así que también cuenta lo que se transforma al cargarlo.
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
