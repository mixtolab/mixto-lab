// Las reglas que se ven en el diff, sin correr nada (ADR 0119). Son la primera red: las que atrapan
// lo que se escribe a propósito. La segunda es la corrida, que atrapa lo que se escribe de otra manera.

import { comparadasConsigoMismas, tapar } from "./codigo.mjs";
import { lineasAgregadas, lineasQuitadas, mostrar } from "./git.mjs";
import { esArchivoDePrueba, esConfigDeVitest, esDelLadoDePruebas } from "./lado-de-pruebas.mjs";
import { DONDE_VAN_LOS_PUERTOS, escribeUnPuerto } from "./puertos.mjs";
import { dependeDelReloj } from "./reloj.mjs";

// Las marcas se arman por partes para que este archivo no las contenga escritas: el que escribe una
// regla no puede dispararla.
const SKIP = ["s", "kip"].join("");
const marcasDeSalto = new RegExp(
  [
    `\\.(${SKIP}|only|todo|fixme)\\b`,
    // Estas son nombres de función: cuentan cuando se usan como tales (llamadas, con un punto, un
    // tipo genérico, una plantilla, `?.` o `!` detrás), y no como parte de otra palabra ni de un
    // nombre con guiones. Con un borde de palabra a secas, la grilla de CSS que repite columnas
    // «auto» con guion y la palabra de encajar se tomaba por una prueba aislada, y una frase
    // en el nombre de una prueba también.
    `(?<![-\\w$])(${SKIP}If|runIf|xit|xdescribe|xtest|fit|fdescribe)(?=\\s*(?:[(.\x60<]|\\?\\.|!\\s*\\())`,
    `\\[\\s*["'](${SKIP}|${SKIP}If|runIf|only|todo|fixme)["']\\s*\\]`,
    `\\b${SKIP}\\s*:`,
    `\\{\\s*${SKIP}\\b`,
    "\\btodo\\s*:",
  ].join("|"),
);

const BIOME = ["biome", "ignore"].join("-");
const TS_IGNORAR = ["@ts", "ignore"].join("-");
const TS_ESPERAR = ["@ts", "expect", "error"].join("-");
const TS_NOCHECK = ["@ts", "nocheck"].join("-");
const marcasDeSupresion = new RegExp(
  [BIOME, TS_IGNORAR, TS_ESPERAR, TS_NOCHECK]
    .map((marca) => marca.replaceAll("-", "\\-"))
    .join("|"),
  "g",
);

