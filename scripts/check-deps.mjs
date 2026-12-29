// Dependency rule of the monorepo:
//   1. packages/core imports no other package of the repo.
//   2. Nobody imports the application (@mixto/web).
//   3. A package only imports packages of the repo that it declares in its package.json.
//   4. No relative import leaves its package's folder (so that 1 to 3 are not skipped).
//      For the app (@mixto/web) what is declared is its package.json plus the connectors and widgets
//      that `.pnpmfile.cjs` adds to it on install (`scripts/connectors-installed.cjs`, ADR 0081 and
//      0166), and that has to match what `pnpm-lock.yaml` keeps for `apps/web`.
//      A @mixto/widget-* package follows the same `src/` rule and depends on no other widget
//      nor on a connector. What widgets share goes in @mixto/widgets-kit, which does not
//      depend on a widget or a connector either (ADR 0184). By no route: neither by declaring it
//      under another name or by its folder, nor through another package of the repo (`reachErrors`).
//      In a @mixto/connector-* package and in the one connectors share
//      (@mixto/source-kit) the limit is narrower (ADR 0094): everything the app loads from
//      them goes through their `src/`, which is what the sensitive routes rule reviews. No
//      relative import of a file of `src/` leaves `src/` (files and folders with a dot are
//      looked at too), and the folder, its `src/` and its `exports` follow the rule of
//      `scripts/connectors-installed.cjs` (`sourceProblems`): to connectors the registry applies
//      it, and here it is applied to the template and to the shared package.
//   5. A connector's code does not go out to the network on its own: it asks `context.network`
//      for the destination, which reviews it. It holds for @mixto/connectors, except `src/network`
//      (the door itself), for every @mixto/connector-* package and for @mixto/source-kit, which
//      runs inside connectors. It does not hold for their test files
//      (`*.test.*`) nor, in a @mixto/connector-* package, for their test helpers
//      (`src/testing/`): they bring up fake servers on the machine itself and never reach an
//      installation. That is why the rest of that connector does not import its test helpers.
//   6. No connector depends on another, nor the shared package on a connector: removing a
//      connector is deleting its folder (ADR 0081, ADR 0095). What two connectors share goes in
//      @mixto/source-kit. That it can also be installed without each one is tested by
//      `scripts/independent-connectors.test.mjs`.
//   7. The chart library (`echarts`, what it brings underneath, `zrender`, and its extensions) is
//      imported and declared only by the chart layer, @mixto/charts, which is its only door in the
//      product (ADR 0142). The gallery of the library trial (@mixto/chart-gallery) is left
//      out: it is not product.
//   8. An agent tool (`apps/web/src/server/agent-tools/<name>/`) is imported only by its own
//      folder and by the generated registry, and the generated registry is imported only by
//      `server/agent-door/registry.ts` (ADR 0262). Whoever reached one could call its `run`
//      without permissions, shift or log, which live in `runTool`; and one does not depend on another.
//
// The imports are read from the text (`specifiersOf`), not with a parser: what is not seen is said there.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

const { installedNames, sourceProblems, sourceTreeProblems } = createRequire(import.meta.url)(
  "./connectors-installed.cjs",
);

/** The app: besides its package.json, it carries the connectors `.pnpmfile.cjs` adds to it. */
const APP_NAME = "@mixto/web";
const APP_DIR = "apps/web";

/** The package connectors share, and the folder where the sensitive routes rule looks at it. */
const SHARED_NAME = "@mixto/source-kit";
const SHARED_DIR = "packages/source-kit";
const CONNECTOR_SCOPE = "@mixto/connector-";
/** A widget package (ADR 0166). `@mixto/widgets`, the contract, does not match. */
const WIDGET_SCOPE = "@mixto/widget-";
/** The pieces widgets share (ADR 0184): it is not a widget, and depends on none. */
const WIDGETS_KIT = "@mixto/widgets-kit";

/** The chart layer and the throwaway gallery of task 1 of F2. */
const CHART_LIBRARY_USERS = new Set(["@mixto/charts", "@mixto/chart-gallery"]);
/** The chart library, its drawing engine and the packages that extend or wrap it. */
const CHART_LIBRARY = /^(?:echarts|zrender)(?:-[a-z0-9-]+)?(?:\/|$)|^vue-echarts(?:\/|$)/;
const CHART_DOOR = "only @mixto/charts, the chart layer (ADR 0142)";

/** All the fields a package declares a dependency with. */
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

const SOURCE = /\.(c|m)?(t|j)sx?$/;

/**
 * What may go between the word (`from`, `import`, `require(`) and its string: spaces and
 * comments. Each stretch matches in one way only (the line comment reaches the end of the
 * line, the block one ends at its first close), so a file with hundreds of comments in a row
 * does not make the pattern try every way of splitting them.
 */
