// Los recorridos de Playwright: la compuerta no los corre (piden compilar la app, puertos fijos y
// el turno), pero sí los lista y compara con los de main: ninguno puede desaparecer en silencio
// (ADR 0119). Lo que se salta lo frenan las reglas de texto y los servicios exigidos.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { listar } from "./arboles.mjs";
import { ajuste, correr, pasosPrevios } from "./ejecutar.mjs";
import { esRecorrido } from "./lado-de-pruebas.mjs";

export const CARPETA_WEB = "apps/web";

/** Los identificadores de los recorridos de un árbol, o null si no tiene Playwright. */
export async function listarRecorridos(arbol, env) {
  const carpeta = join(arbol, CARPETA_WEB);
  if (!existsSync(join(carpeta, "playwright.config.ts"))) {
    const sueltos = listar(arbol).filter(esRecorrido);
    if (sueltos.length === 0) return { ids: null, problema: null };
    return {
      ids: new Set(),
      problema: `Hay recorridos (${sueltos[0]}${sueltos.length > 1 ? ` y ${sueltos.length - 1} más` : ""}) y falta ${CARPETA_WEB}/playwright.config.ts, que es con lo que se listan`,
    };
  }
  const previo = await pasosPrevios(arbol, CARPETA_WEB, env);
  if (previo !== null) return { ids: new Set(), problema: previo };
  const binario = ajuste(
    "COMPUERTA_PLAYWRIGHT",
    join(carpeta, "node_modules", ".bin", "playwright"),
  );
  const r = await correr(binario, ["test", "--list", "--reporter=json"], {
    cwd: carpeta,
    env: { ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: "" },
    limiteMs: 5 * 60 * 1000,
  });
  let informe;
  try {
    informe = JSON.parse(r.salida.slice(r.salida.indexOf("{")));
  } catch {
    return {
      ids: new Set(),
      problema: `No se pudo listar los recorridos:\n${r.salida.slice(-1000)}`,
    };
  }
  const errores = (informe.errors ?? []).map((e) => e.message ?? String(e)).join("\n");
  const ids = new Set();
  const recorrer = (suite, titulos) => {
    for (const prueba of suite.specs ?? []) {
      ids.add(`${CARPETA_WEB}/e2e/${prueba.file} :: ${[...titulos, prueba.title].join(" > ")}`);
    }
    for (const hija of suite.suites ?? []) recorrer(hija, [...titulos, hija.title]);
  };
  for (const suite of informe.suites ?? []) recorrer(suite, []);
  // Un árbol con configuración de Playwright y ninguna prueba listada es un error, no una lista vacía.
  if (ids.size === 0) {
    return {
      ids,
      problema: `La lista de recorridos salió vacía en ${arbol}:\n${errores || r.salida.slice(-800)}`,
    };
  }
  // Con un error de carga (o una salida mala sin decir cuál), a la lista le pueden faltar recorridos.
  if (errores !== "" || r.codigo !== 0) {
    return {
      ids,
      problema: `La lista de recorridos no se puede dar por entera en ${arbol} (salió con ${r.codigo}):\n${errores || r.salida.slice(-800)}`,
    };
  }
  return { ids, problema: null };
}