const aserciones =
  /\bexpect\s*[(.]|\bexpectTypeOf\b|\bassert\s*[(.]|\bassert\.[a-zA-Z]+|\bt\.assert\b/g;

// Lo que deja sin efecto "exigir aserciones" desde el código de una prueba o de un ayudante: cambiar
// la configuración de vitest en marcha, o correr pruebas a la vez (vitest cuenta las aserciones de
// todas juntas, y una sin ninguna pasa con las de otra). Se arman por partes, como las de arriba.
const EN_MARCHA = ["set", "Config"].join("");
const A_LA_VEZ = ["con", "current"].join("");
const marcasQueApagan = new RegExp(
  [`\\b${EN_MARCHA}\\b`, `\\.${A_LA_VEZ}\\b`, `\\b${A_LA_VEZ}\\s*:`].join("|"),
);

const esCodigo = (ruta) => /\.[cm]?[jt]sx?$/.test(ruta);

// Un texto que es el nombre de una marca se conserva: es lo que va en `it["…"]`.
const NOMBRE_DE_MARCA = new RegExp(`^(${SKIP}|${SKIP}If|runIf|only|todo|fixme)$`);
// Con esto en la línea no hay certeza de dónde empieza un texto: una plantilla (su comilla o un
// `${`), el cierre de un comentario de bloque o un fin de línea que no es el `\n` del diff.
const EN_DUDA = /`|\$\{|\*\/|[\r\u2028\u2029]/;

/**
 * La línea sin el contenido de sus cadenas "…" y '…' de las que no hay duda: un título que dice
 * «de todo: …» no es una marca. Ante cualquier duda queda como está, y se mira entera: esta
 * regla es la única que ve un recorrido o unas pruebas a la vez, así que marcar de más es preferible
 * a no ver una marca. Por eso no es `tapar` (`codigo.mjs`), que no es un analizador. No se perdona
 * nada en un archivo con JSX ni desde la primera `/` o `<` fuera de una cadena (una expresión
 * regular, un comentario, una etiqueta).
 */
function sinCadenas(texto, { ruta = "", previa = "" } = {}) {
  if (/\.[jt]sx$/.test(ruta) || EN_DUDA.test(texto) || previa.endsWith("\\")) return texto;
  let salida = "";
  for (let i = 0; i < texto.length; i += 1) {
    const c = texto[i];
    if (c === "/" || c === "<") return salida + texto.slice(i);
    if (c !== '"' && c !== "'") {
      salida += c;
      continue;
    }
    let fin = i + 1;
    while (fin < texto.length && texto[fin] !== c) fin += texto[fin] === "\\" ? 2 : 1;
    if (fin >= texto.length) return salida + texto.slice(i);
    const dentro = texto.slice(i + 1, fin);
    salida += c + (NOMBRE_DE_MARCA.test(dentro) ? dentro : "") + c;
    i = fin;
  }
  return salida;
}

/**
 * Si una línea agregada a una prueba salta, aísla o deja pendiente una prueba (no se declara).
 * `ruta` es la del archivo y `previa` la línea que va antes en él.
 */
export function agregaMarcaDeSalto(texto, donde) {
  return marcasDeSalto.test(sinComentarios(sinCadenas(texto, donde)));
}

/**
 * Lo que queda de una línea al quitarle los comentarios. Una línea no es un comentario solo por
 * empezar con uno: después de un comentario de bloque que se cierra puede venir código.
 */
export function sinComentarios(texto) {
  const sinBloques = texto.replace(/\/\*.*?\*\//g, " ");
  if (/^\s*(\/\/|\/\*|\*)/.test(sinBloques)) return "";
  return sinBloques;
}

const esComentario = (texto) => sinComentarios(texto).trim() === "";

function contar(texto, patron) {
  return texto === null ? 0 : (texto.match(patron) ?? []).length;
}

/**
 * Las reglas de texto sobre lo que el PR cambió respecto de main. Devuelve los rojos (no se pueden
 * declarar) y los hallazgos (se pueden, con razón).
 */
export function reglasDeTexto({ cwd, main, punta, cambios }) {
  const rojos = [];
  const hallazgos = [];
  const avisos = [];
  for (const cambio of cambios) {
    const { estado, ruta, anterior } = cambio;
    if (estado === "D") continue;
    try {
      mirar(estado, ruta, anterior);
    } catch (error) {
      // Una lectura que falla corta la compuerta: de este archivo no se sabe qué cambió.
      throw new Error(`No se pudo leer ${ruta} para las reglas de texto: ${error.message}`);
    }
  }
  return { rojos, hallazgos, avisos };

  function mirarAserciones(ruta, anterior) {
    const tocadas = lineasAgregadas(cwd, main, punta, ruta, anterior).map((l) => l.numero);
    if (tocadas.length === 0) return;
    let propias;
    try {
      propias = comparadasConsigoMismas(mostrar(cwd, punta, ruta));
    } catch (error) {
      // No se declara: de un archivo que no se pudo leer no se sabe qué compara.
      rojos.push(`${ruta}: no se pudo leer para mirar sus aserciones: ${error.message}`);
      return;
    }
    const marcadas = propias.filter((a) => tocadas.some((n) => n >= a.desde && n <= a.hasta));
    if (marcadas.length === 0) return;
    hallazgos.push({
      tipo: "contra-si-misma",
      clave: ruta,
      archivo: ruta,
      mensaje: marcadas
        .map((a) => `${ruta}:${a.desde} compara un valor consigo mismo: ${a.texto}`)
        .join("\n    "),
    });
  }

  function mirarReloj(ruta, anterior) {
    const agregadas = lineasAgregadas(cwd, main, punta, ruta, anterior);
    if (agregadas.length === 0) return;
    let tapadas;
    try {
      tapadas = tapar(mostrar(cwd, punta, ruta)).split("\n");
    } catch (error) {
      // Si el lector ya lo dijo al mirar sus aserciones, es el mismo archivo y el mismo motivo.
      if (!rojos.some((r) => r.startsWith(`${ruta}: no se pudo leer`))) {
        rojos.push(`${ruta}: no se pudo leer para mirar sus esperas: ${error.message}`);
      }
      return;
    }
    const marcadas = [];
    for (const { numero, texto } of agregadas) {
      const clase = dependeDelReloj(texto, tapadas[numero - 1] ?? "");
      if (clase !== null)
        marcadas.push(`${ruta}:${numero} (${clase}): ${texto.trim().slice(0, 160)}`);
    }
    if (marcadas.length === 0) return;
    hallazgos.push({
      tipo: "reloj",
      clave: ruta,
      archivo: ruta,
      mensaje: `Líneas de prueba nuevas que dependen del reloj:\n    ${marcadas.join("\n    ")}`,
    });
  }

  function mirarPuertos(ruta, anterior) {
    const marcadas = lineasAgregadas(cwd, main, punta, ruta, anterior)
      .filter(({ texto }) => escribeUnPuerto(sinComentarios(texto)))
      .map(({ numero, texto }) => `${ruta}:${numero}: ${texto.trim().slice(0, 160)}`);
    if (marcadas.length === 0) return;
    hallazgos.push({
      tipo: "puerto",
      clave: ruta,
      archivo: ruta,
      mensaje: `Puertos escritos fuera de ${DONDE_VAN_LOS_PUERTOS}:\n    ${marcadas.join("\n    ")}`,
    });
  }

  function mirar(estado, ruta, anterior) {
    // Ninguna prueba se salta, se marca sola ni queda pendiente (no se declara). La red de texto mira
    // los archivos de prueba; un ayudante que salte algo lo ve la corrida, que no deja pasar ninguna
    // prueba saltada.
    if (esArchivoDePrueba(ruta) && esCodigo(ruta)) {
      const lineas = mostrar(cwd, punta, ruta).split("\n");
      for (const { numero, texto } of lineasAgregadas(cwd, main, punta, ruta, anterior)) {
        if (agregaMarcaDeSalto(texto, { ruta, previa: lineas[numero - 2] })) {
          rojos.push(
            `${ruta}:${numero} agrega una marca que salta, aísla o deja pendiente una prueba ` +
              `(no se puede declarar): ${texto.trim()}`,
          );
        }
      }
    }

    // Nada del lado de las pruebas deja sin efecto "exigir aserciones" (no se declara). La
    // configuración no entra aquí: la suya ya resuelta la mira el reportero de la compuerta.
    if (esDelLadoDePruebas(ruta) && esCodigo(ruta) && !esConfigDeVitest(ruta)) {
      for (const { numero, texto } of lineasAgregadas(cwd, main, punta, ruta, anterior)) {
        if (marcasQueApagan.test(sinComentarios(texto))) {
          rojos.push(
            `${ruta}:${numero} cambia la configuración de vitest en marcha o corre pruebas a la vez, ` +
              `y así "exigir aserciones" deja de valer (no se puede declarar): ${texto.trim()}`,
          );
        }
      }
    }

    // Una aserción que compara un valor consigo mismo pasa siempre (K1, ADR 0139). Solo las que el
    // PR escribe o toca; las que ya estaban en main sin tocar no.
    if (esDelLadoDePruebas(ruta) && esCodigo(ruta)) mirarAserciones(ruta, anterior);

    // Una espera o un tiempo medido que el PR escribe pide su razón (K2, ADR 0139).
    if (esDelLadoDePruebas(ruta) && esCodigo(ruta)) mirarReloj(ruta, anterior);

    // Un puerto escrito en una prueba es estado compartido entre corridas (K3, ADR 0139).
    if (esDelLadoDePruebas(ruta) && esCodigo(ruta) && ruta !== DONDE_VAN_LOS_PUERTOS) {
      mirarPuertos(ruta, anterior);
    }

    // Una prueba que existía no puede quedar con menos aserciones.
    if (estado !== "A" && esArchivoDePrueba(ruta)) {
      const antes = contar(mostrar(cwd, main, anterior ?? ruta), aserciones);
      const despues = contar(mostrar(cwd, punta, ruta), aserciones);
      if (despues < antes) {
        hallazgos.push({
          tipo: "afloja",
          clave: ruta,
          archivo: ruta,
          mensaje: `${ruta} tiene menos aserciones que en main (${antes} → ${despues})`,
        });
      }
    }

    // Las supresiones de lint y de tipos no suben sin razón.
    if (esCodigo(ruta)) {
      const antes = contar(mostrar(cwd, main, anterior ?? ruta), marcasDeSupresion);
      const despues = contar(mostrar(cwd, punta, ruta), marcasDeSupresion);
      if (despues > antes) {
        hallazgos.push({
          tipo: "supresion",
          clave: ruta,
          archivo: ruta,
          mensaje: `${ruta} suma supresiones de lint o de tipos (${antes} → ${despues})`,
        });
      }
    }

    // De una configuración de vitest solo la tabla de reservas de conexiones cambia sin razón.
    if (esConfigDeVitest(ruta) && estado === "A") {
      // Una configuración nueva en un paquete que ya existía cambia cómo corren sus pruebas.
      const carpeta = ruta.includes("/") ? ruta.slice(0, ruta.lastIndexOf("/")) : ".";
      if (mostrar(cwd, main, `${carpeta}/package.json`) !== null) {
        hallazgos.push({
          tipo: "config",
          clave: ruta,
          archivo: ruta,
          mensaje: `${ruta} es una configuración de vitest nueva en un paquete que ya existía`,
        });
      }
    }
    if (esConfigDeVitest(ruta) && estado !== "A") {
      const lineas = [
        ...lineasAgregadas(cwd, main, punta, ruta, anterior).map((l) => l.texto),
        ...lineasQuitadas(cwd, main, punta, ruta, anterior),
      ];
      const otras = lineas.filter(
        (texto) =>
          texto.trim() !== "" &&
          !esComentario(texto) &&
          !/^\s*"[^"]+\.(test|spec)\.[cm]?[jt]sx?":\s*\d+,?\s*$/.test(texto),
      );
      if (otras.length > 0) {
        hallazgos.push({
          tipo: "config",
          clave: ruta,
          archivo: ruta,
          mensaje: `${ruta} cambia algo más que la tabla de reservas de conexiones: ${otras[0].trim()}`,
        });
      }
    }

    if (/^scripts\/compuerta\//.test(ruta)) {
      avisos.push(`${ruta}: el cambio de la compuerta vale desde el PR siguiente, no para este.`);
    }
  }
}
