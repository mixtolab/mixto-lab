/** Which formulas are shown to whoever looks at a widget (ADR 0274, point 5). */
import { type FormulaNode, parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import { widgetFormulas } from "./widget-formulas";

const node = (text: string): FormulaNode => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(parsed.problem.reason);
  return parsed.formula;
};
const MARGIN = "(SUM([venta]) - SUM([costo])) / SUM([venta])";
const formula = (name: string, text: string) =>
  ({ name, op: "formula", formula: node(text) }) as const;

describe("las fórmulas que muestra un widget", () => {
  it("salen escritas como en el editor, sin repetir las que comparten sus formas", () => {
    const main = { slots: {}, shape: { calculated: [formula("margen", MARGIN)] } };
    const total = {
      slots: {},
      shape: { calculated: [formula("margen", MARGIN), formula("doble", "SUM([venta]) * 2")] },
    };
    expect(widgetFormulas([main, total])).toEqual([
      { field: "margen", text: MARGIN },
      { field: "doble", text: "SUM([venta]) * 2" },
    ]);
  });

  it("la que apagó quien armó la página no viaja, y las otras cuentas no son fórmulas", () => {
    const shape = {
      calculated: [
        { ...formula("margen", MARGIN), showFormula: false },
        { name: "parte", op: "share", field: "venta" } as const,
      ],
    };
    expect(widgetFormulas([{ slots: {}, shape }])).toEqual([]);
    expect(widgetFormulas([{ slots: {} }])).toEqual([]);
  });
});
