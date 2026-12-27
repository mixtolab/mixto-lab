// K1 con paquetes nuevos (ADR 0179). El árbol de main (C) no recibe nada de la carpeta de un
// paquete que main no tiene: ni su código (nunca lo recibió) ni, desde otro cambio, su lado de las
// pruebas (`fixtures/`, `testing/`, `test-*.ts`…). Una prueba de un paquete que main sí tiene que lee
// uno de esos archivos falla en C porque le falta, no porque el código de main sea otro: esa falla
// no dice nada del cambio. Aquí se buscan, en el texto, las pruebas que la compuerta no puede juzgar
// por eso. Es una lectura estática: lo que no ve está dicho en el ADR 0179.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { carpetaDePaquete, esDelLadoDePruebas } from "./lado-de-pruebas.mjs";

const escapar = (texto) => texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Los caracteres que siguen dentro de una ruta escrita: lo que viene después de la carpeta. */
const RESTO = "((?:/[\\w.@/-]*)?)";
/** Lo que no puede seguir al nombre de la carpeta sin que sea otro nombre (`widget-x` y `widget-x2`). */
const FIN = "(?![\\w.@-])";

const EXTENSIONES = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

/** Las rutas que puede querer decir una ruta escrita sin extensión o con `.js` por `.ts`. */
function candidatas(ruta) {
  const lista = [ruta];
  const js = /\.([cm]?)js(x?)$/.exec(ruta);
  if (js) lista.push(`${ruta.slice(0, js.index)}.${js[1]}ts${js[2]}`);
  for (const ext of EXTENSIONES) lista.push(`${ruta}${ext}`, `${ruta}/index${ext}`);
  return lista;
}

/**
 * Dice si una ruta escrita dentro de la carpeta de un paquete nuevo puede ser algo de su lado de las
 * pruebas, que el árbol C ya no tiene. Una carpeta (o la del paquete entero) cuenta si tiene alguno.
 * Un archivo de su código no cuenta: tampoco estaba en C antes, y la prueba que lo usa falla
 * con main por una razón que sí es el cambio. Una ruta que el PR no tiene tampoco: no estaba antes.
 */
function caeEnSuLadoDePruebas(ruta, archivosPr) {
  const limpia = ruta.replace(/\/+$/, "");
  const archivos = candidatas(limpia).filter((c) => archivosPr.has(c));
  if (archivos.length > 0) return archivos.some(esDelLadoDePruebas);
  const prefijo = `${limpia}/`;
  for (const archivo of archivosPr) {
    if (archivo.startsWith(prefijo) && esDelLadoDePruebas(archivo)) return true;
  }
  return false;
}

const lineaDe = (texto, indice) => texto.slice(0, indice).split("\n").length;

/**
 * Dónde un texto nombra lo del lado de las pruebas de un paquete de `paquetesNuevos`. Ve tres
 * formas:
 *
 * - la ruta desde la raíz del repo: `packages/widget-x/fixtures/a.json` (también dentro de
 *   `../../packages/widget-x/…`);
 * - la ruta relativa desde un paquete hermano: `../widget-x/fixtures/a.json`, `../../widget-x`;
 * - las piezas sueltas: el nombre de la carpeta como pieza de una ruta (`"widget-x"`, `/widget-x/`)
 *   en un texto que también nombra su raíz como pieza (`"packages"`, `packages/`) o sube hacia ella
 *   con un texto que es solo `..` (`".."`, `"../.."`), como en
 *   `join(raiz, "packages", "widget-x", "fixtures")` o `join(aqui, "..", "..", "widget-x")`. De
 *   estas no se sabe qué archivo es, así que cuenta la carpeta entera.
 *
 * Devuelve `{ carpeta, linea, escrito }` de la primera que encuentra, o null.
 */
export function nombraPaqueteNuevo(texto, paquetesNuevos, archivosPr) {
  for (const carpeta of paquetesNuevos) {
    const [raiz, nombre] = carpeta.split("/");
    const n = escapar(nombre);
    const formas = [
      new RegExp(`(?<![\\w.@-])${escapar(raiz)}/${n}${RESTO}${FIN}`, "g"),
      new RegExp(`(?<![\\w.@-])\\.\\./(?:\\.\\./)*${n}${RESTO}${FIN}`, "g"),
    ];
    // Lo que ya se leyó como ruta entera no se vuelve a leer como pieza suelta.
    const leidos = [];
    for (const forma of formas) {
      for (const m of texto.matchAll(forma)) {
        leidos.push([m.index, m.index + m[0].length]);
        if (caeEnSuLadoDePruebas(`${carpeta}${m[1]}`, archivosPr)) {
          return { carpeta, linea: lineaDe(texto, m.index), escrito: m[0] };
        }
      }
    }
    // La raíz se nombra como pieza (`"packages"`, `packages/`) o se sube hasta ella con un texto que
    // es solo `..` (`join(aqui, "..", "..", "widget-x")`, `resolve(aqui, "../..")`). Un import
    // relativo (`"../algo"`) no es solo `..`, así que no cuenta.
    const raizComoPieza = new RegExp(
      `(?<=["'\`/])${escapar(raiz)}(?=["'\`/])|["'\`]\\.\\.(?:/\\.\\.)*/?["'\`]`,
    );
    if (!raizComoPieza.test(texto)) continue;
    // Una pieza precedida por `@algo/` es el nombre de un paquete (`@fx/widget-x`): se resuelve por
    // node_modules, y en C nunca se pudo (no es parte de lo que otro cambio dejó fuera).
    const pieza = new RegExp(`(?<!@[\\w.-]+/)(?<=["'\`/])${n}(?=["'\`/])`, "g");
    for (const m of texto.matchAll(pieza)) {
      if (leidos.some(([desde, hasta]) => m.index >= desde && m.index < hasta)) continue;
      if (caeEnSuLadoDePruebas(carpeta, archivosPr)) {
        return { carpeta, linea: lineaDe(texto, m.index), escrito: m[0] };
      }
    }
  }
  return null;
}

