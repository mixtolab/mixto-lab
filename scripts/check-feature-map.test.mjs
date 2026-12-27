import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { revisarMapa, SECCIONES } from "./check-feature-map.mjs";
import { revisarRecorridos } from "./check-page-walks.mjs";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const FUNCIONES = ".claude/skills/verificar-mixto/funciones";
const LISTA = ".claude/skills/verificar-mixto/sin-mapa.json";

const funcion = (llegada, secciones = SECCIONES) =>
  `# Una\n\nQué es.\n\n${secciones
    .map((s) => `## ${s}\n\n${s === "Cómo se llega" ? llegada : "Algo."}\n`)
    .join("\n")}`;

/** Un repo de mentira que cumple: dos pantallas, una funcionalidad que las cubre. */
const BASE = {
  "apps/web/src/app/(public)/login/page.tsx": "",
  "apps/web/src/app/w/[slug]/page.tsx": "",
  "apps/web/messages/es.json": '{"a":{"b":"Entrar"}}',
  "apps/web/messages/en.json": '{"a":{"b":"Sign in"}}',
  ".claude/skills/verificar-mixto/SKILL.md": "Cita `@a.b`; ana@ejemplo.test no es una clave.\n",
  [LISTA]: '{ "sinFuncion": {} }',
  [`${FUNCIONES}/README.md`]: "- [Una](una.md)\n",
  [`${FUNCIONES}/una.md`]: funcion("`pantalla:/login` y `pantalla:/w/[slug]`."),
};

/** Revisa el repo de mentira con `cambios` encima; un valor nulo quita el archivo. */
function revisar(cambios = {}) {
  const raiz = mkdtempSync(join(tmpdir(), "mixto-mapa-"));
  try {
    for (const [ruta, texto] of Object.entries({ ...BASE, ...cambios })) {
      if (texto === null) continue;
      mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
      writeFileSync(join(raiz, ruta), texto);
    }
    return revisarMapa(raiz);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
}

function esUnRojo(cambios, motivo) {
  const { problemas } = revisar(cambios);
  assert.equal(problemas.length >= 1, true, "se esperaba un rojo");
  assert.match(problemas.join("\n"), motivo);
}

test("el repo de mentira que cumple da verde", () => {
  assert.deepEqual(revisar(), { mirado: { pantallas: 2, funciones: 1, claves: 1 }, problemas: [] });
});

test("una pantalla sin mapa da rojo, y dice cuál", () => {
  const { problemas } = revisar({ "apps/web/src/app/account/page.tsx": "" });
  assert.equal(problemas.length, 1);
  assert.match(problemas[0], /account\/page\.tsx:1: `\/account` no está en ninguna funcionalidad/);
});

test("nombrar la pantalla fuera de «Cómo se llega» no la cubre", () => {
  esUnRojo(
    {
      [`${FUNCIONES}/una.md`]: `${funcion("`pantalla:/login`.")}\nY \`pantalla:/w/[slug]\`.\n`,
    },
    /`\/w\/\[slug\]` no está en ninguna funcionalidad/,
  );
});

test("un mapa que nombra una pantalla borrada da rojo", () => {
  const { problemas } = revisar({ "apps/web/src/app/(public)/login/page.tsx": null });
  assert.deepEqual(problemas, [
    `${FUNCIONES}/una.md:11: \`pantalla:/login\` no es ninguna pantalla de la app`,
  ]);
});

for (const falta of SECCIONES) {
  test(`un archivo sin «${falta}» da rojo`, () => {
    const llegada = "`pantalla:/login` y `pantalla:/w/[slug]`.";
    esUnRojo(
      {
        [`${FUNCIONES}/una.md`]: funcion(
          llegada,
          SECCIONES.filter((s) => s !== falta),
        ),
      },
      /sus secciones tienen que ser/,
    );
  });
}

test("secciones en otro orden, vacías o solo dentro de un bloque de código dan rojo", () => {
  const llegada = "`pantalla:/login` y `pantalla:/w/[slug]`.";
  esUnRojo({ [`${FUNCIONES}/una.md`]: funcion(llegada, [...SECCIONES].reverse()) }, /en orden/);
  esUnRojo(
    { [`${FUNCIONES}/una.md`]: funcion(llegada).replace("## Trampas\n\nAlgo.", "## Trampas\n") },
    /"Trampas" está vacía/,
  );
  esUnRojo(
    {
      [`${FUNCIONES}/una.md`]: funcion(llegada).replace(
        "## Trampas\n\nAlgo.",
        "```\n## Trampas\n```",
      ),
    },
    /sus secciones tienen que ser/,
  );
});

