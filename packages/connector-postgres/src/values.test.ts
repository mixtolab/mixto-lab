import { isCommonValue } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import {
  columnsOf,
  commonTypeOfOid,
  createRowConverter,
  paramText,
  RAW_TEXT_TYPES,
} from "./values";

const OID = {
  bool: 16,
  bytea: 17,
  int8: 20,
  int4: 23,
  text: 25,
  json: 114,
  float8: 701,
  date: 1082,
  time: 1083,
  timestamp: 1114,
  timestamptz: 1184,
  numeric: 1700,
  uuid: 2950,
  jsonb: 3802,
  textArray: 1009,
  interval: 1186,
};

describe("commonTypeOfOid", () => {
  it("lleva cada tipo reconocido a su tipo común", () => {
    expect(commonTypeOfOid(OID.bool)).toBe("boolean");
    expect(commonTypeOfOid(OID.bytea)).toBe("binary");
    expect(commonTypeOfOid(OID.int8)).toBe("integer");
    expect(commonTypeOfOid(OID.int4)).toBe("integer");
    expect(commonTypeOfOid(OID.float8)).toBe("float");
    expect(commonTypeOfOid(OID.numeric)).toBe("decimal");
    expect(commonTypeOfOid(OID.date)).toBe("date");
    expect(commonTypeOfOid(OID.time)).toBe("time");
    expect(commonTypeOfOid(OID.timestamp)).toBe("datetime");
    expect(commonTypeOfOid(OID.timestamptz)).toBe("datetime");
    expect(commonTypeOfOid(OID.json)).toBe("json");
    expect(commonTypeOfOid(OID.jsonb)).toBe("json");
  });

  it("deja como texto lo que no reconoce", () => {
    for (const oid of [OID.uuid, OID.textArray, OID.interval, 999_999]) {
      expect(commonTypeOfOid(oid)).toBe("text");
    }
  });
});

describe("createRowConverter", () => {
  const fields = [
    { name: "a", dataTypeID: OID.int8 },
    { name: "b", dataTypeID: OID.numeric },
    { name: "c", dataTypeID: OID.bool },
    { name: "d", dataTypeID: OID.timestamptz },
    { name: "e", dataTypeID: OID.timestamp },
    { name: "f", dataTypeID: OID.bytea },
    { name: "g", dataTypeID: OID.jsonb },
    { name: "h", dataTypeID: OID.uuid },
    { name: "i", dataTypeID: OID.float8 },
  ];
  const columns = columnsOf(fields);
  const convert = createRowConverter(columns);

  it("entrega cada valor en la forma única de su tipo", () => {
    const row = convert([
      "9007199254740993",
      "-1234.5600",
      "t",
      "2031-03-04 08:15:30.25+00",
      "2031-03-04 10:15:30",
      "\\x00ff",
      '{"canal": "web", "lista": [1, null]}',
      "5b0a5d8c-0000-4000-8000-000000000000",
      "2.5",
    ]);
    expect(row).toEqual([
      "9007199254740993",
      "-1234.5600",
      true,
      "2031-03-04T08:15:30.25Z",
      "2031-03-04T10:15:30",
      "AP8=",
      { canal: "web", lista: [1, null] },
      "5b0a5d8c-0000-4000-8000-000000000000",
      2.5,
    ]);
    columns.forEach((column, index) => {
      expect(isCommonValue(column.type, row[index])).toBe(true);
    });
  });

  it("deja nulo lo nulo y lo que el tipo no puede representar", () => {
    expect(convert([null, null, null, null, null, null, null, null, null])).toEqual(
      Array(9).fill(null),
    );
    const odd = createRowConverter(
      columnsOf([
        { name: "x", dataTypeID: OID.float8 },
        { name: "y", dataTypeID: OID.timestamp },
        { name: "z", dataTypeID: OID.date },
      ]),
    );
    expect(odd(["NaN", "infinity", "-infinity"])).toEqual([null, null, null]);
  });

  it("el fin del día y el segundo intercalar no llegan nulos", () => {
    const clock = createRowConverter(
      columnsOf([
        { name: "a", dataTypeID: OID.time },
        { name: "b", dataTypeID: OID.timestamp },
        { name: "c", dataTypeID: OID.timestamptz },
      ]),
    );
    expect(clock(["24:00:00", "2024-01-01 24:00:00", "2024-01-01 24:00:00+02"])).toEqual([
      "24:00:00",
      "2024-01-02T00:00:00",
      "2024-01-01T22:00:00Z",
    ]);
    expect(clock(["23:59:60", "2016-12-31 23:59:60", "2016-12-31 23:59:60+00"])).toEqual([
      "24:00:00",
      "2017-01-01T00:00:00",
      "2017-01-01T00:00:00Z",
    ]);
  });

  it("no acepta un binario que no venga en hexadecimal", () => {
    const binary = createRowConverter(columnsOf([{ name: "f", dataTypeID: OID.bytea }]));
    expect(() => binary(["abc"])).toThrow(TypeError);
  });
});

describe("paramText", () => {
  it("escribe cada valor como lo recibe el servidor", () => {
    const param = <T extends "text" | "integer" | "boolean" | "float" | "decimal">(
      type: T,
      value: unknown,
    ) => ({ name: "p1", type, value }) as never;
    expect(paramText(param("text", "O'Brien"))).toBe("O'Brien");
    expect(paramText(param("integer", "9007199254740993"))).toBe("9007199254740993");
    expect(paramText(param("integer", 42))).toBe("42");
    expect(paramText(param("boolean", true))).toBe("true");
    expect(paramText(param("boolean", false))).toBe("false");
    expect(paramText(param("float", 2.5))).toBe("2.5");
    expect(paramText(param("decimal", "-0.10"))).toBe("-0.10");
    expect(paramText(param("text", null))).toBeNull();
  });
});

describe("RAW_TEXT_TYPES", () => {
  it("no interpreta ningún valor", () => {
    expect(RAW_TEXT_TYPES.getTypeParser()("2031-03-04")).toBe("2031-03-04");
  });
});
