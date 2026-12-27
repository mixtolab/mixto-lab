// Regla de dependencias del monorepo:
//   1. packages/core no importa ningún otro paquete del repo.
//   2. Nadie importa la aplicación (@mixto/web).
//   3. Un paquete solo importa paquetes del repo que declara en su package.json.
//   4. Ningún import relativo sale de la carpeta de su paquete (así no se salta 1 a 3).
//      Para la app (@mixto/web) lo declarado es su package.json más los conectores y los widgets
//      que `.pnpmfile.cjs` le suma al instalar (`scripts/connectors-installed.cjs`, ADR 0081 y
//      0166), y eso tiene que calzar con lo que `pnpm-lock.yaml` guarda para `apps/web`.
//      Un paquete @mixto/widget-* cumple la misma regla de `src/` y no depende de otro widget
//      ni de un conector. Lo que los widgets comparten va en @mixto/widgets-kit, que tampoco
//      depende de un widget ni de un conector (ADR 0184). Por ningún camino: ni declarándolo con
//      otro nombre o por su carpeta, ni a través de otro paquete del repo (`reachErrors`).
//      En un paquete @mixto/connector-* y en el que los conectores comparten
//      (@mixto/source-kit) el límite es más estrecho (ADR 0094): todo lo que la app carga de
//      ellos pasa por su `src/`, que es lo que la regla de rutas sensibles revisa. Ningún import
//      relativo de un archivo de `src/` sale de `src/` (se miran también los archivos y carpetas
//      con punto), y la carpeta, su `src/` y sus `exports` cumplen la regla de
//      `scripts/connectors-installed.cjs` (`sourceProblems`): a los conectores se la aplica el
//      registro, y aquí se le aplica a la plantilla y al paquete compartido.
//   5. El código de un conector no sale a la red por su cuenta: pide el destino a
//      `context.network`, que lo revisa. Vale para @mixto/connectors, salvo `src/network`
//      (la puerta misma), para todo paquete @mixto/connector-* y para @mixto/source-kit, que
//      corre dentro de los conectores. No vale para sus archivos de
//      prueba (`*.test.*`) ni, en un paquete @mixto/connector-*, para sus ayudas de prueba
//      (`src/testing/`): levantan servidores de mentira en la propia máquina y nunca llegan a una
//      instalación. Por eso el resto de ese conector no importa sus ayudas de prueba.
//   6. Ningún conector depende de otro, ni el paquete compartido de un conector: quitar un
//      conector es borrar su carpeta (ADR 0081, ADR 0095). Lo que dos conectores comparten va en
//      @mixto/source-kit. Que además se pueda instalar sin cada uno lo prueba
//      `scripts/conectores-independientes.test.mjs`.
//   7. La librería de gráficos (`echarts`, lo que trae debajo, `zrender`, y sus extensiones) solo
//      la importa y la declara la capa de gráficos, @mixto/charts, que es su única puerta en el
//      producto (ADR 0142). La galería de la prueba de librerías (@mixto/chart-gallery) queda
//      fuera: no es producto.
//   8. Una herramienta de agente (`apps/web/src/server/agent-tools/<nombre>/`) solo la importan su
//      propia carpeta y el registro generado, y el registro generado solo lo importa
//      `server/agent-door/registry.ts` (ADR 0262). Quien llegue a una podría llamar a su `run`
//      sin permisos, turno ni registro, que viven en `runTool`; y una no depende de otra.
//
// Los imports se leen del texto (`specifiersOf`), no con un analizador: ahí dice lo que no se ve.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

const { installedNames, sourceProblems, sourceTreeProblems } = createRequire(import.meta.url)(
  "./connectors-installed.cjs",
);

/** La app: además de su package.json, lleva los conectores que le suma `.pnpmfile.cjs`. */
const APP_NAME = "@mixto/web";
const APP_DIR = "apps/web";

/** El paquete que los conectores comparten, y la carpeta donde lo mira la regla de rutas sensibles. */
const SHARED_NAME = "@mixto/source-kit";
const SHARED_DIR = "packages/source-kit";
const CONNECTOR_SCOPE = "@mixto/connector-";
/** Un paquete de widget (ADR 0166). `@mixto/widgets`, el contrato, no calza. */
const WIDGET_SCOPE = "@mixto/widget-";
/** Las piezas que comparten los widgets (ADR 0184): no es un widget, y no depende de ninguno. */
const WIDGETS_KIT = "@mixto/widgets-kit";

