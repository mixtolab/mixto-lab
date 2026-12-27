// Ningún candado suelto de la base (`pg_advisory_*`) en el código del producto (ADR 0067).
// Un candado de número suelto no es de nadie: cualquier sesión de la misma base que repita el
// número lo toma, también la consulta de una persona por el almacén (ADR 0033, ADR 0054). El turno
// de cada cosa que lo necesita va sobre algo que solo la app puede nombrar, como una tabla.
//
// Uso: node scripts/check-advisory-locks.mjs
// Mira el texto de los archivos de código y SQL de `apps/`, `packages/` y `deploy/`, sin contar
// los comentarios (un comentario que explica por qué no se usa uno no es un uso). No mira las
// pruebas: sus compuertas y sus casos de contención las arma cada prueba. Falla si encuentra
// alguno, salvo en `PERMITIDOS`: archivos de apoyo de las pruebas, cuya llave sale del nombre de
// una base de prueba que ellos mismos crean, y que además no pueden usar un número escrito.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

const DIRS = ["apps", "packages", "deploy"];
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "build", ".turbo", "coverage", "out"]);
const TEST = /\.(test|spec)\.(c|m)?(t|j)sx?$/;
const CODE = /\.(c|m)?(t|j)sx?$/;
const SQL = /\.sql$/;
const ADVISORY = /\bpg_(?:try_)?advisory_\w+/g;

/**
 * Archivos de apoyo de las pruebas que sí usan candados sueltos, con su razón. Solo corren en el
 * Postgres de prueba y toman la llave de un nombre de base; una llave escrita con número falla.
 */
export const PERMITIDOS = new Map([
  [
    "packages/db/src/test-database-cleanup.ts",
    "apoyo de las pruebas (ADR 0053): la llave sale del nombre de la base de prueba",
  ],
  [
    "packages/db/src/test-gate.ts",
    "apoyo de las pruebas (ADR 0086): la llave sale del nombre del semáforo, en su propio espacio",
  ],
]);

/** Palabras tras las cuales una `/` abre una expresión regular y no una división. */
const ANTES_DE_REGEX = new Set([
  "return",
  "typeof",
  "case",
  "delete",
  "void",
  "throw",
  "in",
  "of",
  "new",
  "else",
  "do",
]);

/**
 * Si en `texto[i]` (una `/`) empieza una expresión regular, devuelve dónde termina (el índice de
 * su `/` de cierre); si no, -1. Se decide por lo que va antes: después de un operador, un paréntesis
 * que abre o el inicio, es una expresión regular; después de un valor, es una división. Una
 * expresión regular no cruza líneas: si no cierra en la suya, no lo era.
 */
export function finDeRegex(texto, i, anterior) {
  const previo = anterior.trimEnd();
  const ultima = previo.at(-1);
  if (ultima !== undefined && !"(,=:[!&|?{};+-*%<>~^".includes(ultima)) {
    const palabra = /[A-Za-z_$][\w$]*$/.exec(previo)?.[0];
    if (palabra === undefined || !ANTES_DE_REGEX.has(palabra)) return -1;
  }
  let enClase = false;
  for (let j = i + 1; j < texto.length; j += 1) {
    const c = texto[j];
    if (c === "\n") return -1;
    if (c === "\\") j += 1;
    else if (c === "[") enClase = true;
    else if (c === "]") enClase = false;
    else if (c === "/" && !enClase) return j;
  }
  return -1;
}

/**
 * Devuelve el texto sin sus comentarios, con las mismas líneas. Las cadenas y las plantillas se
 * dejan: ahí es donde viaja el SQL. En SQL son comentarios `--` y los de bloque; en código, `//` y
 * los de bloque.
 */
