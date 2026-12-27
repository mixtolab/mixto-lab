import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { revisarRecorridos, soloCodigo } from "./check-page-walks.mjs";

const SCRIPT = fileURLToPath(new URL("./check-page-walks.mjs", import.meta.url));
const RAIZ = fileURLToPath(new URL("..", import.meta.url));
// Un `${` escrito en una cadena común lo marca el lint; así se arma el texto sin él.
const D = "$";

const carpetas = [];
after(() => {
  for (const carpeta of carpetas) rmSync(carpeta, { recursive: true, force: true });
});

const APP = "apps/web/src/app";
const E2E = "apps/web/e2e";
const LISTA = `${E2E}/sin-recorrido.json`;
const VACIA = JSON.stringify({ sinRecorrido: {}, sinTelefono: {} });
const TELEFONO = "test.use({ viewport: { width: 390, height: 844 } });";

/** Una app inventada con estas pantallas y estos archivos de recorridos. */
function repo(pantallas, recorridos, lista = VACIA) {
  const raiz = mkdtempSync(join(tmpdir(), "mixto-recorridos-"));
  carpetas.push(raiz);
  const archivos = { [`${APP}/layout.tsx`]: "", [`${E2E}/leeme.md`]: "" };
  for (const pantalla of pantallas) archivos[`${APP}/${pantalla}page.tsx`] = "";
  for (const [nombre, texto] of Object.entries(recorridos)) archivos[`${E2E}/${nombre}`] = texto;
  if (lista !== null) archivos[LISTA] = lista;
  for (const [ruta, texto] of Object.entries(archivos)) {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), texto);
  }
  return raiz;
}

const revisar = (...argumentos) => revisarRecorridos(repo(...argumentos)).problemas;
const prueba = (...lineas) =>
  ['test("x", async ({ page }) => {', ...lineas.map((l) => `  ${l}`), "});"].join("\n");
const enTelefono = (...lineas) => [TELEFONO, prueba(...lineas)].join("\n");
/** Las direcciones que ningún recorrido abre, de un recorrido en teléfono. */
const faltan = (pantallas, recorridos) =>
  revisar(pantallas, recorridos).map((p) => /ningún recorrido abre `([^`]*)`$/.exec(p)?.[1] ?? p);

test("cada pantalla del repo tiene recorrido o su razón, y se miraron", () => {
  const { mirado, problemas } = revisarRecorridos(RAIZ);
  assert.deepEqual(problemas, []);
  assert.ok(mirado.pantallas > 0);
  assert.ok(mirado.recorridos > 0);
});

test("una pantalla sin recorrido se nombra con su archivo, y una solo de escritorio también", () => {
  const recorridos = { "a.spec.ts": prueba('await page.goto("/a");') };
  assert.deepEqual(revisar(["a/", "(grupo)/b/"], recorridos), [
    "apps/web/src/app/(grupo)/b/page.tsx:1: ningún recorrido abre `/b`",
    "apps/web/src/app/a/page.tsx:1: ningún recorrido abre `/a` en ancho de teléfono",
  ]);
});

test("una dirección es de la pantalla más precisa, no de todas las que calzan", () => {
  const pantallas = ["w/[slug]/c/", "w/[slug]/c/new/", "w/[slug]/c/[id]/"];
  const base = `const LISTA = \`/w/${D}{ESPACIO.direccion}/c\`;\n`;
  const abre = (argumento) =>
    faltan(pantallas, { "a.spec.ts": base + enTelefono(`await page.goto(${argumento});`) });
  assert.deepEqual(abre(`\`${D}{LISTA}/new?x=1\``), ["/w/[slug]/c/[id]", "/w/[slug]/c"]);
  assert.deepEqual(abre(`\`${D}{LISTA}/${D}{id}\``), ["/w/[slug]/c/new", "/w/[slug]/c"]);
  assert.deepEqual(abre("LISTA"), ["/w/[slug]/c/[id]", "/w/[slug]/c/new"]);
  assert.deepEqual(abre(`\`${D}{SERVIDOR.url}${D}{LISTA}\``), [
    "/w/[slug]/c/[id]",
    "/w/[slug]/c/new",
  ]);
});