/** Las rutas relativas que un archivo importa (`import … from`, `import()`, `require()`, `export … from`). */
function importsRelativos(texto) {
  const forma =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["'`](\.{1,2}\/[^"'`]+)["'`]/g;
  return [...texto.matchAll(forma)].map((m) => m[1]);
}

/**
 * Las pruebas de C que la compuerta no puede juzgar porque ellas, o un archivo del lado de las
 * pruebas que importan por ruta relativa (a cualquier profundidad), nombran lo del lado de las
 * pruebas de un paquete que main no tiene.
 *
 * - `arbol`: la copia del PR, de donde se leen los textos.
 * - `pruebas`: las rutas de las pruebas que se correrían en C.
 * - `cambiados`: las rutas del lado de las pruebas que el PR agrega o cambia fuera de los paquetes
 *   nuevos. Uno que nombra un paquete nuevo y al que ninguna prueba de C llega por ruta relativa se
 *   devuelve aparte (`apoyos`): las pruebas que lo usan de otra forma (por el nombre de su paquete,
 *   por ejemplo) no se pueden saber, y el PR tiene que decir por qué está bien.
 *
 * Devuelve `{ pruebas: Map<ruta, motivo>, apoyos: [{ archivo, motivo }] }`.
 */
export function pruebasSinJuzgar({ arbol, pruebas, cambiados, paquetesNuevos, archivosPr }) {
  const resultado = { pruebas: new Map(), apoyos: [] };
  if (paquetesNuevos.size === 0) return resultado;
  const textos = new Map();
  const leer = (ruta) => {
    if (!textos.has(ruta)) textos.set(ruta, readFileSync(join(arbol, ruta), "utf8"));
    return textos.get(ruta);
  };
  const directos = new Map();
  const nombra = (ruta) => {
    if (!directos.has(ruta)) {
      directos.set(ruta, nombraPaqueteNuevo(leer(ruta), paquetesNuevos, archivosPr));
    }
    return directos.get(ruta);
  };
  // Solo se sigue a archivos del lado de las pruebas fuera de los paquetes nuevos: el resto del
  // árbol C es código de main, que no nombra lo que main no tiene.
  const seguible = (ruta) =>
    esDelLadoDePruebas(ruta) &&
    !paquetesNuevos.has(carpetaDePaquete(ruta)) &&
    existsSync(join(arbol, ruta)) &&
    statSync(join(arbol, ruta)).isFile();
  const resolver = (desde, especificador) => {
    const ruta = posix.normalize(posix.join(dirname(desde), especificador));
    if (ruta.startsWith("../")) return null;
    return candidatas(ruta).find(seguible) ?? null;
  };
  const alcanzados = new Set();
  for (const prueba of pruebas) {
    // Cada prueba recorre lo suyo con su propia lista de visitados: un ciclo de imports se corta ahí.
    const visitados = new Set([prueba]);
    const pendientes = [[prueba, []]];
    let motivo = null;
    while (pendientes.length > 0) {
      const [ruta, camino] = pendientes.shift();
      alcanzados.add(ruta);
      const hallado = nombra(ruta);
      if (hallado !== null && motivo === null) {
        const via = camino.length === 0 ? "" : `importa ${camino.join(" → ")}, que `;
        motivo =
          `${via}nombra lo del lado de las pruebas de ${hallado.carpeta}, un paquete que main no ` +
          `tiene («${hallado.escrito}», ${ruta}:${hallado.linea}): en el árbol de main eso no está ` +
          "(#679), así que fallar ahí no dice si la prueba distingue el cambio";
      }
      for (const especificador of importsRelativos(leer(ruta))) {
        const siguiente = resolver(ruta, especificador);
        if (siguiente === null || visitados.has(siguiente)) continue;
        visitados.add(siguiente);
        pendientes.push([siguiente, [...camino, siguiente]]);
      }
    }
    if (motivo !== null) resultado.pruebas.set(prueba, motivo);
  }
  for (const archivo of cambiados) {
    if (alcanzados.has(archivo) || !seguible(archivo)) continue;
    const hallado = nombra(archivo);
    if (hallado === null) continue;
    resultado.apoyos.push({
      archivo,
      motivo:
        `${archivo} nombra lo del lado de las pruebas de ${hallado.carpeta}, un paquete que main no ` +
        `tiene («${hallado.escrito}», línea ${hallado.linea}), y ninguna prueba nueva o cambiada lo ` +
        "importa por ruta relativa: la compuerta no sabe qué pruebas lo usan, y esas cuentan como que " +
        "fallan con el código de main aunque fallen solo porque en el árbol de main eso no está (#679)",
    });
  }
  return resultado;
}
