/**
 * Valores de los parámetros: tipos, valores por defecto, validación y la forma estable. Los
 * datos son inventados; la zona horaria es un dato de la prueba.
 */
import { AppError, type DatasetParameter, isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import type { QueryContext } from "./context";
import {
  compareDecimals,
  normalizedParameters,
  PARAMETER_MAX_PROBLEMS,
  type ParameterProblem,
  resolveParameters,
} from "./parameters";
import { declare } from "./testing/declarations";

const CONTEXT: QueryContext = {
  user: { email: "ana@ejemplo.test", groups: ["ventas"] },
  workspace: { timezone: "America/Bogota", weekStart: 1 },
  // 2031-06-04 a las 03:00 UTC: en la zona de prueba todavía es el día 3.
  now: new Date("2031-06-04T03:00:00Z"),
};

function problemsOf(
  declarations: readonly DatasetParameter[],
  input: unknown,
  context = CONTEXT,
): readonly ParameterProblem[] {
  try {
    resolveParameters(declarations, input, context);
  } catch (error) {
    if (isAppError(error) && error.details.reason === "invalid_parameters") {
      return error.details.problems as ParameterProblem[];
    }
    throw error;
  }
  return [];
}

const one = (declaration: DatasetParameter, value: unknown) =>
  resolveParameters([declaration], { [declaration.name]: value }, CONTEXT).get(declaration.name);

const problem = (declaration: DatasetParameter, value: unknown) =>
  problemsOf([declaration], { [declaration.name]: value }).map((p) => p.problem);

describe("valores por defecto y sin valor", () => {
  const region = declare.text("region", { default: "norte" });

  it("lo que no viene toma su valor por defecto", () => {
    const values = resolveParameters([region], {}, CONTEXT);
    expect(values.get("region")).toEqual({
      kind: "scalar",
      value: { type: "text", value: "norte" },
    });
    expect(resolveParameters([region], undefined, CONTEXT).get("region")).not.toBeNull();
  });

  it("lo que viene en null queda sin valor aunque tenga uno por defecto", () => {
    expect(resolveParameters([region], { region: null }, CONTEXT).get("region")).toBeNull();
  });

  it("un obligatorio sin valor corta", () => {
    const required = declare.text("cliente", { required: true });
    expect(problemsOf([required], {})).toEqual([{ parameter: "cliente", problem: "required" }]);
    expect(problemsOf([required], { cliente: null })).toEqual([
      { parameter: "cliente", problem: "required" },
    ]);
  });

  it("una lista vacía es lo mismo que sin valor", () => {
    expect(one(declare.list("ids"), [])).toBeNull();
    expect(problem(declare.list("ids", { required: true }), [])).toEqual(["required"]);
  });

  it("lo que no se declaró corta, y junta todos los problemas", () => {
    expect(problemsOf([declare.number("n")], { n: "x", otro: 1 })).toEqual([
      { parameter: "otro", problem: "unknown_parameter" },
      { parameter: "n", problem: "wrong_type" },
    ]);
  });

  it("los valores van en un objeto llano", () => {
    for (const input of [[], "a", 3, new Map(), new Date(0)]) {
      expect(() => resolveParameters([], input, CONTEXT)).toThrow(AppError);
    }
  });
});

describe("cada tipo", () => {
  it("texto: largo, carácter nulo y Unicode roto", () => {
    const name = declare.text("nombre", { validation: { minLength: 2, maxLength: 5 } });
    expect(one(name, "Ana")).toEqual({ kind: "scalar", value: { type: "text", value: "Ana" } });
    expect(problem(name, "A")).toEqual(["too_short"]);
    expect(problem(name, "Anabel")).toEqual(["too_long"]);
    expect(problem(name, "a\u0000b")).toEqual(["invalid_text"]);
    expect(problem(name, "a\ud800")).toEqual(["invalid_text"]);
    expect(problem(name, 12)).toEqual(["wrong_type"]);
    expect(problem(declare.text("t"), "x".repeat(100_001))).toEqual(["too_long"]);
  });

  it("número: decimal exacto, entero, límites", () => {
    const price = declare.number("precio", { validation: { min: 0, max: 100, integer: false } });
    expect(one(price, "12.50")).toEqual({
      kind: "scalar",
      value: { type: "decimal", value: "12.5" },
    });
    expect(one(price, 0)).toEqual({ kind: "scalar", value: { type: "decimal", value: "0" } });
    expect(problem(price, -0.01)).toEqual(["below_min"]);
    expect(problem(price, "100.0000000000000000001")).toEqual(["above_max"]);
    for (const bad of [" 1", "1 ", "", "1e", "0x10", "Infinity", Number.NaN, true, [1], {}]) {
      expect(problem(price, bad)).toEqual(["wrong_type"]);
    }
    const count = declare.number("cantidad", {
      validation: { min: null, max: null, integer: true },
    });
    expect(one(count, "9007199254740993")).toEqual({
      kind: "scalar",
      value: { type: "integer", value: "9007199254740993" },
    });
    expect(one(count, "7.000")).toEqual({ kind: "scalar", value: { type: "integer", value: 7 } });
    expect(problem(count, 7.5)).toEqual(["not_integer"]);
  });

  it("sí o no", () => {
    expect(one(declare.boolean("activo"), false)).toEqual({
      kind: "scalar",
      value: { type: "boolean", value: false },
    });
    expect(problem(declare.boolean("activo"), "false")).toEqual(["wrong_type"]);
  });

  it("fecha: fija o relativa a hoy en la zona del espacio", () => {
    const day = declare.date("dia", { validation: { min: "2031-01-01", max: "2031-12-31" } });
    expect(one(day, "2031-06-01")).toEqual({
      kind: "scalar",
      value: { type: "date", value: "2031-06-01" },
    });
    expect(one(day, { kind: "fixed", value: "2031-06-01" })).toEqual(one(day, "2031-06-01"));
    expect(one(day, { kind: "relative", preset: "today" })).toEqual({
      kind: "scalar",
      value: { type: "date", value: "2031-06-03" },
    });
    expect(problem(day, "2030-12-31")).toEqual(["below_min"]);
    expect(problem(day, "2032-01-01")).toEqual(["above_max"]);
    for (const bad of [
      "2031-02-30",
      "2031-06-01T00:00",
      { kind: "relative", preset: "tomorrow" },
      { kind: "relative", preset: "today", extra: 1 },
      { kind: "fixed", value: "2031-06-01", extra: 1 },
    ]) {
      expect(problem(day, bad)).toEqual(["wrong_type"]);
    }
  });

  it("un valor por defecto relativo se resuelve con el día de hoy", () => {
    const day = declare.date("dia", { default: { kind: "relative", preset: "yesterday" } });
    expect(resolveParameters([day], {}, CONTEXT).get("dia")).toEqual({
      kind: "scalar",
      value: { type: "date", value: "2031-06-02" },
    });
  });

  it("rango: fijo o relativo, con tope de días", () => {
    const range = declare.range("periodo", { validation: { maxDays: 31 } });
    expect(one(range, { kind: "fixed", from: "2031-06-01", to: "2031-06-30" })).toEqual({
      kind: "range",
      from: "2031-06-01",
      to: "2031-06-30",
    });
    expect(one(range, { kind: "relative", preset: "last_days", days: 7, previous: true })).toEqual({
      kind: "range",
      from: "2031-05-21",
      to: "2031-05-27",
    });
    expect(problem(range, { kind: "fixed", from: "2031-06-30", to: "2031-06-01" })).toEqual([
      "invalid_range",
    ]);
    expect(problem(range, { kind: "fixed", from: "2031-01-01", to: "2031-12-31" })).toEqual([
      "range_too_long",
    ]);
    for (const bad of [
      { kind: "relative", preset: "last_days", days: null, previous: false },
      { kind: "relative", preset: "this_week", days: 3, previous: false },
      { kind: "relative", preset: "last_days", days: 1e9, previous: false },
      { kind: "relative", preset: "this_week", days: null },
      { kind: "relative", preset: "this_week", days: null, previous: "no" },
      { kind: "fixed", from: "2031-06-01" },
      "2031-06-01",
    ]) {
      expect(problem(range, bad)).toEqual(["wrong_type"]);
    }
  });

  it("un rango relativo que sale del calendario es un problema del parámetro", () => {
    const range = declare.range("periodo");
    const early = { ...CONTEXT, now: new Date("0001-01-01T12:00:00Z") };
    expect(
      problemsOf(
        [range],
        { periodo: { kind: "relative", preset: "this_year", days: null, previous: true } },
        early,
      ),
    ).toEqual([{ parameter: "periodo", problem: "out_of_calendar" }]);
  });

  it("lista: elementos del tipo declarado y tope", () => {
    const ids = declare.list("ids", { itemType: "number", validation: { maxItems: 3 } });
    expect(one(ids, [1, "2.5"])).toEqual({
      kind: "list",
      values: [
        { type: "decimal", value: "1" },
        { type: "decimal", value: "2.5" },
      ],
    });
    expect(problem(ids, [1, 2, 3, 4])).toEqual(["too_many_items"]);
    expect(problem(ids, [1, "x"])).toEqual(["wrong_type"]);
    expect(problem(ids, "1,2")).toEqual(["wrong_type"]);
    expect(problem(declare.list("nombres"), Array(101).fill("a"))).toEqual(["too_many_items"]);
  });

  it("opción: solo una de las declaradas", () => {
    const status = declare.choice("estado", ["abierto", "cerrado"]);
    expect(one(status, "abierto")).toEqual({
      kind: "scalar",
      value: { type: "text", value: "abierto" },
    });
    expect(problem(status, "Abierto")).toEqual(["not_an_option"]);
    expect(problem(status, ["abierto"])).toEqual(["wrong_type"]);
  });
});

describe("el error", () => {
  it("nombra el parámetro y el problema, nunca el valor", () => {
    const secret = "valor-que-no-debe-salir-91";
    try {
      resolveParameters([declare.number("n")], { n: secret }, CONTEXT);
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      expect(JSON.stringify(error)).not.toContain(secret);
      expect(String(error)).not.toContain(secret);
    }
  });

  it("nombra solo los primeros problemas, mande lo que mande quien pregunta", () => {
    const input = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`no_${i}`, 1]));
    const problems = problemsOf([declare.number("n")], input);
    expect(problems).toHaveLength(PARAMETER_MAX_PROBLEMS);
    try {
      resolveParameters([declare.number("n")], input, CONTEXT);
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error) && error.message.length).toBeLessThan(400);
    }
  });

  it("recorta los nombres que no se declararon", () => {
    const long = "x".repeat(500);
    expect(problemsOf([], { [long]: 1 })).toEqual([
      { parameter: "x".repeat(64), problem: "unknown_parameter" },
    ]);
  });
});

