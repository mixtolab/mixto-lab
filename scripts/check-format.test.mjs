import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CHART_FORMAT_MODULE,
  EXCEPTIONS,
  FORMAT_MODULE,
  formatProblems,
  formatUses,
  productFiles,
} from "./check-format.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const uses = (text) => formatUses(text).map((found) => found.use);

test("el repo formatea solo con la función única", () => {
  const files = productFiles(root);
  assert.ok(files.some(([path]) => path === FORMAT_MODULE));
  assert.deepEqual(formatProblems(files), []);
});

test("cada excepción dice por qué", () => {
  for (const { why } of Object.values(EXCEPTIONS)) assert.ok(why.length > 20);
});

test("ve cada forma de formatear por su cuenta", () => {
  assert.deepEqual(uses('new Intl.NumberFormat("es").format(1)'), ["Intl.NumberFormat"]);
  assert.deepEqual(uses("new Intl\n.DurationFormat()"), ["Intl"]);
  assert.deepEqual(uses("const { NumberFormat } = Intl;"), ["Intl"]);
  assert.deepEqual(uses('Intl["NumberFormat"]'), ["Intl"]);
  assert.deepEqual(uses("Intl?.ListFormat"), ["Intl.ListFormat"]);
  assert.deepEqual(uses("value.toLocaleString()"), ["toLocaleString"]);
  assert.deepEqual(uses("date.toLocaleDateString(x) + n.toFixed(2)"), [
    "toLocaleDateString",
    "toFixed",
  ]);
  assert.deepEqual(uses("const format = useFormatter();"), ["useFormatter"]);
  assert.deepEqual(uses("await getFormatter()"), ["getFormatter"]);
});

test("deja pasar lo que no escribe valores, y los comentarios", () => {
  const harmless = [
    "const c: Intl.Collator = new Intl.Collator(locale);",
    'Intl.supportedValuesOf("currency");',
    "new Intl.Locale(tag)",
    "let o: Intl.NumberFormatOptions; let p: Intl.DateTimeFormatPart[];",
    "// Intl.NumberFormat en un comentario",
    "/**\n * useFormatter y toFixed en un bloque\n */",
    "const a = 1; /* toFixed */",
  ].join("\n");
  assert.deepEqual(uses(harmless), []);
});

test("el código después de un comentario se sigue mirando", () => {
  assert.deepEqual(formatUses("/* a\n b */\nx.toFixed(1)"), [{ line: 3, use: "toFixed" }]);
  assert.deepEqual(uses('const url = "https://x"; n.toFixed(1)'), ["toFixed"]);
});

test("un uso nuevo, una excepción sin uso y `node:` en la función son fallas", () => {
  const exceptions = { "packages/a/src/x.ts": { uses: ["toFixed"], why: "razón" } };
  const problems = formatProblems(
    [
      ["apps/web/src/y.tsx", "n.toFixed(1)"],
      ["packages/a/src/x.ts", "nada"],
      [FORMAT_MODULE, 'import { x } from "node:util";'],
    ],
    exceptions,
  );
  assert.deepEqual(problems, [
    `apps/web/src/y.tsx:1: toFixed formatea fuera de ${FORMAT_MODULE}`,
    `${FORMAT_MODULE}:1: la función de formato la carga el navegador`,
    "excepción sin uso: packages/a/src/x.ts, toFixed",
  ]);
});

test("las pruebas, sus ayudas y la galería quedan fuera", () => {
  const problems = formatProblems(
    [
      ["apps/web/src/a.test.ts", "n.toFixed(1)"],
      ["packages/db/src/testing/a.ts", "n.toFixed(1)"],
      ["apps/chart-gallery/src/page.ts", "n.toFixed(1)"],
    ],
    {},
  );
  assert.deepEqual(problems, []);
});

test("un formateador de gráfico escrito a mano es una falla fuera de la capa", () => {
  const written = [
    "axisLabel: { formatter: (v) => v },",
    'tooltip: { "valueFormatter": f },',
    "visualMap: { formatter(value) {",
    "dataZoom: [{ labelFormatter: '{value}' }],",
    "legend: { pageFormatter: p }, series: { itemNameFormatter: n }",
  ].join("\n");
  assert.deepEqual(uses(written), [
    "formatter",
    "valueFormatter",
    "formatter",
    "labelFormatter",
    "pageFormatter",
    "itemNameFormatter",
  ]);
  // Nombrar la función de otra manera, o llamarla, no es entregársela a la librería.
  assert.deepEqual(
    uses("const formatter = createFormatter(e); formatter.of(f); isoFormatter: 1"),
    [],
  );
  const problems = formatProblems(
    [
      ["apps/web/src/chart.tsx", "label: { formatter: f }"],
      [CHART_FORMAT_MODULE, "label: { formatter: f }"],
    ],
    {},
  );
  assert.deepEqual(problems, [
    `apps/web/src/chart.tsx:1: formatter formatea fuera de ${FORMAT_MODULE}`,
  ]);
});
