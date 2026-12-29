import { type CommonType, SourceError } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import {
  BOOLEAN_CHARS,
  type CellOptions,
  createRowConverter,
  createTypeInferrer,
  NUMBER_CHARS,
  valueChars,
} from "./cells";
import { MAX_CELL_CHARS, MAX_ROW_CHARS } from "./limits";

const POINT: CellOptions = { decimalSeparator: "point", nullText: null };

/** Converts a single cell of a column of that type. */
function convertOne(type: CommonType, cell: string, options: CellOptions = POINT) {
  const convert = createRowConverter([{ name: "v", type }], options);
  return convert([cell], 2);
}

describe("el fin del día y el segundo intercalar en un archivo", () => {
  it("una celda con 24:00:00 o 23:59:60 no se pierde: llega como Postgres la entiende", () => {
    expect(convertOne("time", "24:00:00").values).toEqual(["24:00:00"]);
    expect(convertOne("time", "23:59:60").values).toEqual(["24:00:00"]);
    expect(convertOne("datetime", "2024-01-01 24:00:00").values).toEqual(["2024-01-02T00:00:00"]);
    expect(convertOne("datetime", "2016-12-31T23:59:60Z").values).toEqual(["2017-01-01T00:00:00Z"]);
  });

  it("un segundo intercalar con fracción, escrito con la hora de un lugar, tampoco se pierde", () => {
    expect(convertOne("datetime", "2017-01-01T08:59:60.5+09:00").values).toEqual([
      "2017-01-01T00:00:00.5Z",
    ]);
    expect(convertOne("datetime", "2016-06-30 12:00:60.25").values).toEqual([
      "2016-06-30T12:01:00.25",
    ]);
    expect(convertOne("time", "12:00:60.5").values).toEqual(["12:01:00.5"]);
    // What passes the end of the day is not a value, as in Postgres: in a file it is an error that
    // is seen, not a null.
    for (const [type, cell] of [
      ["time", "23:59:60.5"],
      ["time", "24:00:00.5"],
      ["datetime", "2016-12-31T23:59:60.5Z"],
    ] as const) {
      expect(() => convertOne(type, cell), cell).toThrow(SourceError);
    }
  });
});

describe("cuánto pesa un valor convertido", () => {
  it("un texto pesa su largo, un número y un booleano un peso fijo, y un nulo nada", () => {
    expect(valueChars("hola")).toBe(4);
    expect(valueChars(null)).toBe(0);
    expect(valueChars(42)).toBe(NUMBER_CHARS);
    expect(valueChars(true)).toBe(BOOLEAN_CHARS);
    expect(valueChars(false)).toBe(BOOLEAN_CHARS);
    // A written number never exceeds that weight.
    expect(String(-Number.MAX_VALUE).length).toBeLessThanOrEqual(NUMBER_CHARS);
    expect(String(-Number.MIN_VALUE).length).toBeLessThanOrEqual(NUMBER_CHARS);
    expect(String(Number.MIN_SAFE_INTEGER).length).toBeLessThanOrEqual(NUMBER_CHARS);
  });

  it("un JSON pesa el largo de su texto", () => {
    expect(valueChars({ a: [1, 2, "x"] })).toBe(JSON.stringify({ a: [1, 2, "x"] }).length);
    expect(valueChars([])).toBe(2);
  });
});

