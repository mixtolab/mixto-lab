import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  COMMON_TYPES,
  type CommonType,
  createRowEncoder,
  decimalToNumber,
  integerToBigInt,
  integerToNumber,
  isCommonType,
  isCommonValue,
  isInstant,
  toCommonValue,
} from "./values";

/** What comes in from the source and the single form in which it must come out. */
const CONVERSIONS: Record<CommonType, readonly (readonly [unknown, unknown])[]> = {
  text: [
    ["hola", "hola"],
    ["", ""],
    ["Íñigo 東京 🧪", "Íñigo 東京 🧪"],
  ],
  integer: [
    [42, 42],
    [-7, -7],
    [-0, 0],
    [42n, 42],
    ["42", 42],
    ["+42", 42],
    ["-0", 0],
    ["00012", 12],
    [9007199254740991n, 9007199254740991],
    ["9007199254740991", 9007199254740991],
    // What does not fit exactly in a number travels as text, with all its digits.
    [9007199254740992n, "9007199254740992"],
    ["9007199254740993", "9007199254740993"],
    ["-9223372036854775808", "-9223372036854775808"],
    ["+18446744073709551615", "18446744073709551615"],
  ],
  decimal: [
    ["1234.5600", "1234.5600"],
    ["-0.0000000001", "-0.0000000001"],
    ["12345678901234567890123456789.123456789", "12345678901234567890123456789.123456789"],
    ["+7", "7"],
    ["007.50", "7.50"],
    [".5", "0.5"],
    ["5.", "5"],
    ["-0.00", "0.00"],
    ["000", "0"],
    ["1.5e3", "1500"],
    ["1.5E-3", "0.0015"],
    ["1.50e1", "15.0"],
    [12n, "12"],
    [0.1, "0.1"],
    [1e21, "1000000000000000000000"],
    [1.5e-7, "0.00000015"],
  ],
  float: [
    [2.5, 2.5],
    [-0, 0],
    ["2.5", 2.5],
    ["1e3", 1000],
    [".5", 0.5],
    [3n, 3],
  ],
  boolean: [
    [true, true],
    [false, false],
  ],
  date: [
    ["2031-03-04", "2031-03-04"],
    ["2032-02-29", "2032-02-29"],
    ["0001-01-01", "0001-01-01"],
    ["9999-12-31", "9999-12-31"],
  ],
  datetime: [
    // Without a zone it is a clock time: it comes out as is.
    ["2031-03-04T10:15:30", "2031-03-04T10:15:30"],
    ["2031-03-04 10:15:30.250000", "2031-03-04T10:15:30.25"],
    ["2031-03-04T10:15", "2031-03-04T10:15:00"],
    // With a zone it is an instant: it comes out in UTC.
    ["2031-03-04T10:15:30Z", "2031-03-04T10:15:30Z"],
    ["2031-03-04 10:15:30.250+02", "2031-03-04T08:15:30.25Z"],
    ["2031-03-04T10:15:30-04:30", "2031-03-04T14:45:30Z"],
    ["2031-03-04T10:15:30+0530", "2031-03-04T04:45:30Z"],
    ["2031-03-04 10:15:30 UTC", "2031-03-04T10:15:30Z"],
    ["2031-01-01T00:30:00+01:00", "2030-12-31T23:30:00Z"],
    ["2031-03-04T10:15:30.123456789Z", "2031-03-04T10:15:30.123456789Z"],
    ["2031-03-04T10:15:30.000Z", "2031-03-04T10:15:30Z"],
    // The end of the day is the start of the next, and the leap second passes to the next minute.
    ["2031-03-04T24:00:00", "2031-03-05T00:00:00"],
    ["2031-03-04 24:00", "2031-03-05T00:00:00"],
    ["2031-12-31T24:00:00", "2032-01-01T00:00:00"],
    ["2032-02-28T24:00:00.000", "2032-02-29T00:00:00"],
    ["2016-12-31T23:59:60", "2017-01-01T00:00:00"],
    ["2016-06-30T12:00:60", "2016-06-30T12:01:00"],
    ["2024-01-01T24:00:00Z", "2024-01-02T00:00:00Z"],
    ["2024-01-01 24:00:00+02", "2024-01-01T22:00:00Z"],
    ["2016-12-31T23:59:60Z", "2017-01-01T00:00:00Z"],
    ["2016-12-31 23:59:60.000+02:30", "2016-12-31T21:30:00Z"],
    ["9999-12-31T24:00:00+01:00", "9999-12-31T23:00:00Z"],
    ["0001-01-01T24:00:00", "0001-01-02T00:00:00"],
    // An old zone with seconds, like those some sources keep.
    ["1890-01-01 00:00:00-04:42:46", "1890-01-01T04:42:46Z"],
    ["0099-06-01T00:00:00Z", "0099-06-01T00:00:00Z"],
    [new Date("2032-02-29T23:59:59.000Z"), "2032-02-29T23:59:59Z"],
    [new Date("2032-02-29T23:59:59.120Z"), "2032-02-29T23:59:59.12Z"],
  ],
  time: [
    ["10:15:30", "10:15:30"],
    ["10:15", "10:15:00"],
    ["23:59:59.500", "23:59:59.5"],
    ["00:00:00.000000001", "00:00:00.000000001"],
    // The end of the day, like Postgres; and second 60 passes to the next minute.
    ["24:00:00", "24:00:00"],
    ["24:00", "24:00:00"],
    ["24:00:00.000", "24:00:00"],
    ["23:59:60", "24:00:00"],
    ["23:59:60.000", "24:00:00"],
    ["12:00:60", "12:01:00"],
    ["12:59:60", "13:00:00"],
  ],
  json: [
    [
      { a: 1, b: [true, "x", null] },
      { a: 1, b: [true, "x", null] },
    ],
    [
      [1, "dos"],
      [1, "dos"],
    ],
    ["un texto", "un texto"],
    [12, 12],
    [false, false],
    // It stays as JSON would keep it: the undefined is lost and a date stays as text.
    [{ a: undefined, b: new Date("2031-03-04T00:00:00.000Z") }, { b: "2031-03-04T00:00:00.000Z" }],
    [{ n: Number.NaN }, { n: null }],
  ],
  binary: [
    [new Uint8Array([1, 2, 3]), "AQID"],
    [new Uint8Array([]), ""],
    [new Uint8Array([255, 254]), "//4="],
    ["AQID", "AQID"],
  ],
};

