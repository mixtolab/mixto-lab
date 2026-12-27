// La app ya no declara los conectores en su package.json, así que turbo no los ve como
// dependencia suya (ADR 0081). Dos cosas tienen que seguir siendo ciertas, y aquí se miden con
// turbo de verdad (`--dry=json`, que calcula el plan y los hash sin correr nada) sobre una copia
// de los archivos del repo:
//
// 1. Un cambio en un conector, o en cualquier paquete del repo que un conector pueda usar, cambia
//    el hash de `build`, prueba y `typecheck` de la app. Si no, turbo daría por bueno un resultado
//    guardado que ya no corresponde.
// 2. El registro de conectores se vuelve a generar en cada corrida de turbo, también cuando la
//    tarea acierta la caché y su script no corre: lo hace una tarea sin caché de la que dependen
//    las tres.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const { findConnectors } = createRequire(import.meta.url)("./connectors-installed.cjs");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TURBO = join(ROOT, "node_modules", ".bin", "turbo");
const APP = "@mixto/web";
const TASKS = ["build", "test", "typecheck"];
const GENERATE = `${APP}#conectores`;

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Los archivos del repo que git conoce o no ignora: lo que hay en una copia limpia. */
function repoFiles() {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(ROOT, file)));
}

/** El plan de turbo para las tareas de la app en `root`: `{ tarea: { hash, dependencies, ... } }`. */
function plan(root) {
  const out = execFileSync(TURBO, ["run", ...TASKS, `--filter=${APP}`, "--dry=json"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
  });
  const tasks = JSON.parse(out.slice(out.indexOf("{"))).tasks;
  return Object.fromEntries(tasks.map((task) => [task.taskId, task]));
}

function hashes(root) {
  const tasks = plan(root);
  return Object.fromEntries(TASKS.map((task) => [task, tasks[`${APP}#${task}`]?.hash]));
}

/** Falla si alguna de las tres tareas de la app quedó con el mismo hash. */
function assertAllChanged(before, after, what) {
  for (const task of TASKS) {
    assert.ok(after[task], `turbo no dio el hash de ${task}`);
    assert.notEqual(after[task], before[task], `${what}: el hash de ${task} de la app no cambió`);
  }
}

describe("turbo y los conectores de la app", () => {
  let copy = "";

  before(() => {
    assert.ok(existsSync(TURBO), "falta turbo: corre `pnpm install` antes de esta prueba");
    copy = mkdtempSync(join(tmpdir(), "mixto-turbo-conectores-"));
    for (const file of repoFiles()) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      cpSync(join(ROOT, file), join(copy, file));
    }
  });

  after(() => {
    if (copy !== "") rmSync(copy, { recursive: true, force: true });
  });

  it("el registro se genera en cada corrida, aunque build, prueba o typecheck acierten la caché", () => {
    const tasks = plan(copy);
    const generate = tasks[GENERATE];
    assert.ok(generate, `no existe la tarea ${GENERATE}`);
    assert.equal(generate.resolvedTaskDefinition.cache, false, `${GENERATE} no puede ir con caché`);
    assert.match(
      readJson(join(copy, "apps/web/package.json")).scripts.conectores,
      /generar-conectores\.mjs/,
    );
    const rootTasks = readJson(join(copy, "turbo.json")).tasks;
    for (const name of TASKS) {
      const task = tasks[`${APP}#${name}`];
      assert.ok(
        task.dependencies.includes(GENERATE),
        `${name} de la app no depende de ${GENERATE}`,
      );
      // Lo que la app agrega no le quita lo que la raíz ya pedía.
      for (const wanted of rootTasks[name].dependsOn ?? []) {
        assert.ok(
          task.resolvedTaskDefinition.dependsOn.includes(wanted),
          `${name} de la app perdió "${wanted}" de la raíz`,
        );
      }
      for (const key of ["outputs", "passThroughEnv"]) {
        assert.deepEqual(
          [...(task.resolvedTaskDefinition[key] ?? [])].sort(),
          [...(rootTasks[name][key] ?? [])].sort(),
          `${name} de la app cambió "${key}" de la raíz`,
        );
      }
    }
  });

  it("cambiar el código de un conector cambia el hash de la app", () => {
    const connector = findConnectors(copy)[0];
    assert.ok(connector, "no hay conectores");
    const before = hashes(copy);
    appendFileSync(join(copy, connector.dir, connector.entry), "\n// un cambio\n");
    assertAllChanged(before, hashes(copy), `cambió ${connector.dir}/${connector.entry}`);
  });

  it("cambiar la regla o el generador cambia el hash de la app", () => {
    for (const file of [
      ".pnpmfile.cjs",
      "scripts/connectors-installed.cjs",
      "scripts/generar-conectores.mjs",
      "scripts/compuerta/lado-de-pruebas.mjs",
      "deploy/llamado-directo.mjs",
    ]) {
      const before = hashes(copy);
      appendFileSync(join(copy, file), "\n// un cambio\n");
      assertAllChanged(before, hashes(copy), `cambió ${file}`);
    }
  });

  it("sumar un conector cambia el hash de la app", () => {
    const before = hashes(copy);
    const dir = join(copy, "packages", "connector-inventado");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "@mixto/connector-inventado",
        exports: { ".": "./src/index.ts" },
        mixto: { factory: "createInventadoConnector" },
      }),
    );
    assertAllChanged(before, hashes(copy), "se sumó packages/connector-inventado");
  });

  it("cambiar un paquete del repo que solo usa un conector cambia el hash de la app", () => {
    // Un paquete que la app no declara: turbo no lo ve como dependencia suya, pero su código entra
    // a la app por el conector que lo usa.
    const shared = join(copy, "packages", "paquete-inventado");
    mkdirSync(join(shared, "src"), { recursive: true });
    writeFileSync(join(shared, "src", "index.ts"), "export const valor = 1;\n");
    writeFileSync(
      join(shared, "package.json"),
      JSON.stringify({ name: "@mixto/paquete-inventado", exports: { ".": "./src/index.ts" } }),
    );
    const connector = findConnectors(copy)[0];
    const manifest = join(copy, connector.dir, "package.json");
    const pkg = readJson(manifest);
    pkg.dependencies = { ...pkg.dependencies, "@mixto/paquete-inventado": "workspace:*" };
    writeFileSync(manifest, JSON.stringify(pkg, null, 2));
    const app = readJson(join(copy, "apps/web/package.json"));
    assert.equal(app.dependencies["@mixto/paquete-inventado"], undefined);

    const before = hashes(copy);
    writeFileSync(join(shared, "src", "index.ts"), "export const valor = 2;\n");
    assertAllChanged(before, hashes(copy), "cambió un paquete que solo usa un conector");
  });
});
