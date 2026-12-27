import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { compareWithImage, loadCases } from "./imagen-casos.mjs";

const raices = [];
after(() => {
  for (const raiz of raices) rmSync(raiz, { recursive: true, force: true });
});

const CASO = (id) =>
  `export const connectorId = ${JSON.stringify(id)};\nexport async function run() {}\n`;

/**
 * Un repo mínimo. `conectores`: `{ carpeta: { caso?: texto, fuente?: texto } }`; cada carpeta es un
 * conector válido (su id de paquete sale de la carpeta).
 */
function repo(conectores) {
  const raiz = mkdtempSync(join(tmpdir(), "imagen-casos-"));
  raices.push(raiz);
  mkdirSync(join(raiz, "packages"));
  const escribir = (ruta, texto) => {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), texto);
  };
  for (const [dir, { caso, fuente }] of Object.entries(conectores)) {
    escribir(`packages/${dir}/src/index.ts`, "export {};\n");
    escribir(
      `packages/${dir}/package.json`,
      JSON.stringify({
        name: `@mixto/${dir}`,
        exports: { ".": "./src/index.ts" },
        mixto: { factory: "createUnoConnector" },
      }),
    );
    if (caso !== undefined) escribir(`packages/${dir}/imagen/caso.mjs`, caso);
    if (fuente !== undefined) escribir(`packages/${dir}/imagen/fuente-simulada.mjs`, fuente);
  }
  return raiz;
}

describe("loadCases", () => {
  test("descubre el caso de cada conector, y su fuente simulada si la trae", async () => {
    const raiz = repo({
      "connector-uno": { caso: CASO("uno") },
      "connector-dos": { caso: CASO("dos-id"), fuente: "export default async () => false;\n" },
    });
    const casos = await loadCases(raiz);
    assert.deepEqual(
      casos.map((c) => [c.name, c.connectorId, c.fuente !== null]),
      [
        ["@mixto/connector-dos", "dos-id", true],
        ["@mixto/connector-uno", "uno", false],
      ],
    );
    assert.equal(typeof casos[0].run, "function");
  });

  test("un paquete con varios conectores trae un caso por cada uno", async () => {
    const raiz = repo({ "connector-uno": { caso: CASO("uno") } });
    writeFileSync(join(raiz, "packages/connector-uno/imagen/caso-otro.mjs"), CASO("otro"));
    // Un archivo que no es un caso no se carga.
    writeFileSync(join(raiz, "packages/connector-uno/imagen/ayudas.mjs"), "throw new Error();\n");
    const casos = await loadCases(raiz);
    assert.deepEqual(
      casos.map((c) => [c.name, c.connectorId]),
      [
        ["@mixto/connector-uno", "uno"],
        ["@mixto/connector-uno", "otro"],
      ],
    );
  });

  test("un conector instalado sin caso falla y lo nombra", async () => {
    const raiz = repo({
      "connector-uno": { caso: CASO("uno") },
      "connector-sin-caso": {},
    });
    await assert.rejects(
      () => loadCases(raiz),
      (error) => {
        assert.match(error.message, /@mixto\/connector-sin-caso/);
        assert.match(error.message, /packages\/connector-sin-caso\/imagen\/caso\.mjs/);
        assert.doesNotMatch(error.message, /connector-uno/);
        return true;
      },
    );
  });

  test("lista todos los problemas juntos, no solo el primero", async () => {
    const raiz = repo({
      "connector-a": {},
      "connector-b": { caso: "export const run = () => {};\n" },
      "connector-c": { caso: 'export const connectorId = "c";\n' },
      "connector-d": { caso: "esto no es javascript {{\n" },
    });
    await assert.rejects(
      () => loadCases(raiz),
      (error) => {
        for (const nombre of ["connector-a", "connector-b", "connector-c", "connector-d"]) {
          assert.match(error.message, new RegExp(`@mixto/${nombre}`));
        }
        assert.match(error.message, /connectorId/);
        assert.match(error.message, /`run`/);
        return true;
      },
    );
  });

  test("dos conectores con el mismo connectorId fallan y nombran a los dos", async () => {
    const raiz = repo({
      "connector-a": { caso: CASO("igual") },
      "connector-b": { caso: CASO("igual") },
    });
    await assert.rejects(
      () => loadCases(raiz),
      /connector-[ab] y @mixto\/connector-[ab] declaran el mismo connectorId "igual"/,
    );
  });

  test("entrega el servidor que un caso declara, y rechaza uno mal declarado", async () => {
    const conServicio = (servicio) => `${CASO("uno")}export const servicio = ${servicio};\n`;
    const bueno = repo({
      "connector-uno": {
        caso: conServicio('{ imagen: "base:8.4", entorno: { CLAVE: "x" }, listo: ["ping"] }'),
      },
      "connector-dos": { caso: CASO("dos") },
    });
    assert.deepEqual(
      (await loadCases(bueno)).map((c) => c.servicio?.imagen ?? null),
      [null, "base:8.4"],
    );
    for (const [servicio, motivo] of [
      ['{ imagen: "base", listo: ["ping"] }', /etiqueta fija/],
      ['{ imagen: "base:latest", listo: ["ping"] }', /etiqueta fija/],
      ['{ imagen: "base:8.4" }', /`listo`/],
      ['{ imagen: "base:8.4", listo: ["ping"], entorno: { N: 1 } }', /`entorno`/],
      ['"base:8.4"', /objeto/],
    ]) {
      const malo = repo({ "connector-uno": { caso: conServicio(servicio) } });
      await assert.rejects(() => loadCases(malo), motivo);
    }
  });

  test("la plantilla no es un conector instalado: no necesita caso", async () => {
    const raiz = repo({ "connector-uno": { caso: CASO("uno") } });
    mkdirSync(join(raiz, "packages/connector-plantilla"));
    writeFileSync(
      join(raiz, "packages/connector-plantilla/package.json"),
      JSON.stringify({ name: "@mixto/connector-plantilla", mixto: { template: true } }),
    );
    assert.equal((await loadCases(raiz)).length, 1);
  });

  test("descubre un conector nuevo sin que nadie lo anote en una lista", async () => {
    const raiz = repo({ "connector-uno": { caso: CASO("uno") } });
    assert.equal((await loadCases(raiz)).length, 1);
    const nuevo = repo({
      "connector-uno": { caso: CASO("uno") },
      "connector-hojas": { caso: CASO("hojas") },
    });
    assert.deepEqual(
      (await loadCases(nuevo)).map((c) => c.connectorId),
      ["hojas", "uno"],
    );
  });

  test("los casos de este repo se cargan todos", async () => {
    const raiz = new URL("..", import.meta.url).pathname;
    const casos = await loadCases(raiz);
    assert.ok(casos.length >= 4);
    for (const caso of casos) assert.equal(typeof caso.run, "function", caso.name);
  });
});

describe("compareWithImage", () => {
  const casos = [
    { name: "@mixto/connector-uno", connectorId: "uno" },
    { name: "@mixto/connector-dos", connectorId: "dos" },
  ];

  test("calza: sin problemas", () => {
    assert.deepEqual(compareWithImage(casos, ["dos", "uno"]), []);
  });

  test("un conector de la imagen sin caso", () => {
    assert.deepEqual(compareWithImage(casos, ["uno", "dos", "tres"]), [
      'la imagen trae el conector "tres" y no tiene caso',
    ]);
  });

  test("un caso de un conector que la imagen no anuncia", () => {
    const problemas = compareWithImage(casos, ["uno"]);
    assert.equal(problemas.length, 1);
    assert.match(problemas[0], /@mixto\/connector-dos .* "dos"/);
  });
});
