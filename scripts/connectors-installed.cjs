// Which packages of the repo are connectors and which are widgets: the only rule for each thing,
// written only once (ADR 0081; widgets, ADR 0166, further down).
//
// A connector is a `packages/connector-<id>` folder with a valid `package.json` whose name is
// `@mixto/connector-<id>`. Three use it: `.pnpmfile.cjs` (adds those packages to the app on
// install), `scripts/generate-connectors.mjs` (builds the app's registry) and
// `scripts/check-deps.mjs` (the dependency rule). Nothing repeats the list.
//
// Here is also, only once, the rule that the code of a connector the app loads lives in its
// `src/` (ADR 0094): it runs on install and at every generation of the registry, and
// `scripts/check-deps.mjs` applies it the same way to the package connectors share.
//
// It is CommonJS because `.pnpmfile.cjs` loads it before anything is installed, and it imports
// no package: it only reads files.
const fs = require("node:fs");
const path = require("node:path");

const PREFIX = "connector-";
const SCOPE = "@mixto/";
/** What a folder may bring without being a half-made connector: leftovers of an installation. */
const LEFTOVERS = new Set(["node_modules", "dist", ".turbo", ".DS_Store"]);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** The `package.json` fields with which a bundler or Node resolve code of the package. */
const ENTRY_FIELDS = ["exports", "main", "module", "browser", "types", "typings", "imports"];

/**
 * All the targets of a value of `exports`/`imports`/`main`…: a string, a list of
 * alternatives or an object (conditions such as `import`/`require`/`default`, or subpaths). `null` and
 * `false` exclude a path and point at nothing.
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
 * Why `target` (a destination written in `package.json`) does not meet the rule that all the
 * code of the package the app loads lives in its `src/`, or `null` if it does. It looks at the path
 * as written (no `..`, not leaving `./src/`, no wildcards) and also at the one that exists
 * on disk (a symbolic link that leaves `src/` is resolved and rejected).
 */
function outsideSource(folder, target) {
  if (typeof target !== "string") return "it is not a path";
  if (!target.startsWith("./src/")) return `"${target}" does not point inside ./src/`;
  const parts = target.slice(2).split("/");
  if (
    parts.some((part) => part === "" || part === "." || part === ".." || part === "node_modules")
  ) {
    return `"${target}" has an empty, ".", ".." or node_modules segment`;
  }
  if (target.includes("\\")) return `"${target}" uses "\\"`;
  // With a wildcard, what is asked for fills the `*`, and a bundler accepts a `..` there:
  // `"./*": "./src/*"` lets one ask for `<package>/../lib/x.ts`, which is outside `src/`.
  if (target.includes("*")) return `"${target}" uses a wildcard: each entry is written in full`;
  const file = path.join(folder, target);
  if (!fs.existsSync(file)) return null; // that it exists is required by the "." entry further down
  const real = fs.realpathSync(file);
  const src = path.join(fs.realpathSync(folder), "src");
  if (!real.startsWith(src + path.sep)) {
    return `"${target}" is a link that leaves src/ (it reaches ${real})`;
  }
  return null;
}

/**
 * What there is under `src/` that lets code from outside in: a symbolic link (with it the written
 * path no longer says where the code is) or a `node_modules` folder (an `import "name"`
 * finds it with no relative path; an installation's goes at the package root, never here).
 * It only looks at names and types: it reads no file.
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
          `${label}: a symbolic link under src/ lets code from outside src/ in (ADR 0094)`,
        );
      } else if (name === "node_modules") {
        problems.push(
          `${label}: no node_modules folder goes under src/: it lets code that is not seen be imported by name (ADR 0094)`,
        );
      } else if (info.isDirectory()) visit(full, label);
    }
  };
  visit(path.join(folder, "src"), `${where}/src`);
  return problems;
}

/**
 * The problems of a package whose code the app loads only from its `src/`: a connector, or the
 * package connectors share (`scripts/check-deps.mjs` uses it for that one). The sensitive
 * routes rule reviews `packages/<folder>/src/`, so the folder is the repo's (not a
 * link to another), `src/` is a folder of its own with that exact name, under `src/` there are no links
 * or `node_modules`, and no entry field leaves `src/` (ADR 0094).
 */