describe("la forma estable", () => {
  it("no depende del orden en que llegan los valores", () => {
    const declarations = [declare.text("b"), declare.number("a"), declare.range("c")];
    const first = resolveParameters(
      declarations,
      { b: "x", a: 1, c: { kind: "fixed", from: "2031-01-01", to: "2031-01-02" } },
      CONTEXT,
    );
    const second = resolveParameters(
      [...declarations].reverse(),
      { c: { kind: "fixed", from: "2031-01-01", to: "2031-01-02" }, a: "1.0", b: "x" },
      CONTEXT,
    );
    expect(JSON.stringify(normalizedParameters(first))).toBe(
      JSON.stringify(normalizedParameters(second)),
    );
    expect(normalizedParameters(first)).toEqual({
      a: ["decimal", "1"],
      b: ["text", "x"],
      c: { from: "2031-01-01", to: "2031-01-02" },
    });
  });

  it("compara decimales sin perder precisión", () => {
    expect(compareDecimals("10", "9")).toBe(1);
    expect(compareDecimals("-10", "-9")).toBe(-1);
    expect(compareDecimals("0.1", "0.10")).toBe(0);
    expect(compareDecimals("9007199254740993", "9007199254740992")).toBe(1);
    expect(compareDecimals("-0.5", "0.1")).toBe(-1);
  });
});