/** What the type cannot represent: it arrives as null. */
const NOT_REPRESENTABLE: Record<CommonType, readonly unknown[]> = {
  text: [],
  integer: [Number.NaN, Number.POSITIVE_INFINITY, "NaN", "-Infinity", "1".repeat(1001)],
  decimal: [Number.NaN, Number.NEGATIVE_INFINITY, "NaN", "Infinity", "1e10001", "1".repeat(1001)],
  float: [Number.NaN, Number.POSITIVE_INFINITY, "nan", "-inf", "1e999"],
  boolean: [],
  date: ["infinity", "-infinity", "0000-00-00", "2031-02-30", "10000-01-01", "0044-03-15 BC"],
  datetime: [
    "infinity",
    "0000-01-01T00:00:00",
    "2031-13-01T00:00:00",
    // The end of the last day of the calendar is year 10000, which does not fit.
    "9999-12-31T24:00:00",
    "0044-03-15 10:00:00 BC",
    "9999-12-31T23:59:59-01:00",
    "0001-01-01T00:00:00+01:00",
    new Date(Number.NaN),
  ],
  time: [],
  json: [],
  binary: [],
};

/** A written time that Postgres rejects: it passes `24:00:00` or is not a time. It is an error. */
const NOT_A_CLOCK = [
  "24:00:01",
  "24:01:00",
  "24:00:00.5",
  "24:00:60",
  "23:59:60.5",
  "23:59:60.000001",
  "23:60:00",
  "25:00:00",
  "10:61:00",
  "10:15:61",
] as const;

