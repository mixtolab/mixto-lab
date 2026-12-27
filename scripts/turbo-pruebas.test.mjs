// Ninguna tarea de turbo se guarda en su caché (ADR 0165).
//
// Turbo repite el resultado de una tarea mientras no cambien sus entradas declaradas, y ninguna
// tarea del repo lee solo esas:
// - una prueba puede leer cualquier archivo, con una ruta que arma mientras corre;
// - `tsc`, y con él `typecheck` y el `next build` de la app, lee `tsconfig.base.json` de la raíz,
//   que ningún paquete declara (revisión: con la base más estricta, `typecheck` salía
//   verde de la caché y corrido de verdad daba rojo).
// Con la caché, un cambio en lo que la tarea lee y nadie declaró sale verde sin que la tarea corra.
// Por eso ninguna tarea usa la caché, y no solo `test`: una tarea con caché que corra pruebas y
// llegue a `pnpm test` por un `dependsOn` también saldría verde sin correr.
//
// Aquí se mide con turbo de verdad (`--dry=json`, que resuelve la configuración sin correr nada),
// y no leyendo `turbo.json`: así se ve también el `turbo.json` de un paquete que la vuelva a
// encender, y una entrada `paquete#tarea` en el de la raíz.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TURBO = join(ROOT, "node_modules", ".bin", "turbo");
/** Las carpetas de los paquetes, las mismas de `pnpm-workspace.yaml`. */
const PACKAGES = ["apps/*/package.json", "packages/*/package.json"];

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Los `package.json` de los paquetes del repo. */
function packages() {
  return globSync(PACKAGES, { cwd: ROOT }).map((file) => readJson(join(ROOT, file)));
}

/**
 * Cada tarea que turbo sabe correr: las que nombra el `turbo.json` de la raíz (también como
 * `paquete#tarea`) y el de cada paquete. Una tarea que no está en ningún `turbo.json`, turbo no la
 * corre (`turbo run test:e2e` falla: «Could not find task»).
 */
function turboTasks() {
  // Turbo también lee `turbo.jsonc`, y una tarea nueva declarada solo ahí no la vería esta lista.
  const jsonc = globSync(
    ["turbo.jsonc", ...PACKAGES.map((pattern) => pattern.replace("package.json", "turbo.jsonc"))],
    { cwd: ROOT },
  );
  assert.deepEqual(jsonc, [], "la configuración de turbo va en turbo.json, no en turbo.jsonc");
  const files = [
    "turbo.json",
    ...globSync(
      PACKAGES.map((pattern) => pattern.replace("package.json", "turbo.json")),
      { cwd: ROOT },
    ),
  ];
  const names = new Set();
  for (const file of files) {
    for (const key of Object.keys(readJson(join(ROOT, file)).tasks ?? {})) {
      names.add(key.includes("#") ? key.slice(key.indexOf("#") + 1) : key);
    }
  }
  return [...names].sort();
}

/** El plan de turbo para `tasks`, sin correr nada: las tareas que tienen comando. */
function plan(tasks) {
  assert.ok(existsSync(TURBO), "falta turbo: corre `pnpm install` antes de esta prueba");
  const out = execFileSync(TURBO, ["run", ...tasks, "--dry=json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
  });
  return JSON.parse(out.slice(out.indexOf("{"))).tasks.filter(
    (task) => task.command !== "<NONEXISTENT>",
  );
}

describe("turbo y las pruebas", () => {
  it("pnpm test corre las pruebas de los paquetes con la tarea `test`", () => {
    // Si `pnpm test` pasa a pedirle a turbo otra tarea, tiene que estar en un `turbo.json` y la
    // prueba de abajo la mira; esta lo hace visible.
    const script = readJson(join(ROOT, "package.json")).scripts.test;
    const turbo = script
      .split("&&")
      .map((part) => part.trim())
      .filter((part) => /\bturbo\b/.test(part));
    assert.deepEqual(turbo, ["turbo run test"]);
  });

  it("ninguna tarea de turbo usa la caché", () => {
    const names = turboTasks();
    for (const name of ["test", "typecheck", "build"]) {
      assert.ok(names.includes(name), `no encontré la tarea \`${name}\` en ningún turbo.json`);
    }
    const tasks = plan(names);
    // Si el plan no trae cada paquete con cada uno de esos scripts, lo de abajo no lo habría
    // mirado.
    for (const name of names) {
      const expected = packages()
        .filter((pkg) => pkg.scripts?.[name] !== undefined)
        .map((pkg) => pkg.name)
        .sort();
      const found = tasks
        .filter((task) => task.task === name)
        .map((task) => task.package)
        .sort();
      assert.deepEqual(found, expected, `el plan de turbo no trae todas las tareas \`${name}\``);
    }
    assert.ok(
      tasks.some((task) => task.task === "test"),
      "no encontré ningún paquete con pruebas",
    );
    const cached = tasks
      .filter((task) => task.resolvedTaskDefinition.cache !== false)
      .map((task) => task.taskId)
      .sort();
    assert.deepEqual(cached, [], 'estas tareas usan la caché: les falta "cache": false');
  });
});
