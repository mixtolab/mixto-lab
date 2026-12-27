// Qué paquetes del repo son conectores y cuáles son widgets: la única regla de cada cosa, escrita
// una sola vez (ADR 0081; los widgets, ADR 0166, más abajo).
//
// Un conector es una carpeta `packages/connector-<id>` con un `package.json` válido cuyo nombre es
// `@mixto/connector-<id>`. La usan tres: `.pnpmfile.cjs` (agrega esos paquetes a la app al
// instalar), `scripts/generar-conectores.mjs` (arma el registro de la app) y
// `scripts/check-deps.mjs` (la regla de dependencias). Nada repite la lista.
//
// Aquí está también, una sola vez, la regla de que el código de un conector que la app carga vive
// en su `src/` (ADR 0094): corre al instalar y en cada generación del registro, y
// `scripts/check-deps.mjs` la aplica igual al paquete que los conectores comparten.
//
// Es CommonJS porque `.pnpmfile.cjs` lo carga antes de que haya nada instalado, y no importa
// ningún paquete: solo lee archivos.
const fs = require("node:fs");
const path = require("node:path");

const PREFIX = "connector-";
const SCOPE = "@mixto/";
/** Lo que una carpeta puede traer sin que sea un conector a medias: restos de una instalación. */
const LEFTOVERS = new Set(["node_modules", "dist", ".turbo", ".DS_Store"]);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Los campos de `package.json` con los que un empaquetador o Node resuelven código del paquete. */
const ENTRY_FIELDS = ["exports", "main", "module", "browser", "types", "typings", "imports"];

/**
 * Todos los destinos de un valor de `exports`/`imports`/`main`…: una cadena, una lista de
 * alternativas o un objeto (condiciones como `import`/`require`/`default`, o subrutas). `null` y
 * `false` excluyen una ruta y no apuntan a nada.
 */
function targetsOf(value, label, out) {
  if (value === null || value === false || value === undefined) return;
  if (typeof value === "string") out.push({ label, target: value });
  else if (Array.isArray(value)) for (const item of value) targetsOf(item, label, out);
  else if (typeof value === "object") {
    for (const [key, item] of Object.entries(value)) targetsOf(item, `${label}["${key}"]`, out);
  } else out.push({ label, target: value });
}

/**
 * Por qué `target` (un destino escrito en `package.json`) no cumple la regla de que todo el
 * código del paquete que la app carga vive en su `src/`, o `null` si la cumple. Mira la ruta
 * tal como está escrita (sin `..`, sin salir de `./src/`, sin comodines) y también la que existe
 * en disco (un enlace simbólico que sale de `src/` se resuelve y se rechaza).
 */
function outsideSource(folder, target) {
  if (typeof target !== "string") return "no es una ruta";
  if (!target.startsWith("./src/")) return `"${target}" no apunta dentro de ./src/`;
  const parts = target.slice(2).split("/");
  if (
    parts.some((part) => part === "" || part === "." || part === ".." || part === "node_modules")
  ) {
    return `"${target}" tiene un tramo vacío, "." , ".." o node_modules`;
  }
  if (target.includes("\\")) return `"${target}" usa "\\"`;
  // Con un comodín, lo que se pide llena el `*`, y un empaquetador acepta ahí un `..`:
  // `"./*": "./src/*"` deja pedir `<paquete>/../lib/x.ts`, que queda fuera de `src/`.
  if (target.includes("*")) return `"${target}" usa un comodín: cada entrada se escribe entera`;
  const file = path.join(folder, target);
  if (!fs.existsSync(file)) return null; // que exista lo exige la entrada "." más abajo
  const real = fs.realpathSync(file);
  const src = path.join(fs.realpathSync(folder), "src");
  if (!real.startsWith(src + path.sep)) {
    return `"${target}" es un enlace que sale de src/ (llega a ${real})`;
  }
  return null;
}

/**
 * Lo que hay bajo `src/` que deja entrar código de fuera: un enlace simbólico (con él la ruta
 * escrita ya no dice dónde está el código) o una carpeta `node_modules` (un `import "nombre"`
 * la encuentra sin ruta relativa; la de una instalación va en la raíz del paquete, nunca aquí).
 * Solo mira nombres y tipos: no lee ningún archivo.
 */
