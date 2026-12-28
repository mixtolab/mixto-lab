/**
 * Los totales exactos que contesta la fuente para las fórmulas de un widget (ADR 0274), con una fuente de
 * mentira que dice cuántos decimales promete. Contra las bases de verdad se prueba en la app
 * (`query-pushdown-mysql.test.ts`), y todas ellas prometen lo mismo.
 */
import type { CommonType } from "@mixto/connectors";
import { parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import { type ShapeContext, type ShapeRequest, shapeResult } from "./shape";
import { shapeInSource } from "./source-shape";

const CONTEXT: ShapeContext = {
  timezone: "UTC",
  locale: "es",
  variables: {},
  formulas: {
    today: "2031-03-31",
    weekStart: 1,
    columns: { venta: { magnitude: null } },
    variables: {},
  },
};

/** Lo que muestra el widget si la fuente contesta esos totales, uno por tienda. */
async function shown(type: CommonType, exactDecimals: number | undefined, totals: string[]) {
  const parsed = parseFormula("SUM([venta])", { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(parsed.problem.reason);
  const request: ShapeRequest = {
    shape: {
      groupBy: ["tienda"],
      calculated: [{ name: "vendido", op: "formula", formula: parsed.formula }],
      sort: [{ field: "tienda", direction: "asc" }],
    },
    slots: { y: ["vendido"] },
  };
  const prepared = await shapeInSource({
    columns: [
      { name: "tienda", type: "text" },
      { name: "venta", type },
    ],
    datetimeKinds: {},
    request,
    context: CONTEXT,
    run: async () => ({
      rows: totals.map((total, at) => [`t${at}`, total]),
      truncated: false,
      exactDecimals,
    }),
    shape: async (input, asked) => shapeResult(input, asked, CONTEXT),
  });
  return shapeResult(prepared.input, prepared.request, CONTEXT).rows.map(([value]) => value);
}

describe("los ceros con que la fuente rellena un total exacto", () => {
  it.each<[string, number | undefined, string[], string[]]>([
    ["llega con los que promete", 4, ["1200.0000", "30.5000", "0.0000"], ["1200", "30.5", "0"]],
    ["llega con más de los que promete", 2, ["1200.0000", "30.5000"], ["1200", "30.5"]],
    ["llega con menos: son de la columna", 4, ["1200.00", "30.50"], ["1200.00", "30.50"]],
    ["llega sin decimales", 4, ["1200", "30", "0"], ["1200", "30", "0"]],
    ["la fuente promete cero decimales", 0, ["1200", "30", "0"], ["1200", "30", "0"]],
    ["la fuente no promete nada", undefined, ["1200.00", "30", "0"], ["1200.00", "30", "0"]],
  ])("%s", async (_, promised, totals, expected) => {
    expect(await shown("decimal", promised, totals)).toEqual(expected);
  });

  it.each([0, 4])("un entero sigue entero, con %i decimales prometidos", async (promised) => {
    const zeros = promised === 0 ? "" : `.${"0".repeat(promised)}`;
    const totals = ["1200", "30", "0"].map((total) => `${total}${zeros}`);
    expect(await shown("integer", promised, totals)).toEqual([1200, 30, 0]);
  });
});
