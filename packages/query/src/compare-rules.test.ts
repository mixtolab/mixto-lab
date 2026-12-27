import { type ComparisonRule, type DatasetParameter, isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import type { ResultColumn } from "./access";
import {
  type ComparisonSources,
  type PageCompare,
  pickRangeParam,
  readCalendar,
  resolveComparison,
  shiftOf,
} from "./compare-rules";

const PATH = "/widgets/0/data/compare";

function failure(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return isAppError(error) ? { code: error.code, ...error.details } : error;
  }
  return "no error";
}

const failed = (path: string, reason: string, params: object = {}, code = "validation_failed") => ({
  code,
  reason: "comparison_not_applicable",
  problems: [{ path, reason, params }],
});

const COMMERCIAL: ComparisonRule = {
  alignment: {
    kind: "calendar",
    datasetId: "0190aaaa-0000-7000-8000-0000000000c1",
    dateColumn: "dia",
    compareColumn: "contra",
  },
};

const sources = (over: Partial<ComparisonSources> = {}): ComparisonSources => ({
  variables: {},
  pageRules: new Set(["comercial", "semanas"]),
  rule: (name) =>
    name === "comercial"
      ? COMMERCIAL
      : name === "semanas"
        ? { alignment: { kind: "shift", amount: 52, unit: "week" } }
        : undefined,
  ...over,
});

const against = (value: PageCompare["against"]): PageCompare => ({ against: value });

describe("qué comparación pide un resultado", () => {
  it.each<[string, PageCompare["against"], unknown]>([
    ["otra medida", { kind: "measure", field: "meta" }, { kind: "measure", field: "meta" }],
    [
      "el período anterior",
      { kind: "previous_period" },
      { kind: "period", alignment: { kind: "previous_period" } },
    ],
    [
      "el año anterior",
      { kind: "previous_year" },
      { kind: "period", alignment: { kind: "shift", amount: 1, unit: "year" } },
    ],
    [
      "un desplazamiento",
      { kind: "shift", amount: 2, unit: "week" },
      { kind: "period", alignment: { kind: "shift", amount: 2, unit: "week" } },
    ],
    [
      "una regla de desplazamiento",
      { kind: "rule", name: "semanas" },
      { kind: "period", alignment: { kind: "shift", amount: 52, unit: "week" } },
    ],
    [
      "una regla de calendario",
      { kind: "rule", name: "comercial" },
      { kind: "period", alignment: { ...COMMERCIAL.alignment, ruleName: "comercial" } },
    ],
  ])("%s", (_name, value, expected) => {
    expect(resolveComparison(against(value), sources(), PATH)).toEqual(expected);
  });

  it("una regla que no existe es un error con su ruta, nunca otra comparación", () => {
    const compare = against({ kind: "rule", name: "comercial" });
    expect(
      failure(() => resolveComparison(compare, sources({ rule: () => undefined }), PATH)),
    ).toEqual(failed(`${PATH}/against`, "rule_not_found", { name: "comercial" }));
  });

  const toggle = against({ kind: "variable", name: "alternador" });
  const chosen = (value: unknown) => sources({ variables: { alternador: value } });

  it("la variable decide, y sin elegir no hay comparación", () => {
    expect(resolveComparison(toggle, chosen(null), PATH)).toBeNull();
    expect(resolveComparison(toggle, chosen({ kind: "previous_year" }), PATH)).toEqual({
      kind: "period",
      alignment: { kind: "shift", amount: 1, unit: "year" },
    });
  });

  it("un valor de la dirección web se revisa como el del documento", () => {
    for (const bad of [
      "previous_year",
      { kind: "measure", field: "meta" },
      { kind: "shift", amount: 100_000, unit: "day" },
      { kind: "previous_year", extra: 1 },
      undefined,
    ]) {
      expect(failure(() => resolveComparison(toggle, chosen(bad), PATH))).toEqual(
        failed(`${PATH}/against/name`, "invalid_value", { name: "alternador" }),
      );
    }
  });

  it("la dirección web no puede nombrar una regla que la página no nombra", () => {
    const value = chosen({ kind: "rule", name: "otra" });
    expect(failure(() => resolveComparison(toggle, value, PATH))).toEqual(
      failed(`${PATH}/against/name`, "rule_not_in_page", { name: "otra" }),
    );
  });

  it("una variable que no llegó no es «sin comparar»", () => {
    expect(failure(() => resolveComparison(toggle, sources(), PATH))).toEqual(
      failed(`${PATH}/against/name`, "unknown_variable", { name: "alternador" }),
    );
  });

  it("el período anterior sale del rango; un desplazamiento no lo mira", () => {
    const march = { from: "2031-03-01", to: "2031-03-31" };
    expect(shiftOf({ kind: "previous_period" }, march)).toEqual({
      kind: "shift",
      amount: 1,
      unit: "month",
    });
    const fixed = { kind: "shift", amount: 3, unit: "day" } as const;
    expect(shiftOf(fixed, march)).toBe(fixed);
  });
});

