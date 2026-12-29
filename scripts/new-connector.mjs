// Creates a new connector from the template (`packages/connector-plantilla`).
//
//   pnpm connector:new <id>         (id: lowercase letters, numbers and hyphens: "spreadsheets")
//
// It copies the template to `packages/connector-<id>` changing the names. It touches nothing outside
// that folder except, on running `pnpm install`, the lockfile (ADR 0044). There is no need to register it in
// the app: on installing, `.pnpmfile.cjs` adds it to the app and its registry builds itself (ADR 0081).
// It also brings its case for the image test (`imagen/caso.mjs`), which is discovered on its own.
// Afterwards one has to install and write the driver; the guide says how (docs/connectors/guide.md).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

export const TEMPLATE_DIR = "packages/connector-plantilla";
/** What of the template is not copied: its creation test and what is generated. */
const SKIP = new Set(["node_modules", "verificacion", "dist", ".turbo"]);
const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** What is left of the template if some name change was forgotten. */
const LEFTOVERS =
  /connector-plantilla|createPlantilla|PlantillaOptions|plantillaDriver|plantillaHarness|PLANTILLA_|id: "plantilla"|connectorId = "plantilla"/;

const words = (id) => id.split("-");
const pascal = (id) =>
  words(id)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("");
const camel = (id) => pascal(id)[0].toLowerCase() + pascal(id).slice(1);
const upper = (id) => words(id).join("_").toUpperCase();
const title = (id) =>
  words(id)
    .join(" ")
    .replace(/^./, (c) => c.toUpperCase());

/** The name changes, from longest to shortest. */
export function replacements(id) {
  return [
    // The template is marked so the app does not carry it; the new connector is carried (ADR 0081).
    ['    "template": true,\n', ""],
    ["connector-plantilla", `connector-${id}`],
    // The creation test (`verificacion/`) is not copied: the new connector does not run it.
    ['\n    include: ["src/**/*.test.ts", "verificacion/**/*.test.ts"],', ""],
    // Nor do the types check it: the template checks `verificacion/` with `pnpm typecheck`.
    ['"include": ["src", "verificacion"]', '"include": ["src"]'],
    ["createPlantillaConnector", `create${pascal(id)}Connector`],
    ["PlantillaOptions", `${pascal(id)}Options`],
    ["plantillaDriver", `${camel(id)}Driver`],
    ["plantillaHarness", `${camel(id)}Harness`],
    ["PLANTILLA_", `${upper(id)}_`],
    ['id: "plantilla"', `id: "${id}"`],
    // The image case (`imagen/caso.mjs`) declares the connector's id.
    ['connectorId = "plantilla"', `connectorId = "${id}"`],
    ['"Template source"', `"${title(id)}"`],
    ['"Fuente de plantilla"', `"${title(id)}"`],
    [
      "A starting point for a new connector. Replace it with your source.",
      "TODO: describe the source in one sentence.",
    ],
    [
      "Un punto de partida para un conector nuevo. Cámbialo por tu fuente.",
      "TODO: describe la fuente en una frase.",
    ],
    [
      "Plantilla para escribir un conector nuevo: pasa la suite de conformidad con una fuente de mentira",
      `TODO: describe the ${title(id)} connector`,
    ],
  ];
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** Creates `packages/connector-<id>` under `root` and returns the paths created (relative to `root`). */
export function scaffold(root, id) {
  if (!ID.test(id) || id.length > 40) {
    throw new Error(
      `"${id}" does not work as an id: lowercase letters, numbers and hyphens, starting with a letter`,
    );
  }
  if (id === "plantilla") throw new Error('"plantilla" is the name of the template itself');
  const from = join(root, TEMPLATE_DIR);
  const to = join(root, "packages", `connector-${id}`);
  if (!existsSync(from)) throw new Error(`I cannot find the template in ${TEMPLATE_DIR}`);
  if (existsSync(to)) throw new Error(`packages/connector-${id} already exists`);
  const created = [];
  for (const file of walk(from)) {
    let text = readFileSync(file, "utf8");
    for (const [before, after] of replacements(id)) text = text.replaceAll(before, after);
    if (LEFTOVERS.test(text)) {
      throw new Error(`${relative(root, file)}: a template name was left unchanged`);
    }
    const target = join(to, relative(from, file));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
    created.push(relative(root, target));
  }
  return created;
}

if (calledDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const id = process.argv.slice(2).find((arg) => arg !== "--");
  if (!id) {
    console.error("usage: pnpm connector:new <id>   (for example: spreadsheets)");
    process.exit(2);
  }
  try {
    const created = scaffold(root, id);
    console.log(`Created packages/connector-${id} (${created.length} files).\n`);
    console.log("Carry on like this (docs/connectors/guide.md):");
    console.log(
      "  1. pnpm install        (adds the connector to the app and updates pnpm-lock.yaml)",
    );
    console.log(`  2. pnpm --filter @mixto/connector-${id} test      (passes as it comes)`);
    console.log(`  3. write packages/connector-${id}/src/driver.ts and change manifest.ts`);
    console.log(
      `  4. pnpm conformance packages/connector-${id}/${"src/testing/harness.ts"}#${camel(id)}Harness`,
    );
    console.log(
      `  5. complete packages/connector-${id}/imagen/caso.mjs: what the server image tests`,
    );
    console.log(
      "  6. push your folder and pnpm-lock.yaml: the app discovers it on its own, without registering it",
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