const GAP = String.raw`(?:\s|/\*(?:[^*]|\*(?!/))*\*/|//[^\n]*(?=\n|$))*`;
/** A fixed string between single, double or back quotes, with its escapes. */
const LITERAL = String.raw`(["'\`])((?:\\[^\n]|(?!\1)[^\\\n])*)\1`;
const SPECIFIER = new RegExp(
  String.raw`(?:\b(?:from|import)${GAP}|\b(?:import|require)${GAP}\(${GAP})${LITERAL}`,
  "g",
);
const ESCAPE = /\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|(.))/g;

/** The value of a string written with escapes: `"\x2e\x2e/lib"` is `"../lib"`. */
function unescaped(raw) {
  return raw.replace(ESCAPE, (_, hex, braced, unicode, char) => {
    const code = hex ?? braced ?? unicode;
    return code === undefined ? char : String.fromCodePoint(Number.parseInt(code, 16));
  });
}

/**
 * What a file imports, as written: `import … from "x"`, `import "x"`,
 * `export … from "x"`, `import("x")` and `require("x")`, with single, double or back quotes
 * (without `${}`), with or without spaces and with comments between the word and the string.
 *
 * What is not seen (ADR 0094, "What is assumed"): an import put together at run time
 * (`import(variable)`, `"../" + "lib"`, `new URL("../lib", import.meta.url)`, a `require` under another
 * name). It is read from the text because among the root's dependencies there is no TypeScript
 * parser that can be called; with one, it would come from the file's tree.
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
 * The source files of `dir`. Folders and files with a dot (`.next`, `.turbo`) and
 * `node_modules` are not the package's code and are skipped. With `hidden` those with a
 * dot are looked at too and no link is followed: it is for a connector's `src/`, where everything counts.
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

/** Errors of the dependencies declared in a package's package.json. */
export function checkManifest(pkg) {
  const declared = declaredOf(pkg);
  const errors = [];
  if (pkg.name === "@mixto/core" && declared.length > 0) {
    errors.push(`@mixto/core cannot depend on other packages: ${declared.join(", ")}`);
  }
  if (declared.includes("@mixto/web")) errors.push(`${pkg.name} cannot depend on @mixto/web`);
  if (!CHART_LIBRARY_USERS.has(pkg.name)) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const [name, version] of Object.entries(pkg[field] ?? {})) {
        // Also under another name: `"charts": "npm:echarts@6"`.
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
          `${pkg.name} declares ${name} (${field}): no widget depends on another one or on a connector`,
        );
      }
    }
  } else if (isSourceOnlyPackage(pkg)) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (!name.startsWith(CONNECTOR_SCOPE)) continue;
        errors.push(
          `${pkg.name} declares ${name} (${field}): no connector depends on another one; what they share goes in ${SHARED_NAME}`,
        );
      }
    }
  }
  return errors;
}

/** Modules with which a connection is opened without going through the door to the network. */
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
 * Calling the global `fetch` or opening a socket of the environment. `context.network.fetch` is fine, and
 * so is declaring a `fetch` method (on a line of its own). A loose call at the start of a
 * line is recognised because a dot follows the parenthesis (`fetch(url).then(...)`).
 */
