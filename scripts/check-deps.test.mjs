import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkFile,
  checkManifest,
  checkRepo,
  lockfileErrors,
  lockfileRepoDependencies,
  reachErrors,
  sourceOnlyErrors,
  specifiersOf,
  symlinkErrors,
  withInstalledConnectors,
} from "./check-deps.mjs";

const root = "/repo";
const core = { name: "@mixto/core" };
const widgets = { name: "@mixto/widgets", dependencies: { "@mixto/core": "workspace:*" } };

function errorsFor(pkg, dir, path, text) {
  const pkgDir = join(root, dir);
  return checkFile({ pkg, pkgDir, file: join(pkgDir, path), text, where: path });
}

test("core depends on nobody and does not declare it", () => {
  assert.equal(checkManifest({ ...core, dependencies: { "@mixto/db": "*" } }).length, 1);
  assert.equal(
    errorsFor(core, "packages/core", "src/a.ts", 'import { x } from "@mixto/db";').length,
    1,
  );
});

test("nobody imports the app", () => {
  assert.equal(checkManifest({ ...widgets, devDependencies: { "@mixto/web": "*" } }).length, 1);
  assert.equal(
    errorsFor(widgets, "packages/widgets", "src/a.ts", 'import "@mixto/web";').length,
    1,
  );
});

test("an import between packages must be declared", () => {
  const ok = 'import { x } from "@mixto/core";\nexport type { Y } from "@mixto/core/types";';
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", ok).length, 0);
  const undeclared = 'const m = await import("@mixto/db");';
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", undeclared).length, 1);
});

test("a relative import cannot leave its package", () => {
  const inside = 'import { x } from "../lib/x";\nimport "./y";';
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a/b.ts", inside).length, 0);
  const toAnotherPackage = 'export { x } from "../../db/src/index";';
  assert.equal(errorsFor(core, "packages/core", "src/a.ts", toAnotherPackage).length, 1);
  const toTheApp = 'import "../../../apps/web/next.config";';
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", toTheApp).length, 1);
});

test("a connector does not go out to the network on its own", () => {
  const connectors = { name: "@mixto/connectors", dependencies: { "@mixto/core": "workspace:*" } };
  const other = { name: "@mixto/connector-example" };
  for (const text of [
    'import { connect } from "node:net";',
    'import * as tls from "tls";',
    'const { request } = await import("node:https");',
    'import { lookup } from "dns/promises";',
    'import { Agent } from "undici";',
    "const res = await fetch(url);",
    "return fetch(url, init);",
    "fetch(url).then((res) => res.json());",
    "  fetch(url, init).then(use);",
    "void fetch(url);",
    "const f = globalThis.fetch;",
    "const ws = new WebSocket(url);",
  ]) {
    assert.equal(
      errorsFor(connectors, "packages/connectors", "src/fuente/a.ts", text).length,
      1,
      text,
    );
    assert.equal(errorsFor(other, "packages/connector-example", "src/a.ts", text).length, 1, text);
  }
  const allowed = [
    "const res = await context.network.fetch(url);",
    "const { host } = await context.network.endpoint(target);",
    "fetch(url: string | URL, init?: RequestInit): Promise<Response>;",
    "  async fetch(url, init) {\n    return inner(url, init);\n  }",
    "  endpoint(target): Promise<NetworkEndpoint>;\n  fetch(url, init): Promise<Response>;",
    "const network = {\n  fetch(url, init) {\n    return base.fetch(url, init);\n  },\n};",
    "// fetch(url) in a comment does not count",
    'import { readFile } from "node:fs/promises";',
  ];
  for (const text of allowed) {
    assert.equal(
      errorsFor(connectors, "packages/connectors", "src/fuente/a.ts", text).length,
      0,
      text,
    );
  }
  // The door itself, and any other package, do use the network.
  const door = 'import { request } from "node:http";\nconst r = await fetch(url);';
  assert.equal(errorsFor(connectors, "packages/connectors", "src/network/a.ts", door).length, 0);
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", door).length, 0);
  // A test brings up fake servers on the machine itself, and in a connector so do its test
  // helpers (`src/testing/`). Those of the contract's package stay under the rule.
  assert.equal(errorsFor(other, "packages/connector-example", "src/a.test.ts", door).length, 0);
  assert.equal(errorsFor(connectors, "packages/connectors", "src/a.test.ts", door).length, 0);
  assert.equal(errorsFor(other, "packages/connector-example", "src/testing/a.ts", door).length, 0);
  assert.equal(errorsFor(other, "packages/connector-example", "src/testingx/a.ts", door).length, 2);
  assert.equal(errorsFor(connectors, "packages/connectors", "src/testing/a.ts", door).length, 2);
});

