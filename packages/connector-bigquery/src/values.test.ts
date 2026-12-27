import { isCommonValue, type QueryParam } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import {
  cellOf,
  columnOf,
  commonTypeOf,
  instantOf,
  parameterTypeOf,
  queryParameterOf,
  rowsOf,
  type SchemaField,
  schemaFieldsOf,
} from "./values";

const field = (type: string, extra: Partial<SchemaField> = {}): SchemaField => ({
  name: "c",
  type,
  mode: "NULLABLE",
  fields: [],
  ...extra,
});

describe("tipos", () => {
  it("cada tipo de la fuente llega a uno de los diez comunes", () => {
    const expected: Record<string, string> = {
      STRING: "text",
      INTEGER: "integer",
      INT64: "integer",
      FLOAT: "float",
      FLOAT64: "float",
      NUMERIC: "decimal",
      BIGNUMERIC: "decimal",
      BOOLEAN: "boolean",
      BOOL: "boolean",
      DATE: "date",
      DATETIME: "datetime",
      TIMESTAMP: "datetime",
      TIME: "time",
      JSON: "json",
      BYTES: "binary",
      GEOGRAPHY: "text",
      INTERVAL: "text",
    };
    for (const [source, common] of Object.entries(expected)) {
      expect(commonTypeOf(field(source))).toBe(common);
    }
  });

  it("un arreglo o un registro llega como JSON, y la columna dice de qué", () => {
    expect(commonTypeOf(field("STRING", { mode: "REPEATED" }))).toBe("json");
    expect(commonTypeOf(field("RECORD"))).toBe("json");
    expect(columnOf(field("STRING", { mode: "REPEATED" })).sourceType).toBe("ARRAY<STRING>");
    expect(columnOf(field("INTEGER", { mode: "REQUIRED" })).nullable).toBe(false);
  });

  it("el esquema que no se entiende queda como texto, sin fallar", () => {
    expect(schemaFieldsOf(undefined)).toEqual([]);
    expect(schemaFieldsOf({ fields: [42, { name: "a" }] })).toMatchObject([
      { name: "", type: "STRING" },
      { name: "a", type: "STRING", mode: "NULLABLE" },
    ]);
  });
});

