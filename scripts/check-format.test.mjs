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

test("the repo formats only with the single function", () => {
  const files = productFiles(root);
  assert.ok(files.some(([path]) => path === FORMAT_MODULE));
  assert.deepEqual(formatProblems(files), []);
});

test("each exception says why", () => {
  for (const { why } of Object.values(EXCEPTIONS)) assert.ok(why.length > 20);
});

test("it sees each way of formatting on one's own", () => {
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

test("it lets through what writes no values, and comments", () => {
  const harmless = [
    "const c: Intl.Collator = new Intl.Collator(locale);",
    'Intl.supportedValuesOf("currency");',
    "new Intl.Locale(tag)",
    "let o: Intl.NumberFormatOptions; let p: Intl.DateTimeFormatPart[];",
    "// Intl.NumberFormat in a comment",
    "/**\n * useFormatter and toFixed in a block\n */",
    "const a = 1; /* toFixed */",
  ].join("\n");
  assert.deepEqual(uses(harmless), []);
});

test("the code after a comment is still looked at", () => {
  assert.deepEqual(formatUses("/* a\n b */\nx.toFixed(1)"), [{ line: 3, use: "toFixed" }]);
  assert.deepEqual(uses('const url = "https://x"; n.toFixed(1)'), ["toFixed"]);
});

test("a new use, an unused exception and `node:` in the function are failures", () => {
  const exceptions = { "packages/a/src/x.ts": { uses: ["toFixed"], why: "reason" } };
  const problems = formatProblems(
    [
      ["apps/web/src/y.tsx", "n.toFixed(1)"],
      ["packages/a/src/x.ts", "nada"],
      [FORMAT_MODULE, 'import { x } from "node:util";'],
    ],
    exceptions,
  );
  assert.deepEqual(problems, [
    `apps/web/src/y.tsx:1: toFixed formats outside ${FORMAT_MODULE}`,
    `${FORMAT_MODULE}:1: the browser loads the format function`,
    "unused exception: packages/a/src/x.ts, toFixed",
  ]);
});

test("tests, their helpers and the gallery are left out", () => {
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

test("a chart formatter written by hand is a failure outside the layer", () => {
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
  // Naming the function another way, or calling it, is not handing it to the library.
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
    `apps/web/src/chart.tsx:1: formatter formats outside ${FORMAT_MODULE}`,
  ]);
});