function sourceTreeProblems(folder, where) {
  const problems = [];
  const visit = (dir, shown) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const label = `${shown}/${name}`;
      const info = fs.lstatSync(full);
      if (info.isSymbolicLink()) {
        problems.push(
          `${label}: un enlace simbólico bajo src/ deja entrar código de fuera de src/ (ADR 0094)`,
        );
      } else if (name === "node_modules") {
        problems.push(
          `${label}: bajo src/ no va una carpeta node_modules: deja importar por nombre código que no se ve (ADR 0094)`,
        );
      } else if (info.isDirectory()) visit(full, label);
    }
  };
  visit(path.join(folder, "src"), `${where}/src`);
  return problems;
}

/**
 * Los problemas de un paquete cuyo código la app carga solo desde su `src/`: un conector, o el
 * paquete que los conectores comparten (`scripts/check-deps.mjs` lo usa para ese). La regla de
 * rutas sensibles revisa `packages/<carpeta>/src/`, así que la carpeta es la del repo (no un
 * enlace a otra), `src/` es una carpeta propia con ese nombre exacto, bajo `src/` no hay enlaces
 * ni `node_modules`, y ningún campo de entrada sale de `src/` (ADR 0094).
 */
function sourceProblems(folder, where, pkg) {
  if (fs.lstatSync(folder).isSymbolicLink()) {
    return [
      `${where}: la carpeta es un enlace simbólico: el código tiene que estar en ${where}/src/, no en otra carpeta del repo (ADR 0094)`,
    ];
  }
  const src = path.join(folder, "src");
  // `readdirSync` da el nombre como está escrito: un disco que no distingue mayúsculas acepta
  // `Src/` como `src/`, y esa carpeta no calza con la regla de rutas sensibles.
  if (!fs.readdirSync(folder).includes("src") || !fs.lstatSync(src).isDirectory()) {
    return [`${where}: "src/" tiene que ser una carpeta propia del paquete, no un enlace`];
  }
  const problems = sourceTreeProblems(folder, where);
  if (pkg.exports === undefined || pkg.exports === null) {
    // Sin `exports` se puede importar cualquier archivo del paquete por su ruta.
    problems.push(
      `${where}/package.json: falta "exports", que dice qué archivos de src/ se cargan`,
    );
  }
  for (const field of ENTRY_FIELDS) {
    if (!(field in pkg)) continue;
    const targets = [];
    targetsOf(pkg[field], `"${field}"`, targets);
    for (const { label, target } of targets) {
      const why = outsideSource(folder, target);
      if (why !== null) {
        problems.push(
          `${where}/package.json: ${label} sale de src/: ${why}. Todo el código que la app carga de este paquete vive en ${where}/src/ (ADR 0094)`,
        );
      }
    }
  }
  return problems;
}

/**
 * Los conectores de `root`, en orden fijo (por nombre de paquete). Cada uno:
 * `{ name, dir, factory, entry }`. Si algo está mal (un paquete a medias, sin su función de
 * creación, con otro nombre que su carpeta) lanza un error que lista **todos** los problemas.
 * La plantilla (`mixto.template: true`) no es un conector instalable y no cuenta.
 */