test("a connector's code does not import its test helpers", () => {
  const other = { name: "@mixto/connector-example" };
  for (const text of [
    'import { service } from "./testing";',
    'export * from "./testing/service";',
    'const m = await import("../src/testing/index");',
    'import { service } from "@mixto/connector-example/testing";',
  ]) {
    assert.equal(errorsFor(other, "packages/connector-example", "src/a.ts", text).length, 1, text);
  }
  // The tests and the helpers themselves do use them, and a similar name is not the folder.
  const help = 'import { service } from "./testing";';
  assert.equal(errorsFor(other, "packages/connector-example", "src/a.test.ts", help).length, 0);
  assert.equal(
    errorsFor(other, "packages/connector-example", "src/testing/a.ts", 'import "./service";')
      .length,
    0,
  );
  assert.equal(
    errorsFor(other, "packages/connector-example", "src/a.ts", 'import "./testing-util";').length,
    0,
  );
});

const app = { name: "@mixto/web", dependencies: { "@mixto/core": "workspace:*" } };
const LOCK = `importers:

  apps/web:
    dependencies:
      '@mixto/connector-example':
        specifier: workspace:*
        version: link:../../packages/connector-example
      '@mixto/core':
        specifier: workspace:*
        version: link:../../packages/core
      zod:
        specifier: 4.6.7
        version: 4.6.7

  packages/core:
    dependencies:
      '@mixto/db':
        specifier: workspace:*
        version: link:../db
`;

test("the app declares its package.json plus the connectors .pnpmfile.cjs adds to it", () => {
  const effective = withInstalledConnectors(app, ["@mixto/connector-example"]);
  const text = 'import { create } from "@mixto/connector-example";\nimport "@mixto/core";';
  assert.equal(errorsFor(effective, "apps/web", "src/a.ts", text).length, 0);
  // Without the rule, the same import would not be declared.
  assert.equal(errorsFor(app, "apps/web", "src/a.ts", text).length, 1);
  // Another package receives no connectors.
  assert.equal(withInstalledConnectors(widgets, ["@mixto/connector-example"]), widgets);
});

test("the app still cannot import a package of the repo that it does not declare and is not a connector", () => {
  const effective = withInstalledConnectors(app, ["@mixto/connector-example"]);
  const errors = errorsFor(effective, "apps/web", "src/a.ts", 'import "@mixto/query";');
  assert.deepEqual(errors, ["src/a.ts: imports @mixto/query without declaring it in package.json"]);
});

test("the lockfile has to install for the app exactly what it declares", () => {
  assert.deepEqual(lockfileRepoDependencies(LOCK, "apps/web"), [
    "@mixto/connector-example",
    "@mixto/core",
  ]);
  const effective = withInstalledConnectors(app, ["@mixto/connector-example"]);
  assert.deepEqual(lockfileErrors(effective, LOCK, "apps/web"), []);
  // A new connector with no line in the lockfile (someone forgot to commit it).
  const withNew = withInstalledConnectors(app, [
    "@mixto/connector-example",
    "@mixto/connector-other",
  ]);
  const missing = lockfileErrors(withNew, LOCK, "apps/web");
  assert.equal(missing.length, 1);
  assert.match(missing[0], /does not install @mixto\/connector-other for apps\/web/);
  // A connector the lockfile installs but that is no longer there.
  const extra = lockfileErrors(app, LOCK, "apps/web");
  assert.equal(extra.length, 1);
  assert.match(extra[0], /installs @mixto\/connector-example for apps\/web/);
});

