import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { problems } from "./sin-interfaz-por-conector.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));

/** Un árbol mínimo y sano: una app que no nombra conectores y un conector sin interfaz. */
function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "mixto-sin-interfaz-"));
  const all = {
    "apps/web/src/server/conectores.ts": 'import { registry } from "./registro";\n',
    "packages/connector-uno/package.json": JSON.stringify({ name: "@mixto/connector-uno" }),
    "packages/connector-uno/src/index.ts": "export const uno = 1;\n",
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

test("el repo cumple: ningún conector trae interfaz y la app no los nombra", () => {
  assert.deepEqual(problems(repo), []);
});

test("un árbol sano no da problemas", () => {
  assert.deepEqual(check({}), []);
});

test("un conector con un componente de pantalla se marca", () => {
  const found = check({
    "packages/connector-uno/src/pantalla.tsx": "export const P = () => null;\n",
  });
  assert.equal(found.length, 1);
  assert.match(found[0], /connector-uno\/src\/pantalla\.tsx: archivo de interfaz/);
});

test("un conector con estilos o una página también se marca", () => {
  const found = check({
    "packages/connector-uno/src/a.css": "a {}\n",
    "packages/connector-uno/src/b.html": "<p></p>\n",
  });
  assert.equal(found.length, 2);
});

test("un conector que declara una librería de interfaz se marca", () => {
  const found = check({
    "packages/connector-uno/package.json": JSON.stringify({
      name: "@mixto/connector-uno",
      dependencies: { react: "19.0.0" },
    }),
  });
  assert.deepEqual(found, [
    "packages/connector-uno/package.json: declara la librería de interfaz react",
  ]);
});

test("la app que importa un conector por su nombre se marca, también en una carga dinámica", () => {
  const estatico = check({
    "apps/web/src/app/pagina.tsx": 'import { uno } from "@mixto/connector-uno";\n',
  });
  assert.equal(estatico.length, 1);
  assert.match(
    estatico[0],
    /apps\/web\/src\/app\/pagina\.tsx: la app nombra un paquete de conector/,
  );
  const dinamico = check({
    "apps/web/src/server/x.ts": 'const m = await import("@mixto/connector-uno");\n',
  });
  assert.equal(dinamico.length, 1);
});

test("lo que no cuenta: pruebas de la app y el archivo generado", () => {
  assert.deepEqual(
    check({
      "apps/web/src/server/x.test.ts": 'import "@mixto/connector-uno";\n',
      "apps/web/src/server/connectors.generated.ts":
        'import * as c0 from "@mixto/connector-uno";\n',
    }),
    [],
  );
});
