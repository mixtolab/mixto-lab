// Cada ADR de `docs/adr/` tiene su fila en el índice (`docs/adr/README.md`), y cada fila apunta a
// un archivo que existe (clase K6c, ADR 0140).
//
// Uso: node scripts/check-adr-index.mjs
// Se compara archivo por archivo, por el número: las filas no llevan enlaces. Da rojo si dos
// archivos o dos filas repiten un número. También da rojo si no puede mirar (K14): la carpeta o el
// índice no se leen, no hay tabla, la tabla está rota (cortada, sin cabecera o con una fila que no
// se entiende) o en `docs/adr/` hay algo que no es `README.md` ni `NNNN-tema.md`. No mira el orden
// de las filas.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

const CARPETA = "docs/adr";
const INDICE = `${CARPETA}/README.md`;
const NOMBRE = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const SEPARADOR = /^\|(?:\s*:?-{3,}:?\s*\|){3}\s*$/;
const NUMERO = /^\d{4}$/;

/** Las celdas de una línea de tabla (`| a | b |`); `\|` es texto. Nulo si no cierra con `|`. */
function celdas(linea) {
  const partes = linea.trimEnd().split(/(?<!\\)\|/);
  if (partes.length < 3 || partes[0] !== "" || partes.at(-1) !== "") return null;
  return partes.slice(1, -1).map((celda) => celda.trim());
}

/** Las filas de la tabla del índice (`{ numero, linea }`) y lo que no se pudo leer de ella. */
export function filasDelIndice(texto) {
  const filas = [];
  const problemas = [];
  const lineas = texto.split("\n");
  const marcar = (i, que) => problemas.push(`${INDICE}:${i + 1}: ${que}`);
  const inicio = lineas.findIndex((l) => l.startsWith("|"));
  if (inicio === -1)
    return { filas, problemas: [`${INDICE}:1: no hay ninguna tabla de decisiones`] };
  if (celdas(lineas[inicio])?.[0] !== "N.º" || !SEPARADOR.test(lineas[inicio + 1] ?? "")) {
    marcar(inicio, "la tabla no empieza con su cabecera (`| N.º | … | … |`) y su separador");
    return { filas, problemas };
  }
  let i = inicio + 2;
  for (; i < lineas.length && lineas[i].startsWith("|"); i += 1) {
    const partes = celdas(lineas[i]);
    if (partes?.length !== 3 || !NUMERO.test(partes[0]) || partes.slice(1).includes("")) {
      marcar(i, "fila que no se entiende: tiene que ser `| NNNN | decisión | fase y tarea |`");
    } else {
      filas.push({ numero: partes[0], linea: i + 1 });
    }
  }
  for (; i < lineas.length; i += 1) {
    if (/^\s*\|/.test(lineas[i]) || /^\s*\d{4}\s*\|/.test(lineas[i])) {
      marcar(i, "fila fuera de la tabla: la tabla está cortada o le falta la barra del comienzo");
    }
  }
  if (filas.length === 0) marcar(inicio, "la tabla no tiene ninguna fila que se entienda");
  return { filas, problemas };
}

/** Lo que se miró en el repo en `raiz` y sus problemas, una línea por cada uno. */
export function revisarIndiceDeAdr(raiz) {
  let nombres;
  let texto;
  try {
    nombres = readdirSync(join(raiz, CARPETA)).sort();
    texto = readFileSync(join(raiz, INDICE), "utf8");
  } catch (error) {
    return {
      archivos: 0,
      filas: 0,
      problemas: [`${INDICE}:1: no se pudo mirar el índice: ${error.message}`],
    };
  }
  const { filas, problemas } = filasDelIndice(texto);
  const porNumero = new Map();
  let archivos = 0;
  for (const nombre of nombres) {
    if (nombre === "README.md") continue;
    const numero = NOMBRE.exec(nombre)?.[1];
    if (numero === undefined) {
      problemas.push(`${CARPETA}/${nombre}:1: no se llama \`NNNN-tema.md\``);
      continue;
    }
    archivos += 1;
    if (porNumero.has(numero)) {
      problemas.push(`${CARPETA}/${nombre}:1: repite el número de ${porNumero.get(numero)}`);
    } else {
      porNumero.set(numero, nombre);
    }
  }
  if (archivos === 0) problemas.push(`${INDICE}:1: no se encontró ningún ADR en ${CARPETA}`);
  const conFila = new Map();
  for (const { numero, linea } of filas) {
    if (conFila.has(numero)) {
      problemas.push(`${INDICE}:${linea}: el ${numero} ya tiene fila en la ${conFila.get(numero)}`);
      continue;
    }
    conFila.set(numero, linea);
    if (!porNumero.has(numero)) {
      problemas.push(`${INDICE}:${linea}: la fila del ${numero} no tiene archivo en ${CARPETA}`);
    }
  }
  for (const [numero, nombre] of porNumero) {
    if (!conFila.has(numero)) {
      problemas.push(`${CARPETA}/${nombre}:1: no tiene fila en ${INDICE}`);
    }
  }
  return { archivos, filas: filas.length, problemas };
}

if (llamadoDirecto(import.meta.url)) {
  const { archivos, filas, problemas } = revisarIndiceDeAdr(process.cwd());
  if (problemas.length > 0) {
    console.error(`El índice de ${CARPETA} no calza con sus archivos:`);
    for (const problema of problemas) console.error(`  - ${problema}`);
    process.exit(1);
  }
  console.log(`Índice de ADR al día: ${archivos} archivos y ${filas} filas.`);
}
