import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { decidir, imagenAfectada } from "./imagen-afectada.mjs";

const GUION = fileURLToPath(new URL("./imagen-afectada.mjs", import.meta.url));
const raices = [];
after(() => {
  for (const raiz of raices) rmSync(raiz, { recursive: true, force: true });
});

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@ejemplo.test", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

function escribir(raiz, archivos) {
  for (const [ruta, texto] of Object.entries(archivos)) {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), texto);
  }
}

/** Un repo con un commit base; `cambio(raiz)` hace el cambio y devuelve `{ base, punta }`. */
function repo() {
  const raiz = mkdtempSync(join(tmpdir(), "imagen-afectada-"));
  raices.push(raiz);
  git(raiz, "init", "-q", "-b", "main");
  escribir(raiz, {
    "pnpm-lock.yaml": "lock: 1\n",
    "package.json": "{}\n",
    "apps/web/src/pagina.ts": "export {};\n",
    "apps/web/package.json": "{}\n",
    "packages/core/src/a.ts": "export {};\n",
    "packages/connector-uno/src/index.ts": "export {};\n",
    "docs/nota.md": "uno\n",
    "deploy/server/Dockerfile": "FROM x\n",
  });
  git(raiz, "add", "-A");
  git(raiz, "commit", "-q", "-m", "base");
  const base = git(raiz, "rev-parse", "HEAD");
  return {
    raiz,
    base,
    /** Cambia archivos en una rama y devuelve su punta. */
    punta(archivos, borrar = []) {
      git(raiz, "checkout", "-q", "-b", `rama-${Math.random().toString(36).slice(2)}`, base);
      escribir(raiz, archivos);
      for (const ruta of borrar) rmSync(join(raiz, ruta));
      git(raiz, "add", "-A");
      git(raiz, "commit", "-q", "-m", "cambio");
      return git(raiz, "rev-parse", "HEAD");
    },
  };
}

describe("decidir: qué archivos afectan la imagen", () => {
  for (const archivo of [
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".npmrc",
    ".pnpmfile.cjs",
    "package.json",
    "apps/web/package.json",
    "packages/core/package.json",
    "deploy/server/Dockerfile",
    "deploy/dockerfile.test.mjs",
    "deploy/README.md",
    "deploy/server/image-connectors.test.mjs",
    "scripts/connectors-installed.cjs",
    "scripts/generar-conectores.mjs",
    "scripts/imagen-casos.mjs",
    "scripts/imagen-afectada.mjs",
    "scripts/sbom.mjs",
    ".dockerignore",
    "turbo.json",
    "packages/connector-postgres/src/driver.ts",
    "packages/connector-postgres/imagen/caso.mjs",
    "packages/connector-nuevo/package.json",
    // El grave: lo que solo la imagen arma.
    "packages/db/src/migrations/folder.ts",
    "packages/db/src/migrate.ts",
    "packages/core/src/a.ts",
    "apps/web/build-ops.mjs",
    "apps/web/next.config.ts",
    "apps/web/src/ops/reset-link.ts",
    "apps/web/src/ops/subcarpeta/otro.ts",
    ".github/workflows/ci.yml",
    "biome.json",
    "tipo-nuevo/algo.xyz",
  ]) {
    test(`${archivo}: sí`, () => {
      assert.equal(decidir([archivo]).afecta, true);
    });
  }

  for (const archivo of [
    "apps/web/src/server/query-run.ts",
    "apps/web/src/app/page.tsx",
    "apps/web/src/ops/reset-link.test.ts",
    "docs/nota.md",
    "docs/connectors/guide.md",
    "docs/templates/archivo.txt",
    "README.md",
    "packages/db/README.md",
    "packages/db/src/migrate.test.ts",
    "packages/core/src/a.test.tsx",
    "scripts/imagen-afectada.test.mjs",
    "apps/web/e2e/entrar.spec.ts",
    "apps/web/e2e/fixtures.ts",
    ".github/CODEOWNERS",
    ".github/workflows/otro.yml",
    "notas/pnpm-lock.yaml.md",
  ]) {
    test(`${archivo}: no`, () => {
      assert.equal(decidir([archivo]).afecta, false);
    });
  }

  test("una lista con uno que sí y muchos que no: sí, y dice cuál", () => {
    const resultado = decidir(["apps/web/src/a.ts", "pnpm-lock.yaml", "docs/x.md"]);
    assert.equal(resultado.afecta, true);
    assert.match(resultado.motivos.join("\n"), /pnpm-lock\.yaml/);
  });

  test("un nombre que solo se parece a una prueba no se exime", () => {
    for (const f of [
      "packages/db/src/mi.test.ts.bak",
      "packages/db/src/test-database.ts",
      "packages/db/src/xtest.ts",
    ]) {
      assert.equal(decidir([f]).afecta, true, f);
    }
  });

  test("sin archivos: sí, y el motivo lo dice (no hay nada que eximir)", () => {
    const resultado = decidir([]);
    assert.equal(resultado.afecta, true);
    assert.match(resultado.motivos.join("\n"), /ningún archivo cambiado/);
  });
});