test("the code in a connector's src/ imports nothing from outside src/ (ADR 0094)", () => {
  const connector = { name: "@mixto/connector-example" };
  const dir = "packages/connector-example";
  for (const text of [
    'import { x } from "../lib/x";',
    'export * from "../lib/x";',
    'const m = await import("../lib/x");',
    'import "./a/../../lib/x";',
  ]) {
    const errors = errorsFor(connector, dir, "src/a.ts", text);
    assert.equal(errors.length, 1, text);
    assert.match(errors[0] ?? "", /leaves src\//);
  }
  // Inside src/ (even if it goes up and down), or from outside src/ inwards, it is still allowed.
  assert.equal(errorsFor(connector, dir, "src/a/b.ts", 'import "../c"; import "./d";').length, 0);
  assert.equal(errorsFor(connector, dir, "imagen/caso.mjs", 'import "../src/index.ts";').length, 0);
  assert.equal(errorsFor(connector, dir, "imagen/caso.mjs", 'import "./source.mjs";').length, 0);
});

test("a symbolic link under a connector's src/ is an error", () => {
  const root = mkdtempSync(join(tmpdir(), "check-deps-enlace-"));
  try {
    const dir = join(root, "packages", "connector-example");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib", "x.ts"), "export {};\n");
    writeFileSync(join(dir, "src", "bueno.ts"), "export {};\n");
    assert.deepEqual(symlinkErrors(root, dir), []);
    symlinkSync(join(dir, "lib", "x.ts"), join(dir, "src", "bad.ts"));
    const errors = symlinkErrors(root, dir);
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /connector-example\/src\/bad\.ts: a symbolic link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Review (ADR 0094, "Changes from the review").

/** A minimal repo on disk: `{ "packages/x/src/a.ts": "text" }`, and an empty `apps/`. */
function repoOnDisk(files) {
  const root = mkdtempSync(join(tmpdir(), "check-deps-repo-"));
  mkdirSync(join(root, "apps"));
  mkdirSync(join(root, "packages"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), typeof text === "string" ? text : JSON.stringify(text));
  }
  return root;
}

const template = {
  name: "@mixto/connector-example",
  exports: { ".": "./src/index.ts" },
  mixto: { template: true },
};
const kit = { name: "@mixto/source-kit", exports: { "./a": "./src/a.ts" } };

test("an import is read even with comments, back quotes, escapes or no space at all", () => {
  for (const text of [
    'const m = await import(/* aside */ "../lib/x");',
    'const m = await import(\n  // aside\n  "../lib/x",\n);',
    "const m = await import(`../lib/x`);",
    'const m = require(/* aside */ "../lib/x");',
    'import { x } from /* aside */ "../lib/x";',
    'export * from\n// aside\n"../lib/x";',
    'import"../lib/x";',
    'import{x}from"../lib/x";',
    String.raw`import "\x2e\x2e/lib/x";`,
    String.raw`import ".\u{2e}/lib/x";`,
    String.raw`import "..\/lib/x";`,
  ]) {
    assert.deepEqual(specifiersOf(text), ["../lib/x"], text);
    const errors = errorsFor(template, "packages/connector-example", "src/a.ts", text);
    assert.equal(errors.length, 1, text);
    assert.match(errors[0] ?? "", /leaves src\//);
  }
  // A string put together at run time is not a written import; neither is a similar name.
  const built = ["const m = await import(`../lib/$", "{name}`);"].join("");
  assert.deepEqual(specifiersOf(built), []);
  assert.deepEqual(specifiersOf('reimport("../lib/x"); lo_import("../lib/x");'), []);
  assert.deepEqual(specifiersOf("import a from \"./a\";\nimport b from './b';"), ["./a", "./b"]);
});

test("reading the imports does not hang with many comments in a row", () => {
  // It runs apart and with a deadline: a pattern that tries every way of splitting the
  // comments never ends, and a hang like that is not cut by the test's deadline.
  const script = `
    import { specifiersOf } from ${JSON.stringify(new URL("./check-deps.mjs", import.meta.url).href)};
    const cases = [
      "from " + "/* a */ ".repeat(400) + "x",
      "from\\n" + "/".repeat(400) + "\\nconst x = 1;\\n",
      "import(" + "// a\\n".repeat(400) + "x)",
      "from " + " ".repeat(20000) + "x",
      "import " + "/* a */ ".repeat(400) + '"./a"',
    ];
    console.log(JSON.stringify(cases.map((testCase) => specifiersOf(testCase))));
  `;
  const output = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(output.status, 0, output.error?.message ?? output.stderr);
  assert.deepEqual(JSON.parse(output.stdout), [[], [], [], [], ["./a"]]);
});

test("the src/ rule holds for the package connectors share (ADR 0094)", () => {
  const dir = "packages/source-kit";
  for (const text of ['import { x } from "../lib/x";', 'export * from "./a/../../lib/x";']) {
    const errors = errorsFor(kit, dir, "src/a.ts", text);
    assert.equal(errors.length, 1, text);
    assert.match(errors[0] ?? "", /leaves src\//);
  }
  assert.equal(errorsFor(kit, dir, "src/a/b.ts", 'import "../c";').length, 0);
  // Not for another package: it only cannot leave its folder.
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", 'import "../lib/x";').length, 0);
});

test("the package connectors share does not go out to the network on its own either", () => {
  const dir = "packages/source-kit";
  for (const text of ['import { request } from "node:https";', "const res = await fetch(url);"]) {
    const errors = errorsFor(kit, dir, "src/a.ts", text);
    assert.equal(errors.length, 1, text);
    assert.match(errors[0] ?? "", /context\.network/);
  }
  assert.equal(
    errorsFor(kit, dir, "src/a.ts", 'import { createSign } from "node:crypto";').length,
    0,
  );
  assert.equal(errorsFor(kit, dir, "src/a.test.ts", "const res = await fetch(url);").length, 0);
});

test("no connector declares another connector, in any field, and neither does the shared package", () => {
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const declares = { [field]: { "@mixto/connector-other": "workspace:*" } };
    for (const name of ["@mixto/connector-example", "@mixto/source-kit"]) {
      const errors = checkManifest({ name, ...declares });
      assert.equal(errors.length, 1, `${name} ${field}`);
      assert.match(
        errors[0] ?? "",
        new RegExp(`${name} declares @mixto/connector-other \\(${field}\\)`),
      );
    }
  }
  // What they share is declared, and another package may declare a connector (its tests).
  const shares = { "@mixto/connectors": "workspace:*", "@mixto/source-kit": "workspace:*" };
  assert.deepEqual(checkManifest({ name: "@mixto/connector-example", dependencies: shares }), []);
  assert.deepEqual(
    checkManifest({ ...widgets, devDependencies: { "@mixto/connector-other": "workspace:*" } }),
    [],
  );
});

test("in a connector's src/ files and folders with a dot are looked at too", () => {
  const root = repoOnDisk({
    "packages/connector-example/package.json": template,
    "packages/connector-example/lib/x.ts": "export {};\n",
    "packages/connector-example/src/index.ts": 'export * from "./.hidden/bridge";\n',
    "packages/connector-example/src/.hidden/bridge.ts": 'export * from "../../lib/x";\n',
    "packages/connector-example/src/.loose.ts": 'export * from "../lib/x";\n',
    // Outside `src/`, what has a dot is still not the package's code.
    "packages/connector-example/.turbo/rest.ts": 'import "../../../outside";\n',
  });
  try {
    const { errors } = checkRepo(root);
    assert.equal(errors.length, 2, errors.join("\n"));
    assert.match(
      errors.join("\n"),
      /src\/\.hidden\/bridge\.ts: the relative import .* leaves src\//,
    );
    assert.match(errors.join("\n"), /src\/\.loose\.ts: the relative import .* leaves src\//);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the shared package follows the src/ rule in its folder, its exports and its links", () => {
  const root = repoOnDisk({
    "packages/source-kit/package.json": kit,
    "packages/source-kit/src/a.ts": "export {};\n",
    "packages/source-kit/lib/a.ts": "export {};\n",
  });
  try {
    const dir = join(root, "packages", "source-kit");
    assert.deepEqual(checkRepo(root).errors, []);
    // The case from another change, with the shared package: its `exports` point outside `src/`.
    const outside = { ...kit, exports: { "./a": "./lib/a.ts" } };
    writeFileSync(join(dir, "package.json"), JSON.stringify(outside));
    const errors = checkRepo(root).errors;
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(
      errors[0] ?? "",
      /^packages\/source-kit\/package\.json: "exports"\["\.\/a"\] leaves src\//,
    );
    assert.equal(sourceOnlyErrors(root, dir, { ...kit, exports: undefined }).length, 1);
    assert.equal(sourceOnlyErrors(root, dir, { ...kit, exports: { "./*": "./src/*" } }).length, 1);
    // A link under `src/`.
    symlinkSync(join(dir, "lib", "a.ts"), join(dir, "src", "b.ts"));
    assert.match(
      sourceOnlyErrors(root, dir, kit).join("\n"),
      /packages\/source-kit\/src\/b\.ts: a symbolic link/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the shared package lives in its folder, and is not a link to another one", () => {
  const root = repoOnDisk({
    "others/kit/package.json": kit,
    "others/kit/src/a.ts": "export {};\n",
    "packages/other/package.json": kit,
    "packages/other/src/a.ts": "export {};\n",
  });
  try {
    // With the shared package's name, but in another folder: the sensitive routes rule
    // looks at `packages/source-kit/src/`.
    const errors = checkRepo(root).errors;
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(
      errors[0] ?? "",
      /^packages\/other: @mixto\/source-kit lives in packages\/source-kit/,
    );
    // In its folder, but with another name: the `src/` rule would not reach it.
    rmSync(join(root, "packages", "other"), { recursive: true });
    symlinkSync(join(root, "others", "kit"), join(root, "packages", "source-kit"));
    const linked = checkRepo(root).errors;
    assert.equal(linked.length, 1, linked.join("\n"));
    assert.match(linked[0] ?? "", /^packages\/source-kit: the folder is a symbolic link/);
    const foreign = sourceOnlyErrors(root, join(root, "packages", "source-kit"), widgets);
    assert.match(foreign[0] ?? "", /no other package goes there/);
    // The same for a package with a connector's name outside `packages/connector-<id>`: the
    // registry does not see it and its `src/` is not a sensitive route.
    const loose = sourceOnlyErrors(root, join(root, "packages", "util"), template);
    assert.match(
      loose[0] ?? "",
      /^packages\/util: @mixto\/connector-example lives in packages\/connector-example/,
    );
    assert.deepEqual(sourceOnlyErrors(root, join(root, "packages", "widgets"), widgets), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the template, which the registry does not look at, follows the src/ rule through check-deps", () => {
  const root = repoOnDisk({
    "packages/connector-example/package.json": { ...template, exports: "./lib/index.ts" },
    "packages/connector-example/src/index.ts": "export {};\n",
    "packages/connector-example/lib/index.ts": "export {};\n",
  });
  try {
    const errors = checkRepo(root).errors;
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0] ?? "", /connector-example\/package\.json: "exports" leaves src\//);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const charts = { name: "@mixto/charts", dependencies: { echarts: "6.1.0" } };
const web = { name: "@mixto/web" };

test("only the chart layer imports the chart library", () => {
  const forms = [
    'import { init } from "echarts";',
    'import type { EChartsOption } from "echarts/types/dist/shared";',
    'export * from "echarts/core";',
    'const lib = await import("echarts/charts");',
    'const lib = require("echarts");',
    'import "zrender/lib/svg/svg";',
    'import Chart from "echarts-for-react";',
  ];
  for (const text of forms) {
    for (const [pkg, dir] of [
      [web, "apps/web"],
      [widgets, "packages/widgets"],
      [core, "packages/core"],
    ]) {
      const errors = errorsFor(pkg, dir, "src/a.ts", text);
      assert.equal(errors.length, 1, `${pkg.name}: ${text}`);
      assert.match(errors[0], /only @mixto\/charts/);
    }
    assert.deepEqual(errorsFor(charts, "packages/charts", "src/a.ts", text), []);
    const gallery = { name: "@mixto/chart-gallery" };
    assert.deepEqual(errorsFor(gallery, "apps/chart-gallery", "src/a.ts", text), []);
  }
});

test("a name that only looks like the library's is not the library", () => {
  const text = 'import "./echarts"; import "@mixto/charts"; import "echartsy";';
  const app = { name: "@mixto/web", dependencies: { "@mixto/charts": "workspace:*" } };
  assert.deepEqual(errorsFor(app, "apps/web", "src/a.ts", text), []);
});

test("only the chart layer declares the chart library, in any field", () => {
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    assert.equal(checkManifest({ ...web, [field]: { echarts: "6.1.0" } }).length, 1, field);
  }
  assert.equal(checkManifest({ ...web, dependencies: { zrender: "6.0.0" } }).length, 1);
  assert.equal(checkManifest({ ...web, dependencies: { drawing: "npm:echarts@6.1.0" } }).length, 1);
  assert.deepEqual(checkManifest(charts), []);
});

test("the repo follows the chart library rule", () => {
  const { errors } = checkRepo(join(import.meta.dirname, ".."));
  assert.deepEqual(
    errors.filter((error) => error.includes("ADR 0142")),
    [],
  );
});

test("a widget, and what widgets share, depend on no widget and no connector (ADR 0184)", () => {
  const card = {
    name: "@mixto/widget-card",
    dependencies: { "@mixto/widgets-kit": "workspace:*" },
  };
  assert.deepEqual(checkManifest(card), []);
  const kit = { name: "@mixto/widgets-kit", dependencies: { "@mixto/ui": "workspace:*" } };
  assert.deepEqual(checkManifest(kit), []);
  for (const pkg of [card, kit]) {
    assert.equal(
      checkManifest({ ...pkg, dependencies: { "@mixto/widget-row": "workspace:*" } }).length,
      1,
    );
    assert.equal(
      checkManifest({ ...pkg, devDependencies: { "@mixto/connector-postgres": "workspace:*" } })
        .length,
      1,
    );
  }
});

test("a widget, and what widgets share, reach no widget and no connector by another route", () => {
  const at = (name, pkg = {}) => ({
    dir: `/repo/packages/${name}`,
    pkg: { name: `@mixto/${name}`, ...pkg },
  });
  const base = [
    at("core"),
    at("widget-row"),
    at("connector-postgres"),
    at("widgets", { dependencies: { "@mixto/core": "workspace:*" } }),
    at("ui"),
  ];
  const withIt = (...extra) => {
    const names = new Set(extra.map((w) => w.pkg.name));
    return [...base.filter((w) => !names.has(w.pkg.name)), ...extra];
  };
  const kit = (dependencies) => at("widgets-kit", { dependencies });
  const card = (dependencies) => at("widget-card", { dependencies });
  // Today's case: the piece depends on core, widgets and ui; the card, on the piece.
  const today = withIt(
    kit({
      "@mixto/core": "workspace:*",
      "@mixto/ui": "workspace:*",
      "@mixto/widgets": "workspace:*",
    }),
    card({ "@mixto/widgets-kit": "workspace:*" }),
  );
  assert.deepEqual(reachErrors(today), []);
  // Through another package of the repo that declares a widget or a connector.
  for (const forbidden of ["@mixto/widget-row", "@mixto/connector-postgres"]) {
    const errors = reachErrors(
      withIt(
        at("ui", { dependencies: { [forbidden]: "workspace:*" } }),
        kit({ "@mixto/ui": "workspace:*" }),
        card({ "@mixto/widgets-kit": "workspace:*" }),
      ),
    );
    assert.deepEqual(errors, [
      `@mixto/widgets-kit reaches ${forbidden} (@mixto/widgets-kit → @mixto/ui → ${forbidden}): no widget depends on another one or on a connector`,
      `@mixto/widget-card reaches ${forbidden} (@mixto/widget-card → @mixto/widgets-kit → @mixto/ui → ${forbidden}): no widget depends on another one or on a connector`,
    ]);
  }
  // Under another name or by its folder.
  for (const version of [
    "workspace:@mixto/widget-row@*",
    "npm:@mixto/widget-row@1.0.0",
    "link:../widget-row",
    "file:../widget-row",
    "workspace:../widget-row",
  ]) {
    const errors = reachErrors(withIt(kit({ row: version })));
    assert.equal(errors.length, 1, version);
    assert.match(errors[0] ?? "", /^@mixto\/widgets-kit reaches @mixto\/widget-row /);
  }
  // What a package on the way declares only for its tests is not installed with it.
  const devOnly = withIt(
    at("widgets", { devDependencies: { "@mixto/connector-postgres": "workspace:*" } }),
    kit({ "@mixto/widgets": "workspace:*" }),
  );
  assert.deepEqual(reachErrors(devOnly), []);
  // Declaring it by its name is said by `checkManifest`, only once.
  assert.deepEqual(reachErrors(withIt(kit({ "@mixto/widget-row": "workspace:*" }))), []);
  // A cycle does not leave the search going round.
  const loop = withIt(
    at("ui", { dependencies: { "@mixto/widgets": "workspace:*" } }),
    at("widgets", { dependencies: { "@mixto/ui": "workspace:*" } }),
    kit({ "@mixto/ui": "workspace:*" }),
  );
  assert.deepEqual(reachErrors(loop), []);
});

test("checkRepo looks at the whole route: the widgets' piece does not reach a widget through another package", () => {
  const root = repoOnDisk({
    "packages/widget-row/package.json": { name: "@mixto/widget-row" },
    "packages/ui/package.json": {
      name: "@mixto/ui",
      dependencies: { "@mixto/widget-row": "workspace:*" },
    },
    "packages/widgets-kit/package.json": {
      name: "@mixto/widgets-kit",
      dependencies: { "@mixto/ui": "workspace:*" },
    },
  });
  try {
    assert.deepEqual(checkRepo(root).errors, [
      "@mixto/widgets-kit reaches @mixto/widget-row (@mixto/widgets-kit → @mixto/ui → @mixto/widget-row): no widget depends on another one or on a connector",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an agent tool is imported only by its folder and by the generated registry (ADR 0262)", () => {
  const app = { name: "@mixto/web" };
  const errors = (path, spec) =>
    errorsFor(app, "apps/web", path, `import { tool } from "${spec}";`);
  // The generated registry and its own folder, yes.
  assert.deepEqual(
    errors("src/agent-tools-generated/server.ts", "../server/agent-tools/list_pages"),
    [],
  );
  assert.deepEqual(errors("src/server/agent-tools/list_pages/index.test.ts", "./index"), []);
  assert.deepEqual(errors("src/server/agent-tools/list_pages/sub/a.ts", "../read"), []);
  // The rest, no: the door, a path with the alias and another tool.
  for (const [path, spec] of [
    ["src/server/agent-door/door.ts", "../agent-tools/list_pages"],
    ["src/app/api/x/route.ts", "@/server/agent-tools/list_pages"],
    ["src/server/agent-tools/read_page/index.ts", "../list_pages"],
    ["e2e/x.spec.ts", "../src/server/agent-tools/list_pages/index"],
  ]) {
    assert.equal(errors(path, spec).length, 1, `${path} → ${spec}`);
  }
  // And the generated registry, which brings them all with their `run`, is read only by the door's.
  assert.deepEqual(
    errors("src/server/agent-door/registry.ts", "../../agent-tools-generated/server"),
    [],
  );
  for (const [path, spec] of [
    ["src/server/agent-door/door.ts", "../../agent-tools-generated/server"],
    ["src/app/api/x/route.ts", "@/agent-tools-generated/server"],
    ["src/server/a.ts", "../agent-tools-generated/server.ts"],
    ["src/server/b.ts", "../agent-tools-generated/server.js"],
  ]) {
    assert.equal(errors(path, spec).length, 1, `${path} → ${spec}`);
  }
  // A neighbouring folder whose name starts the same is not the tools one.
  assert.deepEqual(errors("src/server/a.ts", "./agent-tools-docs/x"), []);
});
