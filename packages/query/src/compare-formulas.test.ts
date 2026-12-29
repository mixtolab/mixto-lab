/**
 * `COMPARED` y `CHANGE` en las fórmulas de un widget (ADR 0283), con el motor de forma y el alineado de
 * verdad. Las ventas y las tiendas son inventadas y las cifras están calculadas a mano. La vara es la
 * comparación de siempre (ADR 0162): `COMPARED(x)` es la cifra con que se compara una columna que vale `x`,
 * y `CHANGE(x)`, su variación.
 */
import type { CommonType, Row } from "@mixto/connectors";
import type { PageShape } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import {
  type ComparedResult,
  type CompareInput,
  comparePeriod,
  type PeriodPlan,
  planCalendar,
  planShift,
} from "./compare";
import { checkCalendar } from "./compare-dates";
import type { DateRange } from "./dates";
import { type ShapeContext, type ShapeRequest, shapeResult } from "./shape";

const PATH = "/widgets/0/data/compare";

const sales = (rows: Row[]) => ({
  columns: (
    [
      ["fecha", "date"],
      ["tienda", "text"],
      ["venta", "decimal"],
    ] as [string, CommonType][]
  ).map(([name, type]) => ({ name, type })),
  rows,
  truncated: false,
});

const CONTEXT: ShapeContext = {
  timezone: "America/Santiago",
  locale: "es",
  variables: {},
  formulas: {
    today: "2032-03-31",
    weekStart: 1,
    columns: {
      venta: { magnitude: null },
      fecha: { magnitude: null },
      tienda: { magnitude: null },
    },
    variables: {},
  },
};

const formula = (name: string, text: string) => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: (one) => one === "venta_total" });
  if (!parsed.ok) throw new Error(`${text}: ${parsed.problem.reason}`);
  return { name, op: "formula", formula: parsed.formula } as const;
};

const input = (shape: PageShape, slots: ShapeRequest["slots"]): CompareInput => ({
  request: { shape, slots },
  context: CONTEXT,
  datasetMeasures: new Set(["venta"]),
  path: PATH,
  rangeColumn: "fecha",
});

const span = (from: string, to: string): DateRange => ({ from, to });
const yearBefore = (range: DateRange) =>
  planShift({ kind: "shift", amount: 1, unit: "year" }, range);
const monthBefore = (range: DateRange) =>
  planShift({ kind: "shift", amount: 1, unit: "month" }, range);

/** La columna `name` de cada fila de la respuesta, como número (o `null`). */
const column = (result: ComparedResult, name: string) => {
  const at = result.current.columns.findIndex((one) => one.name === name);
  if (at === -1) throw new Error(`no viene ${name}`);
  return result.current.rows.map((row) => {
    const value = row[at] ?? null;
    return value === null ? null : Number(value);
  });
};

const SUM = { name: "venta_total", agg: "sum", field: "venta" } as const;

