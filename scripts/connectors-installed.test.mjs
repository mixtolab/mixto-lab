import assert from "node:assert/strict";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GENERATED_FILE, generate, render } from "./generar-conectores.mjs";

const { findConnectors, connectorNames, sourceProblems } = createRequire(import.meta.url)(
  "./connectors-installed.cjs",
);

/** Un repo mínimo: `packages/` con los paquetes dados, `{ carpeta: package.json | null }`. */
function repo(packages) {
  const root = mkdtempSync(join(tmpdir(), "conectores-instalados-"));
  mkdirSync(join(root, "packages"));
  for (const [dir, pkg] of Object.entries(packages)) {
    mkdirSync(join(root, "packages", dir, "src"), { recursive: true });
    writeFileSync(join(root, "packages", dir, "src", "index.ts"), "export {};\n");
    if (pkg !== null) {
      writeFileSync(
        join(root, "packages", dir, "package.json"),
        typeof pkg === "string" ? pkg : JSON.stringify(pkg),
      );
    }
  }
  return root;
}

const good = (id, factory = "createX") => ({
  name: `@mixto/connector-${id}`,
  exports: { ".": "./src/index.ts" },
  mixto: { factory },
});

function withRepo(packages, body) {
  const root = repo(packages);
  try {
    return body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("descubre los conectores en orden fijo, sin la plantilla ni lo que no es un conector", () => {
  withRepo(
    {
      "connector-zeta": good("zeta", "createZeta"),
      "connector-alfa": good("alfa", "createAlfa"),
      "connector-plantilla": { ...good("plantilla"), mixto: { template: true } },
      core: { name: "@mixto/core" },
    },
    (root) => {
      assert.deepEqual(connectorNames(root), ["@mixto/connector-alfa", "@mixto/connector-zeta"]);
      assert.equal(findConnectors(root)[0].factory, "createAlfa");
    },
  );
});

test("una carpeta que solo trae restos de instalación no es un conector a medias", () => {
  const root = repo({ "connector-alfa": good("alfa") });
  try {
    mkdirSync(join(root, "packages", "connector-viejo", "node_modules"), { recursive: true });
    assert.deepEqual(connectorNames(root), ["@mixto/connector-alfa"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("un conector a medias es un error que dice cuál y por qué, con todos los problemas", () => {
  withRepo(
    {
      "connector-sin-json": null,
      "connector-roto": "{ no es json",
      "connector-otro-nombre": { ...good("distinto") },
      "connector-sin-funcion": { name: "@mixto/connector-sin-funcion", exports: "./src/index.ts" },
      "connector-sin-entrada": { ...good("sin-entrada"), exports: { ".": "./src/no-existe.ts" } },
    },
    (root) => {
      assert.throws(
        () => findConnectors(root),
        (error) => {
          const text = String(error.message);
          assert.match(text, /Conectores mal armados/);
          assert.match(text, /packages\/connector-sin-json: es un conector a medias/);
          assert.match(text, /packages\/connector-roto\/package.json: no es un JSON válido/);
          assert.match(
            text,
            /connector-otro-nombre\/package.json: el nombre es "@mixto\/connector-distinto"/,
          );
          assert.match(text, /connector-sin-funcion\/package.json: falta "mixto.factory"/);
          assert.match(text, /connector-sin-entrada\/package.json: "exports" no apunta/);
          return true;
        },
      );
    },
  );
});

test("el registro generado importa cada conector y falla si la app no lo tiene enlazado", () => {
  withRepo({ "connector-alfa": good("alfa", "createAlfa") }, (root) => {
    mkdirSync(join(root, "apps", "web"), { recursive: true });
    assert.throws(
      () => generate(root, "apps/web"),
      /no tiene enlazado @mixto\/connector-alfa.*pnpm install/,
    );
    mkdirSync(join(root, "apps", "web", "node_modules", "@mixto", "connector-alfa"), {
      recursive: true,
    });
    writeFileSync(
      join(root, "apps", "web", "node_modules", "@mixto", "connector-alfa", "package.json"),
      "{}",
    );
    generate(root, "apps/web");
    const text = render(findConnectors(root));
    assert.match(text, /import \* as connector0 from "@mixto\/connector-alfa";/);
    assert.match(text, /factory: "createAlfa"/);
  });
});

/** Deja `packages/<dir>` como conector y enlazado en la app, como lo deja `pnpm install`. */
function addLinked(root, id) {
  const dir = join(root, "packages", `connector-${id}`);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify(good(id)));
  const linked = join(root, "apps", "web", "node_modules", "@mixto", `connector-${id}`);
  mkdirSync(linked, { recursive: true });
  writeFileSync(join(linked, "package.json"), "{}");
}

test("el registro se reemplaza de una vez: quien tenía el de antes lo sigue viendo entero", () => {
  withRepo({}, (root) => {
    addLinked(root, "alfa");
    generate(root, "apps/web");
    const file = join(root, "apps", "web", GENERATED_FILE);
    const before = readFileSync(file, "utf8");
    // Otro nombre para el mismo archivo: es lo que ve quien lo tenía abierto (un `tsc`, una
    // prueba o el servidor de desarrollo) mientras otro generador escribe el nuevo.
    const held = join(root, "registro-de-antes.ts");
    linkSync(file, held);

    addLinked(root, "beta");
    generate(root, "apps/web");

    const after = readFileSync(file, "utf8");
    assert.match(after, /@mixto\/connector-beta/);
    assert.notEqual(after, before);
    // Si se escribiera encima, el de antes quedaría vacío un instante y después con el contenido
    // nuevo: aquí cambiaría también.
    assert.equal(readFileSync(held, "utf8"), before);
    // Y no queda ningún borrador al lado.
    assert.deepEqual(readdirSync(join(file, "..")), ["connectors.generated.ts"]);
  });
});

test("si el registro no cambió no se vuelve a escribir", () => {
  withRepo({}, (root) => {
    addLinked(root, "alfa");
    generate(root, "apps/web");
    const file = join(root, "apps", "web", GENERATED_FILE);
    const held = join(root, "registro-de-antes.ts");
    linkSync(file, held);
    generate(root, "apps/web");
    // Sigue siendo el mismo archivo: un servidor de desarrollo no se reinicia por nada.
    writeFileSync(held, "// el mismo archivo\n");
    assert.equal(readFileSync(file, "utf8"), "// el mismo archivo\n");
  });
});

// ADR 0094: todo el código de un conector que la app carga pasa por su `src/`.
function leaving(id, extra, setup = () => {}) {
  const root = repo({});
  try {
    const dir = join(root, "packages", `connector-${id}`);
    mkdirSync(join(dir, "lib"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "lib", "index.ts"), "export {};\n");
    writeFileSync(join(dir, "lib", "x.ts"), "export {};\n");
    writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
    setup(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...good(id), ...extra }));
    return { root, dir };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

const SALE = (id, field) =>
  new RegExp(
    `connector-${id}/package\\.json: ${field.replace(/[.*+?^${}()|[\]\\"#]/g, "\\$&")} sale de src/`,
  );

for (const [caso, id, extra, field, setup] of [
  ["exports como cadena fuera de src", "uno", { exports: "./lib/index.ts" }, '"exports"'],
  ['la entrada "." fuera de src', "dos", { exports: { ".": "./lib/index.ts" } }, '"exports"["."]'],
  ["una ruta con ..", "tres", { exports: { ".": "./src/../lib/index.ts" } }, '"exports"["."]'],
  [
    "una subruta fuera de src",
    "cuatro",
    { exports: { ".": "./src/index.ts", "./x": "./lib/x.ts" } },
    '"exports"["./x"]',
  ],
  [
    "una condición fuera de src",
    "cinco",
    { exports: { ".": { import: "./src/index.ts", require: "./lib/index.ts" } } },
    '"exports"["."]["require"]',
  ],
  [
    "una alternativa en lista fuera de src",
    "seis",
    { exports: { ".": ["./src/index.ts", "./lib/index.ts"] } },
    '"exports"["."]',
  ],
  ["main fuera de src", "siete", { main: "./lib/index.ts" }, '"main"'],
  ["module fuera de src", "ocho", { module: "./lib/index.ts" }, '"module"'],
  ["types fuera de src", "nueve", { types: "./lib/index.ts" }, '"types"'],
  ["imports fuera de src", "diez", { imports: { "#x": "./lib/x.ts" } }, '"imports"["#x"]'],
  [
    "un enlace simbólico que sale de src",
    "once",
    {},
    '"exports"["."]',
    (dir) => {
      rmSync(join(dir, "src", "index.ts"));
      symlinkSync(join(dir, "lib", "index.ts"), join(dir, "src", "index.ts"));
    },
  ],
]) {
  test(`un conector con ${caso} no entra al registro, y el motivo nombra el conector y el campo`, () => {
    const { root } = leaving(id, extra, setup);
    try {
      assert.throws(() => findConnectors(root), SALE(id, field));
      mkdirSync(join(root, "apps", "web"), { recursive: true });
      assert.throws(() => generate(root, "apps/web"), /Conectores mal armados/);
      assert.throws(() => connectorNames(root), /Conectores mal armados/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("una carpeta src/ que es un enlace a otra carpeta no entra", () => {
  const { root } = leaving("doce", {}, (dir) => {
    rmSync(join(dir, "src"), { recursive: true });
    symlinkSync(join(dir, "lib"), join(dir, "src"));
  });
  try {
    assert.throws(() => findConnectors(root), /connector-doce: "src\/" tiene que ser una carpeta/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("subrutas con condiciones que quedan dentro de src sí entran", () => {
  const { root } = leaving("trece", {
    exports: {
      ".": "./src/index.ts",
      "./testing": { import: "./src/index.ts", default: "./src/index.ts" },
    },
    main: "./src/index.ts",
  });
  try {
    assert.equal(findConnectors(root)[0].entry, "./src/index.ts");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Revisión (ADR 0094, "Cambios de la revisión"): caminos que la regla no veía.
function rejected(root, pattern) {
  assert.throws(() => findConnectors(root), pattern);
  mkdirSync(join(root, "apps", "web"), { recursive: true });
  assert.throws(() => generate(root, "apps/web"), /Conectores mal armados/);
  assert.throws(() => connectorNames(root), /Conectores mal armados/);
}

test("un conector cuya carpeta es un enlace a otra carpeta del repo no entra", () => {
  const root = repo({});
  try {
    // El conector entero vive en `otros/x`, que la regla de rutas sensibles no revisa, y
    // `packages/connector-x` es solo un enlace.
    const real = join(root, "otros", "x");
    mkdirSync(join(real, "src"), { recursive: true });
    writeFileSync(join(real, "src", "index.ts"), "export {};\n");
    writeFileSync(join(real, "package.json"), JSON.stringify(good("x")));
    symlinkSync(real, join(root, "packages", "connector-x"));
    rejected(root, /packages\/connector-x: la carpeta es un enlace simbólico/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [caso, id, extra, field] of [
  [
    "un comodín en exports",
    "catorce",
    { exports: { ".": "./src/index.ts", "./*": "./src/*" } },
    '"exports"["./*"]',
  ],
  [
    "un comodín en una condición",
    "quince",
    { exports: { ".": "./src/index.ts", "./x/*": { default: "./src/x/*.ts" } } },
    '"exports"["./x/*"]["default"]',
  ],
  ["un comodín en imports", "dieciseis", { imports: { "#*": "./src/*" } }, '"imports"["#*"]'],
]) {
  test(`un conector con ${caso} no entra: lo que se pide llena el comodín, también con ".."`, () => {
    const { root } = leaving(id, extra);
    try {
      rejected(root, SALE(id, field));
      assert.throws(() => findConnectors(root), /usa un comodín/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("un enlace bajo src/ que no es destino de ningún campo tampoco entra", () => {
  // `exports` apunta a un archivo de verdad; el enlace lo importa `src/index.ts` por su nombre.
  const { root } = leaving("diecisiete", {}, (dir) => {
    mkdirSync(join(dir, "src", "interno"));
    symlinkSync(join(dir, "lib", "x.ts"), join(dir, "src", "interno", "ayuda.ts"));
  });
  try {
    rejected(root, /packages\/connector-diecisiete\/src\/interno\/ayuda\.ts: un enlace simbólico/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("src/node_modules no entra, ni como carpeta ni como enlace", () => {
  // Git no ignora un enlace llamado `node_modules` (la regla `node_modules/` es de carpetas), y
  // con él `import "ayuda"` desde `src/` carga `lib/ayuda` sin una sola ruta relativa.
  const enlace = leaving("dieciocho", {}, (dir) => {
    symlinkSync(join(dir, "lib"), join(dir, "src", "node_modules"));
  });
  const carpeta = leaving("diecinueve", {}, (dir) => {
    mkdirSync(join(dir, "src", "sub", "node_modules", "ayuda"), { recursive: true });
  });
  try {
    rejected(
      enlace.root,
      /packages\/connector-dieciocho\/src\/node_modules: un enlace simbólico bajo src\//,
    );
    rejected(
      carpeta.root,
      /packages\/connector-diecinueve\/src\/sub\/node_modules: bajo src\/ no va una carpeta node_modules/,
    );
  } finally {
    rmSync(enlace.root, { recursive: true, force: true });
    rmSync(carpeta.root, { recursive: true, force: true });
  }
});

test("la carpeta se llama src, con ese nombre exacto", () => {
  // En un disco que no distingue mayúsculas, `./src/index.ts` existe aunque la carpeta sea
  // `Src/`, que no calza con la regla de rutas sensibles. En uno que sí las distingue ya fallaba.
  const root = repo({});
  try {
    const dir = join(root, "packages", "connector-veinte");
    mkdirSync(join(dir, "Src"), { recursive: true });
    writeFileSync(join(dir, "Src", "index.ts"), "export {};\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify(good("veinte")));
    rejected(root, /connector-veinte: "src\/" tiene que ser una carpeta/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("la regla de src/ vale igual para un paquete que no es un conector", () => {
  // `scripts/check-deps.mjs` se la aplica al paquete que los conectores comparten.
  const root = repo({});
  try {
    const dir = join(root, "packages", "compartido");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "src", "a.ts"), "export {};\n");
    writeFileSync(join(dir, "lib", "a.ts"), "export {};\n");
    const where = "packages/compartido";
    assert.deepEqual(sourceProblems(dir, where, { exports: { "./a": "./src/a.ts" } }), []);
    const fuera = sourceProblems(dir, where, { exports: { "./a": "./lib/a.ts" } });
    assert.equal(fuera.length, 1);
    assert.match(
      fuera[0],
      /^packages\/compartido\/package\.json: "exports"\["\.\/a"\] sale de src\//,
    );
    assert.match(fuera[0], /vive en packages\/compartido\/src\//);
    // Sin `exports` se puede importar cualquier archivo del paquete por su ruta.
    const sin = sourceProblems(dir, where, { main: "./src/a.ts" });
    assert.equal(sin.length, 1);
    assert.match(sin[0], /^packages\/compartido\/package\.json: falta "exports"/);
    assert.equal(sourceProblems(dir, where, { exports: null }).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("los conectores del repo, la plantilla y el paquete compartido cumplen la regla", () => {
  const REPO = fileURLToPath(new URL("..", import.meta.url));
  const names = findConnectors(REPO).map((connector) => connector.name);
  assert.ok(names.length >= 4, `se esperaban los conectores del repo y hay ${names.length}`);
  for (const dir of ["connector-plantilla", "source-kit"]) {
    const folder = join(REPO, "packages", dir);
    const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    assert.deepEqual(sourceProblems(folder, `packages/${dir}`, pkg), [], dir);
  }
});
