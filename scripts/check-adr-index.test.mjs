import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { revisarIndiceDeAdr } from "./check-adr-index.mjs";

const SCRIPT = fileURLToPath(new URL("./check-adr-index.mjs", import.meta.url));
const RAIZ = fileURLToPath(new URL("..", import.meta.url));

const carpetas = [];
after(() => {
  for (const carpeta of carpetas) rmSync(carpeta, { recursive: true, force: true });
});

/** Una copia inventada del repo con estos archivos (ruta relativa → texto). */
function repo(archivos) {
  const raiz = mkdtempSync(join(tmpdir(), "mixto-adr-"));
  carpetas.push(raiz);
  for (const [ruta, texto] of Object.entries(archivos)) {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), texto);
  }
  return raiz;
}

const CABECERA = ["# Decisiones", "", "| N.º  | Decisión | Fase |", "| ---- | --- | --- |"];
const FILA_1 = "| 0001 | Una decisión | F0 · 1 |";
const FILA_2 = "| 0002 | Otra con `a \\| b` | F0 · 2 |";
const indice = (...filas) => [...CABECERA, ...filas, "", "Más texto.", ""].join("\n");
const DOS = { "docs/adr/0001-una.md": "# 0001\n", "docs/adr/0002-otra-mas.md": "# 0002\n" };
const problemas = (archivos) => revisarIndiceDeAdr(repo(archivos)).problemas;

test("el índice del repo calza con los archivos, y se miraron", () => {
  const resultado = revisarIndiceDeAdr(RAIZ);
  assert.deepEqual(resultado.problemas, []);
  assert.ok(resultado.archivos > 0);
  assert.equal(resultado.filas, resultado.archivos);
});

test("un índice que calza no marca nada, aunque falten números", () => {
  const raiz = repo({ ...DOS, "docs/adr/README.md": indice(FILA_1, FILA_2) });
  assert.deepEqual(revisarIndiceDeAdr(raiz), { archivos: 2, filas: 2, problemas: [] });
});

test("un ADR sin fila se nombra", () => {
  assert.deepEqual(problemas({ ...DOS, "docs/adr/README.md": indice(FILA_1) }), [
    "docs/adr/0002-otra-mas.md:1: no tiene fila en docs/adr/README.md",
  ]);
});

test("una fila sin archivo se nombra con su línea", () => {
  const readme = indice(FILA_1, FILA_2, "| 0003 | No existe | F0 · 3 |");
  assert.deepEqual(problemas({ ...DOS, "docs/adr/README.md": readme }), [
    "docs/adr/README.md:7: la fila del 0003 no tiene archivo en docs/adr",
  ]);
});

test("un número repetido, en filas o en archivos, da rojo", () => {
  assert.deepEqual(problemas({ ...DOS, "docs/adr/README.md": indice(FILA_1, FILA_2, FILA_1) }), [
    "docs/adr/README.md:7: el 0001 ya tiene fila en la 5",
  ]);
  const archivos = { ...DOS, "docs/adr/0002-repetida.md": "# 0002\n" };
  assert.deepEqual(problemas({ ...archivos, "docs/adr/README.md": indice(FILA_1, FILA_2) }), [
    "docs/adr/0002-repetida.md:1: repite el número de 0002-otra-mas.md",
  ]);
});

test("una fila que no se entiende da rojo con su línea", () => {
  for (const rota of [
    "| 0002 | Sin la última barra | F0",
    "| 0002 | Dos celdas |",
    "| 2 | a | b |",
  ]) {
    const marcado = problemas({ ...DOS, "docs/adr/README.md": indice(FILA_1, rota) });
    assert.match(marcado[0], /^docs\/adr\/README\.md:6: fila que no se entiende/, rota);
  }
});

test("una tabla cortada o una fila sin la barra del comienzo dan rojo", () => {
  const cortada = indice(FILA_1, "", FILA_2);
  assert.match(
    problemas({ ...DOS, "docs/adr/README.md": cortada })[0],
    /^docs\/adr\/README\.md:7: fila fuera de la tabla/,
  );
  // Aun si el archivo de la fila que no se ve no existe: la fila se marca por sí misma.
  const sinBarra = indice(FILA_1, FILA_2, "0003 | Fantasma | F0 · 3 |");
  assert.match(
    problemas({ ...DOS, "docs/adr/README.md": sinBarra })[0],
    /^docs\/adr\/README\.md:7: fila fuera de la tabla/,
  );
});

test("sin tabla, sin cabecera o sin filas nunca sale verde", () => {
  const casos = [
    ["# Decisiones\n", /ninguna tabla/],
    [[FILA_1, FILA_2, ""].join("\n"), /no empieza con su cabecera/],
    [indice(), /ninguna fila/],
  ];
  for (const [readme, esperado] of casos) {
    assert.match(problemas({ ...DOS, "docs/adr/README.md": readme })[0], esperado, readme);
  }
});

test("un índice o una carpeta que no se leen dan rojo", () => {
  assert.match(problemas(DOS)[0], /no se pudo mirar el índice: ENOENT/);
  // El índice es una carpeta: falla también para root, a diferencia de quitarle el permiso.
  assert.match(
    problemas({ ...DOS, "docs/adr/README.md/x": "" })[0],
    /no se pudo mirar el índice: EISDIR/,
  );
  assert.match(problemas({ "otro.txt": "" })[0], /no se pudo mirar el índice: ENOENT/);
  assert.ok(
    problemas({ "docs/adr/README.md": indice(FILA_1) }).includes(
      "docs/adr/README.md:1: no se encontró ningún ADR en docs/adr",
    ),
  );
});

test("un archivo con otro nombre en la carpeta da rojo", () => {
  const archivos = {
    ...DOS,
    "docs/adr/borrador.md": "x",
    "docs/adr/README.md": indice(FILA_1, FILA_2),
  };
  assert.deepEqual(problemas(archivos), ["docs/adr/borrador.md:1: no se llama `NNNN-tema.md`"]);
});

test("el guion sale con 1 y nombra el archivo; en verde dice cuánto miró", () => {
  const mal = spawnSync(process.execPath, [SCRIPT], {
    cwd: repo({ ...DOS, "docs/adr/README.md": indice(FILA_1) }),
    encoding: "utf8",
  });
  assert.equal(mal.status, 1);
  assert.match(mal.stderr, /docs\/adr\/0002-otra-mas\.md:1: no tiene fila/);
  const bien = spawnSync(process.execPath, [SCRIPT], {
    cwd: repo({ ...DOS, "docs/adr/README.md": indice(FILA_1, FILA_2) }),
    encoding: "utf8",
  });
  assert.equal(bien.status, 0);
  assert.match(bien.stdout, /2 archivos y 2 filas/);
});
