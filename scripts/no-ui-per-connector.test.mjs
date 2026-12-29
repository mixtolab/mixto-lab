import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { problems } from "./no-ui-per-connector.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));

/** A minimal healthy tree: an app that names no connectors and a connector with no interface. */
function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "mixto-no-ui-"));
  const all = {
    "apps/web/src/server/connectors.ts": 'import { registry } from "./registry";\n',
    "packages/connector-one/package.json": JSON.stringify({ name: "@mixto/connector-one" }),
    "packages/connector-one/src/index.ts": "export const one = 1;\n",
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function check(files) {
  const root = tree(files);
  try {
    return problems(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the repo complies: no connector brings an interface and the app does not name them", () => {
  assert.deepEqual(problems(repo), []);
});

test("a healthy tree gives no problems", () => {
  assert.deepEqual(check({}), []);
});

test("a connector with a screen component is flagged", () => {
  const found = check({
    "packages/connector-one/src/screen.tsx": "export const P = () => null;\n",
  });
  assert.equal(found.length, 1);
  assert.match(found[0], /connector-one\/src\/screen\.tsx: interface file/);
});

test("a connector with styles or a page is flagged too", () => {
  const found = check({
    "packages/connector-one/src/a.css": "a {}\n",
    "packages/connector-one/src/b.html": "<p></p>\n",
  });
  assert.equal(found.length, 2);
});

test("a connector that declares an interface library is flagged", () => {
  const found = check({
    "packages/connector-one/package.json": JSON.stringify({
      name: "@mixto/connector-one",
      dependencies: { react: "19.0.0" },
    }),
  });
  assert.deepEqual(found, [
    "packages/connector-one/package.json: declares the interface library react",
  ]);
});

test("an app that imports a connector by name is flagged, also in a dynamic load", () => {
  const staticImport = check({
    "apps/web/src/app/page.tsx": 'import { one } from "@mixto/connector-one";\n',
  });
  assert.equal(staticImport.length, 1);
  assert.match(
    staticImport[0],
    /apps\/web\/src\/app\/page\.tsx: the app names a connector package/,
  );
  const dynamicImport = check({
    "apps/web/src/server/x.ts": 'const m = await import("@mixto/connector-one");\n',
  });
  assert.equal(dynamicImport.length, 1);
});

test("what does not count: the app's tests and the generated file", () => {
  assert.deepEqual(
    check({
      "apps/web/src/server/x.test.ts": 'import "@mixto/connector-one";\n',
      "apps/web/src/server/connectors.generated.ts":
        'import * as c0 from "@mixto/connector-one";\n',
    }),
    [],
  );
});
