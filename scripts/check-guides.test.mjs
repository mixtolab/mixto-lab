import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { comandosEn, GENERADOS, partesDeGuia, revisarGuias, rutasEn } from "./check-guides.mjs";

const SCRIPT = fileURLToPath(new URL("./check-guides.mjs", import.meta.url));
const RAIZ = fileURLToPath(new URL("..", import.meta.url));

const carpetas = [];
after(() => {
  for (const carpeta of carpetas) rmSync(carpeta, { recursive: true, force: true });
});

const BASE = {
  "package.json": JSON.stringify({ scripts: { test: "x", "check:todo": "x" } }),
  "apps/web/package.json": JSON.stringify({ name: "@inventado/web", scripts: { start: "x" } }),
  "packages/conector-uno/package.json": JSON.stringify({
    name: "@inventado/conector-uno",
    scripts: { test: "x" },
  }),
  "packages/conector-uno/src/config.ts": [
    "// VARIABLE_SOLO_COMENTADA ya no se lee",
    "export const a = process.env.VARIABLE_QUE_SE_LEE;",
  ].join("\n"),
  "packages/conector-uno/src/config.test.ts": 'const b = "VARIABLE_SOLO_EN_PRUEBA";\n',
};
const BIEN = [
  "# Guía",
  "",
  "Corre `pnpm check:todo` y mira `packages/conector-uno/src/config.ts:2` con",
  "`VARIABLE_QUE_SE_LEE=1`. Ver [la otra](otra.md#parte).",
  "",
  "```sh",
  "pnpm --filter @inventado/web start   # o pnpm lo-que-sea",
  "pnpm install --frozen-lockfile && pnpm test",
  "```",
].join("\n");

/** Una copia inventada del repo: la base, la guía `docs/g/guia.md` y lo que se agregue. */
function repo(guia = BIEN, extra = {}) {
  const raiz = mkdtempSync(join(tmpdir(), "mixto-guias-"));
  carpetas.push(raiz);
  const archivos = { ...BASE, "docs/g/otra.md": "Otra.\n", "docs/g/guia.md": guia, ...extra };
  for (const [ruta, texto] of Object.entries(archivos)) {
    if (texto === null) continue;
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), texto);
  }
  return raiz;
}

const SOLO = {
  guias: { archivos: [], carpetas: ["docs/g"] },
  excepciones: new Map(),
  generados: new Map(),
};
const revisar = (guia, extra, opciones) =>
  revisarGuias(repo(guia, extra), { ...SOLO, ...opciones });
/** Los problemas de la guía que calza con una línea más (la décima). */
const conLinea = (linea) => revisar(`${BIEN}\n${linea}`).problemas;

test("lo que nombran las guías del repo existe, y se miró de las cuatro clases", () => {
  const { mirado, problemas } = revisarGuias(RAIZ);
  assert.deepEqual(problemas, []);
  assert.ok(mirado.guias >= 7);
  for (const cuantos of Object.values(mirado)) assert.ok(cuantos > 0);
});

