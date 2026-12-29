// Crea un conector nuevo a partir de la plantilla (`packages/connector-plantilla`).
//
//   pnpm connector:new <id>         (id: minúsculas, números y guiones: "hojas-de-calculo")
//
// Copia la plantilla a `packages/connector-<id>` cambiándole los nombres. No toca nada fuera de
// esa carpeta salvo, al correr `pnpm install`, el lockfile (ADR 0044). No hay que registrarlo en
// la app: al instalar, `.pnpmfile.cjs` lo suma a la app y su registro se arma solo (ADR 0081).
// Trae también su caso para la prueba de la imagen (`imagen/caso.mjs`), que se descubre solo.
// Después hay que instalar y escribir el driver; la guía dice cómo (docs/connectors/guide.md).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

export const TEMPLATE_DIR = "packages/connector-plantilla";
/** Lo de la plantilla que no se copia: su prueba de creación y lo que se genera. */
const SKIP = new Set(["node_modules", "verificacion", "dist", ".turbo"]);
const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** Lo que queda de la plantilla si algún cambio de nombre se olvidó. */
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

/** Los cambios de nombre, de lo más largo a lo más corto. */
export function replacements(id) {
  return [
    // La plantilla se marca para que la app no la lleve; el conector nuevo sí se lleva (ADR 0081).
    ['    "template": true,\n', ""],
    ["connector-plantilla", `connector-${id}`],
    // La prueba de creación (`verificacion/`) no se copia: el conector nuevo no la corre.
    ['\n    include: ["src/**/*.test.ts", "verificacion/**/*.test.ts"],', ""],
    // Ni los tipos la revisan: la plantilla comprueba `verificacion/` con `pnpm typecheck`.
    ['"include": ["src", "verificacion"]', '"include": ["src"]'],
    ["createPlantillaConnector", `create${pascal(id)}Connector`],
    ["PlantillaOptions", `${pascal(id)}Options`],
    ["plantillaDriver", `${camel(id)}Driver`],
    ["plantillaHarness", `${camel(id)}Harness`],
    ["PLANTILLA_", `${upper(id)}_`],
    ['id: "plantilla"', `id: "${id}"`],
    // El caso de la imagen (`imagen/caso.mjs`) declara el id del conector.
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
      `TODO: describe el conector de ${title(id)}`,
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

/** Crea `packages/connector-<id>` bajo `root` y devuelve las rutas creadas (relativas a `root`). */
export function scaffold(root, id) {
  if (!ID.test(id) || id.length > 40) {
    throw new Error(`"${id}" no sirve como id: minúsculas, números y guiones, empezando con letra`);
  }
  if (id === "plantilla") throw new Error('"plantilla" es el nombre de la plantilla misma');
  const from = join(root, TEMPLATE_DIR);
  const to = join(root, "packages", `connector-${id}`);
  if (!existsSync(from)) throw new Error(`no encuentro la plantilla en ${TEMPLATE_DIR}`);
  if (existsSync(to)) throw new Error(`ya existe packages/connector-${id}`);
  const created = [];
  for (const file of walk(from)) {
    let text = readFileSync(file, "utf8");
    for (const [before, after] of replacements(id)) text = text.replaceAll(before, after);
    if (LEFTOVERS.test(text)) {
      throw new Error(`${relative(root, file)}: quedó un nombre de la plantilla sin cambiar`);
    }
    const target = join(to, relative(from, file));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
    created.push(relative(root, target));
  }
  return created;
}

if (llamadoDirecto(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const id = process.argv.slice(2).find((arg) => arg !== "--");
  if (!id) {
    console.error("uso: pnpm connector:new <id>   (por ejemplo: hojas-de-calculo)");
    process.exit(2);
  }
  try {
    const created = scaffold(root, id);
    console.log(`Creado packages/connector-${id} (${created.length} archivos).\n`);
    console.log("Sigue así (docs/connectors/guide.md):");
    console.log("  1. pnpm install        (suma el conector a la app y actualiza pnpm-lock.yaml)");
    console.log(`  2. pnpm --filter @mixto/connector-${id} test      (pasa tal como viene)`);
    console.log(`  3. escribe packages/connector-${id}/src/driver.ts y cambia manifest.ts`);
    console.log(
      `  4. pnpm conformance packages/connector-${id}/${"src/testing/harness.ts"}#${camel(id)}Harness`,
    );
    console.log(
      `  5. completa packages/connector-${id}/imagen/caso.mjs: lo que la imagen del servidor prueba`,
    );
    console.log("  6. sube tu carpeta y pnpm-lock.yaml: la app lo descubre sola, sin registrarlo");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
