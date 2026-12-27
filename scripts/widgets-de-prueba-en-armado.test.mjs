// El buscador de widgets de prueba en un armado (ADR 0166), sobre armados inventados: encuentra
// cada rastro plantado y no pasa en verde con una carpeta que no es un armado.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  findTestWidgets,
  TEST_WIDGET_MARK,
  testWidgetMarks,
} from "./widgets-de-prueba-en-armado.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MARKS = [TEST_WIDGET_MARK, "x-ana-prueba"];

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** Un armado inventado con estos archivos, más un trozo limpio. */
function build(files) {
  const root = mkdtempSync(join(tmpdir(), "armado-"));
  roots.push(root);
  const all = { "static/chunks/limpio.js": "console.log(1);\n", ...files };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

test("un armado limpio no tiene nada que decir", () => {
  const { files, found } = findTestWidgets(
    build({ "server/app/page.js": "export {};\n", "cache/turbopack/viejo.sst": TEST_WIDGET_MARK }),
    MARKS,
  );
  assert.equal(files, 2);
  assert.deepEqual(found, []);
});

test("encuentra la marca en un trozo, el tipo en el mapa de cargas y la carpeta en una traza", () => {
  const root = build({
    "static/chunks/widget.js": `throw new Error("${TEST_WIDGET_MARK}rota");`,
    "static/chunks/mapa.js": 'const m={"x-ana-prueba":()=>import("./w.js")};',
    "server/app/route.js.nft.json":
      '{"files":["../../../../packages/widget-x-ana-prueba/src/index.ts"]}',
  });
  assert.deepEqual(findTestWidgets(root, MARKS).found, [
    { file: "server/app/route.js.nft.json", marks: ["x-ana-prueba"] },
    { file: "static/chunks/mapa.js", marks: ["x-ana-prueba"] },
    { file: "static/chunks/widget.js", marks: [TEST_WIDGET_MARK] },
  ]);
});

test("un paquete copiado o enlazado en node_modules cuenta por su nombre", () => {
  const root = build({ "node_modules/@mixto/widget-x-ana-prueba/package.json": "{}" });
  mkdirSync(join(root, "otro"));
  symlinkSync(join(root, "otro"), join(root, "node_modules", "@mixto", "x-ana-prueba-enlace"));
  assert.deepEqual(
    findTestWidgets(root, MARKS).found.map((f) => f.file),
    [
      "node_modules/@mixto/widget-x-ana-prueba/package.json",
      "node_modules/@mixto/x-ana-prueba-enlace",
    ],
  );
});

test("una carpeta que no existe o que no es un armado no pasa en verde", () => {
  assert.throws(
    () => findTestWidgets(join(tmpdir(), "no-existe-este-armado"), MARKS),
    /No se pudo leer/,
  );
  const vacio = mkdtempSync(join(tmpdir(), "armado-vacio-"));
  roots.push(vacio);
  writeFileSync(join(vacio, "notas.txt"), "nada\n");
  assert.throws(() => findTestWidgets(vacio, MARKS), /no parece un armado de la app/);
});

test("las marcas salen de los widgets de prueba del repo", () => {
  const marks = testWidgetMarks(ROOT);
  assert.equal(marks[0], TEST_WIDGET_MARK);
  assert.ok(marks.includes("x-mixto-prueba-rota"));
  assert.ok(marks.includes("x-mixto-prueba-valor"));
  assert.ok(marks.includes("x-mixto-prueba-imagen"));
});

test("la red de imágenes de los recorridos lleva la marca: si un armado la trae, se encuentra (ADR 0212)", () => {
  // El arnés no es parte de la app (`apps/web/e2e/`); su marca empieza como la de los widgets de
  // prueba, así que la misma revisión del armado normal lo encuentra si alguien lo importa.
  const harness = readFileSync(join(ROOT, "apps/web/e2e/origen-de-imagenes.ts"), "utf8");
  const mark = /TEST_IMAGE_ORIGIN_MARK = "([^"]+)"/.exec(harness)?.[1];
  assert.ok(mark?.startsWith(TEST_WIDGET_MARK), `la marca del arnés es ${mark}`);
  assert.ok(harness.includes("holder.__mixtoImageNetwork = network"));
  const root = build({ "server/chunks/red.js": `const m="${mark}: otro no es el origen";` });
  assert.deepEqual(findTestWidgets(root, testWidgetMarks(ROOT)).found, [
    { file: "server/chunks/red.js", marks: [TEST_WIDGET_MARK] },
  ]);
});

test("solo se salta la caché del empaquetador, no otra carpeta que se llame cache", () => {
  const root = build({ "standalone/cache/x.js": "x-ana-prueba" });
  assert.deepEqual(
    findTestWidgets(root, MARKS).found.map((f) => f.file),
    ["standalone/cache/x.js"],
  );
});
