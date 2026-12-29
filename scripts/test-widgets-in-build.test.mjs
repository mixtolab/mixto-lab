// The finder of test widgets in a build (ADR 0166), on made-up builds: it finds
// each planted trace and does not pass green with a folder that is not a build.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { findTestWidgets, TEST_WIDGET_MARK, testWidgetMarks } from "./test-widgets-in-build.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MARKS = [TEST_WIDGET_MARK, "x-ana-probe"];

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A made-up build with these files, plus a clean chunk. */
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

test("a clean build has nothing to say", () => {
  const { files, found } = findTestWidgets(
    build({ "server/app/page.js": "export {};\n", "cache/turbopack/viejo.sst": TEST_WIDGET_MARK }),
    MARKS,
  );
  assert.equal(files, 2);
  assert.deepEqual(found, []);
});

test("finds the mark in a chunk, the type in the load map and the folder in a trace", () => {
  const root = build({
    "static/chunks/widget.js": `throw new Error("${TEST_WIDGET_MARK}rota");`,
    "static/chunks/map.js": 'const m={"x-ana-probe":()=>import("./w.js")};',
    "server/app/route.js.nft.json":
      '{"files":["../../../../packages/widget-x-ana-probe/src/index.ts"]}',
  });
  assert.deepEqual(findTestWidgets(root, MARKS).found, [
    { file: "server/app/route.js.nft.json", marks: ["x-ana-probe"] },
    { file: "static/chunks/map.js", marks: ["x-ana-probe"] },
    { file: "static/chunks/widget.js", marks: [TEST_WIDGET_MARK] },
  ]);
});

test("a package copied or linked into node_modules counts by its name", () => {
  const root = build({ "node_modules/@mixto/widget-x-ana-probe/package.json": "{}" });
  mkdirSync(join(root, "otro"));
  symlinkSync(join(root, "otro"), join(root, "node_modules", "@mixto", "x-ana-probe-enlace"));
  assert.deepEqual(
    findTestWidgets(root, MARKS).found.map((f) => f.file),
    [
      "node_modules/@mixto/widget-x-ana-probe/package.json",
      "node_modules/@mixto/x-ana-probe-enlace",
    ],
  );
});

test("a folder that does not exist or is not a build does not pass green", () => {
  assert.throws(
    () => findTestWidgets(join(tmpdir(), "no-existe-este-armado"), MARKS),
    /could not be read/,
  );
  const emptyValue = mkdtempSync(join(tmpdir(), "armado-vacio-"));
  roots.push(emptyValue);
  writeFileSync(join(emptyValue, "notas.txt"), "nada\n");
  assert.throws(() => findTestWidgets(emptyValue, MARKS), /does not look like a build of the app/);
});

test("the marks come from the repo's test widgets", () => {
  const marks = testWidgetMarks(ROOT);
  assert.equal(marks[0], TEST_WIDGET_MARK);
  assert.ok(marks.includes("x-mixto-prueba-rota"));
  assert.ok(marks.includes("x-mixto-prueba-valor"));
  assert.ok(marks.includes("x-mixto-prueba-imagen"));
});

test("the walks' image network carries the mark: if a build brings it, it is found (ADR 0212)", () => {
  // The harness is not part of the app (`apps/web/e2e/`); its mark starts like that of the test
  // widgets, so the same check of the normal build finds it if someone imports it.
  const harness = readFileSync(join(ROOT, "apps/web/e2e/origen-de-imagenes.ts"), "utf8");
  const mark = /TEST_IMAGE_ORIGIN_MARK = "([^"]+)"/.exec(harness)?.[1];
  assert.ok(mark?.startsWith(TEST_WIDGET_MARK), `the harness mark is ${mark}`);
  assert.ok(harness.includes("holder.__mixtoImageNetwork = network"));
  const root = build({ "server/chunks/red.js": `const m="${mark}: another is not the origin";` });
  assert.deepEqual(findTestWidgets(root, testWidgetMarks(ROOT)).found, [
    { file: "server/chunks/red.js", marks: [TEST_WIDGET_MARK] },
  ]);
});

test("only the bundler's cache is skipped, not another folder named cache", () => {
  const root = build({ "standalone/cache/x.js": "x-ana-probe" });
  assert.deepEqual(
    findTestWidgets(root, MARKS).found.map((f) => f.file),
    ["standalone/cache/x.js"],
  );
});
