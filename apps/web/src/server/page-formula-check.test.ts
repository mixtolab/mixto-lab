/**
 * What publishing says about the formulas of a widget without a data model (ADR 0274): what is wrong and
 * where, according to the real columns of the dataset. The data is made up.
 */
import { type DatasetColumn, type DatasetDefinition, uuidv7, validatePage } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { mockRegistry } from "@mixto/widgets/testing";
import { describe, expect, it } from "vitest";
import { checkPageReferences, type PageFacts } from "./page-references";
import { FORMULA_REASONS } from "./page-shape-check";

const DATASET = uuidv7();
const BOX = { x: 0, y: 0, w: 12, h: 4 };

const column = (
  name: string,
  type: DatasetColumn["type"],
  settings: Partial<DatasetColumn> = {},
): DatasetColumn => ({
  name,
  type,
  role: ["integer", "decimal", "float"].includes(type) ? "measure" : "dimension",
  label: null,
  format: null,
  decimals: null,
  currency: null,
  unit: null,
  ...settings,
});
const definition: DatasetDefinition = {
  parameters: [],
  references: [],
  summaryOf: null,
  columns: [
    column("venta", "decimal", { format: "currency", currency: "XTS" }),
    column("flete", "decimal", { format: "currency", currency: "XQB" }),
    column("costo", "decimal", { format: "currency" }),
    column("kilos", "float", { format: "number", unit: "kg" }),
    column("tienda", "text"),
    column("fecha", "date"),
    column("doble", "integer"),
    column("doble", "integer"),
  ],
};

/** `[name]` is a field of the shape if it is in `fields`; if not, a column of the dataset. */
function text(source: string, fields: readonly string[] = []) {
  const isMeasure = (name: string) => fields.includes(name);
  const parsed = parseFormula(source, { kind: "dataset", isMeasure });
  if (!parsed.ok) throw new Error(`${source}: ${JSON.stringify(parsed.problem)}`);
  return parsed.formula;
}
const field = (name: string, source: string, fields?: readonly string[]) => ({
  name,
  op: "formula",
  formula: text(source, fields),
});

function problemsOf(shape: Record<string, unknown>, options: { currency?: string } = {}) {
  const facts: PageFacts = {
    datasets: new Map([[DATASET, { published: definition }]]),
    groups: new Set(),
    pages: new Map(),
    comparisonRules: new Map(),
    models: new Map(),
    settings: { locale: "es", timezone: "UTC", currency: options.currency ?? "XTS" },
  };
  const page = validatePage({
    schemaVersion: 3,
    title: "Ventas",
    datasets: { ventas: { id: DATASET } },
    models: {},
    variables: { meta: { type: "number", default: null }, dia: { type: "date", default: null } },
    widgets: [
      {
        id: "w1",
        type: "x-prueba-formula",
        typeVersion: 1,
        layout: { phone: BOX, tablet: BOX, desktop: BOX },
        options: {},
        data: { dataset: "ventas", params: {}, shape, slots: { y: ["cifra"] } },
      },
    ],
  });
  if (!page.ok) throw new Error(JSON.stringify(page.problems));
  return checkPageReferences(page.page, facts, mockRegistry());
}
const at = "/widgets/0/data/shape/calculated";

describe("al publicar una página con fórmulas", () => {
  it("una que se puede calcular no tiene problemas", () => {
    expect(
      problemsOf({
        groupBy: ["tienda"],
        measures: [{ name: "vendido", agg: "sum", field: "venta" }],
        calculated: [
          field("margen", "([vendido] - SUM([costo])) / [vendido]", ["vendido"]),
          field("cifra", "[margen] * @meta + COUNTROWS([fecha] >= @dia)", ["margen"]),
        ],
      }),
    ).toEqual([]);
    expect(problemsOf({ calculated: [field("cifra", "[venta] / [kilos]")] })).toEqual([]);
  });

  it("dice en qué parte de la fórmula está la columna que falta o que viene dos veces", () => {
    const shape = {
      groupBy: ["tienda"],
      calculated: [field("cifra", "SUM([ventas]) + SUM([doble])")],
    };
    expect(problemsOf(shape)).toEqual([
      {
        path: `${at}/0/formula/args/0/args/0`,
        reason: "unknown_column",
        params: { name: "ventas" },
      },
      {
        path: `${at}/0/formula/args/1/args/0`,
        reason: "ambiguous_column",
        params: { name: "doble" },
      },
    ]);
  });

  it("no deja sumar dos monedas, y la del monto que no dice la suya es la del espacio", () => {
    const wrong = (formula: string, currency?: string) =>
      problemsOf(
        { groupBy: ["tienda"], calculated: [field("cifra", formula)] },
        currency === undefined ? {} : { currency },
      );
    const mixed = [
      { path: `${at}/0/formula`, reason: "formula_mixed_units", params: { name: "cifra" } },
    ];
    expect(wrong("SUM([venta]) + SUM([flete])")).toEqual(mixed);
    expect(wrong("SUM([venta]) + SUM([costo])")).toEqual([]);
    expect(wrong("SUM([venta]) + SUM([costo])", "XQB")).toEqual(mixed);
  });

  it.each([
    ["[venta] / SUM([costo])", "formula_mixed_levels"],
    ["[venta]", "formula_wrong_level"],
    ["SUM([tienda])", "formula_wrong_type"],
    ["ROUND(SUM([venta]), SUM([kilos]))", "formula_not_constant"],
    ['SUM(DATEDIFF([fecha], [fecha], "siglo"))', "formula_not_allowed"],
    ["SUM(SUM([venta]))", "formula_nested_summary"],
  ])("agrupando, %s sale como %s", (formula, reason) => {
    const shape = { groupBy: ["tienda"], calculated: [field("cifra", formula)] };
    expect(problemsOf(shape)).toEqual([
      { path: `${at}/0/formula`, reason, params: { name: "cifra" } },
    ]);
    expect(FORMULA_REASONS).toContain(reason);
  });

  it("culpa a la fórmula que falla, no a la que la usa", () => {
    const shape = {
      groupBy: ["tienda"],
      calculated: [
        field("base", "SUM([venta])"),
        field("mala", "SUM([tienda])"),
        field("cifra", "[base] / [mala]", ["base", "mala"]),
      ],
    };
    expect(problemsOf(shape)).toEqual([
      { path: `${at}/1/formula`, reason: "formula_wrong_type", params: { name: "mala" } },
    ]);
  });
});
