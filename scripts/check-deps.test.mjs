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

test("core no depende de nadie ni lo declara", () => {
  assert.equal(checkManifest({ ...core, dependencies: { "@mixto/db": "*" } }).length, 1);
  assert.equal(
    errorsFor(core, "packages/core", "src/a.ts", 'import { x } from "@mixto/db";').length,
    1,
  );
});

test("nadie importa la app", () => {
  assert.equal(checkManifest({ ...widgets, devDependencies: { "@mixto/web": "*" } }).length, 1);
  assert.equal(
    errorsFor(widgets, "packages/widgets", "src/a.ts", 'import "@mixto/web";').length,
    1,
  );
});

test("un import entre paquetes debe estar declarado", () => {
  const ok = 'import { x } from "@mixto/core";\nexport type { Y } from "@mixto/core/tipos";';
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", ok).length, 0);
  const sinDeclarar = 'const m = await import("@mixto/db");';
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", sinDeclarar).length, 1);
});

test("un import relativo no puede salir de su paquete", () => {
  const dentro = 'import { x } from "../lib/x";\nimport "./y";';
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a/b.ts", dentro).length, 0);
  const aOtroPaquete = 'export { x } from "../../db/src/index";';
  assert.equal(errorsFor(core, "packages/core", "src/a.ts", aOtroPaquete).length, 1);
  const aLaApp = 'import "../../../apps/web/next.config";';
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", aLaApp).length, 1);
});

test("un conector no sale a la red por su cuenta", () => {
  const connectors = { name: "@mixto/connectors", dependencies: { "@mixto/core": "workspace:*" } };
  const other = { name: "@mixto/connector-ejemplo" };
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
    assert.equal(errorsFor(other, "packages/connector-ejemplo", "src/a.ts", text).length, 1, text);
  }
  const allowed = [
    "const res = await context.network.fetch(url);",
    "const { host } = await context.network.endpoint(target);",
    "fetch(url: string | URL, init?: RequestInit): Promise<Response>;",
    "  async fetch(url, init) {\n    return inner(url, init);\n  }",
    "  endpoint(target): Promise<NetworkEndpoint>;\n  fetch(url, init): Promise<Response>;",
    "const network = {\n  fetch(url, init) {\n    return base.fetch(url, init);\n  },\n};",
    "// fetch(url) en un comentario no cuenta",
    'import { readFile } from "node:fs/promises";',
  ];
  for (const text of allowed) {
    assert.equal(
      errorsFor(connectors, "packages/connectors", "src/fuente/a.ts", text).length,
      0,
      text,
    );
  }
  // La puerta misma, y cualquier otro paquete, sí usan la red.
  const door = 'import { request } from "node:http";\nconst r = await fetch(url);';
  assert.equal(errorsFor(connectors, "packages/connectors", "src/network/a.ts", door).length, 0);
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", door).length, 0);
  // Una prueba levanta servidores de mentira en la propia máquina, y en un conector también sus
  // ayudas de prueba (`src/testing/`). Las del paquete del contrato siguen bajo la regla.
  assert.equal(errorsFor(other, "packages/connector-ejemplo", "src/a.test.ts", door).length, 0);
  assert.equal(errorsFor(connectors, "packages/connectors", "src/a.test.ts", door).length, 0);
  assert.equal(errorsFor(other, "packages/connector-ejemplo", "src/testing/a.ts", door).length, 0);
  assert.equal(errorsFor(other, "packages/connector-ejemplo", "src/testingx/a.ts", door).length, 2);
  assert.equal(errorsFor(connectors, "packages/connectors", "src/testing/a.ts", door).length, 2);
});

