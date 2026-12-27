// Los guiones corren solo cuando los llaman, también si los llaman por un enlace.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const AYUDA = "deploy/llamado-directo.mjs";

test("un guion sabe que lo llamaron, también por un enlace, y que no si lo importan", () => {
  const dir = mkdtempSync(join(tmpdir(), "llamado-"));
  try {
    mkdirSync(join(dir, "real"));
    copyFileSync(join(RAIZ, AYUDA), join(dir, "real", "llamado-directo.mjs"));
    writeFileSync(
      join(dir, "real", "guion.mjs"),
      `import { llamadoDirecto } from "./llamado-directo.mjs";
if (llamadoDirecto(import.meta.url)) console.log("corrio");
`,
    );
    writeFileSync(join(dir, "real", "otro.mjs"), `import "./guion.mjs";\n`);
    symlinkSync(join(dir, "real"), join(dir, "carpeta"));
    symlinkSync(join(dir, "real", "guion.mjs"), join(dir, "atajo.mjs"));
    const correr = (...args) => {
      const r = spawnSync(process.execPath, args, { encoding: "utf8", cwd: dir });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    assert.equal(correr(join(dir, "real", "guion.mjs")), "corrio");
    assert.equal(correr(join(dir, "carpeta", "guion.mjs")), "corrio", "por un enlace a la carpeta");
    assert.equal(correr(join(dir, "atajo.mjs")), "corrio", "por un enlace al archivo");
    assert.equal(correr(join(dir, "real", "otro.mjs")), "", "importado por otro guion");
    const importa = `import(${JSON.stringify(join(dir, "real", "guion.mjs"))})`;
    assert.equal(correr("-e", importa), "", "sin ruta de guion");
    assert.equal(correr("-e", importa, "no-es-un-archivo"), "", "con un argumento cualquiera");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ningún guion compara `argv[1]` por su cuenta", () => {
  const archivos = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "*.mjs",
      "*.cjs",
      "*.js",
      "*.ts",
    ],
    { cwd: RAIZ, encoding: "utf8" },
  )
    .split("\0")
    .filter((f) => f !== "" && f !== AYUDA && f !== "deploy/llamado-directo.test.mjs");
  assert.ok(archivos.includes("scripts/check-agnostic.mjs"));
  // Un paquete no importa fuera de su carpeta: puede preguntar igual, con la ruta resuelta.
  const resuelta = /process\.argv\[1\] && realpathSync\(process\.argv\[1\]\) === /g;
  const malos = archivos.filter((archivo) => {
    let texto = readFileSync(join(RAIZ, archivo), "utf8");
    if (/^(apps|packages)\//.test(archivo)) texto = texto.replace(resuelta, "");
    // `import.meta.main` no existe antes de Node 24.2 y ahí tampoco haría nada.
    return /process\.argv\[1\]|import\.meta\.main\b/.test(texto);
  });
  assert.deepEqual(malos, [], `usen \`llamadoDirecto\` de ${AYUDA}`);
});
