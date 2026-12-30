// The rule of which package is a widget (ADR 0166), on made-up repos.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import {
  renderWidgetsClient,
  renderWidgetsServer,
  TEST_WIDGETS_BUILD_ENV,
  widgetsForBuild,
} from "./generate-connectors.mjs";

const { findWidgets, testWidgetsLeftOut } = createRequire(import.meta.url)(
  "./connectors-installed.cjs",
);

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A minimal repo: `{ folder: changes to the package.json of a good widget }`. */
function repo(widgets) {
  const root = mkdtempSync(join(tmpdir(), "widgets-installed-"));
  roots.push(root);
  mkdirSync(join(root, "packages", "widgets"), { recursive: true });
  for (const [dir, change] of Object.entries(widgets)) {
    const files = {
      "src/index.ts": "export {};\n",
      "src/client.ts": '"use client";\nexport {};\n',
      "package.json": JSON.stringify({
        name: `@mixto/${dir}`,
        exports: { ".": "./src/index.ts", "./client": "./src/client.ts" },
        ...change,
      }),
    };
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, "packages", dir, file)), { recursive: true });
      writeFileSync(join(root, "packages", dir, file), text);
    }
  }
  return root;
}

test("the type and the origin come from the folder; `packages/widgets` is not a widget", () => {
  const found = findWidgets(
    repo({
      "widget-medidor": {},
      "widget-x-ana-mapa": {},
      "widget-plantilla": { mixto: { template: true } },
    }),
  );
  assert.deepEqual(
    found.map((w) => [w.name, w.type, w.origin, w.testOnly]),
    [
      ["@mixto/widget-medidor", "medidor", "catalog", false],
      ["@mixto/widget-x-ana-mapa", "x-ana-mapa", "external", false],
    ],
  );
});

test("a package cannot claim to be of the catalog from its package.json", () => {
  const [found] = findWidgets(repo({ "widget-x-ana-mapa": { mixto: { origin: "catalog" } } }));
  assert.equal(found.origin, "external");
});

test("a test widget goes in a widget-x- folder", () => {
  assert.throws(
    () => findWidgets(repo({ "widget-medidor": { mixto: { testOnly: true } } })),
    /packages\/widget-medidor: a test widget/,
  );
});