test("cada ruta que no se busca por generada está en .gitignore", () => {
  const patrones = readFileSync(join(RAIZ, ".gitignore"), "utf8")
    .split("\n")
    .filter((l) => l !== "" && !/^[#!]/.test(l))
    .map((l) => l.replace(/\/$/, ""));
  for (const ruta of GENERADOS.keys()) {
    assert.ok(
      patrones.some((p) => ruta === p || (!p.includes("/") && ruta.endsWith(`/${p}`))),
      ruta,
    );
  }
});

test("una guía que calza no marca nada", () => {
  assert.deepEqual(revisar(BIEN), {
    mirado: { guias: 2, rutas: 2, comandos: 4, variables: 1 },
    problemas: [],
  });
});

test("una ruta o un enlace que no existen se nombran con su línea", () => {
  assert.deepEqual(conLinea("Mira `packages/conector-uno/src/ya-no.ts`."), [
    "docs/g/guia.md:10: la ruta `packages/conector-uno/src/ya-no.ts` no existe",
  ]);
  assert.deepEqual(conLinea("Ver [lo borrado](borrado.md)."), [
    "docs/g/guia.md:10: el enlace `borrado.md` no lleva a nada",
  ]);
  assert.deepEqual(conLinea("Con `<algo>` vale `packages/conector-<id>/src/config.ts`."), []);
  assert.match(conLinea("Y `packages/fuente-<id>`.")[0], /guia\.md:10: la ruta/);
});

test("la línea de un tramo es la suya aunque el párrafo empiece antes", () => {
  assert.match(conLinea("Un párrafo\nque sigue y nombra `scripts/no.mjs`.")[0], /guia\.md:11:/);
});

test("un comando que no es un guion o un paquete que no existe dan rojo", () => {
  const casos = [
    ["`pnpm check:nada`", /no hay un guion `check:nada` en el package\.json de la raíz/],
    ["`pnpm --filter @inventado/web medir`", /el paquete no tiene un guion `medir`/],
    ["`pnpm -s --filter @inventado/nadie exec x`", /no hay ningún paquete con ese nombre/],
    ["`DATO=1 pnpm run check:nada`", /no hay un guion `check:nada`/],
  ];
  for (const [linea, esperado] of casos) {
    const problemas = conLinea(linea);
    assert.equal(problemas.length, 1, linea);
    assert.match(problemas[0], esperado);
    assert.match(problemas[0], /^docs\/g\/guia\.md:10: /);
  }
  assert.deepEqual(conLinea("`pnpm --filter @inventado/conector-<id> test`, con pnpm 10"), []);
});

test("una variable que solo queda en un comentario, una prueba o un documento da rojo", () => {
  for (const nombre of ["VARIABLE_BORRADA", "VARIABLE_SOLO_COMENTADA", "VARIABLE_SOLO_EN_PRUEBA"]) {
    assert.deepEqual(conLinea(`Define \`${nombre}\`.`), [
      `docs/g/guia.md:10: la variable \`${nombre}\` no aparece en el código del repo`,
    ]);
  }
});

test("lo que solo está en un .env, en su ejemplo o en la salida de los recorridos no cuenta", () => {
  const guia = `${BIEN}\n\`VARIABLE_LOCAL\``;
  const falta = [
    "docs/g/guia.md:10: la variable `VARIABLE_LOCAL` no aparece en el código del repo",
  ];
  for (const ruta of ["apps/web/.env", "apps/web/.env.local", "apps/web/test-results/a.txt"]) {
    assert.deepEqual(revisar(guia, { [ruta]: "VARIABLE_LOCAL=1" }).problemas, falta, ruta);
  }
  // Un archivo de ejemplo es documentación: una variable que solo queda ahí ya no se lee.
  const ejemplo = { "deploy/x/serverless.env.example": "# VARIABLE_LOCAL=" };
  assert.deepEqual(revisar(guia, ejemplo).problemas, falta);
});

test("la prosa sin comillas de código no se mira", () => {
  assert.deepEqual(conLinea("Antes pnpm nada leía VARIABLE_BORRADA en scripts/no.mjs"), []);
});

test("una guía rota nunca sale verde", () => {
  assert.deepEqual(conLinea("```sh\npnpm test"), [
    "docs/g/guia.md:10: bloque de código sin cerrar",
  ]);
  assert.deepEqual(conLinea("Una `comilla suelta"), [
    "docs/g/guia.md:10: comilla de código sin cerrar",
  ]);
});

test("lo que no se puede leer o está vacío da rojo", () => {
  const sinGuia = revisar(BIEN, {}, { guias: { archivos: ["docs/no.md"], carpetas: ["docs/g"] } });
  assert.match(sinGuia.problemas[0], /^docs\/no\.md:1: no se pudo leer: ENOENT/);
  const sinCarpeta = revisar(BIEN, {}, { guias: { archivos: [], carpetas: ["docs/g", "docs/h"] } });
  assert.match(sinCarpeta.problemas[0], /^docs\/h:1: no se pudo leer: ENOENT/);
  const vacia = revisar(
    BIEN,
    { "docs/h/nota.txt": "x" },
    {
      guias: { archivos: [], carpetas: ["docs/g", "docs/h"] },
    },
  );
  assert.deepEqual(vacia.problemas, ["docs/h:1: no tiene ninguna guía"]);
  // Una guía que es una carpeta no se lee tampoco como root.
  const carpeta = revisar(
    BIEN,
    { "docs/x.md/y": "" },
    {
      guias: { archivos: ["docs/x.md"], carpetas: ["docs/g"] },
    },
  );
  assert.match(carpeta.problemas[0], /^docs\/x\.md:1: no se pudo leer: EISDIR/);
  const roto = revisar(BIEN, { "package.json": "{" });
  assert.match(roto.problemas[0], /package\.json:1: no se pudo leer/);
  const nada = revisar("Solo prosa.\n");
  assert.ok(nada.problemas.includes("docs/g/guia.md:1: no se miró nada de: rutas"));
});

test("una excepción vale solo en su guía, y una que nadie usa da rojo", () => {
  const excepciones = new Map([["docs/g/guia.md", new Map([["scripts/ejemplo.mjs", "razón"]])]]);
  const linea = `${BIEN}\n\`scripts/ejemplo.mjs\``;
  assert.deepEqual(revisar(linea, {}, { excepciones }).problemas, []);
  assert.match(
    revisar(linea, { "docs/g/otra.md": "`scripts/ejemplo.mjs`" }, { excepciones }).problemas[0],
    /^docs\/g\/otra\.md:1: la ruta/,
  );
  assert.deepEqual(revisar(BIEN, {}, { excepciones }).problemas, [
    "docs/g/guia.md:1: la excepción de `scripts/ejemplo.mjs` ya no hace falta: quítala",
  ]);
});

test("lo generado no se busca en disco, esté o no, y lo que nadie nombra da rojo", () => {
  const generados = new Map([["deploy/salida", "se crea al instalar"]]);
  const guia = `${BIEN}\n\`deploy/salida/dato\``;
  assert.deepEqual(revisar(guia, {}, { generados }).problemas, []);
  assert.deepEqual(revisar(guia, { "deploy/salida/dato": "" }, { generados }).problemas, []);
  assert.match(revisar(BIEN, {}, { generados }).problemas[0], /quítalo de GENERADOS/);
  assert.match(
    revisar(`${BIEN}\n\`deploy/salidas\``, {}, { generados }).problemas[0],
    /la ruta `deploy\/salidas` no existe/,
  );
});

test("cómo se leen las partes de una guía", () => {
  assert.deepEqual(rutasEn("node scripts/a.mjs <base> ./packages/b/ apps/c.ts:3-9."), [
    "scripts/a.mjs",
    "packages/b/",
    "apps/c.ts",
  ]);
  assert.deepEqual(comandosEn("pnpm lint && pnpm --filter=@x/y test; echo pnpm"), [
    { paquete: null, guion: "lint" },
    { paquete: "@x/y", guion: "test" },
    { paquete: null, guion: null },
  ]);
  assert.deepEqual(partesDeGuia("a ``con ` dentro`` b").codigo, [
    { linea: 1, texto: "con ` dentro" },
  ]);
});

test("el guion sale con 1 si las guías no calzan", () => {
  const mal = spawnSync(process.execPath, [SCRIPT], { cwd: repo(), encoding: "utf8" });
  assert.equal(mal.status, 1);
  assert.match(mal.stderr, /docs\/installation\.md:1: no se pudo leer/);
  const bien = spawnSync(process.execPath, [SCRIPT], { cwd: RAIZ, encoding: "utf8" });
  assert.equal(bien.status, 0);
});