describe("imagenAfectada: con commits de verdad", () => {
  test("un PR que cambia el lockfile: sí", () => {
    const r = repo();
    const punta = r.punta({ "pnpm-lock.yaml": "lock: 2\n" });
    assert.equal(imagenAfectada(r.base, punta, r.raiz).afecta, true);
  });

  test("un PR que solo cambia código de la app, pruebas y documentos: no", () => {
    const r = repo();
    const punta = r.punta({
      "apps/web/src/pagina.ts": "export const x = 1;\n",
      "packages/core/src/a.test.ts": "export const y = 2;\n",
      "docs/nota.md": "dos\n",
    });
    assert.equal(imagenAfectada(r.base, punta, r.raiz).afecta, false);
  });

  test("mover la carpeta de migraciones a un archivo más adentro de packages/db/src: sí", () => {
    const r = repo();
    const punta = r.punta({
      "packages/db/src/migrations/folder.ts": "export const MIGRATIONS_DIR = '';\n",
      "packages/db/src/migrate.ts": "export {};\n",
    });
    assert.equal(imagenAfectada(r.base, punta, r.raiz).afecta, true);
  });

  test("un PR que cambia build-ops, next.config o ci.yml: sí", () => {
    const r = repo();
    for (const archivo of [
      "apps/web/build-ops.mjs",
      "apps/web/next.config.ts",
      ".github/workflows/ci.yml",
    ]) {
      const punta = r.punta({ [archivo]: "x\n" });
      assert.equal(imagenAfectada(r.base, punta, r.raiz).afecta, true, archivo);
    }
  });

  test("un PR que cambia lo de la app y además un paquete: sí", () => {
    const r = repo();
    const punta = r.punta({ "apps/web/src/pagina.ts": "x\n", "packages/core/src/a.ts": "y\n" });
    assert.equal(imagenAfectada(r.base, punta, r.raiz).afecta, true);
  });

  test("un PR que suma la carpeta de un conector: sí", () => {
    const r = repo();
    const punta = r.punta({ "packages/connector-nuevo/imagen/caso.mjs": "export {};\n" });
    assert.equal(imagenAfectada(r.base, punta, r.raiz).afecta, true);
  });

  test("un PR que borra un conector: sí", () => {
    const r = repo();
    const punta = r.punta({}, ["packages/connector-uno/src/index.ts"]);
    assert.equal(imagenAfectada(r.base, punta, r.raiz).afecta, true);
  });

  test("mover el lockfile a otra carpeta también cuenta (un renombre muestra los dos nombres)", () => {
    const r = repo();
    const punta = r.punta({ "otra/lock.yaml": "lock: 1\n" }, ["pnpm-lock.yaml"]);
    assert.equal(imagenAfectada(r.base, punta, r.raiz).afecta, true);
  });

  test("un cambio en un package.json de un paquete de la app: sí", () => {
    const r = repo();
    const punta = r.punta({ "apps/web/package.json": '{"a":1}\n' });
    assert.equal(imagenAfectada(r.base, punta, r.raiz).afecta, true);
  });

  test("lo que cambió main después de que la rama se separó no cuenta contra la rama", () => {
    const r = repo();
    const punta = r.punta({ "docs/nota.md": "rama\n" });
    // main avanza con un cambio de lockfile que la rama no trae.
    git(r.raiz, "checkout", "-q", "main");
    escribir(r.raiz, { "pnpm-lock.yaml": "lock: 9\n" });
    git(r.raiz, "commit", "-qam", "main avanza");
    const baseNueva = git(r.raiz, "rev-parse", "HEAD");
    assert.equal(imagenAfectada(baseNueva, punta, r.raiz).afecta, false);
  });

  test("la base y la punta iguales: sí (sin cambios que mirar, corre por si acaso)", () => {
    const r = repo();
    assert.equal(imagenAfectada(r.base, r.base, r.raiz).afecta, true);
  });

  test("la base y la punta al revés, con un cambio en un paquete: sí", () => {
    const r = repo();
    const punta = r.punta({ "packages/core/src/a.ts": "export const y = 2;\n" });
    // Al revés, la "punta" es un ancestro de la "base" y git no muestra ningún archivo.
    assert.equal(imagenAfectada(punta, r.base, r.raiz).afecta, true);
  });

  test("un commit que no cambia ningún archivo: sí", () => {
    const r = repo();
    git(r.raiz, "checkout", "-q", "-b", "rama-vacia", r.base);
    git(r.raiz, "commit", "-q", "--allow-empty", "-m", "vacío");
    assert.equal(imagenAfectada(r.base, git(r.raiz, "rev-parse", "HEAD"), r.raiz).afecta, true);
  });

  test("ante la duda, sí: un commit que no encuentra, argumentos que faltan, algo que no es un repo", () => {
    const r = repo();
    const inexistente = "0123456789abcdef0123456789abcdef01234567";
    assert.equal(imagenAfectada(inexistente, r.base, r.raiz).afecta, true);
    assert.equal(imagenAfectada(r.base, inexistente, r.raiz).afecta, true);
    assert.equal(
      imagenAfectada("0000000000000000000000000000000000000000", r.base, r.raiz).afecta,
      true,
    );
    assert.equal(imagenAfectada("", r.base, r.raiz).afecta, true);
    assert.equal(imagenAfectada(r.base, undefined, r.raiz).afecta, true);
    assert.equal(imagenAfectada("--output=x", r.base, r.raiz).afecta, true);
    const sinRepo = mkdtempSync(join(tmpdir(), "imagen-afectada-sin-repo-"));
    raices.push(sinRepo);
    assert.equal(imagenAfectada("a", "b", sinRepo).afecta, true);
  });

  test("el primer push de una rama: contra el árbol vacío todo es nuevo, y el motivo lo dice", () => {
    const r = repo();
    const vacio = git(r.raiz, "hash-object", "-t", "tree", "/dev/null");
    const resultado = imagenAfectada(vacio, r.base, r.raiz);
    assert.equal(resultado.afecta, true);
    assert.match(resultado.motivos.join("\n"), /puede entrar a la imagen/);
  });
});