/** What does not correspond to the type: it is a failure of the connector. */
const INVALID: Record<CommonType, readonly unknown[]> = {
  text: [12, true, {}, new Date(0)],
  integer: [1.5, 2 ** 53, "1.5", "12abc", "", " 12", true, {}],
  decimal: ["abc", "", ".", "e5", "1,5", "1 000", true, {}],
  float: ["abc", "", "0x10", true, {}],
  boolean: [0, 1, "true", "false", {}],
  date: [new Date(0), 20310304, "04/03/2031", "2031-3-4", "2031-03-04T00:00:00", ""],
  datetime: [
    1900000000,
    "2031-03-04",
    "04/03/2031 10:00",
    "2031-03-04T10:15:30+25:00",
    "",
    ...NOT_A_CLOCK.map((clock) => `2031-03-04T${clock}`),
  ],
  time: [new Date(0), 1015, "10:15:30+02", "10h15", "", ...NOT_A_CLOCK],
  json: [undefined, () => 1, 10n, { a: 10n }],
  binary: [[1, 2, 3], "no es base64!", "AQI", 12],
};

describe("los diez tipos comunes", () => {
  it("solo estos tipos no tienen un valor que no puedan representar", () => {
    // If a list appears on one of these, its "arrives as null" test is added by itself; if another
    // loses it, this test says so instead of letting it pass without checking anything.
    const sinLista = COMMON_TYPES.filter((type) => NOT_REPRESENTABLE[type].length === 0);
    expect(sinLista).toEqual(["text", "boolean", "time", "json", "binary"]);
  });

  it("son diez y se reconocen por su nombre", () => {
    expect(COMMON_TYPES).toHaveLength(10);
    expect(isCommonType("decimal")).toBe(true);
    expect(isCommonType("money")).toBe(false);
  });

  for (const type of COMMON_TYPES) {
    describe(type, () => {
      it("convierte lo que entrega la fuente a su forma única", () => {
        for (const [raw, expected] of CONVERSIONS[type]) {
          const value = toCommonValue(type, raw);
          expect(value, `desde ${String(raw)}`).toEqual(expected);
          expect(isCommonValue(type, value), `forma de ${String(raw)}`).toBe(true);
          // The single form does not change if converted again.
          if (type !== "json") expect(toCommonValue(type, value)).toEqual(value);
        }
      });

      it("un valor nulo o ausente llega como nulo", () => {
        expect(toCommonValue(type, null)).toBeNull();
        expect(toCommonValue(type, undefined)).toBeNull();
        expect(isCommonValue(type, null)).toBe(true);
      });

      // A type without values it cannot represent has no such test (without a list there would be
      // nothing to check); which types those are is fixed by the test below.
      if (NOT_REPRESENTABLE[type].length > 0) {
        it("lo que el tipo no puede representar llega como nulo", () => {
          for (const raw of NOT_REPRESENTABLE[type]) {
            expect(toCommonValue(type, raw), `desde ${String(raw)}`).toBeNull();
          }
        });
      }

      it("lo que no corresponde al tipo es un error interno que no muestra el valor", () => {
        for (const raw of INVALID[type]) {
          if (raw === undefined) continue;
          let thrown: unknown;
          try {
            toCommonValue(type, raw);
          } catch (error) {
            thrown = error;
          }
          expect(isAppError(thrown), `con ${typeof raw}`).toBe(true);
          if (!isAppError(thrown)) continue;
          expect(thrown.code).toBe("internal");
          expect(thrown.details).toEqual({
            reason: "invalid_common_value",
            type,
          });
          if (typeof raw === "string" && raw.trim() !== "") {
            expect(thrown.message).not.toContain(raw);
          }
        }
      });
    });
  }

  it("un json indefinido no es un valor: es una falla del conector", () => {
    // `undefined` as a source value is null; inside `json` there is no way to write it.
    expect(toCommonValue("json", undefined)).toBeNull();
    expect(() => toCommonValue("json", () => 1)).toThrow(/not a valid json/);
  });

  it("un json anidado más allá del tope es dato de la fuente: llega como nulo, no falla", () => {
    const nested = (levels: number): unknown => {
      let value: unknown = 1;
      for (let level = 0; level < levels; level += 1) value = [value];
      return value;
    };
    expect(toCommonValue("json", nested(64))).toEqual(nested(64));
    expect(toCommonValue("json", nested(66))).toBeNull();
    // So nested that it cannot even be walked.
    expect(toCommonValue("json", nested(200_000))).toBeNull();
    // What JSON cannot keep is still a failure of the connector.
    expect(() => toCommonValue("json", { a: 10n })).toThrow(/not a valid json/);
  });

  describe("el tope de 1.000 dígitos", () => {
    const limit = 10n ** 1000n;
    const largest = limit - 1n;

    for (const type of ["integer", "decimal"] as const) {
      it(`un bigint de más de 1.000 dígitos llega como nulo en ${type}`, () => {
        // `10n ** 1000n` is a 1 followed by a thousand zeros: 1,001 digits.
        expect(toCommonValue(type, limit)).toBeNull();
        expect(toCommonValue(type, -limit)).toBeNull();
        expect(toCommonValue(type, 10n ** 1100n)).toBeNull();
        expect(toCommonValue(type, -(10n ** 1100n))).toBeNull();
      });

      it(`un bigint de 1.000 dígitos pasa en ${type}, con todos sus dígitos`, () => {
        for (const value of [10n ** 999n, largest, -(10n ** 999n), -largest]) {
          const text = value.toString();
          expect(text.replace("-", "")).toHaveLength(1000);
          const converted = toCommonValue(type, value);
          expect(converted).toBe(text);
          expect(isCommonValue(type, converted)).toBe(true);
        }
      });

      it(`el tope es el mismo si el número llega como texto o como bigint, en ${type}`, () => {
        for (const value of [10n ** 999n, largest, limit, -largest, -limit]) {
          expect(toCommonValue(type, value.toString())).toBe(toCommonValue(type, value));
        }
      });
    }

    it("lo que pasa el tope tampoco se acepta como valor ya convertido", () => {
      expect(isCommonValue("integer", limit.toString())).toBe(false);
      expect(isCommonValue("decimal", limit.toString())).toBe(false);
      expect(isCommonValue("integer", largest.toString())).toBe(true);
      expect(isCommonValue("decimal", largest.toString())).toBe(true);
    });

    it("una fila con un bigint enorme se convierte sin fallar: ese valor llega nulo", () => {
      const encode = createRowEncoder([
        { name: "entero", type: "integer" },
        { name: "decimal", type: "decimal" },
        { name: "chico", type: "integer" },
      ]);
      expect(encode([limit, limit, 7n])).toEqual([null, null, 7]);
    });
  });

  it("un entero dentro del rango exacto nunca viaja como texto", () => {
    expect(isCommonValue("integer", "42")).toBe(false);
    expect(isCommonValue("integer", "9007199254740991")).toBe(false);
    expect(isCommonValue("integer", "9007199254740992")).toBe(true);
    expect(isCommonValue("integer", 9007199254740992)).toBe(false);
    expect(isCommonValue("integer", 1.5)).toBe(false);
    expect(isCommonValue("integer", -0)).toBe(false);
  });

  it("reconoce solo la forma única de cada tipo", () => {
    expect(isCommonValue("decimal", "1.50")).toBe(true);
    expect(isCommonValue("decimal", "1e3")).toBe(false);
    expect(isCommonValue("decimal", "01.5")).toBe(false);
    expect(isCommonValue("decimal", "-0.0")).toBe(false);
    expect(isCommonValue("decimal", 1.5)).toBe(false);
    expect(isCommonValue("float", Number.NaN)).toBe(false);
    expect(isCommonValue("float", "1.5")).toBe(false);
    expect(isCommonValue("date", "2031-02-30")).toBe(false);
    expect(isCommonValue("datetime", "2031-03-04 10:15:30")).toBe(false);
    expect(isCommonValue("datetime", "2031-03-04T10:15:30+02:00")).toBe(false);
    expect(isCommonValue("datetime", "2031-03-04T10:15:30.250Z")).toBe(false);
    expect(isCommonValue("datetime", "2031-03-04T10:15:30.25Z")).toBe(true);
    expect(isCommonValue("time", "10:15")).toBe(false);
    // The end of the day belongs only to `time`, and only without a fraction; `datetime` never
    // brings it.
    expect(isCommonValue("time", "24:00:00")).toBe(true);
    expect(isCommonValue("time", "24:00:00.5")).toBe(false);
    expect(isCommonValue("time", "23:59:60")).toBe(false);
    expect(isCommonValue("time", "24:00:01")).toBe(false);
    expect(isCommonValue("datetime", "2031-03-04T24:00:00")).toBe(false);
    expect(isCommonValue("datetime", "2031-03-04T23:59:60Z")).toBe(false);
    expect(isCommonValue("time", "10:15:00.50")).toBe(false);
    expect(isCommonValue("json", { a: undefined })).toBe(false);
    expect(isCommonValue("json", new Date(0))).toBe(false);
    expect(isCommonValue("binary", "AQI")).toBe(false);
    expect(isCommonValue("boolean", "true")).toBe(false);
  });

  it("un decimal conserva sus decimales y nunca pasa por un número de máquina", () => {
    const exact = "0.1000000000000000055511151231257827";
    expect(toCommonValue("decimal", exact)).toBe(exact);
    expect(toCommonValue("decimal", "100.00")).toBe("100.00");
  });

  it("una fecha no se acepta como objeto, porque no dice en qué zona cae el día", () => {
    expect(() => toCommonValue("date", new Date("2031-03-04T00:00:00Z"))).toThrow();
  });
});

