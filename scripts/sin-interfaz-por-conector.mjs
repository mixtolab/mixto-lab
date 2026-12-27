// Criterio de F1 "Sin código de interfaz por conector" (tarea 21, ADR 0124).
//
// Ningún conector trae pantalla propia: el formulario de cada conexión sale de su manifiesto y la app
// no conoce a ningún conector por su nombre. Se comprueba mirando el árbol:
//   1. Ningún archivo del código de la app (`apps/web/src`, sin pruebas ni el archivo que se genera)
//      nombra un paquete `@mixto/connector-*`: la app los descubre sola (ADR 0081).
//   2. Ningún paquete `packages/connector-*` tiene archivos de interfaz en su `src/` (`.tsx`, `.jsx`,
//      `.css`, `.html`, `.vue`, `.svelte`) ni declara una librería de interfaz entre sus dependencias.
//
// `problems(raiz)` devuelve la lista de lo que incumple, vacía si todo está bien. Lo corre
// `scripts/sin-interfaz-por-conector.test.mjs`, que además prueba la regla con árboles rotos a propósito.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** Las librerías de interfaz: un conector que las declara está armando pantallas. */
export const UI_PACKAGES = ["react", "react-dom", "next", "next-intl", "preact", "vue", "svelte"];
const UI_FILE = /\.(tsx|jsx|css|scss|html|vue|svelte)$/;
const CONNECTOR_PACKAGE = /["'`]@mixto\/connector-[a-z0-9-]+/;

function walk(dir, skip) {
  const found = [];
  if (!existsSync(dir)) return found;
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name === ".next") continue;
    const path = join(dir, name);
    if (skip?.(path)) continue;
    if (statSync(path).isDirectory()) found.push(...walk(path, skip));
    else found.push(path);
  }
  return found;
}

export function problems(root) {
  const found = [];
  const appSource = join(root, "apps/web/src");
  for (const file of walk(appSource)) {
    if (!/\.(c|m)?(t|j)sx?$/.test(file)) continue;
    if (/\.test\.[cm]?[jt]sx?$/.test(file) || /\.generated\.[cm]?[jt]s$/.test(file)) continue;
    if (CONNECTOR_PACKAGE.test(readFileSync(file, "utf8"))) {
      found.push(`${relative(root, file)}: la app nombra un paquete de conector`);
    }
  }
  const packages = join(root, "packages");
  for (const dir of existsSync(packages) ? readdirSync(packages).sort() : []) {
    if (!dir.startsWith("connector-")) continue;
    const base = join(packages, dir);
    for (const file of walk(join(base, "src"))) {
      if (UI_FILE.test(file))
        found.push(`${relative(root, file)}: archivo de interfaz en un conector`);
    }
    const manifestFile = join(base, "package.json");
    if (!existsSync(manifestFile)) continue;
    const pkg = JSON.parse(readFileSync(manifestFile, "utf8"));
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (UI_PACKAGES.includes(name)) {
          found.push(`${relative(root, manifestFile)}: declara la librería de interfaz ${name}`);
        }
      }
    }
  }
  return found;
}