describe("COMPARED y CHANGE en un widget", () => {
  it("cada día lee el que dice la regla; el que no tiene pareja va vacío", () => {
    const shape: PageShape = {
      groupBy: ["fecha"],
      measures: [SUM],
      calculated: [
        formula("antes", "COMPARED(SUM([venta]))"),
        formula("cambio", "CHANGE(SUM([venta]))"),
      ],
      sort: [{ field: "fecha", direction: "asc" }],
    };
    const result = comparePeriod(
      input(shape, { x: ["fecha"], y: ["venta_total", "antes", "cambio"] }),
      sales([
        ["2032-02-28", "a", "10"],
        ["2032-02-29", "a", "11"],
        ["2032-03-01", "a", "12"],
      ]),
      sales([
        ["2031-02-28", "a", "8"],
        ["2031-03-01", "a", "6"],
      ]),
      yearBefore(span("2032-02-28", "2032-03-01")),
    );
    expect(column(result, "antes")).toEqual([8, null, 6]);
    expect(column(result, "cambio")).toEqual([0.25, null, 1]);
    // Lo que ya mira el otro período no se compara otra vez.
    expect(result.measures).toEqual(["venta_total"]);
    expect(result.rows.map((row) => row.values.length)).toEqual([1, 1, 1]);
  });

  it("el otro período se cuenta con los mismos filtros de la forma", () => {
    // Si el otro período no filtrara, «antes» sumaría también la tienda b (8 + 100) y contaría sus filas.
    const shape: PageShape = {
      filters: [{ field: "tienda", op: "eq", value: { kind: "value", value: "a" } }],
      groupBy: ["fecha"],
      measures: [SUM],
      calculated: [
        formula("antes", "COMPARED(SUM([venta]))"),
        formula("filas_antes", "COMPARED(COUNTROWS())"),
        formula("cambio", "CHANGE(SUM([venta]))"),
      ],
      sort: [{ field: "fecha", direction: "asc" }],
    };
    const result = comparePeriod(
      input(shape, { x: ["fecha"], y: ["venta_total", "antes", "filas_antes", "cambio"] }),
      sales([
        ["2032-03-01", "a", "12"],
        ["2032-03-01", "b", "50"],
      ]),
      sales([
        ["2031-03-01", "a", "8"],
        ["2031-03-01", "b", "100"],
        ["2031-03-01", "b", "1"],
      ]),
      yearBefore(span("2032-03-01", "2032-03-01")),
    );
    expect(column(result, "venta_total")).toEqual([12]);
    expect(column(result, "antes")).toEqual([8]);
    expect(column(result, "filas_antes")).toEqual([1]);
    expect(column(result, "cambio")).toEqual([0.5]);
  });

  it("una tienda sin ventas antes: la suma va vacía y contar da cero", () => {
    const shape: PageShape = {
      groupBy: ["tienda"],
      measures: [SUM],
      calculated: [
        formula("antes", "COMPARED(SUM([venta]))"),
        formula("filas_antes", "COMPARED(COUNTROWS())"),
        // Una medida de la forma se lee igual que un resumen.
        formula("medida_antes", "COMPARED([venta_total]) * 2"),
      ],
      sort: [{ field: "tienda", direction: "asc" }],
    };
    const result = comparePeriod(
      input(shape, { x: ["tienda"], y: ["antes", "filas_antes", "medida_antes"] }),
      sales([
        ["2031-03-02", "norte", "30"],
        ["2031-03-03", "nueva", "10"],
      ]),
      sales([
        ["2031-02-02", "cerrada", "99"],
        ["2031-02-03", "norte", "20"],
        ["2031-02-04", "norte", "1"],
      ]),
      monthBefore(span("2031-03-01", "2031-03-31")),
    );
    expect(column(result, "antes")).toEqual([21, null]);
    expect(column(result, "filas_antes")).toEqual([2, 0]);
    expect(column(result, "medida_antes")).toEqual([42, null]);
  });

  it("se ordena y se corta por la variación, y el resto lee lo que quedó fuera en el otro período", () => {
    const shape: PageShape = {
      groupBy: ["tienda"],
      measures: [SUM],
      calculated: [
        formula("antes", "COMPARED(SUM([venta]))"),
        formula("cambio", "CHANGE(SUM([venta]))"),
        formula("corrido", "RUNNING(COMPARED(SUM([venta])))"),
      ],
      sort: [{ field: "cambio", direction: "desc" }],
      limit: { count: 2, rest: true },
    };
    const result = comparePeriod(
      input(shape, { x: ["tienda"], y: ["venta_total", "antes", "cambio", "corrido"] }),
      sales([
        ["2031-03-02", "a", "100"],
        ["2031-03-02", "b", "40"],
        ["2031-03-02", "c", "10"],
      ]),
      sales([
        ["2031-02-02", "a", "50"],
        ["2031-02-02", "b", "40"],
        ["2031-02-02", "c", "20"],
        ["2031-02-02", "d", "5"],
      ]),
      monthBefore(span("2031-03-01", "2031-03-31")),
    );
    // a sube 100 %, b queda igual, c baja a la mitad: c va al resto, con d, que solo vendió antes.
    expect(result.current.rows.map((row) => row[0])).toEqual(["a", "b", null]);
    expect(result.current.restRow).toBe(2);
    expect(column(result, "antes")).toEqual([50, 40, 25]);
    expect(column(result, "cambio")).toEqual([1, 0, -0.6]);
    expect(column(result, "corrido")).toEqual([50, 90, 115]);
    // La comparación de siempre del resto dice lo mismo que la fórmula.
    expect(result.rows[2]?.values[0]?.comparison).toBe("25");
  });

  it("con un calendario propio solo cuentan las parejas", () => {
    const range = span("2031-04-07", "2031-04-08");
    const check = checkCalendar(
      [
        { date: "2031-04-07", compareTo: "2030-04-22" },
        { date: "2031-04-08", compareTo: "2030-04-24" },
      ],
      range,
      { date: "dia", compareTo: "contra" },
    );
    if (!check.ok) throw new Error("calendario de la prueba mal puesto");
    const plan: PeriodPlan = planCalendar(check.alignment, range);
    const shape: PageShape = {
      groupBy: ["fecha"],
      calculated: [formula("antes", "COMPARED(SUM([venta]))")],
      sort: [{ field: "fecha", direction: "asc" }],
    };
    const result = comparePeriod(
      input(shape, { x: ["fecha"], y: ["antes"] }),
      sales([
        ["2031-04-07", "a", "10"],
        ["2031-04-08", "a", "30"],
      ]),
      // El 23 llega con el rango pedido y no es pareja de nadie.
      sales([
        ["2030-04-22", "a", "5"],
        ["2030-04-23", "a", "1000"],
        ["2030-04-24", "a", "15"],
      ]),
      plan,
    );
    expect(column(result, "antes")).toEqual([5, 15]);
  });

  it("un widget cuya única cifra es una variación no es un error de la comparación", () => {
    const shape: PageShape = {
      calculated: [formula("cambio", "CHANGE(SUM([venta]))")],
      groupBy: [],
    };
    const result = comparePeriod(
      input(shape, { value: ["cambio"] }),
      sales([["2031-03-02", "a", "30"]]),
      sales([["2031-02-02", "a", "20"]]),
      monthBefore(span("2031-03-01", "2031-03-31")),
    );
    expect(column(result, "cambio")).toEqual([0.5]);
    expect(result.measures).toEqual([]);
  });

  it("sin otro período, la cifra llega vacía y lo dice", () => {
    const shape: PageShape = {
      groupBy: ["tienda"],
      measures: [SUM],
      calculated: [formula("cambio", "CHANGE(SUM([venta]))"), formula("doble", "SUM([venta]) * 2")],
    };
    const result = shapeResult(
      sales([["2031-03-02", "a", "30"]]),
      { shape, slots: { x: ["tienda"], y: ["cambio", "doble"] } },
      CONTEXT,
    );
    expect(result.rows).toEqual([["a", null, "60"]]);
    expect(result.notices).toEqual([{ code: "comparison_required", field: "cambio" }]);
  });
});