test("el código de un conector no importa sus ayudas de prueba", () => {
  const other = { name: "@mixto/connector-ejemplo" };
  for (const text of [
    'import { servicio } from "./testing";',
    'export * from "./testing/servicio";',
    'const m = await import("../src/testing/index");',
    'import { servicio } from "@mixto/connector-ejemplo/testing";',
  ]) {
    assert.equal(errorsFor(other, "packages/connector-ejemplo", "src/a.ts", text).length, 1, text);
  }
  // Las pruebas y las ayudas mismas sí las usan, y un nombre parecido no es la carpeta.
  const ayuda = 'import { servicio } from "./testing";';
  assert.equal(errorsFor(other, "packages/connector-ejemplo", "src/a.test.ts", ayuda).length, 0);
  assert.equal(
    errorsFor(other, "packages/connector-ejemplo", "src/testing/a.ts", 'import "./servicio";')
      .length,
    0,
  );
  assert.equal(
    errorsFor(other, "packages/connector-ejemplo", "src/a.ts", 'import "./testing-util";').length,
    0,
  );
});

const app = { name: "@mixto/web", dependencies: { "@mixto/core": "workspace:*" } };
const LOCK = `importers:

  apps/web:
    dependencies:
      '@mixto/connector-ejemplo':
        specifier: workspace:*
        version: link:../../packages/connector-ejemplo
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

test("la app declara su package.json más los conectores que le suma .pnpmfile.cjs", () => {
  const effective = withInstalledConnectors(app, ["@mixto/connector-ejemplo"]);
  const text = 'import { crear } from "@mixto/connector-ejemplo";\nimport "@mixto/core";';
  assert.equal(errorsFor(effective, "apps/web", "src/a.ts", text).length, 0);
  // Sin la regla, el mismo import no estaría declarado.
  assert.equal(errorsFor(app, "apps/web", "src/a.ts", text).length, 1);
  // Otro paquete no recibe conectores.
  assert.equal(withInstalledConnectors(widgets, ["@mixto/connector-ejemplo"]), widgets);
});

test("la app sigue sin poder importar un paquete del repo que no declara ni es un conector", () => {
  const effective = withInstalledConnectors(app, ["@mixto/connector-ejemplo"]);
  const errors = errorsFor(effective, "apps/web", "src/a.ts", 'import "@mixto/query";');
  assert.deepEqual(errors, ["src/a.ts: importa @mixto/query sin declararlo en package.json"]);
});

test("el lockfile tiene que instalar para la app justo lo que declara", () => {
  assert.deepEqual(lockfileRepoDependencies(LOCK, "apps/web"), [
    "@mixto/connector-ejemplo",
    "@mixto/core",
  ]);
  const effective = withInstalledConnectors(app, ["@mixto/connector-ejemplo"]);
  assert.deepEqual(lockfileErrors(effective, LOCK, "apps/web"), []);
  // Un conector nuevo sin su línea en el lockfile (se olvidó subirlo).
  const withNew = withInstalledConnectors(app, [
    "@mixto/connector-ejemplo",
    "@mixto/connector-otro",
  ]);
  const missing = lockfileErrors(withNew, LOCK, "apps/web");
  assert.equal(missing.length, 1);
  assert.match(missing[0], /no instala para apps\/web @mixto\/connector-otro/);
  // Un conector que el lockfile instala pero que ya no está.
  const extra = lockfileErrors(app, LOCK, "apps/web");
  assert.equal(extra.length, 1);
  assert.match(extra[0], /instala para apps\/web @mixto\/connector-ejemplo/);
});

test("el código de src/ de un conector no importa nada de fuera de src/ (ADR 0094)", () => {
  const conector = { name: "@mixto/connector-ejemplo" };
  const dir = "packages/connector-ejemplo";
  for (const text of [
    'import { x } from "../lib/x";',
    'export * from "../lib/x";',
    'const m = await import("../lib/x");',
    'import "./a/../../lib/x";',
  ]) {
    const errors = errorsFor(conector, dir, "src/a.ts", text);
    assert.equal(errors.length, 1, text);
    assert.match(errors[0] ?? "", /sale de src\//);
  }
  // Dentro de src/ (aunque suba y baje), o desde fuera de src/ hacia dentro, sigue valiendo.
  assert.equal(errorsFor(conector, dir, "src/a/b.ts", 'import "../c"; import "./d";').length, 0);
  assert.equal(errorsFor(conector, dir, "imagen/caso.mjs", 'import "../src/index.ts";').length, 0);
  assert.equal(errorsFor(conector, dir, "imagen/caso.mjs", 'import "./fuente.mjs";').length, 0);
});

test("un enlace simbólico bajo src/ de un conector es un error", () => {
  const raiz = mkdtempSync(join(tmpdir(), "check-deps-enlace-"));
  try {
    const dir = join(raiz, "packages", "connector-ejemplo");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib", "x.ts"), "export {};\n");
    writeFileSync(join(dir, "src", "bueno.ts"), "export {};\n");
    assert.deepEqual(symlinkErrors(raiz, dir), []);
    symlinkSync(join(dir, "lib", "x.ts"), join(dir, "src", "malo.ts"));
    const errors = symlinkErrors(raiz, dir);
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /connector-ejemplo\/src\/malo\.ts: un enlace simbólico/);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

// Revisión (ADR 0094, "Cambios de la revisión").

/** Un repo mínimo en disco: `{ "packages/x/src/a.ts": "texto" }`, y `apps/` vacía. */
function repoEnDisco(files) {
  const raiz = mkdtempSync(join(tmpdir(), "check-deps-repo-"));
  mkdirSync(join(raiz, "apps"));
  mkdirSync(join(raiz, "packages"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(raiz, path, ".."), { recursive: true });
    writeFileSync(join(raiz, path), typeof text === "string" ? text : JSON.stringify(text));
  }
  return raiz;
}

const plantilla = {
  name: "@mixto/connector-ejemplo",
  exports: { ".": "./src/index.ts" },
  mixto: { template: true },
};
const kit = { name: "@mixto/source-kit", exports: { "./a": "./src/a.ts" } };

test("un import se lee aunque lleve comentarios, comillas invertidas, escapes o ningún espacio", () => {
  for (const text of [
    'const m = await import(/* aparte */ "../lib/x");',
    'const m = await import(\n  // aparte\n  "../lib/x",\n);',
    "const m = await import(`../lib/x`);",
    'const m = require(/* aparte */ "../lib/x");',
    'import { x } from /* aparte */ "../lib/x";',
    'export * from\n// aparte\n"../lib/x";',
    'import"../lib/x";',
    'import{x}from"../lib/x";',
    String.raw`import "\x2e\x2e/lib/x";`,
    String.raw`import ".\u{2e}/lib/x";`,
    String.raw`import "..\/lib/x";`,
  ]) {
    assert.deepEqual(specifiersOf(text), ["../lib/x"], text);
    const errors = errorsFor(plantilla, "packages/connector-ejemplo", "src/a.ts", text);
    assert.equal(errors.length, 1, text);
    assert.match(errors[0] ?? "", /sale de src\//);
  }
  // Una cadena armada al ejecutar no es un import escrito; un nombre parecido tampoco.
  const armado = ["const m = await import(`../lib/$", "{nombre}`);"].join("");
  assert.deepEqual(specifiersOf(armado), []);
  assert.deepEqual(specifiersOf('reimport("../lib/x"); lo_import("../lib/x");'), []);
  assert.deepEqual(specifiersOf("import a from \"./a\";\nimport b from './b';"), ["./a", "./b"]);
});

test("leer los imports no se cuelga con muchos comentarios seguidos", () => {
  // Se corre aparte y con plazo: un patrón que prueba todas las formas de repartir los
  // comentarios no termina nunca, y un cuelgue así no lo corta el plazo de la prueba.
  const guion = `
    import { specifiersOf } from ${JSON.stringify(new URL("./check-deps.mjs", import.meta.url).href)};
    const casos = [
      "from " + "/* a */ ".repeat(400) + "x",
      "from\\n" + "/".repeat(400) + "\\nconst x = 1;\\n",
      "import(" + "// a\\n".repeat(400) + "x)",
      "from " + " ".repeat(20000) + "x",
      "import " + "/* a */ ".repeat(400) + '"./a"',
    ];
    console.log(JSON.stringify(casos.map((caso) => specifiersOf(caso))));
  `;
  const salida = spawnSync(process.execPath, ["--input-type=module", "-e", guion], {
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(salida.status, 0, salida.error?.message ?? salida.stderr);
  assert.deepEqual(JSON.parse(salida.stdout), [[], [], [], [], ["./a"]]);
});

test("al paquete que comparten los conectores le vale la regla de src/ (ADR 0094)", () => {
  const dir = "packages/source-kit";
  for (const text of ['import { x } from "../lib/x";', 'export * from "./a/../../lib/x";']) {
    const errors = errorsFor(kit, dir, "src/a.ts", text);
    assert.equal(errors.length, 1, text);
    assert.match(errors[0] ?? "", /sale de src\//);
  }
  assert.equal(errorsFor(kit, dir, "src/a/b.ts", 'import "../c";').length, 0);
  // A otro paquete no: solo no puede salir de su carpeta.
  assert.equal(errorsFor(widgets, "packages/widgets", "src/a.ts", 'import "../lib/x";').length, 0);
});

test("el paquete que comparten los conectores tampoco sale a la red por su cuenta", () => {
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

test("ningún conector declara otro conector, en ningún campo, ni el paquete compartido", () => {
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const declara = { [field]: { "@mixto/connector-otro": "workspace:*" } };
    for (const name of ["@mixto/connector-ejemplo", "@mixto/source-kit"]) {
      const errors = checkManifest({ name, ...declara });
      assert.equal(errors.length, 1, `${name} ${field}`);
      assert.match(
        errors[0] ?? "",
        new RegExp(`${name} declara @mixto/connector-otro \\(${field}\\)`),
      );
    }
  }
  // Lo que comparten sí se declara, y otro paquete puede declarar un conector (sus pruebas).
  const comparte = { "@mixto/connectors": "workspace:*", "@mixto/source-kit": "workspace:*" };
  assert.deepEqual(checkManifest({ name: "@mixto/connector-ejemplo", dependencies: comparte }), []);
  assert.deepEqual(
    checkManifest({ ...widgets, devDependencies: { "@mixto/connector-otro": "workspace:*" } }),
    [],
  );
});

test("en el src/ de un conector se miran también los archivos y carpetas con punto", () => {
  const raiz = repoEnDisco({
    "packages/connector-ejemplo/package.json": plantilla,
    "packages/connector-ejemplo/lib/x.ts": "export {};\n",
    "packages/connector-ejemplo/src/index.ts": 'export * from "./.oculto/puente";\n',
    "packages/connector-ejemplo/src/.oculto/puente.ts": 'export * from "../../lib/x";\n',
    "packages/connector-ejemplo/src/.suelto.ts": 'export * from "../lib/x";\n',
    // Fuera de `src/`, lo que tiene punto sigue sin ser código del paquete.
    "packages/connector-ejemplo/.turbo/resto.ts": 'import "../../../fuera";\n',
  });
  try {
    const { errors } = checkRepo(raiz);
    assert.equal(errors.length, 2, errors.join("\n"));
    assert.match(
      errors.join("\n"),
      /src\/\.oculto\/puente\.ts: el import relativo .* sale de src\//,
    );
    assert.match(errors.join("\n"), /src\/\.suelto\.ts: el import relativo .* sale de src\//);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test("el paquete compartido cumple la regla de src/ en su carpeta, sus exports y sus enlaces", () => {
  const raiz = repoEnDisco({
    "packages/source-kit/package.json": kit,
    "packages/source-kit/src/a.ts": "export {};\n",
    "packages/source-kit/lib/a.ts": "export {};\n",
  });
  try {
    const dir = join(raiz, "packages", "source-kit");
    assert.deepEqual(checkRepo(raiz).errors, []);
    // El caso de otro cambio, con el paquete compartido: sus `exports` apuntan fuera de `src/`.
    const fuera = { ...kit, exports: { "./a": "./lib/a.ts" } };
    writeFileSync(join(dir, "package.json"), JSON.stringify(fuera));
    const errors = checkRepo(raiz).errors;
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(
      errors[0] ?? "",
      /^packages\/source-kit\/package\.json: "exports"\["\.\/a"\] sale de src\//,
    );
    assert.equal(sourceOnlyErrors(raiz, dir, { ...kit, exports: undefined }).length, 1);
    assert.equal(sourceOnlyErrors(raiz, dir, { ...kit, exports: { "./*": "./src/*" } }).length, 1);
    // Un enlace bajo `src/`.
    symlinkSync(join(dir, "lib", "a.ts"), join(dir, "src", "b.ts"));
    assert.match(
      sourceOnlyErrors(raiz, dir, kit).join("\n"),
      /packages\/source-kit\/src\/b\.ts: un enlace simbólico/,
    );
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test("el paquete compartido vive en su carpeta, y no es un enlace a otra", () => {
  const raiz = repoEnDisco({
    "otros/kit/package.json": kit,
    "otros/kit/src/a.ts": "export {};\n",
    "packages/otro/package.json": kit,
    "packages/otro/src/a.ts": "export {};\n",
  });
  try {
    // Con el nombre del paquete compartido, pero en otra carpeta: la regla de rutas sensibles
    // mira `packages/source-kit/src/`.
    const errors = checkRepo(raiz).errors;
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(
      errors[0] ?? "",
      /^packages\/otro: @mixto\/source-kit vive en packages\/source-kit/,
    );
    // En su carpeta, pero con otro nombre: la regla de `src/` no lo alcanzaría.
    rmSync(join(raiz, "packages", "otro"), { recursive: true });
    symlinkSync(join(raiz, "otros", "kit"), join(raiz, "packages", "source-kit"));
    const enlazado = checkRepo(raiz).errors;
    assert.equal(enlazado.length, 1, enlazado.join("\n"));
    assert.match(enlazado[0] ?? "", /^packages\/source-kit: la carpeta es un enlace simbólico/);
    const ajeno = sourceOnlyErrors(raiz, join(raiz, "packages", "source-kit"), widgets);
    assert.match(ajeno[0] ?? "", /ahí no va otro paquete/);
    // Lo mismo para un paquete con nombre de conector fuera de `packages/connector-<id>`: el
    // registro no lo ve y su `src/` no es ruta sensible.
    const suelto = sourceOnlyErrors(raiz, join(raiz, "packages", "util"), plantilla);
    assert.match(
      suelto[0] ?? "",
      /^packages\/util: @mixto\/connector-ejemplo vive en packages\/connector-ejemplo/,
    );
    assert.deepEqual(sourceOnlyErrors(raiz, join(raiz, "packages", "widgets"), widgets), []);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test("la plantilla, que el registro no mira, cumple la regla de src/ por check-deps", () => {
  const raiz = repoEnDisco({
    "packages/connector-ejemplo/package.json": { ...plantilla, exports: "./lib/index.ts" },
    "packages/connector-ejemplo/src/index.ts": "export {};\n",
    "packages/connector-ejemplo/lib/index.ts": "export {};\n",
  });
  try {
    const errors = checkRepo(raiz).errors;
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0] ?? "", /connector-ejemplo\/package\.json: "exports" sale de src\//);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

const charts = { name: "@mixto/charts", dependencies: { echarts: "6.1.0" } };
const web = { name: "@mixto/web" };

test("solo la capa de gráficos importa la librería de gráficos", () => {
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
      assert.match(errors[0], /solo @mixto\/charts/);
    }
    assert.deepEqual(errorsFor(charts, "packages/charts", "src/a.ts", text), []);
    const gallery = { name: "@mixto/chart-gallery" };
    assert.deepEqual(errorsFor(gallery, "apps/chart-gallery", "src/a.ts", text), []);
  }
});

test("un nombre que solo se parece al de la librería no es la librería", () => {
  const text = 'import "./echarts"; import "@mixto/charts"; import "echartsy";';
  const app = { name: "@mixto/web", dependencies: { "@mixto/charts": "workspace:*" } };
  assert.deepEqual(errorsFor(app, "apps/web", "src/a.ts", text), []);
});

test("solo la capa de gráficos declara la librería de gráficos, en cualquier campo", () => {
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    assert.equal(checkManifest({ ...web, [field]: { echarts: "6.1.0" } }).length, 1, field);
  }
  assert.equal(checkManifest({ ...web, dependencies: { zrender: "6.0.0" } }).length, 1);
  assert.equal(checkManifest({ ...web, dependencies: { dibujo: "npm:echarts@6.1.0" } }).length, 1);
  assert.deepEqual(checkManifest(charts), []);
});

test("el repo cumple la regla de la librería de gráficos", () => {
  const { errors } = checkRepo(join(import.meta.dirname, ".."));
  assert.deepEqual(
    errors.filter((error) => error.includes("ADR 0142")),
    [],
  );
});

test("un widget, y lo que comparten los widgets, no dependen de un widget ni de un conector (ADR 0184)", () => {
  const card = {
    name: "@mixto/widget-tarjeta",
    dependencies: { "@mixto/widgets-kit": "workspace:*" },
  };
  assert.deepEqual(checkManifest(card), []);
  const kit = { name: "@mixto/widgets-kit", dependencies: { "@mixto/ui": "workspace:*" } };
  assert.deepEqual(checkManifest(kit), []);
  for (const pkg of [card, kit]) {
    assert.equal(
      checkManifest({ ...pkg, dependencies: { "@mixto/widget-fila": "workspace:*" } }).length,
      1,
    );
    assert.equal(
      checkManifest({ ...pkg, devDependencies: { "@mixto/connector-postgres": "workspace:*" } })
        .length,
      1,
    );
  }
});

test("un widget, y lo que comparten los widgets, no llegan a un widget ni a un conector por otro camino", () => {
  const at = (name, pkg = {}) => ({
    dir: `/repo/packages/${name}`,
    pkg: { name: `@mixto/${name}`, ...pkg },
  });
  const base = [
    at("core"),
    at("widget-fila"),
    at("connector-postgres"),
    at("widgets", { dependencies: { "@mixto/core": "workspace:*" } }),
    at("ui"),
  ];
  const con = (...extra) => {
    const names = new Set(extra.map((w) => w.pkg.name));
    return [...base.filter((w) => !names.has(w.pkg.name)), ...extra];
  };
  const kit = (dependencies) => at("widgets-kit", { dependencies });
  const card = (dependencies) => at("widget-tarjeta", { dependencies });
  // Lo de hoy: la pieza depende de core, widgets y ui; la tarjeta, de la pieza.
  const today = con(
    kit({
      "@mixto/core": "workspace:*",
      "@mixto/ui": "workspace:*",
      "@mixto/widgets": "workspace:*",
    }),
    card({ "@mixto/widgets-kit": "workspace:*" }),
  );
  assert.deepEqual(reachErrors(today), []);
  // Por otro paquete del repo que declara un widget o un conector.
  for (const forbidden of ["@mixto/widget-fila", "@mixto/connector-postgres"]) {
    const errors = reachErrors(
      con(
        at("ui", { dependencies: { [forbidden]: "workspace:*" } }),
        kit({ "@mixto/ui": "workspace:*" }),
        card({ "@mixto/widgets-kit": "workspace:*" }),
      ),
    );
    assert.deepEqual(errors, [
      `@mixto/widgets-kit llega a ${forbidden} (@mixto/widgets-kit → @mixto/ui → ${forbidden}): ningún widget depende de otro ni de un conector`,
      `@mixto/widget-tarjeta llega a ${forbidden} (@mixto/widget-tarjeta → @mixto/widgets-kit → @mixto/ui → ${forbidden}): ningún widget depende de otro ni de un conector`,
    ]);
  }
  // Con otro nombre o por su carpeta.
  for (const version of [
    "workspace:@mixto/widget-fila@*",
    "npm:@mixto/widget-fila@1.0.0",
    "link:../widget-fila",
    "file:../widget-fila",
    "workspace:../widget-fila",
  ]) {
    const errors = reachErrors(con(kit({ fila: version })));
    assert.equal(errors.length, 1, version);
    assert.match(errors[0] ?? "", /^@mixto\/widgets-kit llega a @mixto\/widget-fila /);
  }
  // Lo que un paquete del camino declara solo para sus pruebas no se instala con él.
  const devOnly = con(
    at("widgets", { devDependencies: { "@mixto/connector-postgres": "workspace:*" } }),
    kit({ "@mixto/widgets": "workspace:*" }),
  );
  assert.deepEqual(reachErrors(devOnly), []);
  // Declararlo con su nombre lo dice `checkManifest`, una sola vez.
  assert.deepEqual(reachErrors(con(kit({ "@mixto/widget-fila": "workspace:*" }))), []);
  // Un ciclo no deja la búsqueda dando vueltas.
  const loop = con(
    at("ui", { dependencies: { "@mixto/widgets": "workspace:*" } }),
    at("widgets", { dependencies: { "@mixto/ui": "workspace:*" } }),
    kit({ "@mixto/ui": "workspace:*" }),
  );
  assert.deepEqual(reachErrors(loop), []);
});

test("checkRepo mira el camino entero: la pieza de los widgets no llega a un widget por otro paquete", () => {
  const raiz = repoEnDisco({
    "packages/widget-fila/package.json": { name: "@mixto/widget-fila" },
    "packages/ui/package.json": {
      name: "@mixto/ui",
      dependencies: { "@mixto/widget-fila": "workspace:*" },
    },
    "packages/widgets-kit/package.json": {
      name: "@mixto/widgets-kit",
      dependencies: { "@mixto/ui": "workspace:*" },
    },
  });
  try {
    assert.deepEqual(checkRepo(raiz).errors, [
      "@mixto/widgets-kit llega a @mixto/widget-fila (@mixto/widgets-kit → @mixto/ui → @mixto/widget-fila): ningún widget depende de otro ni de un conector",
    ]);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test("una herramienta de agente solo la importan su carpeta y el registro generado (ADR 0262)", () => {
  const app = { name: "@mixto/web" };
  const errors = (path, spec) =>
    errorsFor(app, "apps/web", path, `import { tool } from "${spec}";`);
  // El registro generado y la propia carpeta, sí.
  assert.deepEqual(
    errors("src/agent-tools-generated/server.ts", "../server/agent-tools/list_pages"),
    [],
  );
  assert.deepEqual(errors("src/server/agent-tools/list_pages/index.test.ts", "./index"), []);
  assert.deepEqual(errors("src/server/agent-tools/list_pages/sub/a.ts", "../read"), []);
  // Lo demás no: la puerta, una ruta con el alias y otra herramienta.
  for (const [path, spec] of [
    ["src/server/agent-door/door.ts", "../agent-tools/list_pages"],
    ["src/app/api/x/route.ts", "@/server/agent-tools/list_pages"],
    ["src/server/agent-tools/read_page/index.ts", "../list_pages"],
    ["e2e/x.spec.ts", "../src/server/agent-tools/list_pages/index"],
  ]) {
    assert.equal(errors(path, spec).length, 1, `${path} → ${spec}`);
  }
  // Y al registro generado, que las trae todas con su `run`, solo lo lee el de la puerta.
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
  // Una carpeta vecina cuyo nombre empieza igual no es la de herramientas.
  assert.deepEqual(errors("src/server/a.ts", "./agent-tools-docs/x"), []);
});
