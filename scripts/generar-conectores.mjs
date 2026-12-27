// Arma el archivo que le dice a la app qué conectores lleva: un `import` por cada paquete
// `packages/connector-*` (la regla está en `scripts/connectors-installed.cjs`). Lo mismo hace con
// los widgets y con las herramientas de los agentes, una por carpeta de `server/agent-tools/`
// (ADR 0262).
//
//   node ../../scripts/generar-conectores.mjs        (desde apps/web; lo corren solos
//                                                     `build`, `dev`, `test` y `typecheck`)
//
// El archivo (`src/server/connectors.generated.ts`) no se sube al repo: se genera en cada
// build, prueba y arranque de desarrollo. Con turbo, además, lo genera la tarea `conectores` de
// la app, que no lleva caché: corre aunque `build`, prueba o `typecheck` acierten la suya y su
// script no corra (ADR 0081, "Cambios de la revisión"). Un conector a
// medias, o uno que la instalación no enlazó todavía, es un error que dice qué hacer, no un
// registro distinto en silencio.

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";
import { esDelLadoDePruebas } from "./compuerta/lado-de-pruebas.mjs";

const require = createRequire(import.meta.url);
const {
  findConnectors,
  findWidgets,
  TEST_WIDGETS_BUILD_ENV,
  widgetsForBuild,
} = require("./connectors-installed.cjs");

export { TEST_WIDGETS_BUILD_ENV, widgetsForBuild };

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const GENERATED_FILE = "src/server/connectors.generated.ts";
/** Los widgets para el servidor: su definición y su carga, para registrarlos (ADR 0166). */
export const WIDGETS_SERVER_FILE = "src/widgets-generated/server.ts";
/** Los widgets para el navegador: solo la carga de cada tipo, sin su definición. */
export const WIDGETS_CLIENT_FILE = "src/widgets-generated/client.ts";

/** Las herramientas de los agentes: una carpeta cada una, con su `index.ts`. */
export const TOOLS_DIR = "src/server/agent-tools";
export const TOOLS_FILE = "src/agent-tools-generated/server.ts";
/** La forma de un nombre de herramienta (`TOOL_NAME_PATTERN` de @mixto/tools). */
const TOOL_FOLDER = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
/**
 * Si la carpeta `name` de herramientas no tiene nada del producto: todo lo suyo es del lado de las
 * pruebas, o no tiene ningún archivo (git no guarda carpetas vacías). Qué es del lado de las pruebas
 * lo dice la lista de la compuerta, que es quien arma árboles con las pruebas de un PR y sin su
 * código: así las dos cuentas no pueden diferir (ADR 0119 y 0262).
 */
function hasNoProductFiles(app, name) {
  return readdirSync(join(app, TOOLS_DIR, name), { withFileTypes: true, recursive: true })
    .filter((entry) => !entry.isDirectory())
    .every((entry) =>
      esDelLadoDePruebas(relative(app, join(entry.parentPath, entry.name)).split(sep).join("/")),
    );
}

/**
 * Las carpetas de herramientas de la app, en orden. Los archivos sueltos (el README) no cuentan. Una
 * carpeta con otro nombre o con código y sin `index.ts` es un error: saltarla dejaría una
 * herramienta fuera sin que nadie lo note. La que no tiene nada del producto se salta: ahí no hay
 * herramienta que perder, y una prueba suya que la necesite falla sola al importarla. Así queda una
 * herramienta nueva en el árbol de la compuerta con el código de main y las pruebas del PR.
 */
export function findTools(app) {
  const dir = join(app, TOOLS_DIR);
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const tools = [];
  for (const name of names) {
    if (!TOOL_FOLDER.test(name)) {
      throw new Error(
        `${TOOLS_DIR}/${name}: una carpeta de herramienta se llama como la herramienta (minúsculas, números y "_")`,
      );
    }
    if (existsSync(join(dir, name, "index.ts"))) {
      tools.push(name);
    } else if (!hasNoProductFiles(app, name)) {
      throw new Error(`${TOOLS_DIR}/${name}: falta index.ts, que exporta "tool"`);
    }
  }
  return tools;
}

/** El registro de las herramientas instaladas. */
export function renderTools(tools) {
  const lines = [
    "// GENERADO por scripts/generar-conectores.mjs en cada build, prueba y arranque de desarrollo.",
    "// No se edita ni se sube al repo (ADR 0262). Las herramientas son las de server/agent-tools/.",
    "",
    'import type { InstalledTool } from "../server/agent-door/registry";',
  ];
  tools.forEach((name, index) => {
    lines.push(`import { tool as tool${index} } from "../server/agent-tools/${name}";`);
  });
  const entries = tools.map(
    (name, index) => `\n  { folder: "${name}", definition: tool${index} },`,
  );
  lines.push(
    "",
    `export const INSTALLED_TOOLS: readonly InstalledTool[] = [${entries.join("")}${entries.length > 0 ? "\n" : ""}];`,
    "",
  );
  return lines.join("\n");
}

/** El texto del archivo para estos conectores. */
export function render(connectors) {
  const lines = [
    "// GENERADO por scripts/generar-conectores.mjs en cada build, prueba y arranque de desarrollo.",
    "// No se edita ni se sube al repo (ADR 0081). Los conectores son los de packages/connector-*.",
    "",
  ];
  connectors.forEach((connector, index) => {
    lines.push(`import * as connector${index} from "${connector.name}";`);
  });
  lines.push(
    "",
    "export type InstalledConnector = {",
    "  readonly package: string;",
    "  readonly factory: string;",
    "  readonly exports: Readonly<Record<string, unknown>>;",
    "};",
    "",
    "export const INSTALLED_CONNECTORS: readonly InstalledConnector[] = [",
  );
  connectors.forEach((connector, index) => {
    lines.push(
      `  { package: "${connector.name}", factory: "${connector.factory}", exports: connector${index} },`,
    );
  });
  lines.push("];", "");
  return lines.join("\n");
}