describe("ninguna conversión da un valor sin tope", () => {
  // Each case is the worst that fits in the type: the shortest to write that weighs most converted.
  const worst: readonly (readonly [CommonType, string, number])[] = [
    // A thousand digits, the point and the sign.
    ["decimal", "1e999", 1000],
    ["decimal", "-1e-999", 1002],
    ["decimal", "-9e-999", 1002],
    ["decimal", `-0.${"0".repeat(998)}1`, 1002],
    ["decimal", `-${"9".repeat(1000)}`, 1001],
    ["integer", `-${"9".repeat(1000)}`, 1001],
    ["integer", "9007199254740993", 16],
    ["float", "1.7976931348623157e308", NUMBER_CHARS],
    ["boolean", "yes", BOOLEAN_CHARS],
    ["date", "9999-12-31", 10],
    ["datetime", "9999-12-31T23:59:59.999999999+00:00", 30],
    ["datetime", "0001-01-01 00:00-00:00", 20],
    ["time", "23:59:59.999999999", 18],
    ["time", "00:00", 8],
    ["binary", "AAAA", 4],
  ];

  it.each(worst)("%s «%s» pesa a lo más %i caracteres", (type, cell, max) => {
    const { chars } = convertOne(type, cell);
    expect(chars).toBeGreaterThan(0);
    expect(chars).toBeLessThanOrEqual(max);
  });

  it("con coma decimal pesa lo mismo", () => {
    const options: CellOptions = { decimalSeparator: "comma", nullText: null };
    expect(convertOne("decimal", "-1e-999", options).chars).toBeLessThanOrEqual(1002);
    expect(convertOne("decimal", "1,5e999", options).chars).toBeLessThanOrEqual(1002);
  });

  it("un número que daría más de mil dígitos es un error de configuración, no un valor enorme", () => {
    for (const [type, cell] of [
      ["decimal", "1e1000"],
      ["decimal", "1e-1000"],
      ["decimal", "1e999999999"],
      ["integer", "9".repeat(1001)],
    ] as const) {
      expect(() => convertOne(type, cell)).toThrow(SourceError);
    }
  });

  it("un texto pesa su largo, hasta el tope de una celda", () => {
    const cell = "x".repeat(MAX_CELL_CHARS);
    expect(convertOne("text", cell).chars).toBe(MAX_CELL_CHARS);
  });

  it("un JSON que convertido pesa más que el tope de una celda no se lee", () => {
    // `1e20` is four characters and is saved with twenty-one: the list grows more than four times.
    const cell = `[${Array.from({ length: 100_000 }, () => "1e20").join(",")}]`;
    expect(cell.length).toBeLessThan(MAX_CELL_CHARS);
    let failure: unknown;
    try {
      convertOne("json", cell);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(SourceError);
    expect((failure as SourceError).errorClass).toBe("configuration");
    // The error names the row and the column, never the value.
    expect((failure as SourceError).sourceMessage).toBe('row 2, column "v" cannot be read as json');
  });

  it("un JSON corriente se pesa por su texto", () => {
    const { values, chars } = convertOne("json", '{ "a": [1, 2], "b": "x" }');
    expect(values).toEqual([{ a: [1, 2], b: "x" }]);
    expect(chars).toBe('{"a":[1,2],"b":"x"}'.length);
  });
});

describe("el peso de una fila", () => {
  it("suma el de sus valores ya convertidos, no el texto crudo", () => {
    const convert = createRowConverter(
      [
        { name: "a", type: "decimal" },
        { name: "b", type: "text" },
        { name: "c", type: "integer" },
        { name: "d", type: "boolean" },
        { name: "e", type: "text" },
      ],
      POINT,
    );
    const row = convert(["1e999", "hola", "7", "true", null], 2);
    expect(row.chars).toBe(1000 + 4 + NUMBER_CHARS + BOOLEAN_CHARS + 0);
    expect(row.values).toHaveLength(5);
  });
});

describe("una fila ya convertida tampoco pasa del tope de una fila", () => {
  const columns = (count: number, type: CommonType) =>
    Array.from({ length: count }, (_, index) => ({ name: `c${index}`, type }));

  it("ocho textos de un millón caben", () => {
    const convert = createRowConverter(columns(8, "text"), POINT);
    const row = convert(
      Array.from({ length: 8 }, () => "x".repeat(MAX_CELL_CHARS)),
      2,
    );
    expect(row.chars).toBe(8 * MAX_CELL_CHARS);
    expect(row.chars).toBeLessThanOrEqual(MAX_ROW_CHARS);
  }, 60_000);

  it("una fila que crece al convertirse y pasa del tope es un error de configuración", () => {
    // Each list of `1e20` takes 200,000 characters in the file and 880,000 once converted: the ten
    // together are 2 million raw, which the reader lets through, and 8.8 million converted.
    const cell = `[${Array.from({ length: 40_000 }, () => "1e20").join(",")}]`;
    const cells = Array.from({ length: 10 }, () => cell);
    expect(cells.length * cell.length).toBeLessThan(MAX_ROW_CHARS);
    const convert = createRowConverter(columns(10, "json"), POINT);
    let failure: unknown;
    try {
      convert(cells, 7);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(SourceError);
    expect((failure as SourceError).errorClass).toBe("configuration");
    // The error names the row, never the value.
    expect((failure as SourceError).sourceMessage).toBe(
      `row 7 is longer than ${MAX_ROW_CHARS} characters once its values are read`,
    );
    // Nine of those lists do fit.
    expect(createRowConverter(columns(9, "json"), POINT)(cells.slice(0, 9), 7).chars).toBe(
      9 * 880_001,
    );
  }, 60_000);
});

describe("la marca decimal y el orden de las fechas en automático (ADR 0224)", () => {
  const AUTO: CellOptions = { decimalSeparator: "auto", dateOrder: "auto", nullText: null };

  /** The type and values of each column of a table of texts. */
  function read(rows: readonly (readonly (string | null)[])[], options: CellOptions = AUTO) {
    const inferrer = createTypeInferrer(rows[0]?.length ?? 0, options);
    for (const row of rows) inferrer.observe(row);
    const { types, readings } = inferrer.resolve();
    const columns = types.map((type, index) => ({ name: `c${index}`, type }));
    const convert = createRowConverter(columns, options, readings);
    return { types, rows: rows.map((row, index) => convert(row, index + 2).values) };
  }

  it("un valor sin ambigüedad de la columna decide la marca para todos", () => {
    expect(read([["1.234"], ["12,5"]])).toEqual({ types: ["decimal"], rows: [["1234"], ["12.5"]] });
    expect(read([["1,234"], ["12.5"]])).toEqual({ types: ["decimal"], rows: [["1234"], ["12.5"]] });
    expect(read([["1.234.567"]])).toEqual({ types: ["integer"], rows: [[1234567]] });
    expect(read([["1,234,567"]])).toEqual({ types: ["integer"], rows: [[1234567]] });
  });

  it("si la columna no alcanza, decide el resto del archivo", () => {
    expect(read([["1.234", "0,5"]]).rows).toEqual([[1234, "0.5"]]);
    expect(read([["1.234", "0.5"]]).rows).toEqual([["1.234", "0.5"]]);
    expect(read([["03/04/2026", "26/12/2026"]]).rows).toEqual([["2026-04-03", "2026-12-26"]]);
    expect(read([["03/04/2026", "12/26/2026"]]).rows).toEqual([["2026-03-04", "2026-12-26"]]);
  });

  it("agrupar de a tres no dice nada de las otras columnas: también se escriben así los códigos", () => {
    // An account or an address is read as a number (ADR 0224), but a 1.125 of another column does
    // not for that become one thousand one hundred twenty-five.
    for (const code of ["1.101.001", "192.168.100.200", "1,101,001"]) {
      const mark = code.includes(",") ? "1,125" : "1.125";
      const { types, rows } = read([[code, mark]]);
      expect([code, types[1], rows[0]?.[1]]).toEqual([code, "text", mark]);
    }
    // With both separators it is seen which is the decimal one.
    expect(read([["1.101,5", "1.125"]]).rows).toEqual([["1101.5", 1125]]);
  });

  it("si nada lo dice, o el archivo se contradice, no se adivina", () => {
    expect(read([["1.234"]]).types).toEqual(["text"]);
    expect(read([["1,234"]]).types).toEqual(["text"]);
    expect(read([["1.234", "0,5", "0.5"]]).types).toEqual(["text", "decimal", "decimal"]);
    expect(read([["03/04/2026"]]).types).toEqual(["text"]);
    expect(read([["26/12/2026"], ["12/26/2026"]]).types).toEqual(["text"]);
    expect(read([["03/04/2026", "26/12/2026", "12/26/2026"]]).types).toEqual([
      "text",
      "date",
      "date",
    ]);
  });

  it("lo que se lee igual de las dos formas no necesita que se sepa cuál es", () => {
    expect(read([["7"], ["-12"]])).toEqual({ types: ["integer"], rows: [[7], [-12]] });
    expect(read([["05/05/2026"]])).toEqual({ types: ["date"], rows: [["2026-05-05"]] });
  });

  it("los códigos y lo que no son grupos de tres siguen siendo texto", () => {
    for (const cell of ["007", "0.123.456", "1.23.456", "12,34,567", "1.234,567.8", "26/12/26"]) {
      expect(read([[cell, "0,5"]]).types[0], cell).toBe("text");
    }
  });

  it("una fecha lleva su hora, y la ISO se lee siempre", () => {
    expect(read([["26/12/2026 9:05"], ["2026-01-02T10:00:00"]])).toEqual({
      types: ["datetime"],
      rows: [["2026-12-26T09:05:00"], ["2026-01-02T10:00:00"]],
    });
    expect(read([["26.12.2026"], ["2026-01-02"]]).types).toEqual(["date"]);
    expect(read([["31/02/2026"]]).types).toEqual(["text"]);
  });

  it("sin pedir el orden de las fechas solo se leen las ISO", () => {
    const canonical: CellOptions = { decimalSeparator: "canonical", nullText: null };
    expect(read([["26/12/2026", "1,5", "1.5"]], canonical).types).toEqual([
      "text",
      "text",
      "decimal",
    ]);
  });
});

describe("punto sin separador de miles (plain)", () => {
  it("no lee 2,500 como número, y dice que se elija la marca", () => {
    const options = { decimalSeparator: "plain", dateOrder: "iso", nullText: null } as const;
    const inferrer = createTypeInferrer(1, options);
    inferrer.observe(["2,500"]);
    expect(inferrer.resolve().types).toEqual(["text"]);
    const convert = createRowConverter([{ name: "n", type: "integer" }], options);
    expect(convert(["2500"], 1).values).toEqual([2500]);
    expect(() => convert(["2,500"], 2)).toThrow(
      expect.objectContaining({
        sourceMessage: expect.stringContaining("choose the decimal mark"),
      }),
    );
  });
});