describe("COMPARED(x) es la cifra con que se compara x, en formas al azar", () => {
  const STORES = ["a", "b", "c", "d", "e"];
  const FORMULAS = [
    "SUM([venta])",
    "COUNTROWS()",
    "AVERAGE([venta])",
    "MAX([venta])",
    "SUM([venta], [venta] > 10)",
    "SUM([venta]) - MIN([venta])",
  ];
  it("cien formas, por tienda y por día, con tope y resto", () => {
    let seed = 20261228;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)] as T;
    const rowsIn = (from: string, days: number): Row[] =>
      Array.from({ length: 4 + Math.floor(random() * 14) }, () => {
        const day = 1 + Math.floor(random() * days);
        const date = `${from}-${String(day).padStart(2, "0")}`;
        return [date, pick(STORES), String(Math.floor(random() * 40))];
      });
    let compared = 0;
    for (let n = 0; n < 100; n += 1) {
      const x = pick(FORMULAS);
      const byDay = random() < 0.4;
      const groupBy = byDay ? ["fecha"] : ["tienda"];
      const limit =
        random() < 0.6 ? { count: 1 + Math.floor(random() * 3), rest: random() < 0.7 } : undefined;
      const shape: PageShape = {
        groupBy,
        calculated: [
          formula("x", x),
          formula("antes", `COMPARED(${x})`),
          formula("cambio", `CHANGE(${x})`),
        ],
        sort: [
          {
            field: random() < 0.5 ? "x" : (groupBy[0] ?? "x"),
            direction: pick(["asc", "desc"] as const),
          },
        ],
        ...(limit === undefined ? {} : { limit }),
      };
      const result = comparePeriod(
        input(shape, { x: groupBy, y: ["x", "antes", "cambio"] }),
        sales(rowsIn("2031-03", 5)),
        sales(rowsIn("2031-02", 5)),
        monthBefore(span("2031-03-01", "2031-03-05")),
      );
      const before = column(result, "antes");
      const change = column(result, "cambio");
      result.rows.forEach((row, i) => {
        const [value] = row.values;
        // La fila del resto: una cuenta que mira toda la respuesta no se compara (ADR 0162).
        if (value?.variation.status === "not_comparable") return;
        const told = value?.comparison ?? null;
        const label = `${x} ${JSON.stringify(shape.sort)} ${JSON.stringify(limit)} fila ${i}`;
        // Con pareja y sin filas, la comparación de siempre no tiene fila: contar ahí es cero.
        const counts = x === "COUNTROWS()";
        const paired = !byDay || row.comparedWith !== null;
        if (told === null && counts && paired && i !== result.current.restRow) {
          expect(before[i], label).toBe(0);
        } else if (told === null) {
          expect(before[i], label).toBeNull();
        } else {
          expect(before[i], label).toBeCloseTo(Number(told), 10);
          compared += 1;
        }
        const ratio = value?.variation.ratio ?? null;
        if (told !== null && (value?.variation.status === "ok" || ratio !== null)) {
          expect(change[i], label).toBeCloseTo(Number(ratio), 10);
        } else if (told !== null && value?.variation.status === "zero_base") {
          expect(change[i], label).toBeNull();
        }
      });
    }
    // Que de verdad se haya comparado.
    expect(compared).toBeGreaterThan(150);
  });
});
