import { plainColumn } from "@mixto/core";
import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import { problemOf } from "./assist";
import { modelFormulaCheck } from "./model-check";

const VENTAS = "0a1b2c3d-0000-4000-8000-000000000011";
const METAS = "0a1b2c3d-0000-4000-8000-000000000012";

const model: DataModel = {
  ...emptyDataModel(),
  tables: {
    ventas: { datasetId: VENTAS, kind: "rows" },
    metas: { datasetId: METAS, kind: "rows" },
  },
  measures: {
    venta: {
      label: "Venta",
      table: "ventas",
      value: { kind: "aggregate", agg: "sum", column: "monto" },
    },
  },
};
const datasets = [
  {
    id: VENTAS,
    name: "Ventas",
    columns: [plainColumn("monto", "decimal"), plainColumn("zona", "text")],
    parameters: [],
  },
  { id: METAS, name: "Metas", columns: [plainColumn("meta", "decimal")], parameters: [] },
];

const naming = { kind: "model" } as const;
const check = modelFormulaCheck(model, "margen", undefined, datasets, null);

describe("la revisión de una métrica mientras se escribe", () => {
  it("una fórmula que el modelo acepta no tiene problema", () => {
    expect(problemOf("[venta] / SUM([ventas].[monto])", naming, check)).toBeNull();
  });

  it("una columna que la tabla no tiene se marca donde está escrita", () => {
    const text = "[venta] / SUM([ventas].[costo])";
    const problem = problemOf(text, naming, check);
    expect(problem?.reason).toBe("unknown_column");
    expect(text.slice(problem?.from, problem?.to)).toBe("[ventas].[costo]");
  });

  it("una métrica que no existe, también", () => {
    const text = "[venta] - [presupuesto]";
    const problem = problemOf(text, naming, check);
    expect(problem?.reason).toBe("unknown_name");
    expect(text.slice(problem?.from, problem?.to)).toBe("[presupuesto]");
  });

  it("un tipo que no sirve: sumar un texto", () => {
    const text = "SUM([ventas].[zona])";
    const problem = problemOf(text, naming, check);
    expect(problem).not.toBeNull();
    expect(problem?.reason).not.toBe("syntax");
  });

  it("solo dice lo de su fórmula, no lo de otras partes del modelo", () => {
    const broken: DataModel = {
      ...model,
      measures: {
        ...model.measures,
        mala: {
          label: "Mala",
          table: "ventas",
          value: { kind: "aggregate", agg: "sum", column: "nada" },
        },
      },
    };
    const own = modelFormulaCheck(broken, "margen", undefined, datasets, null);
    expect(problemOf("[venta] * 2", naming, own)).toBeNull();
  });
});
