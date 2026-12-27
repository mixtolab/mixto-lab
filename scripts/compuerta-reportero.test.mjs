// El reportero de la compuerta (`compuerta/reportero.mjs`): lo que una prueba escribe con `console`
// tiene que quedar en la salida de vitest, que es lo que la compuerta guarda de un paquete que cae. Con el informe JSON solo, se perdía.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const VITEST = fileURLToPath(new URL("../node_modules/.bin/vitest", import.meta.url));
const REPORTERO = fileURLToPath(new URL("./compuerta/reportero.mjs", import.meta.url));

const carpetas = [];
after(() => {
  for (const carpeta of carpetas) rmSync(carpeta, { recursive: true, force: true });
});

/** Corre `prueba` como la compuerta: el informe JSON a un archivo y este reportero. */
function correr(prueba) {
  const carpeta = mkdtempSync(join(tmpdir(), "reportero-prueba-"));
  carpetas.push(carpeta);
  writeFileSync(join(carpeta, "aviso.test.js"), prueba);
  return spawnSync(
    VITEST,
    [
      "run",
      "--root",
      carpeta,
      "--globals",
      "--reporter=json",
      `--reporter=${REPORTERO}`,
      `--outputFile=${join(carpeta, "informe.json")}`,
    ],
    { cwd: carpeta, encoding: "utf8", env: { ...process.env, COMPUERTA_REPORTE: "" } },
  );
}

describe("el reportero de la compuerta", () => {
  it("lo que una prueba que cae escribe por consola queda en la salida de vitest", () => {
    const corrida = correr(`describe("un grupo", () => {
  afterEach(() => console.error("aviso al limpiar"));
  it("cae", () => {
    onTestFailed(() => console.error("aviso al caer"));
    console.log("dato suelto");
    expect(1).toBe(2);
  });
});
`);
    assert.equal(corrida.status, 1, corrida.stderr);
    for (const [salida, texto] of [
      [corrida.stderr, "aviso al caer"],
      [corrida.stderr, "aviso al limpiar"],
      [corrida.stdout, "dato suelto"],
    ]) {
      assert.match(salida, new RegExp(`\\[un grupo > cae\\] ${texto}`));
    }
  });

  it("un error que no es de ninguna prueba queda al final de la salida, con su archivo", () => {
    // La prueba pasa y vitest sale con 1: sin esto no quedaba dicho por qué en ninguna parte.
    const corrida = correr(`it("pasa", async () => {
  void Promise.reject(new Error("una promesa que nadie atrapó"));
  void Promise.reject(new Error("partido\\n  en dos líneas"));
  void Promise.reject(new Error("muy largo " + "x".repeat(2000)));
  void Promise.reject("solo un texto");
  void Promise.reject({ codigo: 5 });
  await new Promise((listo) => setTimeout(listo, 50));
});
`);
    assert.equal(corrida.status, 1, corrida.stderr);
    // La compuerta muestra el final de la salida: ahí tienen que estar todos, una línea cada uno.
    const final = corrida.stderr.slice(-1200);
    for (const linea of [
      /^Error suelto en aviso\.test\.js: Error: una promesa que nadie atrapó$/m,
      /^Error suelto en aviso\.test\.js: Error: partido en dos líneas$/m,
      /^Error suelto en aviso\.test\.js: Error: muy largo x+$/m,
      /^Error suelto: se lanzó 'solo un texto'$/m,
      /^Error suelto en aviso\.test\.js: se lanzó \{ codigo: 5 \}$/m,
    ]) {
      assert.match(final, linea);
    }
  });
});
