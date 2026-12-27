/** De qué depende la cifra de una medida, también si es una fórmula (ADR 0239 y 0250). */
import { describe, expect, it } from "vitest";
import { type DataModel, emptyDataModel, validateDataModel } from "./data-model";
import { dataModelMeasureBasis, dataModelMeasureTables } from "./data-model-versions";
import { parseFormula } from "./formula/text";

const id = (n: number) => `0190dddd-0000-7000-8000-${String(n).padStart(12, "0")}`;
const TABLES = ["ventas", "locales", "arriendos", "metas", "tasas", "apartes"];

const formula = (text: string, more: Record<string, unknown> = {}) => {
  const parsed = parseFormula(text, { kind: "model" });
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return { value: { kind: "formula", formula: parsed.formula, ...more } };
};
const total = (table: string, column: string) => ({
  table,
  value: { kind: "aggregate", agg: "sum", column },
});
const relation = (from: string, to: string, column: string) => ({
  from,
  to,
  on: [{ from: column, to: column }],
  cardinality: "many_to_one",
  default: true,
});

const BASE = {
  schemaVersion: 2,
  ...emptyDataModel(),
  tables: Object.fromEntries(TABLES.map((name, i) => [name, { datasetId: id(i), kind: "rows" }])),
  relations: {
    ventas_local: relation("ventas", "locales", "local"),
    arriendos_local: relation("arriendos", "locales", "local"),
  },
  dimensions: { zona: { table: "locales", column: "zona" } },
  rates: {
    table: "tasas",
    dateColumn: "dia",
    dateKind: "local",
    currencyColumn: "moneda",
    valueColumn: "valor",
    baseCurrency: "QAA",
    maxAgeDays: 7,
  },
  measures: {
    venta: total("ventas", "neto"),
    arriendo: total("arriendos", "monto"),
    otra: total("apartes", "monto"),
    filas: { table: "ventas", value: { kind: "aggregate", agg: "count_rows" } },
    margen: formula("[venta] - [arriendo]"),
    tasa_margen: formula("[margen] / SUM([ventas].[neto])"),
    parte: formula("[venta] / TOTAL([venta], [zona])"),
    con_moneda: formula("SUM([metas].[monto])", {
      currency: { kind: "column", columns: [{ table: "locales", column: "moneda" }] },
    }),
  },
};

function read(changes: Record<string, unknown> = {}): DataModel {
  const checked = validateDataModel({ ...BASE, ...changes });
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return checked.model;
}
const withMeasures = (changes: Record<string, unknown>) =>
  read({ measures: { ...BASE.measures, ...changes } });
const model = read();

describe("las tablas de las que depende una medida", () => {
  it.each([
    ["venta", ["locales", "tasas", "ventas"]],
    ["filas", ["locales", "ventas"]],
    // Las de cada medida que usa, también a través de otra fórmula.
    ["margen", ["arriendos", "locales", "tasas", "ventas"]],
    ["tasa_margen", ["arriendos", "locales", "tasas", "ventas"]],
    // La tabla de donde sale la moneda, aunque la fórmula no la nombre.
    ["con_moneda", ["locales", "metas", "tasas"]],
  ])("%s", (name, tables) => {
    expect(dataModelMeasureTables(model, name)).toEqual(tables);
  });

  it("una medida que no está no depende de nada", () => {
    expect(dataModelMeasureTables(model, "nada")).toBeNull();
    expect(dataModelMeasureBasis(model, "nada")).toBeNull();
    // Un nombre que todo objeto trae no es una medida.
    expect(dataModelMeasureTables(model, "constructor")).toBeNull();
  });
});

describe("cuándo una medida pasa a calcular otra cosa", () => {
  const basis = (one: DataModel, name: string) => dataModelMeasureBasis(one, name);

  it("cuando cambia una medida que usa, aunque sea a través de otra", () => {
    const changed = withMeasures({ arriendo: total("arriendos", "monto_final") });
    for (const name of ["arriendo", "margen", "tasa_margen"]) {
      expect(basis(changed, name)).not.toEqual(basis(model, name));
    }
    for (const name of ["venta", "parte", "otra"]) {
      expect(basis(changed, name)).toEqual(basis(model, name));
    }
  });

  it("cuando cambia la columna de un corte de TOTAL", () => {
    const changed = read({ dimensions: { zona: { table: "locales", column: "region" } } });
    expect(basis(changed, "parte")).not.toEqual(basis(model, "parte"));
    expect(basis(changed, "margen")).toEqual(basis(model, "margen"));
  });

  it("cuando cambian las tasas, y un conteo no", () => {
    const changed = read({ rates: { ...BASE.rates, dateUsed: "asked" } });
    expect(basis(changed, "margen")).not.toEqual(basis(model, "margen"));
    expect(basis(changed, "filas")).toEqual(basis(model, "filas"));
  });

  it("pasar de la versión 1 a la 2 no la cambia", () => {
    const { venta, arriendo, otra, filas } = BASE.measures;
    const measures = { venta, arriendo, otra, filas };
    const [old, now] = [1, 2].map((schemaVersion) => read({ schemaVersion, measures }));
    if (!old || !now) throw new Error("no models");
    for (const name of Object.keys(measures)) expect(basis(old, name)).toEqual(basis(now, name));
  });
});