/** La capa de gráficos y la galería descartable de la tarea 1 de F2. */
const CHART_LIBRARY_USERS = new Set(["@mixto/charts", "@mixto/chart-gallery"]);
/** La librería de gráficos, su motor de dibujo y los paquetes que la extienden o la envuelven. */
const CHART_LIBRARY = /^(?:echarts|zrender)(?:-[a-z0-9-]+)?(?:\/|$)|^vue-echarts(?:\/|$)/;
const CHART_DOOR = "solo @mixto/charts, la capa de gráficos (ADR 0142)";

/** Todos los campos con los que un paquete declara una dependencia. */
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

const SOURCE = /\.(c|m)?(t|j)sx?$/;

/**
 * Lo que puede ir entre la palabra (`from`, `import`, `require(`) y su cadena: espacios y
 * comentarios. Cada tramo calza de una sola manera (el comentario de línea llega al fin de la
 * línea, el de bloque termina en su primer cierre), así que un archivo con cientos de comentarios
 * seguidos no hace que el patrón pruebe todas las formas de repartirlos.
 */
const GAP = String.raw`(?:\s|/\*(?:[^*]|\*(?!/))*\*/|//[^\n]*(?=\n|$))*`;
/** Una cadena fija entre comillas simples, dobles o invertidas, con sus escapes. */
const LITERAL = String.raw`(["'\`])((?:\\[^\n]|(?!\1)[^\\\n])*)\1`;
const SPECIFIER = new RegExp(
  String.raw`(?:\b(?:from|import)${GAP}|\b(?:import|require)${GAP}\(${GAP})${LITERAL}`,
  "g",
);
const ESCAPE = /\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|(.))/g;

/** El valor de una cadena escrita con escapes: `"\x2e\x2e/lib"` es `"../lib"`. */
function unescaped(raw) {
  return raw.replace(ESCAPE, (_, hex, braced, unicode, char) => {
    const code = hex ?? braced ?? unicode;
    return code === undefined ? char : String.fromCodePoint(Number.parseInt(code, 16));
  });
}

/**
 * Lo que un archivo importa, como está escrito: `import … from "x"`, `import "x"`,
 * `export … from "x"`, `import("x")` y `require("x")`, con comillas simples, dobles o invertidas
 * (sin `${}`), con o sin espacios y con comentarios entre la palabra y la cadena.
 *
 * Lo que no se ve (ADR 0094, "Lo que se supone"): un import armado al ejecutar
 * (`import(variable)`, `"../" + "lib"`, `new URL("../lib", import.meta.url)`, un `require` con otro
 * nombre). Se lee del texto porque entre las dependencias de la raíz no hay un analizador de
 * TypeScript que se pueda llamar; con uno, saldría del árbol del archivo.
 */
export function specifiersOf(text) {
  const found = [];
  for (const match of text.matchAll(SPECIFIER)) {
    const raw = match[2] ?? "";
    if (match[1] === "`" && raw.includes("${")) continue;
    found.push(unescaped(raw));
  }
  return found;
}

/**
 * Los archivos fuente de `dir`. Las carpetas y archivos con punto (`.next`, `.turbo`) y
 * `node_modules` no son código del paquete y se saltan. Con `hidden` también se miran los que
 * tienen punto y no se sigue ningún enlace: es para el `src/` de un conector, donde todo cuenta.
 */
function walk(dir, out = [], hidden = false) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || (!hidden && name.startsWith("."))) continue;
    const full = join(dir, name);
    if (hidden && lstatSync(full).isSymbolicLink()) continue;
    if (statSync(full).isDirectory()) walk(full, out, hidden);
    else if (SOURCE.test(name)) out.push(full);
  }
  return out;
}

