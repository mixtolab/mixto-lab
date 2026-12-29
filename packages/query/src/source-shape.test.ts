/**
 * Los totales exactos que contesta la fuente para las fórmulas de un widget (ADR 0274), con una fuente de
 * mentira que dice cuántos decimales promete. Contra las bases de verdad se prueba en la app
 * (`query-pushdown-mysql.test.ts`), y todas ellas prometen lo mismo.
 */
import type { CommonType } from "@mixto/connectors";
import { AppError, isAppError } from "@mixto/core";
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

describe("la fila del resto en una fuente que admite pocos valores (ADR 0287)", () => {
  /** La fuente contesta tres tiendas; al contar el resto, falla con ese error. */
  const asked = (failure: Error) =>
    shapeInSource({
      columns: [
        { name: "tienda", type: "text" },
        { name: "venta", type: "integer" },
      ],
      datetimeKinds: {},
      request: {
        shape: {
          groupBy: ["tienda"],
          measures: [{ name: "vendido", agg: "sum", field: "venta" }],
          sort: [{ field: "vendido", direction: "desc" }],
          limit: { count: 2, rest: true },
        },
        slots: { x: ["tienda"], y: ["vendido"] },
      },
      context: CONTEXT,
      run: async (query) => {
        if (query.exclude !== undefined) throw failure;
        return {
          rows: [
            ["a", "3"],
            ["b", "2"],
            ["c", "1"],
          ],
          truncated: false,
        };
      },
      shape: async (input, request) => shapeResult(input, request, CONTEXT),
    }).then(
      () => null,
      (error: unknown) => (isAppError(error) ? error.details : error),
    );

  it("si los grupos a la vista no caben en la consulta, dice que el resto no se puede contar ahí", async () => {
    const full = new AppError("validation_failed", "The query has too many values", {
      details: { reason: "too_many_values", max: 2 },
    });
    expect(await asked(full)).toMatchObject({ cause: "rest_not_in_source" });
  });

  it("cualquier otra falla sale tal cual", async () => {
    const other = new Error("otra cosa");
    expect(await asked(other)).toBe(other);
  });
});