test("a half-made widget stops the build and all the problems are listed", () => {
  assert.throws(
    () =>
      findWidgets(
        repo({
          "widget-other-name": { name: "@mixto/widget-different" },
          "widget-no-client": { exports: { ".": "./src/index.ts" } },
          "widget-outside-src": {
            exports: { ".": "./src/index.ts", "./client": "./client.ts" },
          },
        }),
      ),
    (error) => {
      assert.match(error.message, /widget-other-name\/package\.json: the name/);
      assert.match(error.message, /widget-no-client\/package\.json: "exports" does not point/);
      assert.match(error.message, /widget-outside-src.*does not point inside \.\/src\//);
      return true;
    },
  );
});

test("only each type's load goes to the browser, never its definition", () => {
  const widgets = findWidgets(repo({ "widget-medidor": {} }));
  const client = renderWidgetsClient(widgets);
  assert.match(client, /from "@mixto\/widget-medidor\/client";/);
  assert.doesNotMatch(client, /from "@mixto\/widget-medidor";/);
  assert.match(client, /"medidor": load0,/);
  assert.match(renderWidgetsServer(widgets), /import \* as widget0 from "@mixto\/widget-medidor";/);
});

test("in the repo, the test widgets are marked and are external", () => {
  const root = join(import.meta.dirname, "..");
  const tests = findWidgets(root).filter((w) => w.testOnly);
  assert.deepEqual(
    tests.map((w) => [w.type, w.origin]),
    [
      ["x-mixto-prueba-imagen", "external"],
      ["x-mixto-prueba-rota", "external"],
      ["x-mixto-prueba-valor", "external"],
    ],
  );
  for (const widget of tests) {
    const pkg = JSON.parse(readFileSync(join(root, widget.dir, "package.json"), "utf8"));
    assert.equal(pkg.mixto.testOnly, true);
  }
});

// Without the client boundary, the server compiles the component through `load`: one with state does not build and
// one marked as a client one enters the first load of every page (review of ADR 0166).
test('a widget\'s load starts with "use client"; only comments may come before', () => {
  const root = repo({ "widget-medidor": {}, "widget-clock": {}, "widget-no-boundary": {} });
  const client = (dir, text) => writeFileSync(join(root, "packages", dir, "src/client.ts"), text);
  client("widget-medidor", '/** The load. */\n// Another line.\n"use client";\nexport {};\n');
  client("widget-clock", "'use client'\nexport {};\n");
  client("widget-no-boundary", 'export const load = () => import("./component");\n"use client";\n');
  assert.throws(
    () => findWidgets(root),
    /packages\/widget-no-boundary: "exports"\["\.\/client"\] has to start with the "use client" directive/,
  );
  client("widget-no-boundary", '"use client";\nexport {};\n');
  assert.deepEqual(
    findWidgets(root).map((w) => w.type),
    ["clock", "medidor", "no-boundary"],
  );
});

// A block comment that could stretch past its closing mark took the code after it for comment, and
// with many comments in a row the check did not end: the ways of splitting them doubled with each one.
test("a comment ends at its first closing mark: code written after it is code", () => {
  const root = repo({ "widget-medidor": {} });
  const client = join(root, "packages", "widget-medidor", "src/client.ts");
  const refused = /has to start with the "use client" directive/;
  writeFileSync(client, '/* a */\nimport "./component";\n/* b */\n"use client";\n');
  assert.throws(() => findWidgets(root), refused);
  writeFileSync(client, `${"/**/".repeat(28)}export {};\n`);
  const start = performance.now();
  assert.throws(() => findWidgets(root), refused);
  assert.ok(performance.now() - start < 2_000);
});

// A `"true"` written as text cannot be read as "it is not a test one": the widget would end up
// registered as a normal one without `ENABLE_TEST_WIDGETS` (review of ADR 0166).
test("a mixto.testOnly that is not a boolean stops the registry", () => {
  for (const value of ["true", 1, null, {}]) {
    assert.throws(
      () => findWidgets(repo({ "widget-x-ana-probe": { mixto: { testOnly: value } } })),
      new RegExp(
        `packages/widget-x-ana-probe/package.json: "mixto.testOnly" has to be true or false, and it is ${JSON.stringify(value).replace(/[{}[\]]/g, "\\$&")}`,
      ),
    );
  }
  const [testWidget, normal] = findWidgets(
    repo({
      "widget-x-ana-probe": { mixto: { testOnly: true } },
      "widget-x-ana-real": { mixto: { testOnly: false } },
    }),
  );
  assert.deepEqual([testWidget?.testOnly, normal?.testOnly], [true, false]);
});

test("test widgets only enter the build with MIXTO_BUILD_TEST_WIDGETS=1", () => {
  const widgets = findWidgets(
    repo({ "widget-medidor": {}, "widget-x-ana-probe": { mixto: { testOnly: true } } }),
  );
  const types = (env) => widgetsForBuild(widgets, env).map((w) => w.type);
  assert.equal(TEST_WIDGETS_BUILD_ENV, "MIXTO_BUILD_TEST_WIDGETS");
  assert.deepEqual(types({}), ["medidor"]);
  assert.deepEqual(types({ MIXTO_BUILD_TEST_WIDGETS: "" }), ["medidor"]);
  assert.deepEqual(types({ MIXTO_BUILD_TEST_WIDGETS: "0" }), ["medidor"]);
  // The run-time variable does not count at build time.
  assert.deepEqual(types({ ENABLE_TEST_WIDGETS: "1" }), ["medidor"]);
  assert.deepEqual(types({ MIXTO_BUILD_TEST_WIDGETS: "1" }), ["medidor", "x-ana-probe"]);
  for (const value of ["true", "yes", "1 "]) {
    assert.throws(
      () => types({ MIXTO_BUILD_TEST_WIDGETS: value }),
      /MIXTO_BUILD_TEST_WIDGETS is .*: it has to be 1, 0 or unset/,
    );
  }
});

// What the app compiles (`next.config.ts`, `transpilePackages`) comes from the linked packages, which
// always include the test ones: without the build variable they are not even named in the configuration.
test("without MIXTO_BUILD_TEST_WIDGETS=1, the test packages are left out of what is compiled", () => {
  const root = repo({ "widget-medidor": {}, "widget-x-ana-probe": { mixto: { testOnly: true } } });
  assert.deepEqual(testWidgetsLeftOut(root, {}), ["@mixto/widget-x-ana-probe"]);
  assert.deepEqual(testWidgetsLeftOut(root, { MIXTO_BUILD_TEST_WIDGETS: "1" }), []);
  assert.throws(
    () => testWidgetsLeftOut(root, { MIXTO_BUILD_TEST_WIDGETS: "si" }),
    /it has to be 1, 0/,
  );
});
