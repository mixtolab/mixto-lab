// Las carpetas de herramientas de agente que junta `generar-conectores.mjs` (ADR 0262).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { findTools, TOOLS_DIR } from "./generar-conectores.mjs";

/** Una app de mentira con estos archivos dentro de `server/agent-tools/`. */
function app(t, files) {
  const root = mkdtempSync(join(tmpdir(), "herramientas-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of files) {
    const path = join(root, TOOLS_DIR, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  return root;
}

test("cada carpeta con index.ts es una herramienta, en orden; los archivos sueltos no", (t) => {
  const root = app(t, ["README.md", "b_dos/index.ts", "a_uno/index.ts", "a_uno/index.test.ts"]);
  assert.deepEqual(findTools(root), ["a_uno", "b_dos"]);
});

test("una carpeta que solo tiene pruebas y sus apoyos no es una herramienta", (t) => {
  const root = app(t, [
    "a_uno/index.ts",
    "b_dos/index.test.ts",
    "b_dos/testing/mundo.ts",
    "b_dos/fixtures/datos.json",
    "b_dos/test-mundo.ts",
    // Ayudantes compartidos entre herramientas.
    "testing/mundo.ts",
  ]);
  assert.deepEqual(findTools(root), ["a_uno"]);
});

test("una carpeta vacía no es una herramienta: git no la guarda", (t) => {
  const root = app(t, ["a_uno/index.ts"]);
  mkdirSync(join(root, TOOLS_DIR, "b_dos", "testing"), { recursive: true });
  assert.deepEqual(findTools(root), ["a_uno"]);
});

test("una carpeta con código y sin index.ts es un error que la nombra", (t) => {
  for (const files of [["a_uno/tool.ts"], ["a_uno/idnex.ts", "a_uno/index.test.ts"]]) {
    assert.throws(() => findTools(app(t, files)), /a_uno: falta index\.ts/);
  }
});

test("una carpeta que no se llama como una herramienta es un error", (t) => {
  assert.throws(() => findTools(app(t, ["Mala-Carpeta/index.test.ts"])), /Mala-Carpeta/);
});