test("sin título, o con un índice que no calza, da rojo", () => {
  esUnRojo(
    { [`${FUNCIONES}/una.md`]: BASE[`${FUNCIONES}/una.md`].replace("# Una\n", "") },
    /le falta el título/,
  );
  esUnRojo({ [`${FUNCIONES}/README.md`]: "Nada.\n" }, /una\.md:1: no está en el índice/);
  esUnRojo(
    { [`${FUNCIONES}/README.md`]: "[Una](una.md) [Dos](dos.md)\n" },
    /enlaza `dos\.md`, que no existe/,
  );
  esUnRojo({ [`${FUNCIONES}/README.md`]: null }, /falta el índice/);
});

test("una clave que no está en los dos idiomas da rojo", () => {
  esUnRojo({ "apps/web/messages/en.json": '{"a":{}}' }, /`@a\.b` no es un texto de .*en\.json/);
  esUnRojo(
    { [`${FUNCIONES}/una.md`]: `${BASE[`${FUNCIONES}/una.md`]}\n"nombre=@a.c{x=1}"\n` },
    /`@a\.c` no es un texto de .*es\.json/,
  );
  // Un grupo de claves no es un texto.
  esUnRojo({ ".claude/skills/verificar-mixto/SKILL.md": "@a.b.c\n" }, /`@a\.b\.c` no es un texto/);
});

test("una excepción vale con su razón; una vieja, de más o sin razón da rojo", () => {
  const sinCubrir = { "apps/web/src/app/account/page.tsx": "" };
  assert.deepEqual(
    revisar({ ...sinCubrir, [LISTA]: '{"sinFuncion":{"/account":"una razón"}}' }).problemas,
    [],
  );
  esUnRojo({ ...sinCubrir, [LISTA]: '{"sinFuncion":{"/account":" "}}' }, /cada pantalla con su/);
  esUnRojo({ [LISTA]: '{"sinFuncion":{"/nada":"r"}}' }, /no es ninguna pantalla: quítala/);
  esUnRojo({ [LISTA]: '{"sinFuncion":{"/login":"r"}}' }, /ya está en el mapa: quítala/);
});

test("lo que no se puede mirar es rojo", () => {
  esUnRojo({ [LISTA]: "{" }, /sin-mapa\.json:1: no es JSON/);
  esUnRojo({ [LISTA]: "[]" }, /tiene que ser/);
  esUnRojo({ [LISTA]: null }, /no se pudo leer/);
  esUnRojo({ "apps/web/messages/es.json": "no" }, /es\.json:1: no es JSON/);
  esUnRojo({ ".claude/skills/verificar-mixto/SKILL.md": null }, /no se pudo leer/);
  esUnRojo(
    { [`${FUNCIONES}/una.md`]: `${BASE[`${FUNCIONES}/una.md`]}\n\`\`\`\n` },
    /bloque de código sin cerrar/,
  );
  // Un «archivo» del mapa que no se puede leer: es una carpeta.
  esUnRojo({ [`${FUNCIONES}/rota.md/dentro`]: "" }, /no se pudo leer/);
  esUnRojo(
    { [`${FUNCIONES}/una.md`]: null, [`${FUNCIONES}/README.md`]: "" },
    /no se encontró ninguna funcionalidad/,
  );
  esUnRojo(
    {
      "apps/web/src/app/(public)/login/page.tsx": null,
      "apps/web/src/app/w/[slug]/page.tsx": null,
      "apps/web/src/app/x.ts": "",
    },
    /no se encontró ninguna pantalla/,
  );
});

test("el mapa del repo está al día", () => {
  const { mirado, problemas } = revisarMapa(RAIZ);
  assert.deepEqual(problemas, []);
  assert.equal(mirado.funciones > 0 && mirado.claves > 0, true);
});

test("cuenta las mismas pantallas que la comprobación de los recorridos", () => {
  assert.equal(revisarMapa(RAIZ).mirado.pantallas, revisarRecorridos(RAIZ).mirado.pantallas);
});