/** Errores de dependencias declaradas en el package.json de un paquete. */
export function checkManifest(pkg) {
  const declared = declaredOf(pkg);
  const errors = [];
  if (pkg.name === "@mixto/core" && declared.length > 0) {
    errors.push(`@mixto/core no puede depender de otros paquetes: ${declared.join(", ")}`);
  }
  if (declared.includes("@mixto/web")) errors.push(`${pkg.name} no puede depender de @mixto/web`);
  if (!CHART_LIBRARY_USERS.has(pkg.name)) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const [name, version] of Object.entries(pkg[field] ?? {})) {
        // También con otro nombre: `"graficos": "npm:echarts@6"`.
        const real = String(version)
          .replace(/^npm:/, "")
          .replace(/(?<=.)@.*$/, "");
        if (CHART_LIBRARY.test(name) || CHART_LIBRARY.test(real)) {
          errors.push(`${pkg.name} declara ${name} (${field}): ${CHART_DOOR}`);
        }
      }
    }
  }
  if (isWidgetPackage(pkg) || pkg.name === WIDGETS_KIT) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (!name.startsWith(WIDGET_SCOPE) && !name.startsWith(CONNECTOR_SCOPE)) continue;
        errors.push(
          `${pkg.name} declara ${name} (${field}): ningún widget depende de otro ni de un conector`,
        );
      }
    }
  } else if (isSourceOnlyPackage(pkg)) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (!name.startsWith(CONNECTOR_SCOPE)) continue;
        errors.push(
          `${pkg.name} declara ${name} (${field}): ningún conector depende de otro; lo que comparten va en ${SHARED_NAME}`,
        );
      }
    }
  }
  return errors;
}

/** Módulos con los que se abre una conexión sin pasar por la puerta a la red. */
const NETWORK_MODULES = new Set([
  "net",
  "tls",
  "http",
  "https",
  "http2",
  "dns",
  "dns/promises",
  "dgram",
  "undici",
]);

/**
 * Llamar al `fetch` global o abrir un socket del entorno. `context.network.fetch` sí vale, y
 * también declarar un método `fetch` (en una línea propia). Una llamada suelta al comienzo de una
 * línea se reconoce porque después del paréntesis sigue un punto (`fetch(url).then(...)`).
 */
