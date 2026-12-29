// Single format rule (ADR 0164): the product turns values into text for people only
// with the function of `@mixto/core` (`packages/core/src/format.ts`). It fails if, outside it, the
// product's code:
//   1. uses `Intl` for something other than comparing texts, enumerating or naming a type;
//   2. uses the `toLocale…String`, `toDateString`, `toTimeString`, `toUTCString`, `toFixed` or
//      `toPrecision`;
//   3. uses next-intl's formatter (`useFormatter`, `getFormatter`);
//   4. gives the chart library a formatter written by hand (`formatter`,
//      `valueFormatter` and their relatives): only the layer sets them, with the function;
// or if the function imports something from `node:` (the browser loads it).
// Each exception says what it uses, in which file and why. One no longer needed is also a
// failure. It does not read the language messages: ICU marks (`{count, plural, …}`) are left out.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

export const FORMAT_MODULE = "packages/core/src/format.ts";

/** What of `Intl` writes no value: sorting, enumerating, reading a tag and the types. */
const HARMLESS_INTL = /^(?:Collator|supportedValuesOf|Locale|\w+(?:Options|Part|PartTypes))$/;

const RULES = [
  /\bIntl\b(?:\s*\??\.\s*(\w+))?/g,
  /\b(toLocaleString|toLocaleDateString|toLocaleTimeString|toDateString|toTimeString|toUTCString|toFixed|toPrecision)\b/g,
  /\b(useFormatter|getFormatter)\b/g,
];

/** The only place that gives formatters to the chart library. */
export const CHART_FORMAT_MODULE = "packages/charts/src/value-format.ts";

/** A property or method with the name the library receives a formatter by. */
const CHART_FORMATTER = /(?<![\w.])["']?((?:[a-z]\w*)?[Ff]ormatter)["']?\s*(?::|\([^)]*\)\s*\{)/g;
/** The names the chart library reads. */
const CHART_FORMATTER_NAMES = new Set([
  "formatter",
  "valueFormatter",
  "labelFormatter",
  "pageFormatter",
  "itemNameFormatter",
]);

/** `{ file: { uses: [...], why } }`. */
export const EXCEPTIONS = {
  "packages/core/src/zone-clock.ts": {
    uses: ["Intl.DateTimeFormat"],
    why: "the zone reader: the clock time of an instant, to do arithmetic, not to write it",
  },
  "packages/query/src/measure/shape-measure.ts": {
    uses: ["toFixed"],
    why: "measurement script for whoever develops; it is not product",
  },
  "packages/db/src/test-gate.ts": {
    uses: ["toFixed"],
    why: "notices of the tests' shift, for whoever develops",
  },
  "packages/db/src/test-gate-notice.ts": {
    uses: ["toFixed"],
    why: "notices of the tests' shift, for whoever develops",
  },
  "apps/web/src/lib/theme-css.ts": {
    uses: ["toFixed"],
    why: "writes a CSS measure, which the browser reads",
  },
  "packages/connectors/src/values.ts": {
    uses: ["toPrecision"],
    why: "looks for the number with fewest digits that is the same 4-byte number the source sent; it returns a number, it writes no text",
  },
  "apps/web/src/lib/engine-locale.ts": {
    uses: ["Intl.NumberFormat"],
    why: "asks whether the browser brings data of a language (`supportedLocalesOf`); it writes no values",
  },
  "apps/web/src/components/forms/workspace-fields.tsx": {
    uses: ["Intl.DisplayNames"],
    why: "names countries and languages of a list; it writes no values",
  },
  "apps/web/src/lib/use-currency-options.ts": {
    uses: ["Intl.DisplayNames"],
    why: "names the currencies of a list; it writes no values",
  },
};

const CODE = /\.(c|m)?(t|j)sx?$/;
const NOT_PRODUCT = /(\.(test|spec)\.[cm]?[jt]sx?$)|(\/(testing|conformance|fixtures|__tests__)\/)/;
const SKIP_DIRS = new Set(["node_modules", ".next", "dist"]);
/** The gallery of the library trial is not product (ADR 0142). */
const PRODUCT = /^(apps\/web\/src|packages\/[^/]+\/src)\//;

/** Whether the path is product code: neither tests nor what only they use. */
export function isProductCode(path) {
  return PRODUCT.test(path) && CODE.test(path) && !NOT_PRODUCT.test(path);
}

/** The text without the lines that are comments or one-line block comments. */
export function codeLines(text) {
  return text
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, (comment) => comment.replace(/[^\n]/g, ""))
    .split("\n")
    .map((line) => (/^\s*\/\//.test(line) ? "" : line.replace(/\/\*.*?\*\//g, " ")));
}

/** The forbidden uses of a text: `{ line, use }`. */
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

/** `files`: `[path with /, text]`. Returns the problems, one per line. */
export function formatProblems(files, exceptions = EXCEPTIONS) {
  const problems = [];
  const used = new Set();
  for (const [path, text] of files) {
    if (path === FORMAT_MODULE) {
      codeLines(text).forEach((line, index) => {
        if (/(["'`])node:/.test(line)) {
          problems.push(`${path}:${index + 1}: the browser loads the format function`);
        }
      });
      continue;
    }
    if (!isProductCode(path)) continue;
    for (const { line, use } of formatUses(text)) {
      if (path === CHART_FORMAT_MODULE && CHART_FORMATTER_NAMES.has(use)) continue;
      if (exceptions[path]?.uses.includes(use)) used.add(`${path} ${use}`);
      else problems.push(`${path}:${line}: ${use} formats outside ${FORMAT_MODULE}`);
    }
  }
  for (const [path, { uses }] of Object.entries(exceptions)) {
    for (const use of uses) {
      if (!used.has(`${path} ${use}`)) problems.push(`unused exception: ${path}, ${use}`);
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

if (calledDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const problems = formatProblems(productFiles(root));
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("Single format: no uses outside the function.");
}