describe("createRowEncoder", () => {
  const columns = [
    { name: "id", type: "integer" },
    { name: "total", type: "decimal" },
    { name: "creado", type: "datetime" },
  ] as const;

  it("convierte una fila cruda según el tipo de cada columna", () => {
    const encode = createRowEncoder(columns);
    expect(encode([10n, "9.90", "2031-03-04 10:00:00+00"])).toEqual([
      10,
      "9.90",
      "2031-03-04T10:00:00Z",
    ]);
    expect(encode([null, undefined, null])).toEqual([null, null, null]);
  });

  it("rechaza una fila con otra cantidad de valores", () => {
    const encode = createRowEncoder(columns);
    expect(() => encode([1, "2"])).toThrow(/2 values for 3 columns/);
  });
});

describe("leer los valores", () => {
  it("un entero se lee exacto venga como número o como texto", () => {
    expect(integerToBigInt(42)).toBe(42n);
    expect(integerToBigInt("9007199254740993")).toBe(9007199254740993n);
    expect(integerToNumber(42)).toBe(42);
    expect(integerToNumber("9007199254740993")).toBe(9007199254740992);
  });

  it("un decimal se puede leer como número para dibujarlo", () => {
    expect(decimalToNumber("1234.5600")).toBe(1234.56);
  });

  it("distingue un instante de una hora de reloj", () => {
    expect(isInstant("2031-03-04T10:15:30Z")).toBe(true);
    expect(isInstant("2031-03-04T10:15:30")).toBe(false);
  });
});

