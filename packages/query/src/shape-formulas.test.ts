/**
 * Formulas in a widget without a data model (ADR 0274), over a result that fits whole. The sales are made
 * up and small, to work out each figure by hand:
 *
 *  fila | región | tienda | venta  | costo | kilos | cliente | abierta |
 *  ---- | ------ | ------ | ------ | ----- | ----- | ------- | ------- |
 *  1    | norte  | A      | 100.00 | 60    | 2     | ana     | sí      |
 *  2    | norte  | A      | 50.00  | 20    | 1     | beto    | no      |
 *  3    | norte  | B      | 30.00  | vacío | 3     | ana     | sí      |
 *  4    | sur    | C      | 200.00 | 150   | 4     | caro    | sí      |
 *  5    | sur    | C      | vacío  | 10    | vacío | ana     | no      |
 *  6    | vacío  | D      | 20.00  | 25    | 0     | vacío   | sí      |
 *
 * Sales: north 180, south 200, without region 20, all 400. Cost: north 80, south 160, without region 25,
 * all 265.
 */
import type { CommonValue, Row } from "@mixto/connectors";
import { isAppError, type PageShape } from "@mixto/core";
import { type FormulaNode, parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import type { ResultColumn } from "./access";
import { packRows } from "./packed-rows";
import { type ShapeContext, type ShapedResult, shapePacked, shapeResult } from "./shape";

const COLUMNS: readonly ResultColumn[] = [
  { name: "region", type: "text" },
  { name: "tienda", type: "text" },
  { name: "venta", type: "decimal" },
  { name: "costo", type: "integer" },
  { name: "kilos", type: "float" },
  { name: "cliente", type: "text" },
  { name: "abierta", type: "boolean" },
];
const ROWS: readonly Row[] = [
  ["norte", "A", "100.00", 60, 2, "ana", true],
  ["norte", "A", "50.00", 20, 1, "beto", false],
  ["norte", "B", "30.00", null, 3, "ana", true],
  ["sur", "C", "200.00", 150, 4, "caro", true],
  ["sur", "C", null, 10, null, "ana", false],
  [null, "D", "20.00", 25, 0, null, true],
];

type Calculated = NonNullable<PageShape["calculated"]>[number];
/** `[name]` is a shape field if it is in `fields`; if not, a dataset column. */
function text(source: string, fields: readonly string[] = []): FormulaNode {
  const parsed = parseFormula(source, {
    kind: "dataset",
    isMeasure: (name) => fields.includes(name),
  });
  if (!parsed.ok) throw new Error(`${source}: ${JSON.stringify(parsed.problem)}`);
  return parsed.formula;
}
const formula = (name: string, source: string, fields?: readonly string[]): Calculated => ({
  name,
  op: "formula",
  formula: text(source, fields),
});

const CONTEXT: ShapeContext = {
  timezone: "UTC",
  locale: "es",
  variables: {},
  formulas: {
    today: "2026-12-27",
    weekStart: 1,
    columns: Object.fromEntries(COLUMNS.map(({ name }) => [name, { magnitude: null }])),
    variables: {},
  },
};

interface Options {
  readonly columns?: readonly ResultColumn[];
  readonly rows?: readonly Row[];
  readonly truncated?: boolean;
  readonly context?: Partial<ShapeContext>;
  readonly formulas?: Partial<NonNullable<ShapeContext["formulas"]>>;
}
function run(shape: PageShape, fields: readonly string[], options: Options = {}): ShapedResult {
  const input = {
    columns: options.columns ?? COLUMNS,
    rows: options.rows ?? ROWS,
    truncated: options.truncated ?? false,
  };
  const request = { shape, slots: { campos: fields } };
  const context: ShapeContext = {
    ...CONTEXT,
    ...options.context,
    formulas: {
      ...(CONTEXT.formulas as NonNullable<ShapeContext["formulas"]>),
      ...options.formulas,
    },
  };
  const result = shapeResult(input, request, context);
  // In the table by columns with which it travels to the shape thread it gives the same.
  expect(shapePacked(packRows(input), request, context)).toEqual(result);
  return result;
}
/** The figures as numbers, to ten digits: how each type is written is already tested by `core`. */
const figures = (rows: readonly Row[]): readonly CommonValue[][] =>
  rows.map((row) =>
    row.map((value) => {
      const number = typeof value === "string" && /^-?\d/.test(value) ? Number(value) : value;
      return typeof number === "number" ? Number(number.toPrecision(10)) : (number as CommonValue);
    }),
  );
const rowsOf = (...args: Parameters<typeof run>) => figures(run(...args).rows);
function problemOf(action: () => unknown): Record<string, unknown> {
  try {
    action();
  } catch (error) {
    if (isAppError(error)) {
      const { problem, cause, field } = error.details;
      return problem === undefined ? { code: error.code } : { problem, cause, field };
    }
    throw error;
  }
  return { problem: "none" };
}

describe("una fórmula entre totales", () => {
  it("calcula el margen de cada grupo desde sus filas, y se ordena por él", () => {
    expect(
      rowsOf(
        {
          groupBy: ["region"],
          calculated: [formula("margen", "(SUM([venta]) - SUM([costo])) / SUM([venta])")],
          sort: [{ field: "margen", direction: "desc" }],
        },
        ["region", "margen"],
      ),
    ).toEqual([
      ["norte", 0.5555555556],
      ["sur", 0.2],
      [null, -0.25],
    ]);
  });

  it("nombra las medidas y los calculados del widget: valen lo que su columna", () => {
    const shape: PageShape = {
      groupBy: ["region"],
      measures: [
        { name: "vendido", agg: "sum", field: "venta" },
        { name: "tickets", agg: "count_rows" },
        { name: "clientes", agg: "count_distinct", field: "cliente" },
      ],
      calculated: [
        { name: "por_ticket", op: "ratio", numerator: "vendido", denominator: "tickets" },
        { name: "parte", op: "share", field: "vendido" },
        { name: "acumulado", op: "cumulative", field: "vendido" },
        formula("doble", "2 * [por_ticket]", ["por_ticket"]),
        formula("puntos", "100 * [parte]", ["parte"]),
        formula("avance", "[acumulado] / TOTAL([vendido])", ["acumulado", "vendido"]),
        formula("mezcla", "[vendido] / [clientes] + COUNTROWS()", ["vendido", "clientes"]),
      ],
    };
    expect(rowsOf(shape, ["region", "doble", "puntos", "avance", "mezcla"])).toEqual([
      ["norte", 120, 45, 0.45, 93],
      ["sur", 200, 50, 0.95, 102],
      [null, 40, 5, 1, null],
    ]);
  });

  it("TOTAL conserva solo los cortes que nombra, y respeta los filtros", () => {
    const shape: PageShape = {
      filters: [{ field: "abierta", op: "eq", value: { kind: "value", value: true } }],
      groupBy: ["region", "tienda"],
      calculated: [
        formula("en_region", "SUM([venta]) / TOTAL(SUM([venta]), [region])"),
        formula("en_todo", "SUM([venta]) / TOTAL(SUM([venta]))"),
      ],
    };
    // Open ones: A 100, B 30 (north 130), C 200, D 20; all 350.
    expect(rowsOf(shape, ["tienda", "en_region", "en_todo"])).toEqual([
      ["A", 0.7692307692, 0.2857142857],
      ["B", 0.2307692308, 0.08571428571],
      ["C", 1, 0.5714285714],
      ["D", 1, 0.05714285714],
    ]);
  });

  it("una medida dentro de TOTAL por un corte se calcula con las filas de ese corte", () => {
    const shape: PageShape = {
      groupBy: ["region", "tienda"],
      measures: [{ name: "clientes", agg: "count_distinct", field: "cliente" }],
      calculated: [formula("de_region", "TOTAL([clientes], [region])", ["clientes"])],
    };
    // North: ana and beto, not one per store.
    expect(rowsOf(shape, ["tienda", "de_region"])).toEqual([
      ["A", 2],
      ["B", 2],
      ["C", 2],
      ["D", 0],
    ]);
  });

  it("cada resumen, con y sin condición, desde las filas", () => {
    const calculated = [
      formula("promedio", "AVERAGE([venta])"),
      formula("aprox", "AVERAGE([kilos])"),
      formula("menor", "MIN([costo])"),
      formula("mayor", "MAX([kilos], [abierta])"),
      formula("con_dato", "COUNT([venta])"),
      formula("distintos", "COUNTUNIQUE([cliente])"),
      formula("caras", "COUNTROWS([venta] > 40)"),
      formula("abiertas", "SUM([venta], [abierta])"),
    ];
    expect(
      rowsOf({ groupBy: ["region"], calculated }, ["region", ...calculated.map((c) => c.name)]),
    ).toEqual([
      ["norte", 60, 2, 20, 3, 3, 2, 2, 130],
      ["sur", 200, 4, 10, 4, 1, 2, 1, 200],
      [null, 20, 0, 25, 0, 1, 0, 0, 20],
    ]);
  });

  it("la fila del resto sale de sus filas, y TOTAL ahí es el de todo", () => {
    const result = run(
      {
        groupBy: ["region"],
        measures: [{ name: "vendido", agg: "sum", field: "venta" }],
        calculated: [
          formula("margen", "(SUM([venta]) - SUM([costo])) / SUM([venta])"),
          formula("parte", "[vendido] / TOTAL([vendido])", ["vendido"]),
          formula("corrido", "RUNNING([vendido])", ["vendido"]),
        ],
        sort: [{ field: "vendido", direction: "desc" }],
        limit: { count: 1, rest: true },
      },
      ["region", "margen", "parte", "corrido"],
    );
    // The rest: north and without region. Sales 200, cost 105.
    expect(figures(result.rows)).toEqual([
      ["sur", 0.2, 0.5, 200],
      [null, 0.475, 0.5, 400],
    ]);
    expect(result.restRow).toBe(1);
  });

  it("solo con acumulados, la fila del resto también se calcula", () => {
    expect(
      rowsOf(
        {
          groupBy: ["region"],
          measures: [{ name: "filas", agg: "count_rows" }],
          calculated: [formula("corrido", "RUNNING(SUM([venta]))")],
          sort: [{ field: "region", direction: "asc" }],
          limit: { count: 1, rest: true },
        },
        ["region", "corrido"],
      ),
    ).toEqual([
      ["norte", 180],
      [null, 400],
    ]);
  });

  it("la participación de una fórmula divide por su total de verdad", () => {
    expect(
      rowsOf(
        {
          groupBy: ["region"],
          calculated: [
            formula("ganado", "SUM([venta]) - SUM([costo])"),
            { name: "parte", op: "share", field: "ganado" },
            formula("parte_doble", "2 * [parte]", ["parte"]),
          ],
        },
        ["region", "parte", "parte_doble"],
      ),
    ).toEqual([
      // All: 400 - 265 = 135.
      ["norte", 0.7407407407, 1.481481481],
      ["sur", 0.2962962963, 0.5925925926],
      [null, -0.03703703704, -0.07407407407],
    ]);
  });

  it("sin filas, un solo total vacío y ningún grupo", () => {
    const calculated = [
      formula("margen", "SUM([venta]) - SUM([costo])"),
      formula("n", "COUNTROWS()"),
    ];
    expect(
      rowsOf({ measures: [{ name: "f", agg: "count_rows" }], calculated }, ["margen", "n"], {
        rows: [],
      }),
    ).toEqual([[null, 0]]);
    expect(rowsOf({ groupBy: ["region"], calculated }, ["margen"], { rows: [] })).toEqual([]);
  });

  it("un promedio o un conteo distinto en una fórmula da lo mismo que como medida", () => {
    let state = 7;
    const next = (below: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % below;
    };
    const rows = Array.from({ length: 400 }, (): CommonValue[] => [
      next(5) === 0 ? null : `r${next(4)}`,
      `t${next(3)}`,
      next(9) === 0 ? null : `${next(1000) - 300}.${String(next(100)).padStart(2, "0")}`,
      next(9) === 0 ? null : next(1000) - 500,
      next(9) === 0 ? null : (next(2_000_001) - 1_000_000) / 7,
      `c${next(20)}`,
      next(2) === 0,
    ]);
    const pairs = [
      ["sum", "SUM"],
      ["avg", "AVERAGE"],
      ["min", "MIN"],
      ["max", "MAX"],
      ["count", "COUNT"],
      ["count_distinct", "COUNTUNIQUE"],
    ] as const;
    const fields = ["venta", "costo", "kilos"];
    const both = fields.flatMap((field) => pairs.map(([agg, fn]) => ({ agg, fn, field })));
    const result = run(
      {
        groupBy: ["region", "tienda"],
        measures: both.map(({ agg, field }) => ({ name: `m_${agg}_${field}`, agg, field })),
        calculated: both.map(({ agg, fn, field }) =>
          formula(`f_${agg}_${field}`, `${fn}([${field}])`),
        ),
      },
      both.flatMap(({ agg, field }) => [`m_${agg}_${field}`, `f_${agg}_${field}`]),
      { rows },
    );
    const at = (name: string) => result.columns.findIndex((column) => column.name === name);
    for (const { agg, field } of both) {
      const pairsOf = result.rows.map((row) => [
        row[at(`m_${agg}_${field}`)],
        row[at(`f_${agg}_${field}`)],
      ]);
      for (const [measure, calculated] of pairsOf) {
        // An approximate may vary in the last digit; an exact one, only in the zeros it writes.
        if (typeof measure === "number" && field === "kilos")
          expect(calculated).toBeCloseTo(measure, 6);
        else if (typeof measure === "string") expect(Number(calculated)).toBe(Number(measure));
        else expect(calculated).toBe(measure);
      }
    }
  });
});

describe("una fórmula por fila", () => {
  it("usa las columnas sueltas y los calculados anteriores", () => {
    expect(
      rowsOf(
        {
          calculated: [
            formula("ganado", "[venta] - [costo]"),
            formula("holgado", 'IF([ganado] > 35, "sí", "no")', ["ganado"]),
            { name: "corrido", op: "cumulative", field: "ganado" },
            formula("corrido_doble", "[corrido] * 2", ["corrido"]),
            { name: "parte", op: "share", field: "ganado" },
          ],
        },
        ["tienda", "ganado", "holgado", "corrido_doble", "parte"],
        { rows: ROWS.slice(0, 2) },
      ),
    ).toEqual([
      ["A", 40, "sí", 80, 0.5714285714],
      ["A", 30, "no", 140, 0.4285714286],
    ]);
  });

  it("se ordena y se corta por ella", () => {
    expect(
      rowsOf(
        {
          calculated: [formula("ganado", "[venta] - [costo]")],
          sort: [{ field: "ganado", direction: "asc" }],
          limit: { count: 2, rest: false },
        },
        ["tienda", "ganado"],
      ),
    ).toEqual([
      ["D", -5],
      ["A", 30],
    ]);
  });

  it("un resumen o un TOTAL no caben donde el widget no agrupa", () => {
    for (const source of ["SUM([venta])", "TOTAL(SUM([venta]))", "[venta] / SUM([venta])"]) {
      expect(problemOf(() => run({ calculated: [formula("x", source)] }, ["x"]))).toMatchObject({
        problem: "invalid_formula",
        field: "x",
      });
    }
  });

  it("y una columna suelta no cabe donde agrupa", () => {
    expect(
      problemOf(() =>
        run({ groupBy: ["region"], calculated: [formula("x", "[venta] * 2")] }, ["x"]),
      ),
    ).toEqual({ problem: "invalid_formula", cause: "wrong_level", field: "x" });
  });
});

describe("los permisos", () => {
  it("con un mínimo de filas no se calcula: ningún conteo dice de cuántas filas sale (ADR 0271)", () => {
    const shape: PageShape = {
      groupBy: ["region"],
      measures: [{ name: "filas", agg: "count_rows" }],
      calculated: [formula("sola", 'TOTAL(SUM(IF([cliente] = "caro", [venta], 0)))')],
    };
    const minimum = { rows: 2, groupRows: "filas", valueRows: {}, whole: false };
    const input = { columns: COLUMNS, rows: ROWS, truncated: false };
    expect(() =>
      shapeResult(input, { shape, slots: { value: ["sola"] }, minimum }, CONTEXT),
    ).toThrow("A shape with formulas has no minimum");
  });

  const withMasked = (name: string) => ({
    columns: COLUMNS.map((column) =>
      column.name === name ? { ...column, masked: true as const } : column,
    ),
    rows: ROWS.map((row) => row.map((value, i) => (COLUMNS[i]?.name === name ? null : value))),
  });

  it("con una columna sensible en cualquier parte, llega vacía y marcada, sin calcularse", () => {
    const sources = [
      "IFEMPTY(SUM([costo]), 0)",
      "COUNTROWS([costo] > 50)",
      "COUNTROWS(ISEMPTY([costo]))",
      "SUM([venta]) + 0 * SUM([costo])",
      "TOTAL(SUM([venta])) - TOTAL(SUM([costo]))",
    ];
    const calculated = [
      ...sources.map((source, i) => formula(`f${i}`, source)),
      formula("por_otra", "IFEMPTY([gastado], 1)", ["gastado"]),
      formula("por_formula", "IFEMPTY([f0], 1)", ["f0"]),
      formula("libre", "SUM([venta])"),
    ];
    const names = calculated.map((c) => c.name);
    const result = run(
      {
        groupBy: ["region"],
        measures: [{ name: "gastado", agg: "sum", field: "costo" }],
        calculated,
      },
      names,
      withMasked("costo"),
    );
    expect(result.columns.map((column) => column.masked === true)).toEqual(
      names.map((n) => n !== "libre"),
    );
    expect(figures(result.rows)[0]).toEqual([...names.slice(1).map(() => null), 180]);
    expect(result.notices).toBeUndefined();
  });

  it("también si la sensible es un corte de TOTAL, y fila por fila a través de otro calculado", () => {
    const grouped = run(
      {
        groupBy: ["region", "tienda"],
        calculated: [formula("x", "TOTAL(SUM([venta]), [region])")],
      },
      ["x"],
      withMasked("region"),
    );
    expect(grouped.columns[0]?.masked).toBe(true);
    const rows = run(
      {
        calculated: [
          { name: "razon", op: "ratio", numerator: "costo", denominator: "venta" },
          formula("a", "IFEMPTY([razon], 0)", ["razon"]),
          formula("b", "IFEMPTY([a], 7)", ["a"]),
        ],
      },
      ["b"],
      withMasked("costo"),
    );
    expect(rows.columns[0]?.masked).toBe(true);
    expect(rows.rows.every(([value]) => value === null)).toBe(true);
  });

  it("una columna oculta responde como una que no está", () => {
    expect(
      problemOf(() =>
        run({ groupBy: ["region"], calculated: [formula("x", "SUM([secreta])")] }, ["x"]),
      ),
    ).toEqual({ problem: "unknown_field", cause: undefined, field: "secreta" });
  });
});

describe("lo que hay que decir", () => {
  it("cuenta las filas y los grupos donde faltó una parte, y qué columnas venían vacías", () => {
    const result = run(
      {
        groupBy: ["region"],
        calculated: [
          formula("ganado", "SUM([venta] - [costo])"),
          formula("junto", 'SUM([venta], [region] = "sur") + SUM([costo])'),
        ],
      },
      ["region", "ganado", "junto"],
    );
    expect(figures(result.rows)).toEqual([
      ["norte", 70, null],
      ["sur", 50, 360],
      [null, -5, null],
    ]);
    expect(result.notices).toEqual([
      {
        code: "empty_operands",
        field: "ganado",
        of: "rows",
        count: 2,
        columns: ["venta", "costo"],
      },
      { code: "empty_operands", field: "junto", of: "groups", count: 2 },
      // Without a region it is not known whether the row is from the south: the condition was left
      // undecided.
      { code: "empty_operands", field: "junto", of: "rows", count: 1, columns: ["region"] },
    ]);
  });

  it("solo habla de lo que se entrega: las filas cortadas y los campos que no viajan no cuentan", () => {
    const shape: PageShape = {
      calculated: [formula("ganado", "[venta] - [costo]"), formula("otra", "[costo] + [kilos]")],
      sort: [{ field: "costo", direction: "desc" }],
    };
    expect(run(shape, ["ganado"]).notices).toEqual([
      {
        code: "empty_operands",
        field: "ganado",
        of: "rows",
        count: 2,
        columns: ["venta", "costo"],
      },
    ]);
    expect(run({ ...shape, limit: { count: 3, rest: false } }, ["ganado"]).notices).toBeUndefined();
  });

  it("una variable elegida entra en la cuenta; sin elegir es un vacío y lo avisa", () => {
    const shape: PageShape = {
      groupBy: ["region"],
      calculated: [formula("logro", "SUM([venta]) / @meta")],
    };
    const formulas = { variables: { meta: "number" as const } };
    const chosen = run(shape, ["logro"], { formulas, context: { variables: { meta: 360 } } });
    expect(figures(chosen.rows)[0]).toEqual([0.5]);
    expect(chosen.notices).toBeUndefined();
    const empty = run(shape, ["logro"], { formulas, context: { variables: { meta: null } } });
    expect(empty.rows[0]).toEqual([null]);
    expect(empty.notices).toEqual([{ code: "empty_variable", field: "logro", variable: "meta" }]);
    expect(
      problemOf(() => run(shape, ["logro"], { formulas, context: { variables: { meta: "ab" } } })),
    ).toMatchObject({ problem: "invalid_value" });
    expect(
      problemOf(() => run(shape, ["logro"], { context: { variables: { meta: 1 } } })),
    ).toMatchObject({
      problem: "unknown_variable",
    });
  });
});

describe("en qué está la cifra", () => {
  const usd = { kind: "currency", name: "XQB" } as const;
  const columns = {
    ...CONTEXT.formulas?.columns,
    venta: { magnitude: usd },
    costo: { magnitude: { kind: "currency", name: "XQC" } as const },
    kilos: { magnitude: { kind: "unit", name: "kg" } as const },
  };

  it("la hereda de sus columnas, también a través de las medidas", () => {
    const { columns: shaped } = run(
      {
        groupBy: ["region"],
        measures: [{ name: "vendido", agg: "sum", field: "venta" }],
        calculated: [
          formula("doble", "[vendido] * 2", ["vendido"]),
          formula("precio", "[vendido] / SUM([kilos])", ["vendido"]),
          formula("parte", "[vendido] / TOTAL([vendido])", ["vendido"]),
        ],
      },
      ["doble", "precio", "parte"],
      { formulas: { columns } },
    );
    expect(shaped.map((column) => column.magnitude)).toEqual([usd, usd, undefined]);
  });

  it("dos monedas no se juntan, ni detrás de otro calculado", () => {
    const shapes: PageShape[] = [
      { groupBy: ["region"], calculated: [formula("x", "SUM([venta]) - SUM([costo])")] },
      {
        groupBy: ["region"],
        measures: [
          { name: "a", agg: "sum", field: "venta" },
          { name: "b", agg: "max", field: "costo" },
        ],
        calculated: [formula("x", "[a] + [b]", ["a", "b"])],
      },
      { calculated: [formula("a", "[venta] * 2"), formula("x", "[a] + [costo]", ["a"])] },
      // Kilos per peso are not added to kilos, even if both are shown in kilos.
      { calculated: [formula("a", "[kilos] / [venta]"), formula("x", "[a] + [kilos]", ["a"])] },
    ];
    for (const shape of shapes) {
      expect(problemOf(() => run(shape, ["x"], { formulas: { columns } }))).toEqual({
        problem: "invalid_formula",
        cause: "mixed_units",
        field: "x",
      });
    }
  });

  it("quien llama no puede olvidar decir en qué está una columna, ni cómo calcular", () => {
    const shape: PageShape = { groupBy: ["region"], calculated: [formula("x", "SUM([venta])")] };
    expect(problemOf(() => run(shape, ["x"], { formulas: { columns: {} } }))).toEqual({
      code: "internal",
    });
    const { formulas: _none, ...bare } = CONTEXT;
    expect(
      problemOf(() =>
        shapeResult(
          { columns: COLUMNS, rows: ROWS, truncated: false },
          { shape, slots: { a: ["x"] } },
          bare,
        ),
      ),
    ).toEqual({ code: "internal" });
  });
});

it("un resultado cortado no da una fórmula entre totales", () => {
  expect(
    problemOf(() =>
      run({ groupBy: ["region"], calculated: [formula("x", "SUM([venta])")] }, ["x"], {
        truncated: true,
      }),
    ),
  ).toMatchObject({ problem: "truncated_input" });
});