function sourceProblems(folder, where, pkg) {
  if (fs.lstatSync(folder).isSymbolicLink()) {
    return [
      `${where}: the folder is a symbolic link: the code has to be in ${where}/src/, not in another folder of the repo (ADR 0094)`,
    ];
  }
  const src = path.join(folder, "src");
  // `readdirSync` gives the name as written: a disk that does not tell upper case apart accepts
  // `Src/` as `src/`, and that folder does not match the sensitive routes rule.
  if (!fs.readdirSync(folder).includes("src") || !fs.lstatSync(src).isDirectory()) {
    return [`${where}: "src/" has to be a folder of the package's own, not a link`];
  }
  const problems = sourceTreeProblems(folder, where);
  if (pkg.exports === undefined || pkg.exports === null) {
    // Without `exports` any file of the package can be imported by its path.
    problems.push(
      `${where}/package.json: "exports" is missing, which says which files of src/ are loaded`,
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
          `${where}/package.json: ${label} leaves src/: ${why}. All the code the app loads from this package lives in ${where}/src/ (ADR 0094)`,
        );
      }
    }
  }
  return problems;
}

/**
 * The connectors of `root`, in a fixed order (by package name). Each one:
 * `{ name, dir, factory, entry }`. If something is wrong (a half-made package, without its
 * creation function, with a name other than its folder's) it throws an error that lists **all** the problems.
 * The template (`mixto.template: true`) is not an installable connector and does not count.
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
      // It is looked at before anything else: with a link, the whole connector would live in another
      // folder of the repo, which the sensitive routes rule does not review.
      problems.push(...sourceProblems(folder, where, {}));
      continue;
    }
    if (!kind.isDirectory()) continue;
    const file = path.join(folder, "package.json");
    if (!fs.existsSync(file)) {
      // On switching branches, git leaves the `node_modules` of a connector that is gone: it is not a connector.
      if (fs.readdirSync(folder).every((name) => LEFTOVERS.has(name))) continue;
      problems.push(`${where}: it is a half-made connector, it has no package.json`);
      continue;
    }
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      problems.push(`${where}/package.json: it is not valid JSON (${error.message})`);
      continue;
    }
    if (pkg === null || typeof pkg !== "object") {
      problems.push(`${where}/package.json: it is not an object`);
      continue;
    }
    if (pkg.mixto?.template === true) continue;
    const name = `${SCOPE}${dir}`;
    if (pkg.name !== name) {
      problems.push(`${where}/package.json: the name is "${pkg.name}" and it has to be "${name}"`);
      continue;
    }
    const factory = pkg.mixto?.factory;
    if (typeof factory !== "string" || !IDENTIFIER.test(factory)) {
      problems.push(
        `${where}/package.json: "mixto.factory" is missing, the name of the function that creates the connector (for example "createMyConnector")`,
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
      problems.push(`${where}/package.json: "exports" does not point to a file that exists at "."`);
      continue;
    }
    found.push({ name, dir: where, factory, entry });
  }
  if (problems.length > 0) {
    throw new Error(`Badly built connectors:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The connectors' package names, in the same order. */
function connectorNames(root) {
  return findConnectors(root).map((connector) => connector.name);
}

/**
 * Widget packages (ADR 0166) follow the same rule as connectors: a
 * `packages/widget-<type>` folder with a `package.json` whose name is `@mixto/widget-<type>`. The type
 * comes from the folder's name, and the registry checks that the definition declares that one. From it
 * also comes its origin, which the package cannot say about itself in another field: a
 * `widget-x-…` folder is from outside (`external`) and the rest are from the catalog.
 *
 * `packages/widgets` (the contract) is not a widget: it has no hyphen after `widget`.
 * `mixto.testOnly: true` marks a test widget: it travels in the build, and the server only
 * registers it with `ENABLE_TEST_WIDGETS=1`. It has to be from outside, so as not to take a name
 * of the catalog.
 */
const WIDGET_PREFIX = "widget-";
const WIDGET_TYPE = /^[a-z][a-z0-9-]{0,39}$/;
/** What a widget package exports: the definition (server) and its load (browser). */
const WIDGET_ENTRIES = [".", "./client"];
/**
 * The `"use client"` directive as the first statement: before it there can only be comments. A block
 * comment ends at its first closing mark. One that could stretch further took the code after it for
 * comment, and with many in a row the ways of splitting them doubled with each one.
 */