const GLOBAL_NETWORK =
  /(?:\bawait|\breturn|\bvoid|\byield|=>|[=(,:?!&|[{;])[ \t]*fetch[ \t]*\(|^[ \t]*fetch[ \t]*\([^()\n]*\)[ \t]*\.|\bglobalThis\s*\.\s*fetch\b|\bnew\s+(?:WebSocket|XMLHttpRequest|EventSource)\b/m;

/** Un archivo de prueba: no llega a ninguna instalación. */
const TEST_FILE = /\.test\.(c|m)?(t|j)sx?$/;

/** La carpeta de ayudas de prueba de un paquete @mixto/connector-*, o `null` si no es uno. */
function testingDirOf(pkg, pkgDir) {
  return isConnectorPackage(pkg) ? join(pkgDir, "src", "testing") : null;
}

function isConnectorPackage(pkg) {
  return (pkg.name ?? "").startsWith(CONNECTOR_SCOPE);
}

function isWidgetPackage(pkg) {
  return (pkg.name ?? "").startsWith(WIDGET_SCOPE);
}

/** Un paquete cuyo código la app carga solo desde su `src/`: un conector, un widget o el que
 * comparten los conectores. */
function isSourceOnlyPackage(pkg) {
  return isConnectorPackage(pkg) || isWidgetPackage(pkg) || pkg.name === SHARED_NAME;
}

/** La ruta de `pkgDir` desde `root`, con `/` en cualquier sistema. */
function repoPath(root, pkgDir) {
  return relative(root, pkgDir).split(sep).join("/");
}

/**
 * Errores de enlaces simbólicos (y de carpetas `node_modules`) bajo `src/`: dejarían entrar
 * código de afuera. La regla es la del registro (`sourceTreeProblems`).
 */
export function symlinkErrors(root, pkgDir) {
  return sourceTreeProblems(pkgDir, repoPath(root, pkgDir));
}

/**
 * La carpeta donde la regla de rutas sensibles mira a un paquete que carga todo desde su `src/`:
 * `packages/connector-<id>` para `@mixto/connector-<id>` y `packages/source-kit` para el
 * compartido. `null` si el paquete no es de esos.
 */
function homeOf(pkg) {
  if (pkg.name === SHARED_NAME) return SHARED_DIR;
  return isConnectorPackage(pkg) || isWidgetPackage(pkg)
    ? `packages/${pkg.name.slice("@mixto/".length)}`
    : null;
}

/**
 * Errores de la regla de `src/` (ADR 0094) en un paquete que no pasa por el registro de
 * conectores: la plantilla y el paquete compartido. A un conector instalable se la aplica
 * `findConnectors`, y su error llega con el de la app.
 */
export function sourceOnlyErrors(root, pkgDir, pkg) {
  const where = repoPath(root, pkgDir);
  const home = homeOf(pkg);
  if (home !== null && where !== home) {
    // Con ese nombre en otra carpeta, su código quedaría fuera de lo que se revisa aparte.
    return [
      `${where}: ${pkg.name} vive en ${home}, la carpeta que revisa la regla de rutas sensibles`,
    ];
  }
  if (where === SHARED_DIR && pkg.name !== SHARED_NAME) {
    return [`${where}: es la carpeta de ${SHARED_NAME}, y ahí no va otro paquete`];
  }
  if (home === null) return [];
  if ((isConnectorPackage(pkg) || isWidgetPackage(pkg)) && pkg.mixto?.template !== true) return [];
  return sourceProblems(pkgDir, where, pkg);
}

function isInside(dir, target) {
  return target === dir || target.startsWith(dir + sep);
}

function isConnectorCode(pkg, pkgDir, file) {
  const name = pkg.name ?? "";
  if (name !== "@mixto/connectors" && !isConnectorPackage(pkg) && name !== SHARED_NAME) {
    return false;
  }
  if (TEST_FILE.test(file)) return false;
  const testing = testingDirOf(pkg, pkgDir);
  if (testing !== null && isInside(testing, file)) return false;
  return !relative(pkgDir, file).split(sep).join("/").startsWith("src/network/");
}

/** Errores de un conector que importa sus ayudas de prueba fuera de una prueba. */
function testingImportErrors({ pkg, pkgDir, file, text, where }) {
  const testing = testingDirOf(pkg, pkgDir);
  if (testing === null || !isConnectorCode(pkg, pkgDir, file)) return [];
  const errors = [];
  for (const spec of specifiersOf(withoutComments(text))) {
    const own = spec === `${pkg.name}/testing` || spec.startsWith(`${pkg.name}/testing/`);
    const relativeToTesting =
      spec.startsWith(".") && isInside(testing, resolve(dirname(file), spec));
    if (own || relativeToTesting) {
      errors.push(`${where}: el código de un conector no importa sus ayudas de prueba ("${spec}")`);
    }
  }
  return errors;
}

/** Quita comentarios para no confundir la documentación con código. */
function withoutComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** Errores de la regla 5 en un archivo de un conector. */
function networkErrors({ pkg, pkgDir, file, text, where }) {
  if (!isConnectorCode(pkg, pkgDir, file)) return [];
  const errors = [];
  const code = withoutComments(text);
  for (const written of specifiersOf(code)) {
    const spec = written.replace(/^node:/, "");
    if (NETWORK_MODULES.has(spec)) {
      errors.push(
        `${where}: un conector no importa "${written}"; la red se pide a context.network`,
      );
    }
  }
  if (GLOBAL_NETWORK.test(code)) {
    errors.push(
      `${where}: un conector no usa la red del entorno; la red se pide a context.network`,
    );
  }
  return errors;
}

/** Las carpetas de las herramientas de agente y el archivo generado que las junta, en la app. */
const TOOLS_DIR = "src/server/agent-tools";
const TOOLS_REGISTRY = "src/agent-tools-generated/server.ts";
/** El único que lee el registro generado: entrega las herramientas sin su `run`. */
const TOOLS_REGISTRY_READER = "src/server/agent-door/registry.ts";

const withoutExtension = (path) => path.replace(/\.[cm]?[jt]sx?$/, "");

/** Errores de la regla 8 en un archivo de la app. */
function toolImportErrors({ pkg, pkgDir, file, text, where }) {
  if (pkg.name !== APP_NAME || resolve(pkgDir, TOOLS_REGISTRY) === file) return [];
  const tools = resolve(pkgDir, TOOLS_DIR);
  const generated = resolve(pkgDir, TOOLS_REGISTRY);
  const errors = [];
  for (const spec of specifiersOf(withoutComments(text))) {
    let target = null;
    if (spec.startsWith("@/")) target = resolve(pkgDir, "src", spec.slice(2));
    else if (spec.startsWith(".")) target = resolve(dirname(file), spec);
    if (target === null) continue;
    // Se compara sin la extensión: se puede importar escribiendo `.js`, `.ts` o nada.
    if (withoutExtension(target) === withoutExtension(generated)) {
      if (resolve(pkgDir, TOOLS_REGISTRY_READER) === file) continue;
      errors.push(
        `${where}: importa el registro generado de herramientas ("${spec}"): solo ${TOOLS_REGISTRY_READER} lo importa; a una herramienta la ejecuta runTool (ADR 0262)`,
      );
      continue;
    }
    if (!target.startsWith(tools + sep)) continue;
    const folder = relative(tools, target).split(sep)[0];
    if (isInside(join(tools, folder), file)) continue;
    errors.push(
      `${where}: importa la herramienta "${folder}" ("${spec}"): solo su carpeta y el registro generado la importan; a una herramienta la ejecuta runTool (ADR 0262)`,
    );
  }
  return errors;
}

/** Errores de los imports de un archivo fuente que vive en `pkgDir`. */
export function checkFile({ pkg, pkgDir, file, text, where }) {
  const declared = declaredOf(pkg);
  const errors = [
    ...networkErrors({ pkg, pkgDir, file, text, where }),
    ...testingImportErrors({ pkg, pkgDir, file, text, where }),
    ...toolImportErrors({ pkg, pkgDir, file, text, where }),
  ];
  for (const spec of specifiersOf(text)) {
    if (CHART_LIBRARY.test(spec) && !CHART_LIBRARY_USERS.has(pkg.name)) {
      errors.push(`${where}: importa "${spec}": ${CHART_DOOR}`);
      continue;
    }
    if (spec.startsWith(".")) {
      const target = resolve(dirname(file), spec);
      if (target !== pkgDir && !target.startsWith(pkgDir + sep)) {
        errors.push(`${where}: el import relativo "${spec}" sale de su paquete`);
      } else if (
        isSourceOnlyPackage(pkg) &&
        isInside(join(pkgDir, "src"), file) &&
        !isInside(join(pkgDir, "src"), target)
      ) {
        errors.push(
          `${where}: el import relativo "${spec}" sale de src/: el código que la app carga de un conector, o del paquete que comparten, vive todo en su src/ (ADR 0094)`,
        );
      }
      continue;
    }
    const name = spec.match(/^@mixto\/[a-z0-9-]+/)?.[0];
    if (!name || name === pkg.name) continue;
    if (pkg.name === "@mixto/core") errors.push(`${where}: core importa ${name}`);
    else if (name === "@mixto/web") errors.push(`${where}: nadie importa @mixto/web`);
    else if (!declared.includes(name))
      errors.push(`${where}: importa ${name} sin declararlo en package.json`);
  }
  return errors;
}

function declaredOf(pkg) {
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) =>
    d.startsWith("@mixto/"),
  );
}

/** El paquete con todo lo que declara: para la app, sus conectores se suman a su package.json. */
export function withInstalledConnectors(pkg, names) {
  if (pkg.name !== APP_NAME) return pkg;
  const added = Object.fromEntries(names.map((name) => [name, "workspace:*"]));
  return { ...pkg, dependencies: { ...pkg.dependencies, ...added } };
}

/**
 * Los paquetes del repo que `pnpm-lock.yaml` guarda como dependencia del importador `importer`
 * (por ejemplo "apps/web"): lo que de verdad se instaló.
 */
export function lockfileRepoDependencies(lockText, importer) {
  const names = new Set();
  let inImporter = false;
  for (const line of lockText.split("\n")) {
    if (/^\S/.test(line)) inImporter = false;
    if (/^ {2}\S/.test(line)) inImporter = line.trim() === `${importer}:`;
    const dependency = inImporter ? /^ {6}'?(@mixto\/[a-z0-9-]+)'?:\s*$/.exec(line) : null;
    if (dependency?.[1]) names.add(dependency[1]);
  }
  return [...names].sort();
}

/** Errores si lo que declara la app (con sus conectores) no es lo que el lockfile instala. */
export function lockfileErrors(pkg, lockText, importer) {
  const declared = declaredOf(pkg).sort();
  const locked = lockfileRepoDependencies(lockText, importer);
  const missing = declared.filter((name) => !locked.includes(name));
  const extra = locked.filter((name) => !declared.includes(name));
  const errors = [];
  if (missing.length > 0) {
    errors.push(
      `pnpm-lock.yaml no instala para ${importer} ${missing.join(", ")}: corre "pnpm install" y sube el lockfile`,
    );
  }
  if (extra.length > 0) {
    errors.push(
      `pnpm-lock.yaml instala para ${importer} ${extra.join(", ")}, que ${importer} no declara ni es un conector`,
    );
  }
  return errors;
}

/** Los campos con los que una dependencia se instala junto con quien la declara. */
const INSTALLED_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"];

/**
 * El paquete del repo al que apunta una dependencia declarada, o `null` si no es del repo. Una
 * dependencia puede llevar otro nombre (`"x": "workspace:@mixto/widget-y@*"`, `"x": "npm:…"`) o
 * apuntar a una carpeta (`"x": "link:../widget-y"`, `file:`, `workspace:../widget-y`): cuenta el
 * paquete al que llega, no el nombre con que se declara.
 */
function repoTarget(name, version, pkgDir, byName, byDir) {
  const spec = String(version);
  const path = /^(?:link|file|workspace):(\.{1,2}\/.*|\/.*)$/.exec(spec)?.[1];
  if (path !== undefined) return byDir.get(resolve(pkgDir, path)) ?? null;
  const alias = /^(?:workspace|npm):((?:@[^/@]+\/)?[^@]+)@/.exec(spec)?.[1];
  const real = alias ?? name;
  return byName.has(real) ? real : null;
}

/**
 * Un widget, y lo que comparten los widgets, no llegan a un widget ni a un conector por ningún
 * camino (ADR 0166 y 0184): ni declarándolo con otro nombre ni a través de otro paquete del repo
 * que lo declare (`@mixto/widgets-kit` → `@mixto/ui` → un widget). Del paquete que se mira cuenta
 * todo lo que declara; de los que están en el camino, lo que se instala con ellos (sus
 * `devDependencies` no llegan). `workspaces` es la lista de `{ dir, pkg }` del repo.
 */
export function reachErrors(workspaces) {
  const byName = new Map(workspaces.map((w) => [w.pkg.name, w]));
  const byDir = new Map(workspaces.map((w) => [resolve(w.dir), w.pkg.name]));
  const targets = (workspace, fields) =>
    fields.flatMap((field) =>
      Object.entries(workspace.pkg[field] ?? {}).flatMap(([name, version]) => {
        const target = repoTarget(name, version, workspace.dir, byName, byDir);
        return target === null ? [] : [{ name, target }];
      }),
    );
  const forbidden = (name) => name.startsWith(WIDGET_SCOPE) || name.startsWith(CONNECTOR_SCOPE);
  const errors = [];
  for (const start of workspaces) {
    if (!isWidgetPackage(start.pkg) && start.pkg.name !== WIDGETS_KIT) continue;
    const seen = new Set([start.pkg.name]);
    const queue = targets(start, DEPENDENCY_FIELDS)
      // Declarar un widget o un conector con su nombre ya lo dice `checkManifest`.
      .filter(({ name, target }) => !(name === target && forbidden(target)))
      .map(({ target }) => [target]);
    while (queue.length > 0) {
      const path = queue.shift() ?? [];
      const at = path.at(-1) ?? "";
      if (seen.has(at)) continue;
      seen.add(at);
      if (forbidden(at)) {
        errors.push(
          `${start.pkg.name} llega a ${at} (${[start.pkg.name, ...path].join(" → ")}): ningún widget depende de otro ni de un conector`,
        );
        continue;
      }
      const next = byName.get(at);
      if (next)
        for (const { target } of targets(next, INSTALLED_FIELDS)) queue.push([...path, target]);
    }
  }
  return errors;
}

export function checkRepo(root) {
  const workspaces = ["apps", "packages"].flatMap((group) =>
    readdirSync(join(root, group)).map((name) => join(root, group, name)),
  );
  const errors = [];
  const manifests = [];
  for (const pkgDir of workspaces) {
    const raw = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    manifests.push({ dir: pkgDir, pkg: raw });
    let pkg = raw;
    if (raw.name === APP_NAME) {
      try {
        pkg = withInstalledConnectors(raw, installedNames(root));
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
      const lock = join(root, "pnpm-lock.yaml");
      errors.push(...lockfileErrors(pkg, readFileSync(lock, "utf8"), APP_DIR));
    }
    errors.push(...checkManifest(pkg));
    errors.push(...sourceOnlyErrors(root, pkgDir, pkg));
    const files = new Set(walk(pkgDir));
    // En el `src/` de un conector o del paquete compartido se mira todo, también lo que tiene
    // punto: `src/.algo/x.ts` lo carga la app igual que `src/x.ts`.
    const src = join(pkgDir, "src");
    if (isSourceOnlyPackage(pkg) && existsSync(src) && lstatSync(src).isDirectory()) {
      for (const file of walk(src, [], true)) files.add(file);
    }
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      errors.push(...checkFile({ pkg, pkgDir, file, text, where: relative(root, file) }));
    }
  }
  errors.push(...reachErrors(manifests));
  return { count: workspaces.length, errors };
}

if (llamadoDirecto(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const { count, errors } = checkRepo(root);
  if (errors.length > 0) {
    console.error(`Regla de dependencias rota:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`Regla de dependencias: ${count} paquetes revisados, sin problemas.`);
}
