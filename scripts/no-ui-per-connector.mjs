// F1 criterion "No interface code per connector" (task 21, ADR 0124).
//
// No connector brings a screen of its own: each connection's form comes from its manifest and the app
// knows no connector by name. It is checked by looking at the tree:
//   1. No file of the app's code (`apps/web/src`, without tests or the generated file)
//      names an `@mixto/connector-*` package: the app discovers them on its own (ADR 0081).
//   2. No `packages/connector-*` package has interface files in its `src/` (`.tsx`, `.jsx`,
//      `.css`, `.html`, `.vue`, `.svelte`) or declares an interface library among its dependencies.
//
// `problems(root)` returns the list of what does not comply, empty if all is well. It is run by
// `scripts/no-ui-per-connector.test.mjs`, which also tests the rule with trees broken on purpose.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** The interface libraries: a connector that declares them is building screens. */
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
      found.push(`${relative(root, file)}: the app names a connector package`);
    }
  }
  const packages = join(root, "packages");
  for (const dir of existsSync(packages) ? readdirSync(packages).sort() : []) {
    if (!dir.startsWith("connector-")) continue;
    const base = join(packages, dir);
    for (const file of walk(join(base, "src"))) {
      if (UI_FILE.test(file)) found.push(`${relative(root, file)}: interface file in a connector`);
    }
    const manifestFile = join(base, "package.json");
    if (!existsSync(manifestFile)) continue;
    const pkg = JSON.parse(readFileSync(manifestFile, "utf8"));
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (UI_PACKAGES.includes(name)) {
          found.push(`${relative(root, manifestFile)}: declares the interface library ${name}`);
        }
      }
    }
  }
  return found;
}
