/**
 * The exact totals the source answers for a widget's formulas (ADR 0274), with a fake source that says
 * how many decimals it promises. Against the real databases it is tested in the app
 * (`query-pushdown-mysql.test.ts`), and all of them promise the same.
 */
import type { CommonType } from "@mixto/connectors";
import { AppError, isAppError } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import type { PushdownQuery } from "./pushdown";
import { type ShapeContext, type ShapeRequest, shapeResult } from "./shape";
import { type SourceShapeInput, shapeInSource } from "./source-shape";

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

/** What the widget shows if the source answers those totals, one per store. */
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
  /** The source answers three stores; on counting the rest, it fails with that error. */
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

describe("a minimum of rows without a requested order (ADR 0282)", () => {
  // By year: the source answers in its own order, which could follow a value that is not delivered.
  const request = (limit?: number): ShapeRequest => ({
    shape: {
      groupBy: ["anio"],
      measures: [{ name: "filas", agg: "count_rows" as const }],
      ...(limit === undefined ? {} : { limit: { count: limit, rest: false } }),
    },
    slots: { x: ["anio"], y: ["filas"] },
    minimum: { rows: 2, groupRows: "filas", valueRows: {}, whole: false },
  });

  async function asked(
    type: "integer" | "text",
    limit: number | undefined,
    answer: (query: PushdownQuery) => Awaited<ReturnType<SourceShapeInput["run"]>>,
  ) {
    const queries: PushdownQuery[] = [];
    const prepared = await shapeInSource({
      columns: [{ name: "anio", type }],
      datetimeKinds: {},
      request: request(limit),
      context: CONTEXT,
      run: async (query) => {
        queries.push(query);
        return answer(query);
      },
      shape: async (input, one) => shapeResult(input, one, CONTEXT),
    });
    return { queries, rows: shapeResult(prepared.input, prepared.request, CONTEXT).rows };
  }

  const year = (type: "integer" | "text", at: number) => (type === "text" ? `a${at}` : 2000 + at);

  it.each<["integer" | "text"]>([["integer"], ["text"]])(
    "does not ask for the arrival order when everything fits, with %s keys",
    async (type) => {
      const { queries, rows } = await asked(type, undefined, () => ({
        rows: [
          [year(type, 3), 5],
          [year(type, 1), 2],
          [year(type, 2), 1],
        ],
        truncated: false,
      }));
      expect(queries.map((query) => query.keepOrder)).toEqual([false]);
      // The group under the minimum is out and the rest goes by its keys.
      expect(rows).toEqual([
        [year(type, 1), 2],
        [year(type, 3), 5],
      ]);
    },
  );

  it("gives no rows for no rows, and one for one", async () => {
    const none = await asked("integer", undefined, () => ({ rows: [], truncated: false }));
    expect(none.rows).toEqual([]);
    const one = await asked("integer", undefined, () => ({
      rows: [[2001, 2]],
      truncated: false,
    }));
    expect(one.rows).toEqual([[2001, 2]]);
  });

  it("cuts by the keys at the source when not all the groups fit", async () => {
    const { queries, rows } = await asked("integer", 2, (query) => {
      if (query.minimum?.countsBelow) return { rows: [[1]], truncated: false };
      if (query.top === undefined) return { rows: [], truncated: true };
      // The last column is how many groups there are.
      return {
        rows: [
          [2001, 4, 3],
          [2002, 3, 3],
        ],
        truncated: false,
      };
    });
    const cut = queries.find((query) => query.top !== undefined);
    expect(cut).toMatchObject({
      top: 2,
      keepOrder: false,
      order: [{ output: "key", index: 0, direction: "asc" }],
      minimum: { rows: 2 },
    });
    expect(queries.every((query) => query.keepOrder === false)).toBe(true);
    expect(rows).toEqual([
      [2001, 4],
      [2002, 3],
    ]);
  });

  it("says how many groups are left out as they are, also by a yes or no", async () => {
    const prepared = await shapeInSource({
      columns: [
        { name: "abierta", type: "boolean" },
        { name: "anio", type: "integer" },
      ],
      datetimeKinds: {},
      request: {
        shape: {
          groupBy: ["abierta", "anio"],
          measures: [{ name: "filas", agg: "count_rows" }],
          limit: { count: 1, rest: false },
        },
        slots: { x: ["abierta", "anio"], y: ["filas"] },
        minimum: { rows: 2, groupRows: "filas", valueRows: {}, whole: false },
      },
      context: CONTEXT,
      run: async (query) => {
        if (query.minimum?.countsBelow) return { rows: [[154]], truncated: false };
        if (query.top === undefined) return { rows: [], truncated: true };
        // A source without that type says each yes or no as a number.
        return { rows: [[0, 2001, 4, 1]], truncated: false };
      },
      shape: async (input, one) => shapeResult(input, one, CONTEXT),
    });
    const { rows, withheld } = shapeResult(prepared.input, prepared.request, CONTEXT);
    expect(rows).toEqual([[false, 2001, 4]]);
    expect(withheld?.groups).toBe(154);
  });

  it("cannot cut by a text key, which the source orders its own way", async () => {
    await expect(asked("text", 2, () => ({ rows: [], truncated: true }))).rejects.toMatchObject({
      details: { cause: "order_not_in_source" },
    });
  });
});