function findConnectors(root) {
  const packages = path.join(root, "packages");
  const found = [];
  const problems = [];
  for (const dir of fs.readdirSync(packages).sort()) {
    if (!dir.startsWith(PREFIX)) continue;
    const folder = path.join(packages, dir);
    const where = `packages/${dir}`;
    const kind = fs.lstatSync(folder);
    if (kind.isSymbolicLink()) {
      // Se mira antes que nada: con un enlace, el conector entero viviría en otra carpeta del
      // repo, que la regla de rutas sensibles no revisa.
      problems.push(...sourceProblems(folder, where, {}));
      continue;
    }
    if (!kind.isDirectory()) continue;
    const file = path.join(folder, "package.json");
    if (!fs.existsSync(file)) {
      // Al cambiar de rama, git deja `node_modules` de un conector que ya no está: no es un conector.
      if (fs.readdirSync(folder).every((name) => LEFTOVERS.has(name))) continue;
      problems.push(`${where}: es un conector a medias, no tiene package.json`);
      continue;
    }
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      problems.push(`${where}/package.json: no es un JSON válido (${error.message})`);
      continue;
    }
    if (pkg === null || typeof pkg !== "object") {
      problems.push(`${where}/package.json: no es un objeto`);
      continue;
    }
    if (pkg.mixto?.template === true) continue;
    const name = `${SCOPE}${dir}`;
    if (pkg.name !== name) {
      problems.push(`${where}/package.json: el nombre es "${pkg.name}" y tiene que ser "${name}"`);
      continue;
    }
    const factory = pkg.mixto?.factory;
    if (typeof factory !== "string" || !IDENTIFIER.test(factory)) {
      problems.push(
        `${where}/package.json: falta "mixto.factory", el nombre de la función que crea el conector (por ejemplo "createMiConnector")`,
      );
      continue;
    }
    const leaving = sourceProblems(folder, where, pkg);
    if (leaving.length > 0) {
      problems.push(...leaving);
      continue;
    }
    const entry = typeof pkg.exports === "string" ? pkg.exports : pkg.exports?.["."];
    if (typeof entry !== "string" || !fs.existsSync(path.join(folder, entry))) {
      problems.push(`${where}/package.json: "exports" no apunta a un archivo que exista en "."`);
      continue;
    }
    found.push({ name, dir: where, factory, entry });
  }
  if (problems.length > 0) {
    throw new Error(`Conectores mal armados:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Los nombres de paquete de los conectores, en el mismo orden. */
function connectorNames(root) {
  return findConnectors(root).map((connector) => connector.name);
}

/**
 * Los paquetes de widget (ADR 0166) siguen la misma regla que los conectores: una carpeta
 * `packages/widget-<tipo>` con un `package.json` cuyo nombre es `@mixto/widget-<tipo>`. El tipo
 * sale del nombre de la carpeta, y el registro comprueba que la definición declare ese. De ahí
 * sale también su origen, que el paquete no puede decir de sí mismo en otro campo: una carpeta
 * `widget-x-…` es de afuera (`external`) y las demás son del catálogo.
 *
 * `packages/widgets` (el contrato) no es un widget: no lleva guion después de `widget`.
 * `mixto.testOnly: true` marca un widget de prueba: viaja en el build, y el servidor solo lo
 * registra con `ENABLE_TEST_WIDGETS=1`. Tiene que ser de afuera, para no ocupar un nombre del
 * catálogo.
 */
const WIDGET_PREFIX = "widget-";
const WIDGET_TYPE = /^[a-z][a-z0-9-]{0,39}$/;
/** Lo que un paquete de widget exporta: la definición (servidor) y su carga (navegador). */
const WIDGET_ENTRIES = [".", "./client"];
/** La directiva `"use client"` como primera sentencia: antes solo puede haber comentarios. */
const USE_CLIENT_FIRST =
  /^﻿?(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*(["'])use client\1\s*(?:;|\n|$)/;

function findWidgets(root) {
  const packages = path.join(root, "packages");
  const found = [];
  const problems = [];
  for (const dir of fs.readdirSync(packages).sort()) {
    if (!dir.startsWith(WIDGET_PREFIX)) continue;
    const folder = path.join(packages, dir);
    const where = `packages/${dir}`;
    const kind = fs.lstatSync(folder);
    if (kind.isSymbolicLink()) {
      problems.push(...sourceProblems(folder, where, {}));
      continue;
    }
    if (!kind.isDirectory()) continue;
    const file = path.join(folder, "package.json");
    if (!fs.existsSync(file)) {
      if (fs.readdirSync(folder).every((name) => LEFTOVERS.has(name))) continue;
      problems.push(`${where}: es un widget a medias, no tiene package.json`);
      continue;
    }
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      problems.push(`${where}/package.json: no es un JSON válido (${error.message})`);
      continue;
    }
    if (pkg === null || typeof pkg !== "object") {
      problems.push(`${where}/package.json: no es un objeto`);
      continue;
    }
    if (pkg.mixto?.template === true) continue;
    const name = `${SCOPE}${dir}`;
    if (pkg.name !== name) {
      problems.push(`${where}/package.json: el nombre es "${pkg.name}" y tiene que ser "${name}"`);
      continue;
    }
    const type = dir.slice(WIDGET_PREFIX.length);
    if (!WIDGET_TYPE.test(type)) {
      problems.push(`${where}: "${type}" no sirve como nombre de tipo de widget`);
      continue;
    }
    const declared = pkg.mixto?.testOnly;
    // Un valor que no es booleano no se lee como «no»: un `"true"` escrito como texto dejaría un
    // widget de prueba registrado como uno normal, sin `ENABLE_TEST_WIDGETS` (revisión del 0166).
    if (declared !== undefined && typeof declared !== "boolean") {
      problems.push(
        `${where}/package.json: "mixto.testOnly" tiene que ser true o false, y es ${JSON.stringify(declared)}`,
      );
      continue;
    }
    const testOnly = declared === true;
    const external = type.startsWith("x-");
    if (testOnly && !external) {
      problems.push(
        `${where}: un widget de prueba (mixto.testOnly) va en una carpeta widget-x-…, para no ocupar un nombre del catálogo`,
      );
      continue;
    }
    const leaving = sourceProblems(folder, where, pkg);
    if (leaving.length > 0) {
      problems.push(...leaving);
      continue;
    }
    const missing = WIDGET_ENTRIES.filter((key) => {
      const entry = pkg.exports?.[key];
      return typeof entry !== "string" || !fs.existsSync(path.join(folder, entry));
    });
    if (missing.length > 0) {
      problems.push(
        `${where}/package.json: "exports" no apunta a un archivo que exista en ${missing.map((m) => `"${m}"`).join(" ni en ")}`,
      );
      continue;
    }
    // La definición (`load`) lleva al servidor hasta `./client`. Sin el límite de cliente, el
    // servidor compila también el componente: uno con estado o efectos no arma, y uno marcado
    // como de cliente entra en la carga inicial de toda página (revisión del ADR 0166).
    const client = fs.readFileSync(path.join(folder, pkg.exports["./client"]), "utf8");
    if (!USE_CLIENT_FIRST.test(client)) {
      problems.push(
        `${where}: "exports"["./client"] tiene que empezar con la directiva "use client", así el componente baja solo al navegador y solo cuando una página lo usa`,
      );
      continue;
    }
    found.push({ name, dir: where, type, testOnly, origin: external ? "external" : "catalog" });
  }
  if (problems.length > 0) {
    throw new Error(`Widgets mal armados:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * La variable de armado que deja entrar los widgets de prueba (`mixto.testOnly`). Sin ella, su
 * código no entra en el armado: ni el servidor ni el navegador los conocen, y `ENABLE_TEST_WIDGETS=1`
 * en ejecución no tiene nada que registrar. Solo la ponen los armados de los recorridos (la CI y el
 * control local); la imagen y un despliegue serverless arman sin ella (revisión del ADR 0166).
 */
const TEST_WIDGETS_BUILD_ENV = "MIXTO_BUILD_TEST_WIDGETS";

/**
 * Los widgets que entran en este armado. Con `MIXTO_BUILD_TEST_WIDGETS=1`, todos; sin ella o con `0`,
 * ninguno de prueba. Otro valor detiene el armado: un `true` mal escrito no se lee como «sí» ni como
 * «no».
 */
function widgetsForBuild(widgets, env = process.env) {
  const value = env[TEST_WIDGETS_BUILD_ENV] ?? "";
  if (value === "1") return widgets;
  if (value === "" || value === "0") return widgets.filter((widget) => !widget.testOnly);
  throw new Error(
    `${TEST_WIDGETS_BUILD_ENV} vale ${JSON.stringify(value)}: tiene que ser 1, 0 o no estar (ADR 0166)`,
  );
}

/**
 * Los paquetes de widget de prueba que este armado deja fuera. La app los tiene enlazados igual
 * (`.pnpmfile.cjs` corre al instalar, que no sabe para qué se arma), así que quien arma la lista de
 * lo que compila (`apps/web/next.config.ts`) los saca con esto.
 */
function testWidgetsLeftOut(root, env = process.env) {
  const all = findWidgets(root);
  const kept = new Set(widgetsForBuild(all, env).map((widget) => widget.name));
  return all.filter((widget) => !kept.has(widget.name)).map((widget) => widget.name);
}

/** Los nombres de paquete de los widgets, en el mismo orden. */
function widgetNames(root) {
  return findWidgets(root).map((widget) => widget.name);
}

/** Todos los paquetes que la app lleva sin declararlos en su `package.json`. */
function installedNames(root) {
  return [...connectorNames(root), ...widgetNames(root)];
}

module.exports = {
  findConnectors,
  connectorNames,
  findWidgets,
  widgetNames,
  installedNames,
  TEST_WIDGETS_BUILD_ENV,
  widgetsForBuild,
  testWidgetsLeftOut,
  sourceProblems,
  sourceTreeProblems,
};
