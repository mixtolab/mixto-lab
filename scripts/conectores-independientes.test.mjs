// Ningún conector depende de otro conector (criterio de F1 "Universal de verdad"; revisión de la
// tarea 23, ADR 0095).
//
// Sumar un conector no cambia ningún archivo fuera de su carpeta, salvo el lockfile, y quitar uno
// es borrar su carpeta (ADR 0081). Las dos cosas dejan de valer si un conector usa código de
// otro: el segundo tiene que abrirle un `exports` (un archivo fuera de la carpeta del primero), y
// borrar el segundo deja al primero sin instalar. Lo que dos conectores comparten vive en un
// paquete aparte que los dos declaran (`packages/source-kit`).
//
// Se comprueba de dos maneras:
//   1. Leyendo cada `package.json`: ningún conector declara un `@mixto/connector-*`. (Que no lo
//      importe sin declararlo ya lo mira la regla 3 de `scripts/check-deps.mjs`.)
//   2. Haciéndolo: en una copia del repo, se borra la carpeta de cada conector, uno a la vez, y
//      `pnpm install` tiene que pasar con los demás.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const CONNECTOR_SCOPE = "@mixto/connector-";
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

/** Las carpetas `packages/connector-*` que tienen `package.json`, con lo que declara cada una. */
function connectorPackages(root) {
  const packages = join(root, "packages");
  return readdirSync(packages)
    .filter((name) => name.startsWith("connector-"))
    .filter((name) => existsSync(join(packages, name, "package.json")))
    .sort()
    .map((name) => ({
      dir: `packages/${name}`,
      pkg: JSON.parse(readFileSync(join(packages, name, "package.json"), "utf8")),
    }));
}

/** Los conectores que cada conector declara como dependencia: `["carpeta -> paquete (campo)"]`. */
function connectorDependencies(connectors) {
  const found = [];
  for (const { dir, pkg } of connectors) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (name.startsWith(CONNECTOR_SCOPE)) found.push(`${dir} -> ${name} (${field})`);
      }
    }
  }
  return found;
}

/** Corre un comando en la copia. Devuelve `null` si pasó, o lo que escribió al fallar. */
function failureOf(cwd, command, args) {
  const env = { ...process.env };
  // pnpm resuelve desde donde se escribió el comando (`INIT_CWD`): tiene que ser la copia.
  delete env.INIT_CWD;
  try {
    execFileSync(command, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return null;
  } catch (error) {
    return `${error.stdout ?? ""}\n${error.stderr ?? ""}`.trim() || String(error);
  }
}

/** Los archivos que git conoce más los nuevos que no ignora: el repo como está en disco. */
function repoFiles(root) {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
}

test("la regla reconoce a un conector que declara otro, en cualquier campo de dependencias", () => {
  const connector = (id, fields = {}) => ({
    dir: `packages/connector-${id}`,
    pkg: { name: `${CONNECTOR_SCOPE}${id}`, ...fields },
  });
  assert.deepEqual(
    connectorDependencies([
      connector("uno", { dependencies: { "@mixto/connectors": "workspace:*" } }),
      connector("dos", { dependencies: { "@mixto/source-kit": "workspace:*" } }),
    ]),
    [],
  );
  assert.deepEqual(
    connectorDependencies([
      connector("uno", { dependencies: { "@mixto/connector-dos": "workspace:*" } }),
      connector("dos", { devDependencies: { "@mixto/connector-uno": "workspace:*" } }),
      connector("tres", { peerDependencies: { "@mixto/connector-uno": "*" } }),
      connector("cuatro", { optionalDependencies: { "@mixto/connector-uno": "*" } }),
    ]),
    [
      "packages/connector-uno -> @mixto/connector-dos (dependencies)",
      "packages/connector-dos -> @mixto/connector-uno (devDependencies)",
      "packages/connector-tres -> @mixto/connector-uno (peerDependencies)",
      "packages/connector-cuatro -> @mixto/connector-uno (optionalDependencies)",
    ],
  );
});

test("ningún conector del repo declara otro conector como dependencia", () => {
  const connectors = connectorPackages(REPO);
  assert.ok(connectors.length >= 2, "no se encontraron los conectores del repo");
  assert.deepEqual(
    connectorDependencies(connectors),
    [],
    "un conector no usa código de otro: lo compartido va en un paquete aparte (packages/source-kit)",
  );
});

test("borrar la carpeta de cualquier conector deja instalar a los demás", {
  timeout: 600_000,
}, () => {
  const copy = mkdtempSync(join(tmpdir(), "mixto-conectores-independientes-"));
  try {
    for (const file of repoFiles(REPO)) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      cpSync(join(REPO, file), join(copy, file));
    }
    const lockfile = readFileSync(join(copy, "pnpm-lock.yaml"), "utf8");
    const connectors = connectorPackages(copy);
    assert.ok(connectors.length >= 2, "no se encontraron los conectores de la copia");
    // La copia instala entera, como parte: si esto falla, lo de abajo no dice nada.
    assert.equal(
      failureOf(copy, "pnpm", ["install", "--offline", "--frozen-lockfile", "--ignore-scripts"]),
      null,
      "la copia del repo no instala tal como está",
    );
    const aside = join(copy, ".conector-quitado");
    const failures = [];
    for (const { dir } of connectors) {
      // Cada conector se quita solo, desde el mismo punto de partida: con su lockfile y todos
      // los demás en su lugar.
      renameSync(join(copy, dir), aside);
      // Resolver de nuevo pide el índice de versiones de cada paquete, que una máquina recién
      // instalada (CI, o un equipo nuevo) no tiene guardado: `--prefer-offline` usa el guardado y
      // solo pide a la red lo que falte.
      const failure = failureOf(copy, "pnpm", [
        "install",
        "--prefer-offline",
        "--no-frozen-lockfile",
        "--ignore-scripts",
      ]);
      if (failure !== null) failures.push(`sin ${dir}, pnpm install falla:\n${failure}`);
      renameSync(aside, join(copy, dir));
      writeFileSync(join(copy, "pnpm-lock.yaml"), lockfile);
    }
    assert.deepEqual(failures, []);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
