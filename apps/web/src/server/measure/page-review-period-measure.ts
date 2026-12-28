/**
 * Cuánto tarda la revisión de una página que compara contra otro período (ADR 0177, «Cambios de la
 * revisión»). No es una prueba: un tiempo depende de la máquina. Se corre a mano, desde la raíz:
 *
 *   pnpm exec tsx apps/web/src/server/measure/page-review-period-measure.ts pesado
 *   pnpm exec tsx apps/web/src/server/measure/page-review-period-measure.ts plano
 *   pnpm exec tsx apps/web/src/server/measure/page-review-period-measure.ts liviano
 *
 * Da el total de la revisión (lo que en la app corre en un hilo) y la parte más larga: un widget
 * con sus resultados extra, que es lo que el hilo hace sin devolver el turno. Las páginas son
 * inventadas, tienen 1.000 columnas y quedan dentro de los topes del documento.
 */
import {
  DATASET_MAX_COLUMNS,
  PAGE_MAX_BYTES,
  PAGE_MAX_EXTRA_RESULTS,
  PAGE_MAX_WIDGETS,
  plainColumn,
  uuidv7,
  validatePage,
} from "@mixto/core";
import { createWidgetRegistry } from "@mixto/widgets";
import {
  checkPageReferences,
  checkWidgetData,
  type PageFacts,
  widgetDataTasks,
} from "../page-references";

/** La revisión pide una moneda y estas páginas no tienen montos: da lo mismo cuál. */
const [ANY_CURRENCY = ""] = Intl.supportedValuesOf("currency");
const ID = uuidv7();
const many = <T>(n: number, make: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => make(i));

// c1 es la fecha del rango; c2, el texto que filtran las variables; las demás, números.
const columns = many(DATASET_MAX_COLUMNS, (i) =>
  plainColumn(`c${i}`, i === 1 ? "date" : i === 2 ? "text" : "decimal"),
);
const facts: PageFacts = {
  datasets: new Map([
    [
      ID,
      {
        published: {
          columns,
          references: [],
          summaryOf: null,
          parameters: [
            {
              name: "periodo",
              label: null,
              required: false,
              type: "date_range",
              default: { kind: "relative", preset: "this_month", days: null, previous: false },
              validation: { maxDays: null },
              column: "c1",
            },
          ],
        },
      },
    ],
  ]),
  groups: new Set(),
  pages: new Map(),
  comparisonRules: new Map(),
  models: new Map(),
  settings: { locale: "es", timezone: "UTC", currency: ANY_CURRENCY },
};

const mode = process.argv[2] ?? "pesado";
const byChoice = { field: { kind: "variable", name: "f" }, direction: "asc" };
const compare = { against: { kind: "previous_period" } };
const filters = many(50, () => ({ field: "c2", op: "eq", value: { kind: "variable", name: "t" } }));
const result =
  mode === "liviano"
    ? { shape: { sort: [byChoice] }, slots: { s: [{ kind: "variable", name: "f" }] }, compare }
    : mode === "pesado"
      ? {
          shape: {
            filters,
            groupBy: ["c1"],
            measures: many(50, (i) => ({ name: `m${i}`, agg: "sum", field: `c${i + 3}` })),
            calculated: many(50, (i) => ({ name: `k${i}`, op: "share", field: `m${i}` })),
            sort: many(10, () => byChoice),
          },
          slots: { s: [{ kind: "variable", name: "f" }] },
          compare,
        }
      : {
          shape: {
            filters,
            calculated: many(50, (i) => ({ name: `k${i}`, op: "share", field: `c${i + 3}` })),
            sort: many(10, () => byChoice),
          },
          slots: { s: [{ kind: "variable", name: "f" }] },
          compare,
        };
const choices = many(50, (i) => ({ field: mode === "pesado" ? `m${i}` : `c${i + 3}` }));
const box = (i: number) => ({ x: 0, y: i * 4, w: 12, h: 4 });
const documentOf = (widgets: number) => ({
  schemaVersion: 1,
  title: "medida",
  datasets: { d: { id: ID } },
  variables: {
    f: { type: "field", choices, default: choices[0]?.field },
    t: { type: "text", default: null },
  },
  widgets: many(widgets, (i) => ({
    id: `w${i}`,
    type: "x-medida",
    typeVersion: 1,
    layout: { phone: box(i), tablet: box(i), desktop: box(i) },
    options: {},
    data: {
      dataset: "d",
      params: {},
      ...result,
      extra: Object.fromEntries(many(PAGE_MAX_EXTRA_RESULTS, (k) => [`e${k}`, result])),
    },
  })),
});
const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

// Tantos widgets como quepan en el documento.
let most = 1;
while (most < PAGE_MAX_WIDGETS && bytesOf(documentOf(most + 1)) <= PAGE_MAX_BYTES) most += 1;
const registry = createWidgetRegistry();
for (const widgets of [1, most]) {
  const document = documentOf(widgets);
  const valid = validatePage(document);
  if (!valid.ok) throw new Error(JSON.stringify(valid.problems.slice(0, 3)));
  const start = performance.now();
  const problems = checkPageReferences(valid.page, facts, registry).length;
  const total = performance.now() - start;
  let part = 0;
  for (const task of widgetDataTasks(valid.page, registry).slice(0, 2)) {
    const begin = performance.now();
    checkWidgetData(valid.page, facts, task);
    part = Math.max(part, performance.now() - begin);
  }
  console.log(
    `${mode} | ${widgets} widgets | ${bytesOf(document)} bytes | ${problems} problemas | total ${Math.round(total)} ms | parte ${Math.round(part)} ms`,
  );
}