const range = (name: string, column: string | null = null): DatasetParameter => ({
  name,
  type: "date_range",
  label: null,
  required: false,
  default: null,
  validation: { maxDays: null },
  column,
});
const text: DatasetParameter = {
  name: "tienda",
  label: null,
  type: "text",
  required: false,
  default: null,
  validation: { minLength: null, maxLength: null },
};

describe("el parámetro que se desplaza", () => {
  it("es el único de rango, o el que nombra la página", () => {
    expect(pickRangeParam([text, range("periodo")], undefined, PATH)).toEqual({
      name: "periodo",
      column: null,
    });
    expect(pickRangeParam([range("periodo"), range("alta")], "alta", PATH)).toEqual({
      name: "alta",
      column: null,
    });
  });

  it("lleva la columna que filtra, la del parámetro que se eligió", () => {
    const both = [range("periodo", "fecha_compra"), range("alta", "fecha_alta")];
    expect(pickRangeParam(both, "periodo", PATH)).toEqual({
      name: "periodo",
      column: "fecha_compra",
    });
    expect(pickRangeParam(both, "alta", PATH)).toEqual({ name: "alta", column: "fecha_alta" });
  });

  it("no se adivina", () => {
    expect(failure(() => pickRangeParam([text], undefined, PATH))).toEqual(
      failed(PATH, "range_param_missing"),
    );
    expect(
      failure(() => pickRangeParam([range("periodo"), range("alta")], undefined, PATH)),
    ).toEqual(failed(PATH, "range_param_ambiguous", { names: ["periodo", "alta"] }));
    expect(failure(() => pickRangeParam([text, range("periodo")], "tienda", PATH))).toEqual(
      failed(`${PATH}/rangeParam`, "range_param_unknown", { name: "tienda" }),
    );
  });
});

describe("leer el calendario", () => {
  const rule = COMMERCIAL.alignment as Extract<ComparisonRule["alignment"], { kind: "calendar" }>;
  const columns: ResultColumn[] = [
    { name: "contra", type: "date" },
    { name: "nota", type: "text" },
    { name: "dia", type: "date" },
  ];
  const day = { from: "2031-04-07", to: "2031-04-07" };
  const result = { columns, rows: [["2030-04-22", "ofertas", "2031-04-07"]], truncated: false };

  it("toma las dos columnas por su nombre, estén donde estén", () => {
    expect(readCalendar(result, rule, day, PATH).pairs).toEqual(
      new Map([["2031-04-07", "2030-04-22"]]),
    );
  });

  it.each<[string, Partial<typeof result>, string, object]>([
    ["llegó cortado", { truncated: true }, "calendar_truncated", {}],
    [
      "le falta una columna",
      { columns: [columns[0] as ResultColumn, columns[1] as ResultColumn] },
      "calendar_column_missing",
      { column: "dia" },
    ],
    [
      "trae la columna dos veces",
      { columns: [...columns, { name: "dia", type: "date" }] },
      "calendar_column_missing",
      { column: "dia" },
    ],
    [
      "una columna no es una fecha",
      {
        columns: [
          columns[0] as ResultColumn,
          columns[1] as ResultColumn,
          { name: "dia", type: "text" },
        ],
      },
      "calendar_wrong_type",
      { column: "dia", type: "text" },
    ],
    [
      "una columna llega vacía por permisos",
      { columns: [{ name: "contra", type: "date", masked: true }, ...columns.slice(1)] },
      "calendar_masked",
      { column: "contra" },
    ],
  ])("%s", (_name, change, reason, params) => {
    const code = reason === "calendar_masked" ? "forbidden" : "validation_failed";
    expect(failure(() => readCalendar({ ...result, ...change }, rule, day, PATH))).toEqual(
      failed(`${PATH}/calendar`, reason, params, code),
    );
  });

  it("los problemas de las filas cuelgan de la ruta de la regla", () => {
    expect(failure(() => readCalendar({ ...result, rows: [] }, rule, day, PATH))).toEqual(
      failed(`${PATH}/calendar/dates/2031-04-07`, "missing_date", { date: "2031-04-07" }),
    );
  });
});