describe("un instante en el borde del calendario", () => {
  /** Instants less than a day from the start of year 0001 and the end of 9999. */
  const EDGES = [
    ["0001-01-01T00:00:00Z", "0001-01-01T00:00:00Z"],
    ["0001-01-01T00:00:00.5Z", "0001-01-01T00:00:00.5Z"],
    ["0001-01-01T23:59:59Z", "0001-01-01T23:59:59Z"],
    ["0001-01-02T00:00:00Z", "0001-01-02T00:00:00Z"],
    ["9999-12-30T00:00:00Z", "9999-12-30T00:00:00Z"],
    ["9999-12-31T00:00:00Z", "9999-12-31T00:00:00Z"],
    ["9999-12-31T23:00:00Z", "9999-12-31T23:00:00Z"],
    ["9999-12-31T23:59:59.999999999Z", "9999-12-31T23:59:59.999999999Z"],
  ] as const;

  /** Offsets in hours, minutes and seconds, on both sides of UTC. */
  const OFFSETS = [
    ["+09", 9 * 3600],
    ["+09:00", 9 * 3600],
    ["+0900", 9 * 3600],
    ["+14:00", 14 * 3600],
    ["+05:30", 5 * 3600 + 1800],
    ["+00:19:32", 19 * 60 + 32],
    ["-04:42:46", -(4 * 3600 + 42 * 60 + 46)],
    ["-03:30:30", -(3 * 3600 + 30 * 60 + 30)],
    ["-12:00", -12 * 3600],
    ["-12", -12 * 3600],
  ] as const;

  /** The clock time of that instant in that zone, written as a source writes it. */
  function localText(utc: string, offsetSeconds: number, separator: "T" | " "): string {
    const [wholeText = "", fraction = ""] = utc.replace("Z", "").split(".");
    const local = new Date(new Date(`${wholeText}Z`).getTime() + offsetSeconds * 1000);
    const year = local.getUTCFullYear();
    const pad2 = (n: number) => String(n).padStart(2, "0");
    // Before year 1 the year BC is written (0 is 1 BC) and the suffix goes at the end.
    const yearText = String(year >= 1 ? year : 1 - year).padStart(4, "0");
    const date = `${yearText}-${pad2(local.getUTCMonth() + 1)}-${pad2(local.getUTCDate())}`;
    const time = `${pad2(local.getUTCHours())}:${pad2(local.getUTCMinutes())}:${pad2(local.getUTCSeconds())}`;
    return `${date}${separator}${time}${fraction === "" ? "" : `.${fraction}`}`;
  }

  const isBeforeCommonEra = (utc: string, offsetSeconds: number): boolean =>
    new Date(
      new Date(`${utc.replace(/\..*$/, "").replace("Z", "")}Z`).getTime() + offsetSeconds * 1000,
    ).getUTCFullYear() < 1;

  it("llega con su valor escrito con cualquier zona, con y sin T, y con años de cinco cifras o a. C.", () => {
    let checked = 0;
    let fiveDigits = 0;
    let beforeCommonEra = 0;
    for (const [utc, expected] of EDGES) {
      for (const [zone, seconds] of OFFSETS) {
        const bc = isBeforeCommonEra(utc, seconds);
        for (const separator of ["T", " "] as const) {
          const text = `${localText(utc, seconds, separator)}${zone}${bc ? " BC" : ""}`;
          expect(toCommonValue("datetime", text), text).toBe(expected);
          checked += 1;
          if (/^\d{5}-/.test(text)) fiveDigits += 1;
          if (bc) beforeCommonEra += 1;
        }
      }
    }
    expect(checked).toBe(EDGES.length * OFFSETS.length * 2);
    // The test really touches both edges: five-digit years and years BC.
    expect(fiveDigits).toBeGreaterThan(0);
    expect(beforeCommonEra).toBeGreaterThan(0);
  });

  it("los casos, tal como los escribe Postgres con otra zona", () => {
    expect(toCommonValue("datetime", "10000-01-01 08:00:00+09")).toBe("9999-12-31T23:00:00Z");
    expect(toCommonValue("datetime", "10000-01-01 08:00:00+09:00")).toBe("9999-12-31T23:00:00Z");
    expect(toCommonValue("datetime", "9999-12-31 23:00:00+00")).toBe("9999-12-31T23:00:00Z");
    expect(toCommonValue("datetime", "0001-12-31 19:17:14-04:42:46 BC")).toBe(
      "0001-01-01T00:00:00Z",
    );
    expect(toCommonValue("datetime", "10000-01-01T05:29:59.5+05:30")).toBe(
      "9999-12-31T23:59:59.5Z",
    );
  });

  it("el año 0000 con zona es el 1 a. C. de ISO 8601 y se lleva a UTC igual", () => {
    // A source that follows ISO 8601 (an API, a file) does not write `BC`: the year before 0001 is
    // 0000. It is the same instant Postgres writes as `0001 … BC`.
    expect(toCommonValue("datetime", "0000-12-31T19:00:00-05:00")).toBe("0001-01-01T00:00:00Z");
    expect(toCommonValue("datetime", "0000-12-31T23:30:00-01:00")).toBe("0001-01-01T00:30:00Z");
    expect(toCommonValue("datetime", "0000-12-31 19:17:14.5-04:42:46")).toBe(
      "0001-01-01T00:00:00.5Z",
    );
    expect(toCommonValue("datetime", "0000-12-31T00:00:01-23:59:59")).toBe("0001-01-01T00:00:00Z");

    // The same edges as above, with the year written the ISO 8601 way.
    let checked = 0;
    for (const [utc, expected] of EDGES) {
      for (const [zone, seconds] of OFFSETS) {
        if (!isBeforeCommonEra(utc, seconds)) continue;
        for (const separator of ["T", " "] as const) {
          const written = localText(utc, seconds, separator);
          expect(written.startsWith("0001-"), written).toBe(true);
          const text = `${written.replace(/^0001/, "0000")}${zone}`;
          expect(toCommonValue("datetime", text), text).toBe(expected);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);

    // What falls in year 0000 after taking it to UTC does not fit, and without a zone there is
    // nowhere to take it. There is no year 0 BC.
    for (const raw of [
      "0000-12-31T23:59:59Z",
      "0000-12-31T23:59:59.999999999+00:00",
      "0000-12-31T18:59:59-05:00",
      "0000-02-29T12:00:00-05:00",
      "0000-01-01T00:00:00+14:00",
      "0000-12-31T23:30:00",
      "0000-12-31 23:30:00",
      "0000-12-31 23:30:00-01 BC",
      "0000-12-31 23:30:00 BC",
      "0000-02-30T23:30:00-01:00",
      "0000-00-10T23:30:00-01:00",
    ]) {
      expect(toCommonValue("datetime", raw), raw).toBeNull();
    }
    // The end of the day of that year 0 is the start of year 1, and in UTC it falls inside the
    // range.
    expect(toCommonValue("datetime", "0000-12-31T24:00:00-01:00")).toBe("0001-01-01T01:00:00Z");
    // And an unreadable zone is still a failure of whoever delivers, not a null.
    expect(() => toCommonValue("datetime", "0000-12-31T23:30:00-25:00")).toThrow();
  });

  it("lo que de verdad cae fuera del rango después de llevarlo a UTC sigue rechazándose", () => {
    for (const raw of [
      "10000-01-01T00:00:00Z",
      "10000-01-01 09:00:00+09",
      "9999-12-31T23:59:59-00:00:01",
      "9999-12-31T23:59:59-01:00",
      "0001-01-01T00:00:00+00:00:01",
      "0001-01-01T00:00:00+01:00",
      "0001-12-31 23:59:59 BC",
      "0001-12-31 19:17:13-04:42:46 BC",
      "0002-01-01 00:00:00 BC",
      "0000-12-31T00:00:00Z",
      "275760-01-01T00:00:00Z",
      "99999999999999999999-01-01T00:00:00Z",
    ]) {
      expect(toCommonValue("datetime", raw), raw).toBeNull();
    }
  });

  it("una hora sin zona fuera del rango es nula, y una ilegible sigue fallando", () => {
    expect(toCommonValue("datetime", "10000-01-01 08:00:00")).toBeNull();
    expect(toCommonValue("datetime", "0001-12-31 23:00:00 BC")).toBeNull();
    expect(() => toCommonValue("datetime", "10000-01-01 08:00:00+25:00")).toThrow();
    expect(() => toCommonValue("datetime", "10000-01-01 08:00:00+09 XX")).toThrow();
    // A date that does not exist is still null, also with a zone and with five digits.
    expect(toCommonValue("datetime", "10000-02-30 08:00:00+09")).toBeNull();
    expect(toCommonValue("datetime", "9999-02-29 08:00:00+09")).toBeNull();
  });
});

describe("la hora escrita no pasa de 24:00:00, como Postgres", () => {
  it("el segundo 60 con fracción pasa al minuto siguiente con su fracción", () => {
    for (const [raw, expected] of [
      ["12:00:60.5", "12:01:00.5"],
      ["12:59:60.25", "13:00:00.25"],
      ["00:00:60.000001", "00:01:00.000001"],
      ["23:58:60.999999999", "23:59:00.999999999"],
      ["23:00:60.5", "23:01:00.5"],
    ] as const) {
      const value = toCommonValue("time", raw);
      expect(value, raw).toBe(expected);
      expect(isCommonValue("time", value), raw).toBe(true);
    }
    for (const [raw, expected] of [
      // A real leap second, written with the time of a place: in UTC it was at 23:59:60.
      ["2017-01-01T08:59:60.5+09:00", "2017-01-01T00:00:00.5Z"],
      ["2016-12-31 18:59:60.123-05", "2017-01-01T00:00:00.123Z"],
      ["2016-06-30T12:00:60.5Z", "2016-06-30T12:01:00.5Z"],
      ["2016-06-30 12:00:60.123456789", "2016-06-30T12:01:00.123456789"],
      ["2031-03-04T23:58:60.999999999Z", "2031-03-04T23:59:00.999999999Z"],
      ["9999-12-31T23:58:60.5", "9999-12-31T23:59:00.5"],
    ] as const) {
      const value = toCommonValue("datetime", raw);
      expect(value, raw).toBe(expected);
      expect(isCommonValue("datetime", value), raw).toBe(true);
    }
  });

  it("una hora que Postgres rechaza es un error que no muestra el valor, nunca un nulo", () => {
    // Decision of the team on 21-Nov-2026: what passes `24:00:00` or is not a time gives an error.
    const failure = (type: "time" | "datetime", raw: string): unknown => {
      try {
        return toCommonValue(type, raw);
      } catch (error) {
        return isAppError(error) ? [error.code, error.details.reason, error.message] : error;
      }
    };
    const rejected = (type: "time" | "datetime") => [
      "internal",
      "invalid_common_value",
      `A connector produced a value that is not a valid ${type} (got string)`,
    ];
    for (const clock of [...NOT_A_CLOCK, "23:59:60.000000001", "24:00:00.000000001", "12:60:60"]) {
      expect(failure("time", clock), clock).toEqual(rejected("time"));
      for (const raw of [
        `2016-12-31T${clock}`,
        `2016-12-31T${clock}Z`,
        `2016-12-31 ${clock}+09:00`,
        // The time is looked at before the date and the year: Postgres rejects just the same.
        `2031-02-30T${clock}`,
        `10000-01-01T${clock}`,
        `10000-01-01T${clock}Z`,
        `0000-06-15T${clock}`,
        `0044-03-15 ${clock} BC`,
        `0000-01-01 ${clock} BC`,
      ]) {
        expect(failure("datetime", raw), raw).toEqual(rejected("datetime"));
      }
    }
    // The real leap second, in UTC and with a fraction: Postgres rejects it.
    expect(() => toCommonValue("datetime", "2016-12-31T23:59:60.5Z")).toThrow();
  });

  it("con la hora bien escrita, lo que no cabe en el calendario sigue llegando nulo", () => {
    // Years outside 0001 to 9999 and dates that do not exist do not change (ADR 0022).
    for (const raw of [
      "10000-01-01T10:00:00",
      "10000-01-01T24:00:00",
      "9999-12-31T24:00:00",
      "9999-12-31T23:59:60",
      "9999-12-31T23:59:60Z",
      "0000-06-15T23:59:60",
      "2031-02-30T10:00:00",
      "2031-02-30T24:00:00",
      "2031-13-01T12:00:60.5Z",
      "0044-03-15 10:00:00 BC",
    ]) {
      expect(toCommonValue("datetime", raw), raw).toBeNull();
    }
  });

  it("sin zona, el fin del último día antes del año 0001 es el comienzo del año 0001", () => {
    // Postgres understands `BC` this way; `0000` is the same year written as ISO 8601.
    for (const raw of [
      "0001-12-31 24:00:00 BC",
      "0001-12-31 23:59:60 BC",
      "0000-12-31T24:00:00",
      "0000-12-31 24:00",
      "0000-12-31T23:59:60",
    ]) {
      expect(toCommonValue("datetime", raw), raw).toBe("0001-01-01T00:00:00");
    }
    // What keeps falling outside the range is still null.
    for (const raw of [
      "0000-12-30T24:00:00",
      "0000-06-15T23:59:60",
      "0002-12-31 24:00:00 BC",
      "0000-12-31T23:58:60.5",
      "9999-12-31T24:00:00",
      "9999-12-31T23:59:60",
      "10000-12-31T24:00:00",
    ]) {
      expect(toCommonValue("datetime", raw), raw).toBeNull();
    }
  });
});

describe("un texto largo que no es un número", () => {
  // With `\d+\.?\d*` the time grew with the square of the length: these digits took more than ten
  // seconds, and nothing else was served meanwhile. Now it is a few milliseconds (ADR 0231).
  it("se rechaza de inmediato", () => {
    const text = `${"1".repeat(200_000)}x`;
    const start = performance.now();
    expect(() => toCommonValue("float", text)).toThrow();
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("las formas de siempre se siguen leyendo", () => {
    for (const [text, value] of [
      ["1", 1],
      ["1.", 1],
      [".5", 0.5],
      ["-12.25", -12.25],
      ["+3e2", 300],
    ] as const) {
      expect(toCommonValue("float", text)).toBe(value);
    }
    for (const text of [".", "1..", "1.2.3", "e5", "1e", ""]) {
      expect(() => toCommonValue("float", text)).toThrow();
    }
  });
});