describe("valores", () => {
  it("un instante en microsegundos se escribe en UTC, sin ceros al final", () => {
    expect(instantOf(0n)).toBe("1970-01-01T00:00:00Z");
    expect(instantOf(1_930_000_000_250_000n)).toBe("2031-02-27T23:06:40.25Z");
    expect(instantOf(-1n)).toBe("1969-12-31T23:59:59.999999Z");
    expect(instantOf(-62_135_596_800_000_000n)).toBe("0001-01-01T00:00:00Z");
    expect(instantOf(253_402_300_799_999_999n)).toBe("9999-12-31T23:59:59.999999Z");
  });

  it("un instante fuera de los años 1 a 9999 llega como nulo", () => {
    expect(instantOf(-62_135_596_800_000_001n)).toBeNull();
    expect(instantOf(253_402_300_800_000_000n)).toBeNull();
    expect(cellOf(field("TIMESTAMP"), "9223372036854775807")).toBeNull();
  });

  it("cada tipo escalar sale en su forma única", () => {
    const cases: [string, unknown][] = [
      ["INTEGER", "9007199254740993"],
      ["INTEGER", "42"],
      ["NUMERIC", "-0.000000001"],
      ["BIGNUMERIC", "123456789012345678901234567890.12345678901234567890"],
      ["FLOAT", "2.5"],
      ["BOOLEAN", "true"],
      ["DATE", "2032-02-29"],
      ["DATETIME", "1999-12-31T23:59:59.5"],
      ["TIMESTAMP", "1930000000250000"],
      ["TIME", "23:59:59.5"],
      ["JSON", '{"a":[1,"dos",null]}'],
      ["BYTES", "AQID"],
      ["STRING", "Íñigo 東京"],
    ];
    for (const [type, raw] of cases) {
      const value = cellOf(field(type), raw);
      expect(isCommonValue(commonTypeOf(field(type)), value), `${type} ${String(raw)}`).toBe(true);
    }
    expect(cellOf(field("INTEGER"), "9007199254740993")).toBe("9007199254740993");
    expect(cellOf(field("INTEGER"), "42")).toBe(42);
    expect(cellOf(field("JSON"), '{"a":[1,"dos",null]}')).toEqual({ a: [1, "dos", null] });
    expect(cellOf(field("TIMESTAMP"), "1930000000250000")).toBe("2031-02-27T23:06:40.25Z");
  });

  it("lo que un tipo no puede representar llega como nulo", () => {
    expect(cellOf(field("FLOAT"), "NaN")).toBeNull();
    expect(cellOf(field("FLOAT"), "Infinity")).toBeNull();
    expect(cellOf(field("FLOAT"), "-Infinity")).toBeNull();
    expect(cellOf(field("JSON"), "{no es json")).toBeNull();
    expect(cellOf(field("STRING"), null)).toBeNull();
  });

  it("un valor que no es de su columna es una falla, sin repetir el valor", () => {
    for (const [type, raw] of [
      ["BOOLEAN", "tal vez"],
      ["STRING", 7],
      ["INTEGER", { x: 1 }],
    ] as const) {
      expect(() => cellOf(field(type), raw)).toThrow();
    }
    try {
      cellOf(field("BOOLEAN"), "valor-secreto-de-fila");
    } catch (error) {
      expect(String(error)).not.toContain("valor-secreto-de-fila");
    }
  });

  it("un arreglo y un registro anidados salen como JSON", () => {
    const array = field("STRING", { mode: "REPEATED" });
    expect(cellOf(array, [{ v: "a" }, { v: null }, { v: "c" }])).toEqual(["a", null, "c"]);
    const record = field("RECORD", {
      fields: [
        field("INTEGER", { name: "n" }),
        field("TIMESTAMP", { name: "t" }),
        field("NUMERIC", { name: "d" }),
      ],
    });
    expect(cellOf(record, { f: [{ v: "3" }, { v: "1930000000250000" }, { v: "1.50" }] })).toEqual({
      n: 3,
      t: "2031-02-27T23:06:40.25Z",
      d: "1.50",
    });
  });

  it("las filas de una página se convierten por columna, y una fila de otro largo es una falla", () => {
    const fields = [field("INTEGER", { name: "id" }), field("STRING", { name: "texto" })];
    expect(
      rowsOf(fields, [{ f: [{ v: "1" }, { v: "uno" }] }, { f: [{ v: "2" }, { v: null }] }]),
    ).toEqual([
      [1, "uno"],
      [2, null],
    ]);
    expect(() => rowsOf(fields, [{ f: [{ v: "1" }] }])).toThrow();
    expect(rowsOf(fields, undefined)).toEqual([]);
  });
});

describe("parámetros", () => {
  const param = (type: QueryParam["type"], value: unknown): QueryParam =>
    ({ name: "p1", type, value }) as QueryParam;

  it("cada tipo común va con su tipo de la fuente", () => {
    expect(parameterTypeOf(param("text", "a"))).toBe("STRING");
    expect(parameterTypeOf(param("integer", 1))).toBe("INT64");
    expect(parameterTypeOf(param("float", 1.5))).toBe("FLOAT64");
    expect(parameterTypeOf(param("boolean", true))).toBe("BOOL");
    expect(parameterTypeOf(param("date", "2031-03-04"))).toBe("DATE");
    expect(parameterTypeOf(param("time", "10:15:30"))).toBe("TIME");
  });

  it("un instante es TIMESTAMP y una hora de reloj es DATETIME", () => {
    expect(parameterTypeOf(param("datetime", "2031-03-04T08:15:30Z"))).toBe("TIMESTAMP");
    expect(parameterTypeOf(param("datetime", "2031-03-04T10:15:30"))).toBe("DATETIME");
  });

  it("un decimal que cabe en el tipo corto es NUMERIC; si no, BIGNUMERIC", () => {
    expect(parameterTypeOf(param("decimal", "12345678901234567890.123456789"))).toBe("NUMERIC");
    expect(parameterTypeOf(param("decimal", "-0.000000001"))).toBe("NUMERIC");
    expect(parameterTypeOf(param("decimal", "0.0000000001"))).toBe("BIGNUMERIC");
    expect(parameterTypeOf(param("decimal", `1${"0".repeat(30)}`))).toBe("BIGNUMERIC");
  });

  it("el valor viaja como texto y el nulo como nulo", () => {
    expect(queryParameterOf(param("integer", 42))).toEqual({
      parameterType: { type: "INT64" },
      parameterValue: { value: "42" },
    });
    expect(queryParameterOf(param("boolean", false)).parameterValue.value).toBe("false");
    expect(queryParameterOf(param("text", null)).parameterValue.value).toBeNull();
  });
});
