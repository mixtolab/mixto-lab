import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PERMITIDOS,
  problemasDeCandados,
  sinComentarios,
  usosEnTexto,
} from "./check-advisory-locks.mjs";

// Un `${` escrito en una cadena común lo marca el lint; así se arma el texto sin él.
const DOLAR = "$";
const SCRIPT = fileURLToPath(new URL("./check-advisory-locks.mjs", import.meta.url));
const RAIZ = fileURLToPath(new URL("..", import.meta.url));

test("el producto no tiene ningún candado suelto de número fijo", () => {
  assert.deepEqual(problemasDeCandados(RAIZ), []);
});

test("un comentario que lo nombra no es un uso", () => {
  const texto = [
    "// no se usa pg_advisory_lock(1)",
    "/* tampoco pg_advisory_xact_lock(2)",
    "   ni pg_try_advisory_lock(3) */",
    "const x = 1;",
  ].join("\n");
  assert.deepEqual(usosEnTexto(texto), []);
  assert.deepEqual(
    usosEnTexto("-- pg_advisory_lock(1)\n/* pg_advisory_lock(2) */\nselect 1;", true),
    [],
  );
});

test("un uso en una cadena, una plantilla o SQL sí cuenta, con su línea", () => {
  const texto = [
    "const a = 1; // pg_advisory_lock(9) en un comentario",
    'await db.query("select pg_advisory_lock(7216530915)");',
    `await tx.execute(sql\`select pg_advisory_xact_lock(${DOLAR}{ID})\`);`,
    `const b = \`${DOLAR}{a + \`${DOLAR}{1}\`} pg_try_advisory_lock(5)\`;`,
  ].join("\n");
  assert.deepEqual(
    usosEnTexto(texto).map((u) => [u.linea, u.nombre]),
    [
      [2, "pg_advisory_lock"],
      [3, "pg_advisory_xact_lock"],
      [4, "pg_try_advisory_lock"],
    ],
  );
  assert.equal(usosEnTexto("select pg_advisory_xact_lock(42);", true).length, 1);
});

test("un comentario dentro de una cadena o una cadena con comillas no confunde al lector", () => {
  const texto = [
    'const url = "http://ejemplo.test/pg_advisory_lock"; // comentario',
    "const c = 'it\\'s'; /* pg_advisory_lock */ const d = 1;",
    "select 'pg_advisory_lock''x';",
  ].join("\n");
  assert.deepEqual(
    usosEnTexto(texto).map((u) => u.linea),
    [1, 3],
  );
});

test("una expresión regular que parece abrir un comentario no se traga lo que sigue", () => {
  const texto = [
    'const limpio = x.replace(/\\/*$/, ""); q("select pg_advisory_lock(1)");',
    "const mitad = a / b; // pg_advisory_lock(2)",
    "const r = /[/*]/.test(s); /* pg_advisory_lock(3) */ const u = 1;",
    'return /a\\/b/.test(y) && q("select pg_advisory_lock(4)");',
  ].join("\n");
  assert.deepEqual(
    usosEnTexto(texto).map((u) => u.linea),
    [1, 4],
  );
});

test("la llave por parámetro se distingue de un número escrito", () => {
  const [parametro] = usosEnTexto('q("select pg_try_advisory_lock($1::int4, $2::int4)")');
  assert.equal(parametro?.porParametro, true);
  const [numero] = usosEnTexto('q("select pg_try_advisory_lock(4242)")');
  assert.equal(numero?.porParametro, false);
  const [constante] = usosEnTexto(`q(sql\`select pg_advisory_xact_lock(${DOLAR}{ID})\`)`);
  assert.equal(constante?.porParametro, false);
});

test("sinComentarios conserva las líneas", () => {
  const texto = "a\n/* x\n y */\nb // c\nd";
  assert.equal(sinComentarios(texto, false).split("\n").length, texto.split("\n").length);
});

let repo;
before(() => {
  repo = mkdtempSync(join(tmpdir(), "candados-"));
});
after(() => rmSync(repo, { recursive: true, force: true }));
const escribir = (ruta, texto) => {
  mkdirSync(join(repo, ruta, ".."), { recursive: true });
  writeFileSync(join(repo, ruta), texto);
};

test("el guion falla con un candado de número fijo en el producto y dice dónde", () => {
  escribir(
    "apps/web/src/server/setup.ts",
    `await tx.execute(sql\`select pg_advisory_xact_lock(${DOLAR}{ID})\`);\n`,
  );
  escribir("packages/db/src/migrate.ts", "// antes: pg_advisory_lock(7216530914)\n");
  escribir("packages/db/drizzle/0001_x.sql", "-- pg_advisory_lock(1)\nselect 1;\n");
  escribir("apps/web/src/server/setup.test.ts", 'await c.query("select pg_advisory_lock(1)");\n');
  escribir("apps/web/node_modules/x/index.js", "pg_advisory_lock(1)\n");
  const r = spawnSync("node", [SCRIPT], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /apps\/web\/src\/server\/setup\.ts:1: pg_advisory_xact_lock/);
  assert.doesNotMatch(r.stderr, /migrate\.ts|0001_x|setup\.test|node_modules/);
});

test("un archivo de apoyo de las pruebas pasa con llave por parámetro y falla con número", () => {
  const [ruta] = [...PERMITIDOS.keys()];
  escribir(ruta, 'q("select pg_try_advisory_lock($1::int4, $2::int4)");\n');
  rmSync(join(repo, "apps"), { recursive: true });
  assert.deepEqual(problemasDeCandados(repo), []);
  escribir(ruta, 'q("select pg_try_advisory_lock(4242, $1::int4)");\n');
  assert.equal(problemasDeCandados(repo).length, 1);
});

test("sin candados, el guion termina bien", () => {
  rmSync(join(repo, "packages"), { recursive: true });
  escribir("apps/web/src/a.ts", "export const a = 1;\n");
  const r = spawnSync("node", [SCRIPT], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0);
});
