// Busca en un armado de la app cualquier rastro de los widgets de prueba (`mixto.testOnly`, ADR
// 0166): en `.next` (los trozos, el mapa de cargas del navegador y las trazas `.nft.json`) o en la
// carpeta de una imagen. Sin `MIXTO_BUILD_TEST_WIDGETS=1` no tiene que haber ninguno. Ningún armado
// trae nunca los arneses de los recorridos (`apps/web/e2e/`): la red de imágenes de prueba (ADR
// 0212) lleva una marca que empieza igual (`mx-marca-prueba-origen-imagenes`), y esta misma
// revisión la encuentra si alguien la importa desde la app.
//
// Uso: node scripts/widgets-de-prueba-en-armado.mjs <carpeta>
// Sale con 1 si encuentra uno, o si la carpeta no parece un armado (así no pasa en verde sin
// haber mirado).
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

const { findWidgets } = createRequire(import.meta.url)("./connectors-installed.cjs");

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** La marca que todo widget de prueba escribe en su componente. */
export const TEST_WIDGET_MARK = "mx-marca-prueba-";

/**
 * Lo que delata a un widget de prueba: la marca de su componente y el tipo de cada uno, que está en
 * el nombre de su paquete, en su carpeta y en el mapa de cargas del navegador.
 */
export function testWidgetMarks(root) {
  const types = findWidgets(root)
    .filter((widget) => widget.testOnly)
    .map((widget) => widget.type);
  return [TEST_WIDGET_MARK, ...types];
}

/**
 * La caché del empaquetador (`.next/cache`): no se despliega (la imagen no la copia y `standalone` no
 * la lleva) y guarda entradas de armados anteriores, así que no dice qué trae este.
 */
const TOOL_CACHE = "cache";

/** Los archivos de `dir`, sin seguir enlaces (un enlace cuenta por su nombre). */
function* walk(dir, top = true) {
  for (const name of readdirSync(dir).sort()) {
    if (top && name === TOOL_CACHE) continue;
    const path = join(dir, name);
    const kind = lstatSync(path);
    if (kind.isDirectory()) yield* walk(path, false);
    else yield { path, link: kind.isSymbolicLink() };
  }
}

/**
 * Cada archivo de `dir` que nombra una de `marks`, en su ruta o en su contenido. Lanza si `dir` no
 * parece un armado de la app: no existe o no tiene trozos del navegador (`static/chunks/*.js`).
 */
export function findTestWidgets(dir, marks) {
  const base = resolve(dir);
  let files;
  try {
    files = [...walk(base)];
  } catch (error) {
    throw new Error(`No se pudo leer ${dir}: ${error instanceof Error ? error.message : error}`);
  }
  const chunks = files.filter(
    (f) => !f.link && f.path.endsWith(".js") && f.path.includes(`${sep}static${sep}chunks${sep}`),
  );
  if (chunks.length === 0) {
    throw new Error(`${dir} no parece un armado de la app: no tiene static/chunks/*.js`);
  }
  const found = [];
  for (const file of files) {
    const where = relative(base, file.path).split(sep).join("/");
    const inPath = marks.filter((mark) => where.includes(mark));
    const inText = file.link ? [] : marks.filter((mark) => readFileSync(file.path).includes(mark));
    const hits = [...new Set([...inPath, ...inText])];
    if (hits.length > 0) found.push({ file: where, marks: hits });
  }
  return { files: files.length, found };
}

if (llamadoDirecto(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Uso: node scripts/widgets-de-prueba-en-armado.mjs <carpeta del armado>");
    process.exit(1);
  }
  try {
    const { files, found } = findTestWidgets(dir, testWidgetMarks(ROOT));
    if (found.length > 0) {
      console.error(
        `El armado trae widgets de prueba (se arma sin MIXTO_BUILD_TEST_WIDGETS=1, ADR 0166):\n${found
          .map((f) => `  - ${f.file}: ${f.marks.join(", ")}`)
          .join("\n")}`,
      );
      process.exit(1);
    }
    console.log(`Sin widgets de prueba: ${files} archivos mirados en ${dir}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
