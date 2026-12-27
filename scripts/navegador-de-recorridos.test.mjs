// El navegador de los recorridos (ADR 0260): la imagen es la de la versión de Playwright del repo y
// el servidor que corre dentro es el que instaló el lockfile.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FILTRO } from "./capturas-linux.mjs";
import { carpetaDelServidor, IMAGEN } from "./navegador-de-recorridos.mjs";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const leer = (archivo) => readFileSync(join(RAIZ, archivo), "utf8");

test("la imagen es la de la versión de @playwright/test de la app, fijada por su huella", () => {
  const version = JSON.parse(leer("apps/web/package.json")).devDependencies["@playwright/test"];
  assert.match(
    IMAGEN,
    new RegExp(
      `^mcr\\.microsoft\\.com/playwright:v${version.replaceAll(".", "\\.")}-noble@sha256:[0-9a-f]{64}$`,
    ),
    "al subir Playwright se cambian la etiqueta y la huella, y se miran las capturas",
  );
});

test("el servidor del contenedor es el playwright-core de la misma versión", () => {
  const version = JSON.parse(leer("apps/web/package.json")).devDependencies["@playwright/test"];
  const pkg = JSON.parse(readFileSync(join(carpetaDelServidor(), "package.json"), "utf8"));
  assert.equal(pkg.name, "playwright-core");
  assert.equal(pkg.version, version);
});

test("CI levanta ese navegador antes de los recorridos", () => {
  const ci = leer(".github/workflows/ci.yml");
  const levanta = ci.indexOf("node scripts/navegador-de-recorridos.mjs");
  assert.ok(levanta > 0, "CI no levanta el navegador de los recorridos");
  assert.ok(levanta < ci.indexOf("pnpm --filter @mixto/web test:e2e"));
});

test("`pnpm capturas:linux` alcanza a todos los recorridos que tienen capturas", () => {
  const carpetas = readdirSync(join(RAIZ, "apps/web/e2e")).filter((n) => n.endsWith("-snapshots"));
  assert.ok(carpetas.length > 0);
  assert.deepEqual(
    carpetas.filter((n) => !n.startsWith(FILTRO)),
    [],
    "hay capturas que el comando no retoma: amplía su filtro",
  );
  assert.match(leer("package.json"), /"capturas:linux": "node scripts\/capturas-linux\.mjs"/);
});

test("si el navegador no parte, el error trae también lo que el contenedor escribió como error", () => {
  // Un `docker` de mentira: el contenedor parte, escribe el motivo por su salida de error y muere.
  const dir = mkdtempSync(join(tmpdir(), "docker-de-mentira-"));
  try {
    writeFileSync(
      join(dir, "docker"),
      `#!/bin/sh
case "$1" in
  run) echo abc123 ;;
  logs) echo "arrancando"; echo "motivo: no hay memoria compartida" >&2 ;;
  inspect) echo false ;;
  rm) echo "$3" >> "${join(dir, "borrados")}" ;;
esac
`,
    );
    chmodSync(join(dir, "docker"), 0o755);
    // Se llama por un enlace: el guion tiene que correr igual (en macOS `/var` es uno).
    symlinkSync(join(RAIZ, "scripts"), join(dir, "guiones"));
    const r = spawnSync(process.execPath, [join(dir, "guiones", "navegador-de-recorridos.mjs")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, GITHUB_ENV: "" },
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /arrancando/);
    assert.match(r.stderr, /motivo: no hay memoria compartida/);
    assert.equal(readFileSync(join(dir, "borrados"), "utf8"), "abc123\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
