import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scaffold, TEMPLATE_DIR } from "./new-connector.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

/** Un repo mínimo con solo la plantilla, para no escribir en el de verdad. */
function fakeRepo() {
  const root = mkdtempSync(join(tmpdir(), "nuevo-conector-"));
  mkdirSync(join(root, "packages"), { recursive: true });
  cpSync(join(REPO, TEMPLATE_DIR), join(root, TEMPLATE_DIR), {
    recursive: true,
    filter: (source) => !source.includes("node_modules"),
  });
  return root;
}

test("crea la carpeta del conector con sus nombres y sin restos de la plantilla", () => {
  const root = fakeRepo();
  try {
    const created = scaffold(root, "hojas-de-calculo");
    assert.ok(created.includes("packages/connector-hojas-de-calculo/package.json"));
    assert.ok(created.includes("packages/connector-hojas-de-calculo/src/driver.ts"));
    // La prueba de creación y la caché apagada se quedan en la plantilla.
    assert.ok(created.every((file) => !file.includes("verificacion")));
    assert.ok(created.every((file) => !file.endsWith("turbo.json")));
    const read = (name) =>
      readFileSync(join(root, "packages/connector-hojas-de-calculo", name), "utf8");
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.name, "@mixto/connector-hojas-de-calculo");
    assert.equal(pkg.mixto.conformance, "src/testing/harness.ts#hojasDeCalculoHarness");
    assert.match(read("src/manifest.ts"), /id: "hojas-de-calculo"/);
    assert.match(read("src/manifest.ts"), /HOJAS_DE_CALCULO_MANIFEST/);
    assert.match(read("src/connector.ts"), /createHojasDeCalculoConnector/);
    assert.doesNotMatch(read("vitest.config.ts"), /verificacion/);
    // Los tipos de la plantilla revisan `verificacion/`; los del conector nuevo, solo `src`.
    assert.deepEqual(JSON.parse(read("tsconfig.json")).include, ["src"]);
    assert.match(read("vitest.config.ts"), /environment: "node"/);
    for (const file of created) {
      const text = readFileSync(join(root, file), "utf8");
      assert.doesNotMatch(text, /connector-plantilla|createPlantilla|plantillaHarness|PLANTILLA_/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rechaza un id malo, el de la plantilla y una carpeta que ya existe", () => {
  const root = fakeRepo();
  try {
    for (const bad of ["", "Mayuscula", "con espacio", "1numero", "guion-", "a--b", "../x"]) {
      assert.throws(() => scaffold(root, bad), /no sirve como id/, bad);
    }
    assert.throws(() => scaffold(root, "plantilla"), /plantilla misma/);
    scaffold(root, "uno");
    assert.throws(() => scaffold(root, "uno"), /ya existe/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