const USE_CLIENT_FIRST =
  /^﻿?(?:\s|\/\/[^\n]*(?:\n|$)|\/\*(?:(?!\*\/)[\s\S])*\*\/)*(["'])use client\1\s*(?:;|\n|$)/;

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
      problems.push(`${where}: it is a half-made widget, it has no package.json`);
      continue;
    }
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      problems.push(`${where}/package.json: it is not valid JSON (${error.message})`);
      continue;
    }
    if (pkg === null || typeof pkg !== "object") {
      problems.push(`${where}/package.json: it is not an object`);
      continue;
    }
    if (pkg.mixto?.template === true) continue;
    const name = `${SCOPE}${dir}`;
    if (pkg.name !== name) {
      problems.push(`${where}/package.json: the name is "${pkg.name}" and it has to be "${name}"`);
      continue;
    }
    const type = dir.slice(WIDGET_PREFIX.length);
    if (!WIDGET_TYPE.test(type)) {
      problems.push(`${where}: "${type}" is no good as a widget type name`);
      continue;
    }
    const declared = pkg.mixto?.testOnly;
    // A value that is not a boolean is not read as "no": a `"true"` written as text would leave a
    // test widget registered as a normal one, without `ENABLE_TEST_WIDGETS` (review of 0166).
    if (declared !== undefined && typeof declared !== "boolean") {
      problems.push(
        `${where}/package.json: "mixto.testOnly" has to be true or false, and it is ${JSON.stringify(declared)}`,
      );
      continue;
    }
    const testOnly = declared === true;
    const external = type.startsWith("x-");
    if (testOnly && !external) {
      problems.push(
        `${where}: a test widget (mixto.testOnly) goes in a widget-x-… folder, so as not to take a name of the catalog`,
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
        `${where}/package.json: "exports" does not point to a file that exists at ${missing.map((m) => `"${m}"`).join(" nor at ")}`,
      );
      continue;
    }
    // The definition (`load`) takes the server to `./client`. Without the client boundary, the
    // server compiles the component too: one with state or effects does not build, and one marked
    // as a client one enters the first load of every page (review of ADR 0166).
    const client = fs.readFileSync(path.join(folder, pkg.exports["./client"]), "utf8");
    if (!USE_CLIENT_FIRST.test(client)) {
      problems.push(
        `${where}: "exports"["./client"] has to start with the "use client" directive, so the component downloads only to the browser and only when a page uses it`,
      );
      continue;
    }
    found.push({ name, dir: where, type, testOnly, origin: external ? "external" : "catalog" });
  }
  if (problems.length > 0) {
    throw new Error(`Badly built widgets:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The build variable that lets test widgets in (`mixto.testOnly`). Without it, their
 * code does not enter the build: neither server nor browser know them, and `ENABLE_TEST_WIDGETS=1`
 * at run time has nothing to register. Only the e2e builds set it (CI and the
 * local check); the image and a serverless deployment build without it (review of ADR 0166).
 */
const TEST_WIDGETS_BUILD_ENV = "MIXTO_BUILD_TEST_WIDGETS";

/**
 * The widgets that enter this build. With `MIXTO_BUILD_TEST_WIDGETS=1`, all of them; without it or with `0`,
 * no test one. Any other value stops the build: a mistyped `true` is read neither as "yes" nor as
 * "no".
 */
function widgetsForBuild(widgets, env = process.env) {
  const value = env[TEST_WIDGETS_BUILD_ENV] ?? "";
  if (value === "1") return widgets;
  if (value === "" || value === "0") return widgets.filter((widget) => !widget.testOnly);
  throw new Error(
    `${TEST_WIDGETS_BUILD_ENV} is ${JSON.stringify(value)}: it has to be 1, 0 or unset (ADR 0166)`,
  );
}

/**
 * The test widget packages this build leaves out. The app has them linked all the same
 * (`.pnpmfile.cjs` runs on install, which does not know what is being built), so whoever makes the list of
 * what it compiles (`apps/web/next.config.ts`) takes them out with this.
 */
function testWidgetsLeftOut(root, env = process.env) {
  const all = findWidgets(root);
  const kept = new Set(widgetsForBuild(all, env).map((widget) => widget.name));
  return all.filter((widget) => !kept.has(widget.name)).map((widget) => widget.name);
}

/** The widgets' package names, in the same order. */
function widgetNames(root) {
  return findWidgets(root).map((widget) => widget.name);
}

/** All the packages the app carries without declaring them in its `package.json`. */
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