export function sinComentarios(texto, esSql) {
  let salida = "";
  let i = 0;
  const pila = []; // llaves abiertas de `${` dentro de plantillas
  let modo = "codigo"; // codigo | plantilla
  while (i < texto.length) {
    const c = texto[i];
    const d = texto[i + 1];
    if (modo === "plantilla") {
      if (c === "\\") {
        salida += c + (d ?? "");
        i += 2;
      } else if (c === "`") {
        salida += c;
        i += 1;
        modo = "codigo";
      } else if (c === "$" && d === "{") {
        salida += "${";
        i += 2;
        pila.push(1);
        modo = "codigo";
      } else {
        salida += c;
        i += 1;
      }
      continue;
    }
    const abreLinea = esSql ? c === "-" && d === "-" : c === "/" && d === "/";
    if (abreLinea) {
      while (i < texto.length && texto[i] !== "\n") i += 1;
      continue;
    }
    if (!esSql && c === "/" && d !== "/" && d !== "*") {
      const fin = finDeRegex(texto, i, salida);
      if (fin !== -1) {
        salida += texto.slice(i, fin + 1);
        i = fin + 1;
        continue;
      }
    }
    if (c === "/" && d === "*") {
      const fin = texto.indexOf("*/", i + 2);
      const hasta = fin === -1 ? texto.length : fin + 2;
      for (let k = i; k < hasta; k += 1) if (texto[k] === "\n") salida += "\n";
      i = hasta;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < texto.length && texto[j] !== c) {
        if (texto[j] === "\\" && !esSql) j += 1;
        else if (texto[j] === "\n" && !esSql) break;
        j += 1;
      }
      salida += texto.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === "`" && !esSql) {
      salida += c;
      i += 1;
      modo = "plantilla";
      continue;
    }
    if (pila.length > 0 && !esSql) {
      if (c === "{") pila[pila.length - 1] += 1;
      if (c === "}") {
        pila[pila.length - 1] -= 1;
        if (pila[pila.length - 1] === 0) {
          pila.pop();
          salida += c;
          i += 1;
          modo = "plantilla";
          continue;
        }
      }
    }
    salida += c;
    i += 1;
  }
  return salida;
}

/** ¿El primer argumento de esta llamada es un parámetro (`$1`) y no un número escrito? */
function llavePorParametro(codigo, desde) {
  const resto = codigo.slice(desde).replace(/^\s*\(\s*/, "");
  return /^\$\d/.test(resto);
}

/** Usos de `pg_advisory_*` en un texto, sin contar comentarios. Una línea por uso. */
export function usosEnTexto(texto, esSql = false) {
  const codigo = sinComentarios(texto, esSql);
  const usos = [];
  for (const m of codigo.matchAll(ADVISORY)) {
    const linea = codigo.slice(0, m.index).split("\n").length;
    usos.push({
      linea,
      nombre: m[0],
      porParametro: llavePorParametro(codigo, m.index + m[0].length),
    });
  }
  return usos;
}

function* archivos(raiz, dir) {
  for (const entrada of readdirSync(join(raiz, dir), { withFileTypes: true })) {
    const ruta = join(dir, entrada.name);
    if (entrada.isDirectory()) {
      if (!SKIP_DIRS.has(entrada.name)) yield* archivos(raiz, ruta);
    } else if (!TEST.test(entrada.name) && (CODE.test(entrada.name) || SQL.test(entrada.name))) {
      yield ruta;
    }
  }
}

/** Problemas del repo en `raiz`: cada uso de un candado suelto fuera de lo permitido. */
export function problemasDeCandados(raiz) {
  const problemas = [];
  for (const base of DIRS) {
    let lista;
    try {
      lista = [...archivos(raiz, base)];
    } catch {
      continue; // la carpeta no existe en esta copia
    }
    for (const ruta of lista) {
      const clave = ruta.split(sep).join("/");
      const usos = usosEnTexto(readFileSync(join(raiz, ruta), "utf8"), SQL.test(ruta));
      for (const uso of usos) {
        if (PERMITIDOS.has(clave) && uso.porParametro) continue;
        const porque = PERMITIDOS.has(clave)
          ? "ni siquiera en un archivo de apoyo se escribe el número: pasa la llave como parámetro"
          : "el turno va sobre algo que solo la app nombra, como una tabla (ADR 0067)";
        problemas.push(`${clave}:${uso.linea}: ${uso.nombre}: ${porque}`);
      }
    }
  }
  return problemas;
}

if (llamadoDirecto(import.meta.url)) {
  const raiz = process.cwd();
  const problemas = problemasDeCandados(raiz);
  if (problemas.length > 0) {
    console.error("Candados sueltos de la base (`pg_advisory_*`) en el producto:");
    for (const p of problemas) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`Sin candados sueltos en ${DIRS.join(", ")}.`);
}