describe("el guion por la línea de comandos", () => {
  const correr = (cwd, ...args) =>
    spawnSync(process.execPath, [GUION, ...args], { cwd, encoding: "utf8" });

  test("escribe una sola línea, `si` o `no`, y los motivos van aparte", () => {
    const r = repo();
    const conLockfile = r.punta({ "pnpm-lock.yaml": "lock: 3\n" });
    const si = correr(r.raiz, r.base, conLockfile);
    assert.equal(si.status, 0);
    assert.equal(si.stdout, "si\n");
    assert.match(si.stderr, /pnpm-lock\.yaml/);

    const soloApp = r.punta({ "apps/web/src/pagina.ts": "export const z = 3;\n" });
    const no = correr(r.raiz, r.base, soloApp);
    assert.equal(no.status, 0);
    assert.equal(no.stdout, "no\n");
  });

  test("sin argumentos o con commits que no existen: si", () => {
    const r = repo();
    assert.equal(correr(r.raiz).stdout, "si\n");
    assert.equal(correr(r.raiz, "nada", "nadie").stdout, "si\n");
  });

  test("con el mismo commit dos veces, o con la base y la punta al revés: si", () => {
    const r = repo();
    const punta = r.punta({ "packages/core/src/a.ts": "export const y = 2;\n" });
    assert.equal(correr(r.raiz, r.base, r.base).stdout, "si\n");
    const alReves = correr(r.raiz, punta, r.base);
    assert.equal(alReves.stdout, "si\n");
    assert.match(alReves.stderr, /ningún archivo cambiado/);
  });
});
