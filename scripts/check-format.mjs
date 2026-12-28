// Regla del formato único (ADR 0164): el producto convierte valores en texto para personas solo
// con la función de `@mixto/core` (`packages/core/src/format.ts`). Falla si, fuera de ella, el
// código del producto:
//   1. usa `Intl` para algo que no sea comparar textos, enumerar o nombrar un tipo;
//   2. usa los `toLocale…String`, `toDateString`, `toTimeString`, `toUTCString`, `toFixed` o
//      `toPrecision`;
//   3. usa el formateador de next-intl (`useFormatter`, `getFormatter`);
//   4. le da a la librería de gráficos un formateador escrito a mano (`formatter`,
//      `valueFormatter` y sus parientes): solo los pone la capa, con la función;
// o si la función importa algo de `node:` (la carga el navegador).
// Cada excepción dice qué usa, en qué archivo y por qué. Una que ya no hace falta también es una
// falla. No lee los mensajes de idioma: las marcas ICU (`{count, plural, …}`) quedan fuera.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

export const FORMAT_MODULE = "packages/core/src/format.ts";

/** Lo de `Intl` que no escribe un valor: ordenar, enumerar, leer una etiqueta y los tipos. */
const HARMLESS_INTL = /^(?:Collator|supportedValuesOf|Locale|\w+(?:Options|Part|PartTypes))$/;

const RULES = [
  /\bIntl\b(?:\s*\??\.\s*(\w+))?/g,
  /\b(toLocaleString|toLocaleDateString|toLocaleTimeString|toDateString|toTimeString|toUTCString|toFixed|toPrecision)\b/g,
  /\b(useFormatter|getFormatter)\b/g,
];

/** El único lugar que le da formateadores a la librería de gráficos. */
export const CHART_FORMAT_MODULE = "packages/charts/src/value-format.ts";

/** Una propiedad o un método con el nombre con que la librería recibe un formateador. */
const CHART_FORMATTER = /(?<![\w.])["']?((?:[a-z]\w*)?[Ff]ormatter)["']?\s*(?::|\([^)]*\)\s*\{)/g;
/** Los nombres que la librería de gráficos lee. */
const CHART_FORMATTER_NAMES = new Set([
  "formatter",
  "valueFormatter",
  "labelFormatter",
  "pageFormatter",
  "itemNameFormatter",
]);

/** `{ archivo: { uses: [...], why } }`. */
export const EXCEPTIONS = {
  "packages/core/src/zone-clock.ts": {
    uses: ["Intl.DateTimeFormat"],
    why: "el lector de zonas: la hora de reloj de un instante, para hacer cuentas, no para escribirla",
  },
  "packages/query/src/measure/shape-measure.ts": {
    uses: ["toFixed"],
    why: "guion de medición para quien desarrolla; no es producto",
  },
  "packages/db/src/test-gate.ts": {
    uses: ["toFixed"],
    why: "avisos del turno de las pruebas, para quien desarrolla",
  },
  "packages/db/src/test-gate-notice.ts": {
    uses: ["toFixed"],
    why: "avisos del turno de las pruebas, para quien desarrolla",
  },
  "apps/web/src/lib/theme-css.ts": {
    uses: ["toFixed"],
    why: "escribe una medida de CSS, que la lee el navegador",
  },
  "packages/connectors/src/values.ts": {
    uses: ["toPrecision"],
    why: "busca el número de menos cifras que es el mismo número de 4 bytes que mandó la fuente; devuelve un número, no escribe texto",
  },
  "apps/web/src/lib/engine-locale.ts": {
    uses: ["Intl.NumberFormat"],
    why: "pregunta si el navegador trae datos de un idioma (`supportedLocalesOf`); no escribe valores",
  },
  "apps/web/src/components/forms/workspace-fields.tsx": {
    uses: ["Intl.DisplayNames"],
    why: "nombra países e idiomas de una lista; no escribe valores",
  },
  "apps/web/src/lib/use-currency-options.ts": {
    uses: ["Intl.DisplayNames"],
    why: "nombra las monedas de una lista; no escribe valores",
  },
};

const CODE = /\.(c|m)?(t|j)sx?$/;
const NOT_PRODUCT = /(\.(test|spec)\.[cm]?[jt]sx?$)|(\/(testing|conformance|fixtures|__tests__)\/)/;
const SKIP_DIRS = new Set(["node_modules", ".next", "dist"]);
/** La galería de la prueba de librerías no es producto (ADR 0142). */
const PRODUCT = /^(apps\/web\/src|packages\/[^/]+\/src)\//;

/** Si la ruta es código del producto: ni pruebas, ni lo que solo usan ellas. */
export function isProductCode(path) {
  return PRODUCT.test(path) && CODE.test(path) && !NOT_PRODUCT.test(path);
}

/** El texto sin las líneas que son comentario ni los comentarios de bloque de una línea. */
export function codeLines(text) {
  return text
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, (comment) => comment.replace(/[^\n]/g, ""))
    .split("\n")
    .map((line) => (/^\s*\/\//.test(line) ? "" : line.replace(/\/\*.*?\*\//g, " ")));
}

/** Los usos prohibidos de un texto: `{ line, use }`. */
export function formatUses(text) {
  const found = [];
  codeLines(text).forEach((line, index) => {
    for (const rule of RULES) {
      for (const match of line.matchAll(rule)) {
        const isIntl = match[0].startsWith("Intl");
        if (isIntl && match[1] !== undefined && HARMLESS_INTL.test(match[1])) continue;
        const use = isIntl ? (match[1] === undefined ? "Intl" : `Intl.${match[1]}`) : match[1];
        found.push({ line: index + 1, use });
      }
    }
    for (const [, name] of line.matchAll(CHART_FORMATTER)) {
      if (CHART_FORMATTER_NAMES.has(name)) found.push({ line: index + 1, use: name });
    }
  });
  return found;
}

/** `files`: `[ruta con /, texto]`. Devuelve los problemas, uno por línea. */
export function formatProblems(files, exceptions = EXCEPTIONS) {
  const problems = [];
  const used = new Set();
  for (const [path, text] of files) {
    if (path === FORMAT_MODULE) {
      codeLines(text).forEach((line, index) => {
        if (/(["'`])node:/.test(line)) {
          problems.push(`${path}:${index + 1}: la función de formato la carga el navegador`);
        }
      });
      continue;
    }
    if (!isProductCode(path)) continue;
    for (const { line, use } of formatUses(text)) {
      if (path === CHART_FORMAT_MODULE && CHART_FORMATTER_NAMES.has(use)) continue;
      if (exceptions[path]?.uses.includes(use)) used.add(`${path} ${use}`);
      else problems.push(`${path}:${line}: ${use} formatea fuera de ${FORMAT_MODULE}`);
    }
  }
  for (const [path, { uses }] of Object.entries(exceptions)) {
    for (const use of uses) {
      if (!used.has(`${path} ${use}`)) problems.push(`excepción sin uso: ${path}, ${use}`);
    }
  }
  return problems;
}

export function productFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path);
      } else if (CODE.test(entry.name)) {
        files.push([path, readFileSync(join(root, path.split("/").join(sep)), "utf8")]);
      }
    }
  };
  walk("apps/web/src");
  for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const src = `packages/${entry.name}/src`;
    if (readdirSync(join(root, "packages", entry.name)).includes("src")) walk(src);
  }
  return files;
}

if (llamadoDirecto(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const problems = formatProblems(productFiles(root));
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("Formato único: sin usos fuera de la función.");
}
