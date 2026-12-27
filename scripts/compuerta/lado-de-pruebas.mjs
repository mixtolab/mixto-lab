// Qué archivos son "del lado de las pruebas". La compuerta los toma de main cuando corre las
// pruebas de main contra el código del PR (ADR 0119). Esta lista vive en el guion, que sale de la
// copia de main: un PR no puede achicarla para esconder un ayudante.

/** Las pruebas mismas: lo que vitest, Playwright y node:test corren. */
const PRUEBAS = [/\.(test|spec)\.[cm]?[jt]sx?$/];

/** Lo que las pruebas usan para correr: ayudantes, suites de conformidad, recorridos y su configuración. */
const APOYO = [
  /(^|\/)testing\//,
  /(^|\/)conformance\//,
  /(^|\/)e2e\//,
  /(^|\/)__tests__\//,
  /(^|\/)fixtures\//,
  /(^|\/)test-[^/]+\.[cm]?[jt]s$/,
  // Vitest carga `vite.config.*` si el paquete no tiene `vitest.config.*`: es su configuración igual.
  /(^|\/)(vitest|vite|playwright)\.config\.[cm]?[jt]s$/,
];

/** Una prueba (no un ayudante). */
export function esArchivoDePrueba(ruta) {
  return PRUEBAS.some((patron) => patron.test(ruta));
}

/** Una prueba o algo que las pruebas usan. */
export function esDelLadoDePruebas(ruta) {
  return esArchivoDePrueba(ruta) || APOYO.some((patron) => patron.test(ruta));
}

/** Un archivo de configuración de vitest: el suyo o, si falta, el de vite, que vitest también lee. */
export function esConfigDeVitest(ruta) {
  return /(^|\/)(vitest|vite)\.config\.[cm]?[jt]s$/.test(ruta);
}

/** Un recorrido de Playwright. */
export function esRecorrido(ruta) {
  return /(^|\/)e2e\/.*\.spec\.[cm]?[jt]sx?$/.test(ruta);
}

/** Una prueba de node:test de los guiones o del despliegue. */
export function esPruebaDeNode(ruta) {
  return /^(scripts|deploy)\/[^/]+\.test\.mjs$/.test(ruta);
}

/**
 * Donde viven los paquetes del espacio de trabajo: cada carpeta directa de una de estas es uno
 * (`pnpm-workspace.yaml` dice `apps/*` y `packages/*`; una prueba compara las dos listas).
 */
export const RAICES_DE_PAQUETES = ["apps", "packages"];

/** La carpeta de paquete (`apps/<x>` o `packages/<x>`) de una ruta, o null si no cae en ninguna. */
export function carpetaDePaquete(ruta) {
  const partes = ruta.split("/");
  if (partes.length < 3 || !RAICES_DE_PAQUETES.includes(partes[0])) return null;
  return `${partes[0]}/${partes[1]}`;
}

/**
 * Las carpetas de paquete que tiene el PR y de las que main no tiene ni un archivo. Es
 * por carpeta y no por nombre ni por tener vitest: un widget, un conector o cualquier paquete nuevo
 * cuenta igual, tenga o no `package.json`. Del árbol de main no se puede correr nada de ellas.
 */
export function paquetesSinMain(archivosMain, archivosPr) {
  const enMain = new Set();
  for (const ruta of archivosMain) {
    const carpeta = carpetaDePaquete(ruta);
    if (carpeta !== null) enMain.add(carpeta);
  }
  const nuevos = new Set();
  for (const ruta of archivosPr) {
    const carpeta = carpetaDePaquete(ruta);
    if (carpeta !== null && !enMain.has(carpeta)) nuevos.add(carpeta);
  }
  return nuevos;
}

/** El paquete (carpeta con su propio `package.json`) al que pertenece una ruta, o null. */
export function paqueteDe(ruta, paquetes) {
  let mejor = null;
  for (const paquete of paquetes) {
    if (ruta.startsWith(`${paquete}/`) && (mejor === null || paquete.length > mejor.length)) {
      mejor = paquete;
    }
  }
  return mejor;
}
