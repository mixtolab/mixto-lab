// La regla de qué paquete es un widget (ADR 0166), sobre repos inventados.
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
} from "./generar-conectores.mjs";

const { findWidgets, testWidgetsLeftOut } = createRequire(import.meta.url)(
  "./connectors-installed.cjs",
);

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** Un repo mínimo: `{ carpeta: cambios al package.json de un widget bueno }`. */
function repo(widgets) {
  const root = mkdtempSync(join(tmpdir(), "widgets-instalados-"));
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

test("el tipo y el origen salen de la carpeta; `packages/widgets` no es un widget", () => {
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

test("un paquete no puede decirse del catálogo desde su package.json", () => {
  const [found] = findWidgets(repo({ "widget-x-ana-mapa": { mixto: { origin: "catalog" } } }));
  assert.equal(found.origin, "external");
});

test("un widget de prueba va en una carpeta widget-x-", () => {
  assert.throws(
    () => findWidgets(repo({ "widget-medidor": { mixto: { testOnly: true } } })),
    /packages\/widget-medidor: un widget de prueba/,
  );
});

test("un widget a medias detiene el armado y se listan todos los problemas", () => {
  assert.throws(
    () =>
      findWidgets(
        repo({
          "widget-otro-nombre": { name: "@mixto/widget-distinto" },
          "widget-sin-client": { exports: { ".": "./src/index.ts" } },
          "widget-fuera-de-src": {
            exports: { ".": "./src/index.ts", "./client": "./client.ts" },
          },
        }),
      ),
    (error) => {
      assert.match(error.message, /widget-otro-nombre\/package\.json: el nombre/);
      assert.match(error.message, /widget-sin-client\/package\.json: "exports" no apunta/);
      assert.match(error.message, /widget-fuera-de-src.*sale de src\//);
      return true;
    },
  );
});

test("al navegador solo va la carga de cada tipo, nunca su definición", () => {
  const widgets = findWidgets(repo({ "widget-medidor": {} }));
  const client = renderWidgetsClient(widgets);
  assert.match(client, /from "@mixto\/widget-medidor\/client";/);
  assert.doesNotMatch(client, /from "@mixto\/widget-medidor";/);
  assert.match(client, /"medidor": load0,/);
  assert.match(renderWidgetsServer(widgets), /import \* as widget0 from "@mixto\/widget-medidor";/);
});

test("en el repo, los widgets de prueba están marcados y son de afuera", () => {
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

// Sin el límite de cliente, el servidor compila el componente por `load`: uno con estado no arma y
// uno marcado como de cliente entra en la carga inicial de toda página (revisión del ADR 0166).
test('la carga de un widget empieza con "use client"; antes solo puede haber comentarios', () => {
  const root = repo({ "widget-medidor": {}, "widget-reloj": {}, "widget-sin-limite": {} });
  const client = (dir, text) => writeFileSync(join(root, "packages", dir, "src/client.ts"), text);
  client("widget-medidor", '/** La carga. */\n// Otra línea.\n"use client";\nexport {};\n');
  client("widget-reloj", "'use client'\nexport {};\n");
  client("widget-sin-limite", 'export const load = () => import("./component");\n"use client";\n');
  assert.throws(
    () => findWidgets(root),
    /packages\/widget-sin-limite: "exports"\["\.\/client"\] tiene que empezar con la directiva "use client"/,
  );
  client("widget-sin-limite", '"use client";\nexport {};\n');
  assert.deepEqual(
    findWidgets(root).map((w) => w.type),
    ["medidor", "reloj", "sin-limite"],
  );
});

// Un `"true"` escrito como texto no puede leerse como «no es de prueba»: el widget quedaría
// registrado como uno normal sin `ENABLE_TEST_WIDGETS` (revisión del ADR 0166).
test("un mixto.testOnly que no es booleano detiene el registro", () => {
  for (const value of ["true", 1, null, {}]) {
    assert.throws(
      () => findWidgets(repo({ "widget-x-ana-prueba": { mixto: { testOnly: value } } })),
      new RegExp(
        `packages/widget-x-ana-prueba/package.json: "mixto.testOnly" tiene que ser true o false, y es ${JSON.stringify(value).replace(/[{}[\]]/g, "\\$&")}`,
      ),
    );
  }
  const [prueba, normal] = findWidgets(
    repo({
      "widget-x-ana-prueba": { mixto: { testOnly: true } },
      "widget-x-ana-real": { mixto: { testOnly: false } },
    }),
  );
  assert.deepEqual([prueba?.testOnly, normal?.testOnly], [true, false]);
});

test("los widgets de prueba solo entran al armado con MIXTO_BUILD_TEST_WIDGETS=1", () => {
  const widgets = findWidgets(
    repo({ "widget-medidor": {}, "widget-x-ana-prueba": { mixto: { testOnly: true } } }),
  );
  const types = (env) => widgetsForBuild(widgets, env).map((w) => w.type);
  assert.equal(TEST_WIDGETS_BUILD_ENV, "MIXTO_BUILD_TEST_WIDGETS");
  assert.deepEqual(types({}), ["medidor"]);
  assert.deepEqual(types({ MIXTO_BUILD_TEST_WIDGETS: "" }), ["medidor"]);
  assert.deepEqual(types({ MIXTO_BUILD_TEST_WIDGETS: "0" }), ["medidor"]);
  // La variable de ejecución no cuenta en el armado.
  assert.deepEqual(types({ ENABLE_TEST_WIDGETS: "1" }), ["medidor"]);
  assert.deepEqual(types({ MIXTO_BUILD_TEST_WIDGETS: "1" }), ["medidor", "x-ana-prueba"]);
  for (const value of ["true", "yes", "1 "]) {
    assert.throws(
      () => types({ MIXTO_BUILD_TEST_WIDGETS: value }),
      /MIXTO_BUILD_TEST_WIDGETS vale .*: tiene que ser 1, 0 o no estar/,
    );
  }
});

// Lo que la app compila (`next.config.ts`, `transpilePackages`) sale de los paquetes enlazados, que
// incluyen siempre los de prueba: sin la variable de armado no se nombran ni en la configuración.
test("sin MIXTO_BUILD_TEST_WIDGETS=1, los paquetes de prueba quedan fuera de lo que se compila", () => {
  const root = repo({ "widget-medidor": {}, "widget-x-ana-prueba": { mixto: { testOnly: true } } });
  assert.deepEqual(testWidgetsLeftOut(root, {}), ["@mixto/widget-x-ana-prueba"]);
  assert.deepEqual(testWidgetsLeftOut(root, { MIXTO_BUILD_TEST_WIDGETS: "1" }), []);
  assert.throws(
    () => testWidgetsLeftOut(root, { MIXTO_BUILD_TEST_WIDGETS: "si" }),
    /tiene que ser 1, 0/,
  );
});
