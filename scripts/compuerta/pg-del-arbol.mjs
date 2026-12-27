// La compuerta sale de una copia de main que no trae dependencias: `pg` se carga del árbol que se
// prueba. Solo lo usan los guiones que corren como proceso aparte (`rastro-base.mjs` y
// `residuos-base.mjs`), nunca el proceso que da el veredicto.
import { createRequire } from "node:module";
import { join } from "node:path";

/** Dónde se busca `pg` dentro del árbol: los paquetes que lo declaran. */
const DESDE = ["packages/db", "packages/platform", "packages/connector-postgres"];

export function cargarPg(arbol) {
  for (const carpeta of DESDE) {
    try {
      return createRequire(join(arbol, carpeta, "package.json"))("pg");
    } catch {
      // se prueba con el siguiente
    }
  }
  return null;
}
