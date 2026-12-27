// Regla del lector único de zonas (ADR 0187): la hora de reloj de una zona horaria la lee solo
// `packages/core/src/zone-clock.ts`, y la escribe para personas solo `packages/core/src/format.ts`.
// Falla si, fuera de esos dos archivos, el código del producto:
//   1. nombra `DateTimeFormat`, también para leer la zona del equipo (eso es `deviceTimeZone`, del
//      lector);
//   2. nombra `Temporal`, que también sabe leer una zona.
// Es más estricta que «un `DateTimeFormat` con `timeZone`»: las opciones pueden llegar en una
// variable, y eso no se ve en el texto. No tiene excepciones: un archivo que necesite leer una zona
// usa el lector. No lee los comentarios.
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";
import { codeLines, FORMAT_MODULE, isProductCode, productFiles } from "./check-format.mjs";

export const ZONE_READER = "packages/core/src/zone-clock.ts";

/** Los únicos que preguntan por una zona: el lector, y la función que escribe valores. */
export const ZONE_READERS = new Set([ZONE_READER, FORMAT_MODULE]);

const NAMES = /\b(DateTimeFormat|Temporal)\b/g;

/** Las lecturas de zona de un texto: `{ line, use }`. */
export function zoneReads(text) {
  const code = codeLines(text).join("\n");
  const found = [];
  for (const match of code.matchAll(NAMES)) {
    const at = match.index;
    const line = code.slice(0, at).split("\n").length;
    found.push({ line, use: match[1] });
  }
  return found;
}

/** `files`: `[ruta con /, texto]`. Devuelve los problemas, uno por línea. */
export function zoneReaderProblems(files) {
  const problems = [];
  for (const [path, text] of files) {
    if (ZONE_READERS.has(path) || !isProductCode(path)) continue;
    for (const { line, use } of zoneReads(text)) {
      problems.push(`${path}:${line}: ${use} lee una zona fuera de ${ZONE_READER}`);
    }
  }
  return problems;
}

if (llamadoDirecto(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const problems = zoneReaderProblems(productFiles(root));
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("Lector único de zonas: nadie más lee una zona.");
}