const GLOBAL_NETWORK =
  /(?:\bawait|\breturn|\bvoid|\byield|=>|[=(,:?!&|[{;])[ \t]*fetch[ \t]*\(|^[ \t]*fetch[ \t]*\([^()\n]*\)[ \t]*\.|\bglobalThis\s*\.\s*fetch\b|\bnew\s+(?:WebSocket|XMLHttpRequest|EventSource)\b/m;

/** A test file: it reaches no installation. */
const TEST_FILE = /\.test\.(c|m)?(t|j)sx?$/;

/** The test helpers folder of a @mixto/connector-* package, or `null` if it is not one. */
function testingDirOf(pkg, pkgDir) {
  return isConnectorPackage(pkg) ? join(pkgDir, "src", "testing") : null;
}

function isConnectorPackage(pkg) {
  return (pkg.name ?? "").startsWith(CONNECTOR_SCOPE);
}

function isWidgetPackage(pkg) {
  return (pkg.name ?? "").startsWith(WIDGET_SCOPE);
}

/** A package whose code the app loads only from its `src/`: a connector, a widget or the one
 * connectors share. */
function isSourceOnlyPackage(pkg) {
  return isConnectorPackage(pkg) || isWidgetPackage(pkg) || pkg.name === SHARED_NAME;
}

/** The path of `pkgDir` from `root`, with `/` on any system. */
function repoPath(root, pkgDir) {
  return relative(root, pkgDir).split(sep).join("/");
}

/**
 * Errors for symbolic links (and `node_modules` folders) under `src/`: they would let code from
 * outside in. The rule is the registry's (`sourceTreeProblems`).
 */
export function symlinkErrors(root, pkgDir) {
  return sourceTreeProblems(pkgDir, repoPath(root, pkgDir));
}

/**
 * The folder where the sensitive routes rule looks at a package that loads everything from its `src/`:
 * `packages/connector-<id>` for `@mixto/connector-<id>` and `packages/source-kit` for the
 * shared one. `null` if the package is not one of those.
 */
function homeOf(pkg) {
  if (pkg.name === SHARED_NAME) return SHARED_DIR;
  return isConnectorPackage(pkg) || isWidgetPackage(pkg)
    ? `packages/${pkg.name.slice("@mixto/".length)}`
    : null;
}

/**
 * Errors of the `src/` rule (ADR 0094) in a package that does not go through the connector
 * registry: the template and the shared package. To an installable connector it is applied by
 * `findConnectors`, and its error arrives with the app's.
 */
export function sourceOnlyErrors(root, pkgDir, pkg) {
  const where = repoPath(root, pkgDir);
  const home = homeOf(pkg);
  if (home !== null && where !== home) {
    // With that name in another folder, its code would be left out of what is reviewed separately.
    return [`${where}: ${pkg.name} lives in ${home}, the folder the sensitive routes rule reviews`];
  }
  if (where === SHARED_DIR && pkg.name !== SHARED_NAME) {
    return [`${where}: it is the folder of ${SHARED_NAME}, and no other package goes there`];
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

/** Errors of a connector that imports its test helpers outside a test. */
function testingImportErrors({ pkg, pkgDir, file, text, where }) {
  const testing = testingDirOf(pkg, pkgDir);
  if (testing === null || !isConnectorCode(pkg, pkgDir, file)) return [];
  const errors = [];
  for (const spec of specifiersOf(withoutComments(text))) {
    const own = spec === `${pkg.name}/testing` || spec.startsWith(`${pkg.name}/testing/`);
    const relativeToTesting =
      spec.startsWith(".") && isInside(testing, resolve(dirname(file), spec));
    if (own || relativeToTesting) {
      errors.push(`${where}: a connector's code does not import its test helpers ("${spec}")`);
    }
  }
  return errors;
}

/** Removes comments so as not to take documentation for code. */
function withoutComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** Errors of rule 5 in a connector's file. */
function networkErrors({ pkg, pkgDir, file, text, where }) {
  if (!isConnectorCode(pkg, pkgDir, file)) return [];
  const errors = [];
  const code = withoutComments(text);
  for (const written of specifiersOf(code)) {
    const spec = written.replace(/^node:/, "");
    if (NETWORK_MODULES.has(spec)) {
      errors.push(
        `${where}: a connector does not import "${written}"; the network is asked of context.network`,
      );
    }
  }
  if (GLOBAL_NETWORK.test(code)) {
    errors.push(
      `${where}: a connector does not use the environment's network; the network is asked of context.network`,
    );
  }
  return errors;
}

/** The folders of the agent tools and the generated file that gathers them, in the app. */
const TOOLS_DIR = "src/server/agent-tools";
const TOOLS_REGISTRY = "src/agent-tools-generated/server.ts";
/** The only one that reads the generated registry: it hands out the tools without their `run`. */
const TOOLS_REGISTRY_READER = "src/server/agent-door/registry.ts";

const withoutExtension = (path) => path.replace(/\.[cm]?[jt]sx?$/, "");

/** Errors of rule 8 in a file of the app. */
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
    // It is compared without the extension: it can be imported writing `.js`, `.ts` or nothing.
    if (withoutExtension(target) === withoutExtension(generated)) {
      if (resolve(pkgDir, TOOLS_REGISTRY_READER) === file) continue;
      errors.push(
        `${where}: imports the generated tool registry ("${spec}"): only ${TOOLS_REGISTRY_READER} imports it; runTool runs a tool (ADR 0262)`,
      );
      continue;
    }
    if (!target.startsWith(tools + sep)) continue;
    const folder = relative(tools, target).split(sep)[0];
    if (isInside(join(tools, folder), file)) continue;
    errors.push(
      `${where}: imports the tool "${folder}" ("${spec}"): only its folder and the generated registry import it; runTool runs a tool (ADR 0262)`,
    );
  }
  return errors;
}

/** Errors of the imports of a source file that lives in `pkgDir`. */
export function checkFile({ pkg, pkgDir, file, text, where }) {
  const declared = declaredOf(pkg);
  const errors = [
    ...networkErrors({ pkg, pkgDir, file, text, where }),
    ...testingImportErrors({ pkg, pkgDir, file, text, where }),
    ...toolImportErrors({ pkg, pkgDir, file, text, where }),
  ];
  for (const spec of specifiersOf(text)) {
    if (CHART_LIBRARY.test(spec) && !CHART_LIBRARY_USERS.has(pkg.name)) {
      errors.push(`${where}: imports "${spec}": ${CHART_DOOR}`);
      continue;
    }
    if (spec.startsWith(".")) {
      const target = resolve(dirname(file), spec);
      if (target !== pkgDir && !target.startsWith(pkgDir + sep)) {
        errors.push(`${where}: the relative import "${spec}" leaves its package`);
      } else if (
        isSourceOnlyPackage(pkg) &&
        isInside(join(pkgDir, "src"), file) &&
        !isInside(join(pkgDir, "src"), target)
      ) {
        errors.push(
          `${where}: the relative import "${spec}" leaves src/: the code the app loads from a connector, or from the package they share, all lives in its src/ (ADR 0094)`,
        );
      }
      continue;
    }
    const name = spec.match(/^@mixto\/[a-z0-9-]+/)?.[0];
    if (!name || name === pkg.name) continue;
    if (pkg.name === "@mixto/core") errors.push(`${where}: core imports ${name}`);
    else if (name === "@mixto/web") errors.push(`${where}: nobody imports @mixto/web`);
    else if (!declared.includes(name))
      errors.push(`${where}: imports ${name} without declaring it in package.json`);
  }
  return errors;
}

function declaredOf(pkg) {
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) =>
    d.startsWith("@mixto/"),
  );
}

/** The package with all it declares: for the app, its connectors are added to its package.json. */
export function withInstalledConnectors(pkg, names) {
  if (pkg.name !== APP_NAME) return pkg;
  const added = Object.fromEntries(names.map((name) => [name, "workspace:*"]));
  return { ...pkg, dependencies: { ...pkg.dependencies, ...added } };
}

/**
 * The packages of the repo that `pnpm-lock.yaml` keeps as a dependency of the importer `importer`
 * (for example "apps/web"): what was really installed.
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

/** Errors if what the app declares (with its connectors) is not what the lockfile installs. */
export function lockfileErrors(pkg, lockText, importer) {
  const declared = declaredOf(pkg).sort();
  const locked = lockfileRepoDependencies(lockText, importer);
  const missing = declared.filter((name) => !locked.includes(name));
  const extra = locked.filter((name) => !declared.includes(name));
  const errors = [];
  if (missing.length > 0) {
    errors.push(
      `pnpm-lock.yaml does not install ${missing.join(", ")} for ${importer}: run "pnpm install" and commit the lockfile`,
    );
  }
  if (extra.length > 0) {
    errors.push(
      `pnpm-lock.yaml installs ${extra.join(", ")} for ${importer}, which ${importer} does not declare and is not a connector`,
    );
  }
  return errors;
}

/** The fields with which a dependency is installed along with whoever declares it. */
const INSTALLED_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"];

/**
 * The package of the repo a declared dependency points at, or `null` if it is not of the repo. A
 * dependency may carry another name (`"x": "workspace:@mixto/widget-y@*"`, `"x": "npm:…"`) or
 * point at a folder (`"x": "link:../widget-y"`, `file:`, `workspace:../widget-y`): what counts is the
 * package it reaches, not the name it is declared with.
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
 * A widget, and what widgets share, reach no widget and no connector by any route
 * (ADR 0166 and 0184): neither by declaring it under another name nor through another package of the repo
 * that declares it (`@mixto/widgets-kit` → `@mixto/ui` → a widget). Of the package looked at,
 * everything it declares counts; of those on the way, what is installed with them (their
 * `devDependencies` do not arrive). `workspaces` is the list of `{ dir, pkg }` of the repo.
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
      // Declaring a widget or a connector by its name is already said by `checkManifest`.
      .filter(({ name, target }) => !(name === target && forbidden(target)))
      .map(({ target }) => [target]);
    while (queue.length > 0) {
      const path = queue.shift() ?? [];
      const at = path.at(-1) ?? "";
      if (seen.has(at)) continue;
      seen.add(at);
      if (forbidden(at)) {
        errors.push(
          `${start.pkg.name} reaches ${at} (${[start.pkg.name, ...path].join(" → ")}): no widget depends on another one or on a connector`,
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
    // In the `src/` of a connector or of the shared package everything is looked at, also what has a
    // dot: `src/.something/x.ts` is loaded by the app just like `src/x.ts`.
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

if (calledDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const { count, errors } = checkRepo(root);
  if (errors.length > 0) {
    console.error(`Broken dependency rule:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`Dependency rule: ${count} packages reviewed, no problems.`);
}