test("un comodín, una expresión sin final o una comprobación negada no abren de más", () => {
  const pantallas = ["login/", "login/link/", "w/[slug]/", "w/[slug]/c/"];
  const abre = (linea) => faltan(pantallas, { "a.spec.ts": enTelefono(linea) });
  const todas = ["/login/link", "/login", "/w/[slug]/c", "/w/[slug]"];
  const sin = (...abiertas) => todas.filter((d) => !abiertas.includes(d));
  assert.deepEqual(abre("await expect(page).toHaveURL(/\\/login/);"), sin("/login"));
  assert.deepEqual(abre("await expect(page).toHaveURL(/\\/login\\/link$/);"), sin("/login/link"));
  assert.deepEqual(abre('await page.waitForURL("**/login**");'), sin("/login"));
  assert.deepEqual(abre('await page.waitForURL("**/w/**");'), todas);
  assert.deepEqual(abre("await expect(page).not.toHaveURL(/\\/login/);"), todas);
  assert.deepEqual(
    abre(`await expect(page).toHaveURL(new RegExp(\`/w/${D}{E.d}$\`));`),
    sin("/w/[slug]"),
  );
});

test("un comentario, un texto cualquiera o una variable que no se sabe no son visitas", () => {
  const recorrido = enTelefono(
    '// await page.goto("/a");',
    'const href = "/a";',
    'await expect(x).toHaveAttribute("href", "/a");',
    "const y = \"page.goto('/a')\";",
    "await page.goto(enlace);",
  );
  assert.deepEqual(faltan(["a/"], { "a.spec.ts": recorrido }), ["/a"]);
});

test("una función de apoyo cuenta solo si el recorrido la llama, con el ancho de donde la llama", () => {
  const apoyo = [
    "export async function abrir(page: Page): Promise<{ a: string }> {",
    "  await adentro(page);",
    "}",
    "async function adentro(page: Page) {",
    '  await page.goto("/a");',
    "}",
    "export async function nadie(page: Page, o: { b: string }) {",
    '  await page.goto("/b");',
    "}",
  ].join("\n");
  const recorrido = `import { abrir, nadie } from "./apoyo";\n${enTelefono("await abrir(page);")}`;
  assert.deepEqual(faltan(["a/", "b/"], { "apoyo.ts": apoyo, "a.spec.ts": recorrido }), ["/b"]);
  // Otro archivo importa el apoyo sin llamar nada: no abre nada.
  const mudo = `import { abrir } from "./apoyo";\n${enTelefono("")}`;
  assert.deepEqual(faltan(["a/"], { "apoyo.ts": apoyo, "a.spec.ts": mudo }), ["/a"]);
});

test("el ancho de teléfono vale solo donde está puesto", () => {
  const abre = (recorrido) => revisar(["a/"], { "a.spec.ts": recorrido });
  const falta = ["apps/web/src/app/a/page.tsx:1: ningún recorrido abre `/a` en ancho de teléfono"];
  const visita = prueba('await page.goto("/a");');
  const bloque = (...dentro) => ['test.describe("t", () => {', ...dentro, "});"].join("\n");
  assert.deepEqual(abre(bloque(TELEFONO, visita)), []);
  assert.deepEqual(abre(`${bloque(TELEFONO)}\n${visita}`), falta);
  assert.deepEqual(
    abre(visita.replace("await", "await page.setViewportSize({ width: 375 });\nawait")),
    [],
  );
  const vuelve = prueba(
    "await page.setViewportSize({ width: 375, height: 700 });",
    "await page.setViewportSize({ width: 1280, height: 800 });",
    'await page.goto("/a");',
  );
  assert.deepEqual(abre(vuelve), falta);
  assert.deepEqual(abre(`${TELEFONO.replace("390", "1024")}\n${visita}`), falta);
});

