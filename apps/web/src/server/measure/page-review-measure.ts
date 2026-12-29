/**
 * How long the check of the references of a page takes (ADR 0177, «Cost, measured»). It is not a
 * test: a time depends on the machine. It is run by hand, from the root:
 *
 * pnpm exec tsx apps/web/src/server/measure/page-review-measure.ts
 *
 * The pages are invented and stay within the document caps. The columns go from 8 to the cap of a
 * dataset.
 *
 * It gives two figures: the whole check done here (`total`, what in the app is split between a
 * thread and the process) and what of it stays in the process thread (`en el proceso`): what does
 * not look at data, assembling the work, weighing it, the two copies between threads and the final
 * crossing.
 */
import { serialize } from "node:v8";
import {
  DATASET_MAX_COLUMNS,
  type DatasetColumnType,
  PAGE_MAX_BYTES,
  plainColumn,
  uuidv7,
  validatePage,
} from "@mixto/core";
import { createWidgetRegistry } from "@mixto/widgets";
import {
  assembleReferences,
  checkPageOutline,
  checkPageReferences,
  checkWidgetData,
  type PageFacts,
  widgetDataTasks,
} from "../page-references";

const RUNS = 5;
/** The check asks for a currency and these pages have no amounts: it makes no difference which. */
const [ANY_CURRENCY = ""] = Intl.supportedValuesOf("currency");
const ID = uuidv7();
const names = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);
const many = <T>(n: number, make: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => make(i));

interface Scenario {
  readonly label: string;
  readonly widgets: number;
  readonly extras: number;
  readonly type: DatasetColumnType;
  readonly result: Record<string, unknown>;
  /** The columns of another type that make the case fail. */
  readonly odd?: Record<string, DatasetColumnType>;
  readonly variables?: (columns: number) => Record<string, unknown>;
}

/** 49 shares that serve; the last one divides by the text column. */
const failsAtTheLastCalculation = [
  ...many(49, (i) => ({ name: `k${i}`, op: "share", field: "c0" })),
  { name: "ultima", op: "ratio", numerator: "c0", denominator: "c1" },
];
const nineSorts = many(9, () => ({ field: "c0", direction: "asc" }));

const SCENARIOS: readonly Scenario[] = [
  {
    label: "corriente: 20 widgets con una suma",
    widgets: 20,
    extras: 0,
    type: "decimal",
    result: { shape: { measures: [{ name: "t", agg: "sum", field: "c0" }] }, slots: { s: ["t"] } },
  },
  {
    label: "200 widgets con 11 formas simples",
    widgets: 200,
    extras: 10,
    type: "decimal",
    result: { shape: {}, slots: { s: ["c0"] } },
  },
  {
    label: "2.200 formas ordenadas por una variable de campo",
    widgets: 200,
    extras: 10,
    type: "decimal",
    result: {
      shape: { sort: [{ field: { kind: "variable", name: "m" }, direction: "asc" }] },
      slots: {},
    },
    variables: (columns) => ({
      m: {
        type: "field",
        choices: names(Math.min(50, columns)).map((field) => ({ field })),
        default: "c0",
      },
    }),
  },
  {
    label: "220 formas con 50 filtros por variable de texto sobre datetime",
    widgets: 20,
    extras: 10,
    type: "datetime",
    result: {
      shape: {
        filters: many(50, () => ({
          field: "c0",
          op: "eq",
          value: { kind: "variable", name: "v" },
        })),
      },
      slots: {},
    },
    variables: () => ({ v: { type: "text", default: null } }),
  },
  {
    label: "220 formas que fallan en el calculado 50",
    odd: { c1: "text" },
    widgets: 20,
    extras: 10,
    type: "decimal",
    result: { shape: { calculated: failsAtTheLastCalculation }, slots: {} },
  },
  {
    label: "220 formas que fallan en el orden 10, tras 49 calculados",
    odd: { c2: "json" },
    widgets: 20,
    extras: 10,
    type: "decimal",
    result: {
      shape: {
        calculated: failsAtTheLastCalculation.slice(0, 49),
        sort: [...nineSorts, { field: "c2", direction: "asc" }],
      },
      slots: {},
    },
  },
];

function measure(scenario: Scenario, columns: number): string {
  const facts: PageFacts = {
    datasets: new Map([
      [
        ID,
        {
          published: {
            references: [],
            summaryOf: null,
            parameters: [],
            columns: names(columns).map((n) => plainColumn(n, scenario.odd?.[n] ?? scenario.type)),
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
  const box = (i: number) => ({ x: 0, y: i * 4, w: 12, h: 4 });
  const document = {
    schemaVersion: 1,
    title: "medida",
    datasets: { d: { id: ID } },
    variables: scenario.variables?.(columns) ?? {},
    widgets: many(scenario.widgets, (i) => ({
      id: `w${i}`,
      type: "x-medida",
      typeVersion: 1,
      layout: { phone: box(i), tablet: box(i), desktop: box(i) },
      options: {},
      data: {
        dataset: "d",
        params: {},
        ...scenario.result,
        ...(scenario.extras === 0
          ? {}
          : {
              extra: Object.fromEntries(many(scenario.extras, (k) => [`e${k}`, scenario.result])),
            }),
      },
    })),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(document)).length;
  if (bytes > PAGE_MAX_BYTES) throw new Error(`${scenario.label}: ${bytes} bytes`);
  const result = validatePage(document);
  if (!result.ok) throw new Error(`${scenario.label}: ${JSON.stringify(result.problems[0])}`);
  const registry = createWidgetRegistry();
  const times: number[] = [];
  let problems = 0;
  for (let run = 0; run < RUNS; run += 1) {
    const start = performance.now();
    problems = checkPageReferences(result.page, facts, registry).length;
    times.push(performance.now() - start);
  }
  const medianOf = (list: number[]) =>
    Math.round([...list].sort((a, b) => a - b)[Math.floor(RUNS / 2)] ?? 0);
  const median = medianOf(times);
  const page = result.page;
  const checks = new Map(
    widgetDataTasks(page, registry).map((task) => [task.index, checkWidgetData(page, facts, task)]),
  );
  const here: number[] = [];
  for (let run = 0; run < RUNS; run += 1) {
    const start = performance.now();
    const outline = checkPageOutline(page, facts);
    const job = { kind: "review", page, facts, widgets: widgetDataTasks(page, registry) };
    serialize(job);
    structuredClone(job);
    assembleReferences(outline, structuredClone(checks));
    here.push(performance.now() - start);
  }
  return `${scenario.label} | ${columns} columnas | ${bytes} bytes | ${problems} problemas | total ${median} ms | en el proceso ${medianOf(here)} ms`;
}

for (const columns of [8, DATASET_MAX_COLUMNS]) {
  for (const scenario of SCENARIOS) console.log(measure(scenario, columns));
}