const HEADER = (what) => [
  "// GENERADO por scripts/generar-conectores.mjs en cada build, prueba y arranque de desarrollo.",
  `// No se edita ni se sube al repo (ADR 0166). ${what}`,
  "",
];

/** El registro de widgets del servidor. */
export function renderWidgetsServer(widgets) {
  const lines = HEADER("Los widgets son los de packages/widget-*.");
  widgets.forEach((widget, index) => {
    lines.push(`import * as widget${index} from "${widget.name}";`);
    lines.push(`import { load as load${index} } from "${widget.name}/client";`);
  });
  lines.push(
    "",
    "export type InstalledWidget = {",
    "  readonly package: string;",
    "  readonly type: string;",
    '  readonly origin: "catalog" | "external";',
    "  readonly testOnly: boolean;",
    "  readonly exports: Readonly<Record<string, unknown>>;",
    "  readonly clientLoad: unknown;",
    "};",
    "",
    "export const INSTALLED_WIDGETS: readonly InstalledWidget[] = [",
  );
  widgets.forEach((widget, index) => {
    lines.push(
      "  {",
      `    package: "${widget.name}",`,
      `    type: "${widget.type}",`,
      `    origin: "${widget.origin}",`,
      `    testOnly: ${widget.testOnly},`,
      `    exports: widget${index},`,
      `    clientLoad: load${index},`,
      "  },",
    );
  });
  lines.push("];", "");
  return lines.join("\n");
}

/**
 * La carga de cada tipo para el navegador. Solo importa `./client` de cada paquete: la definición
 * (con Zod) no viaja, y el componente va en su propio trozo, que se pide cuando una página lo usa.
 */
export function renderWidgetsClient(widgets) {
  const lines = HEADER("Solo la carga de cada tipo: nada de su definición.");
  widgets.forEach((widget, index) => {
    lines.push(`import { load as load${index} } from "${widget.name}/client";`);
  });
  lines.push(
    "",
    "export const WIDGET_LOADERS: Readonly<Record<string, () => Promise<unknown>>> = Object.freeze({",
  );
  widgets.forEach((widget, index) => {
    lines.push(`  "${widget.type}": load${index},`);
  });
  lines.push("});", "");
  return lines.join("\n");
}

/**
 * Deja `text` en `file` de una sola vez: lo escribe en un archivo aparte, en la misma carpeta, y
 * lo cambia de nombre. Quien lea `file` mientras tanto ve el contenido de antes o el nuevo,
 * enteros, nunca un archivo vacío o a medias, aunque varios generadores corran a la vez (`dev`
 * con una prueba, o `build`, prueba y `typecheck` juntos). El nombre del archivo aparte lleva un
 * valor al azar, así que dos generadores no escriben el mismo.
 */
function replaceFile(file, text) {
  const draft = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(draft, text, { flag: "wx" });
    renameSync(draft, file);
  } finally {
    // Si se cambió de nombre ya no está; si algo falló antes, no queda tirado.
    rmSync(draft, { force: true });
  }
}

/**
 * Genera los archivos de la app `appDir` (bajo `root`) y devuelve los conectores. Lanza un error si
 * un conector está a medias o si la app no lo tiene enlazado (falta `pnpm install`).
 */
export function generate(root, appDir, env = process.env) {
  const connectors = findConnectors(root);
  const widgets = widgetsForBuild(findWidgets(root), env);
  const app = join(root, appDir);
  const unlinked = [...connectors, ...widgets].filter(
    (connector) => !existsSync(join(app, "node_modules", connector.name, "package.json")),
  );
  if (unlinked.length > 0) {
    throw new Error(
      `La app no tiene enlazado ${unlinked.map((c) => c.name).join(", ")}: corre "pnpm install" (el .pnpmfile.cjs los suma a la app).`,
    );
  }
  for (const [path, text] of [
    [GENERATED_FILE, render(connectors)],
    [WIDGETS_SERVER_FILE, renderWidgetsServer(widgets)],
    [WIDGETS_CLIENT_FILE, renderWidgetsClient(widgets)],
    [TOOLS_FILE, renderTools(findTools(app))],
  ]) {
    const file = join(app, path);
    // Solo se escribe si cambió: un servidor de desarrollo no se reinicia por nada.
    if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
      mkdirSync(dirname(file), { recursive: true });
      replaceFile(file, text);
    }
  }
  return connectors;
}

if (llamadoDirecto(import.meta.url)) {
  try {
    const app = process.argv[2] ?? "apps/web";
    // Se puede correr desde la raíz o desde la carpeta de la app.
    const connectors = generate(ROOT, app);
    console.log(`Conectores de la app: ${connectors.map((c) => c.name).join(", ")}`);
    const tests = findWidgets(ROOT).filter((w) => w.testOnly).length;
    if (tests > 0) {
      console.log(
        process.env[TEST_WIDGETS_BUILD_ENV] === "1"
          ? `Widgets de prueba: entran (${TEST_WIDGETS_BUILD_ENV}=1)`
          : `Widgets de prueba: no entran (sin ${TEST_WIDGETS_BUILD_ENV}=1)`,
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