test("las excepciones callan lo suyo; las de más o ya cubiertas dan rojo con su línea", () => {
  const recorridos = { "a.spec.ts": prueba('await page.goto("/a");') };
  const lista = (sinRecorrido, sinTelefono) =>
    JSON.stringify({ sinRecorrido, sinTelefono }, null, 2);
  assert.deepEqual(revisar(["a/", "b/"], recorridos, lista({ "/b": "r" }, { "/a": "r" })), []);
  assert.deepEqual(revisar(["a/"], recorridos, lista({ "/a": "r" }, { "/a": "r" })), [
    `${LISTA}:3: \`/a\` ya tiene recorrido: quítala de sinRecorrido`,
  ]);
  assert.match(
    revisar(["a/"], recorridos, lista({ "/no": "r" }, { "/a": "r" }))[0],
    /sin-recorrido\.json:3: `\/no` no es ninguna pantalla/,
  );
  // Estar sin teléfono no excusa de no tener ningún recorrido.
  assert.match(revisar(["a/", "b/"], recorridos, lista({}, { "/a": "r", "/b": "r" }))[0], /`\/b`$/);
});

test("una lista de excepciones que no se entiende o falta da rojo", () => {
  const recorridos = { "a.spec.ts": enTelefono('await page.goto("/a");') };
  assert.match(revisar(["a/"], recorridos, "{")[0], /sin-recorrido\.json:1: no es JSON/);
  for (const mala of ["[]", "{}", '{"sinRecorrido":{},"sinTelefono":{"/a":""}}']) {
    assert.match(
      revisar(["a/"], recorridos, mala)[0],
      /sin-recorrido\.json:1: tiene que ser/,
      mala,
    );
  }
  assert.match(revisar(["a/"], recorridos, null)[0], /no se pudo leer: ENOENT/);
});

test("lo que no se puede leer nunca sale verde", () => {
  const bien = enTelefono('await page.goto("/a");');
  assert.match(revisar([], { "a.spec.ts": bien })[0], /no se encontró ninguna pantalla/);
  assert.match(revisar(["a/"], { "apoyo.ts": "" })[0], /no se encontró ningún recorrido/);
  assert.match(revisarRecorridos(repo([], {}, null)).problemas[0], /no se pudo leer/);
  // Un recorrido que es una carpeta no se lee tampoco como root.
  assert.match(revisar(["a/"], { "a.spec.ts/x": "" })[0], /no se pudo leer: EISDIR/);
  assert.deepEqual(revisar(["a/"], { "a.spec.ts": `${bien}\n{` }), [
    "apps/web/e2e/a.spec.ts:1: no se puede leer: sus llaves y paréntesis no calzan",
  ]);
  const variable = `test.use({ viewport: { width: ANCHO } });\n${bien}`;
  assert.deepEqual(revisar(["a/"], { "a.spec.ts": `${variable}`, "b.spec.ts": bien }), [
    "apps/web/e2e/a.spec.ts:1: el ancho de la ventana no es un número escrito",
  ]);
  const aparato = `test.use({ ...devices["Uno"] });\n${bien}`;
  assert.match(
    revisar(["a/"], { "a.spec.ts": aparato, "b.spec.ts": bien })[0],
    /a\.spec\.ts:1: `test\.use` con un aparato/,
  );
});

test("las llaves dentro de cadenas, plantillas y expresiones no cuentan", () => {
  const texto = `const a = "}"; const b = \`{${D}{x ? "{" : \`}\`}\`; const c = /[{]/;`;
  const tapado = soloCodigo(texto);
  assert.equal(tapado.length, texto.length);
  assert.equal(/[{}]/.test(tapado), false);
});

test("el guion sale con 1 y nombra la pantalla; en verde dice cuánto miró", () => {
  const mal = spawnSync(process.execPath, [SCRIPT], {
    cwd: repo(["a/"], { "a.spec.ts": prueba("") }),
    encoding: "utf8",
  });
  assert.equal(mal.status, 1);
  assert.match(mal.stderr, /apps\/web\/src\/app\/a\/page\.tsx:1: ningún recorrido abre `\/a`/);
  const bien = spawnSync(process.execPath, [SCRIPT], { cwd: RAIZ, encoding: "utf8" });
  assert.equal(bien.status, 0);
  assert.match(bien.stdout, /pantallas y \d+ recorridos/);
});
