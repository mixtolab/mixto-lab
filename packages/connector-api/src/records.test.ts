import { isSourceError, sourceErrorClass } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import {
  coerce,
  encodeRecord,
  flattenRecord,
  parseJson,
  planColumns,
  recordsAt,
  UnsafeInteger,
  valueAt,
} from "./records";

function rowsOf(records: Record<string, unknown>[], depth = 3, overrides = {}) {
  const plan = planColumns(records, depth, overrides);
  return { columns: plan.columns, rows: records.map((record) => encodeRecord(record, plan)) };
}

describe("parseJson", () => {
  it("lee un entero que no cabe exacto sin perder dígitos", () => {
    const parsed = parseJson('{"id": 9007199254740993, "chico": 7, "decimal": 1.5}');
    expect(parsed).toEqual({
      id: new UnsafeInteger("9007199254740993"),
      chico: 7,
      decimal: 1.5,
    });
  });

  it("cuenta los valores antes de leer, sin contar lo que va dentro de un texto", () => {
    expect(parseJson('{"a":[1,2,3],"b":"x,y,[z]{"}', 8)).toEqual({ a: [1, 2, 3], b: "x,y,[z]{" });
    expect(parseJson('{"a":"\\",[{,"}', 2)).toEqual({ a: '",[{,' });
    try {
      parseJson("[{},{},{},{}]", 8);
      expect.unreachable();
    } catch (error) {
      expect(sourceErrorClass(error)).toBe("limit_exceeded");
    }
  });

  it("un cuerpo vacío es nulo y uno que no es JSON es un error de configuración sin su texto", () => {
    expect(parseJson("  ")).toBeNull();
    try {
      parseJson("<html>clave-secreta-123</html>");
      expect.unreachable();
    } catch (error) {
      expect(sourceErrorClass(error)).toBe("configuration");
      expect(JSON.stringify(error)).not.toContain("clave-secreta-123");
      expect(String(error)).not.toContain("clave-secreta-123");
    }
  });
});

describe("recordsAt", () => {
  it("encuentra la lista por sus claves, o es la respuesta misma", () => {
    expect(recordsAt([{ a: 1 }], [])).toEqual([{ a: 1 }]);
    expect(recordsAt({ datos: { items: [{ a: 1 }] } }, ["datos", "items"])).toEqual([{ a: 1 }]);
    expect(recordsAt({ datos: null }, ["datos"])).toEqual([]);
    expect(recordsAt(null, ["datos"])).toEqual([]);
  });

  it("un camino que no existe o que no lleva a una lista es un error de configuración", () => {
    for (const [root, keys] of [
      [{ datos: [] }, ["otro"]],
      [{ datos: { a: 1 } }, ["datos"]],
      [{ a: 1 }, []],
      [{ datos: [1, 2] }, ["datos"]],
      [{ datos: [null] }, ["datos"]],
    ] as const) {
      try {
        recordsAt(root, keys);
        expect.unreachable();
      } catch (error) {
        expect(sourceErrorClass(error)).toBe("configuration");
      }
    }
  });

  it("no sigue claves heredadas del prototipo", () => {
    expect(valueAt({}, ["constructor"])).toBeUndefined();
    expect(valueAt({ a: [{ b: 2 }] }, ["a", "0", "b"])).toBe(2);
  });
});

describe("aplanar", () => {
  it("une con puntos los objetos anidados, hasta los niveles pedidos", () => {
    const record = { id: 1, cliente: { nombre: "Ana", dir: { ciudad: "Lima", zona: { n: 1 } } } };
    expect([...flattenRecord(record, 3, new Set()).keys()]).toEqual([
      "id",
      "cliente.nombre",
      "cliente.dir.ciudad",
      "cliente.dir.zona.n",
    ]);
    expect([...flattenRecord(record, 1, new Set()).keys()]).toEqual([
      "id",
      "cliente.nombre",
      "cliente.dir",
    ]);
    expect([...flattenRecord(record, 0, new Set()).keys()]).toEqual(["id", "cliente"]);
  });

  it("deja enteros las listas, los objetos vacíos y lo que se pidió como un solo valor", () => {
    const record = { lista: [1, 2], vacio: {}, doc: { a: 1 } };
    expect([...flattenRecord(record, 3, new Set(["doc"])).keys()]).toEqual([
      "lista",
      "vacio",
      "doc",
    ]);
  });

  it("dos claves que acaban en la misma columna son un error", () => {
    try {
      flattenRecord({ "a.b": 1, a: { b: 2 } }, 3, new Set());
      expect.unreachable();
    } catch (error) {
      expect(sourceErrorClass(error)).toBe("configuration");
    }
  });

  it("una clave llamada __proto__ es una columna más", () => {
    const record: Record<string, unknown> = JSON.parse('{"__proto__": {"x": 1}, "id": 1}');
    expect([...flattenRecord(record, 3, new Set()).keys()]).toEqual(["__proto__.x", "id"]);
  });
});

describe("columnas y tipos", () => {
  it("da a cada columna el tipo de sus valores, en el orden en que aparecen", () => {
    const { columns, rows } = rowsOf([
      {
        id: 1,
        precio: 2.5,
        activo: true,
        dia: "2031-03-04",
        momento: "2031-03-04T08:15:30Z",
        nombre: "Ana",
        extra: { a: 1 },
        lista: [1, 2],
        vacia: null,
      },
      { id: 2, precio: 3, activo: false, dia: null, nombre: null },
    ]);
    expect(columns).toEqual([
      { name: "id", type: "integer" },
      { name: "precio", type: "float" },
      { name: "activo", type: "boolean" },
      { name: "dia", type: "date" },
      { name: "momento", type: "datetime" },
      { name: "nombre", type: "text" },
      { name: "extra.a", type: "integer" },
      { name: "lista", type: "json" },
      { name: "vacia", type: "text" },
    ]);
    expect(rows[1]).toEqual([2, 3, false, null, null, null, null, null, null]);
  });

  it("una columna con valores de varios tipos queda como texto, o como JSON si hay objetos", () => {
    const { columns, rows } = rowsOf(
      [
        { a: 1, b: 1, c: "2031-03-04" },
        { a: "x", b: { k: 1 }, c: "otro" },
      ],
      0,
    );
    expect(columns.map((column) => column.type)).toEqual(["text", "json", "text"]);
    expect(rows[0]).toEqual(["1", 1, "2031-03-04"]);
    expect(rows[1]).toEqual(["x", { k: 1 }, "otro"]);
  });

  it("un campo que en la primera página es objeto en un registro y valor suelto en otro se lee igual", () => {
    const { columns, rows } = rowsOf([{ a: { b: 1 } }, { a: 5 }, { a: null }]);
    expect(columns).toEqual([
      { name: "a.b", type: "integer" },
      { name: "a", type: "integer" },
    ]);
    expect(rows).toEqual([
      [1, null],
      [null, 5],
      [null, null],
    ]);
  });

  it("una fecha que no existe no hace de una columna una fecha", () => {
    const { columns, rows } = rowsOf([
      { solo: "0000-00-00", mezcla: "2031-03-04", momento: "2031-02-30T10:00:00Z" },
      { solo: "2031-02-30", mezcla: "0000-00-00", momento: null },
    ]);
    // Without any date that exists, the column stays as text and does not lose its values. With
    // any, it is a date, and what does not exist arrives null, like any value the type cannot
    // represent.
    expect(columns).toEqual([
      { name: "solo", type: "text" },
      { name: "mezcla", type: "date" },
      { name: "momento", type: "text" },
    ]);
    expect(rows).toEqual([
      ["0000-00-00", "2031-03-04", "2031-02-30T10:00:00Z"],
      ["2031-02-30", null, null],
    ]);
  });

  it("un segundo intercalar con fracción no llega nulo entre otras fechas", () => {
    // The leap second of 31-Dec-2016, as a service writes it with its local time. Postgres reads it
    // as the start of the next minute, with its fraction.
    const { columns, rows } = rowsOf([
      { creado: "2017-01-01T08:59:59.500+09:00" },
      { creado: "2017-01-01T08:59:60.500+09:00" },
      { creado: "2017-01-01T09:00:00.500+09:00" },
    ]);
    expect(columns).toEqual([{ name: "creado", type: "datetime" }]);
    expect(rows).toEqual([
      ["2016-12-31T23:59:59.5Z"],
      ["2017-01-01T00:00:00.5Z"],
      ["2017-01-01T00:00:00.5Z"],
    ]);
  });

  it("una hora que no existe entre otras fechas es un error que se ve, no un nulo", () => {
    // The leap second of 31-Dec-2016 in UTC and with a fraction: Postgres rejects it, because its
    // written time passes `24:00:00`. Before, it arrived null without notice.
    for (const written of [
      "2016-12-31T23:59:60.500Z",
      "2031-03-04T25:00:00Z",
      "2031-03-04T10:61:00",
    ]) {
      let thrown: unknown;
      try {
        rowsOf([{ creado: "2016-12-31T23:59:59.500Z" }, { creado: written }]);
      } catch (error) {
        thrown = error;
      }
      expect(sourceErrorClass(thrown), written).toBe("configuration");
      if (!isSourceError(thrown)) continue;
      // The error says the column and never the value.
      expect(thrown.message).toBe("A column cannot be read as its type");
      expect(JSON.stringify(thrown)).not.toContain(written);
    }
    // Alone, without another date saying the column is of dates, it stays as text and is not lost.
    const { columns, rows } = rowsOf([{ creado: "2016-12-31T23:59:60.500Z" }]);
    expect(columns).toEqual([{ name: "creado", type: "text" }]);
    expect(rows).toEqual([["2016-12-31T23:59:60.500Z"]]);
  });

  it("una fecha que no existe junto a valores de otra forma es texto, y no falla", () => {
    const { columns, rows } = rowsOf([
      { n: 5, m: "2031-03-04T08:15:30Z", b: true, d: "2031-03-04" },
      { n: "0000-00-00", m: "0000-00-00", b: "2031-02-30", d: "2031-02-30T10:00:00Z" },
    ]);
    expect(columns.map((column) => column.type)).toEqual(["text", "text", "text", "text"]);
    expect(rows).toEqual([
      ["5", "2031-03-04T08:15:30Z", "true", "2031-03-04"],
      ["0000-00-00", "0000-00-00", "2031-02-30", "2031-02-30T10:00:00Z"],
    ]);
  });

  it("un objeto que en algún registro viene nulo no suma una columna vacía", () => {
    const { columns, rows } = rowsOf([{ a: { b: 1 } }, { a: null }, { a: {} }]);
    expect(columns).toEqual([{ name: "a.b", type: "integer" }]);
    expect(rows).toEqual([[1], [null], [null]]);
    // And if later it stops being an object, it is noticed.
    const plan = planColumns([{ a: { b: 1 } }, { a: null }], 3, {});
    expect(() => encodeRecord({ a: 7 }, plan)).toThrow("changed shape");
  });

  it("una columna que no estaba en la primera página no existe, y su valor se descarta", () => {
    const plan = planColumns([{ id: 1 }], 3, {});
    expect(encodeRecord({ id: 2, nueva: "x" }, plan)).toEqual([2]);
  });

  it("una columna corregida se lee entera y con el tipo pedido, y se suma si no aparece", () => {
    const { columns, rows } = rowsOf(
      [{ id: 1, doc: { a: 1 }, importe: "12.50", solo_despues: null }],
      3,
      { doc: "json", importe: "decimal", ausente: "date" },
    );
    expect(columns).toEqual([
      { name: "id", type: "integer" },
      { name: "doc", type: "json" },
      { name: "importe", type: "decimal" },
      { name: "solo_despues", type: "text" },
      { name: "ausente", type: "date" },
    ]);
    expect(rows[0]).toEqual([1, { a: 1 }, "12.50", null, null]);
  });

  it("sin registros, las columnas salen de las correcciones", () => {
    expect(planColumns([], 3, { id: "integer" }).columns).toEqual([
      { name: "id", type: "integer" },
    ]);
    expect(planColumns([], 3, {}).columns).toEqual([]);
  });

  it("un entero grande llega entero, también cuando se lee como texto o decimal", () => {
    const record = parseJson('[{"id": 9007199254740993}]');
    const records = recordsAt(record, []);
    expect(rowsOf(records).rows[0]).toEqual(["9007199254740993"]);
    expect(rowsOf(records, 3, { id: "decimal" }).rows[0]).toEqual(["9007199254740993"]);
    expect(rowsOf(records, 3, { id: "text" }).rows[0]).toEqual(["9007199254740993"]);
  });

  it("un valor que no cabe en el tipo de su columna es un error que nombra la columna, no el valor", () => {
    const plan = planColumns([{ cantidad: 3 }], 3, {});
    try {
      encodeRecord({ cantidad: 1.5 }, plan);
      expect.unreachable();
    } catch (error) {
      expect(isSourceError(error)).toBe(true);
      expect(sourceErrorClass(error)).toBe("configuration");
      expect(String(error)).not.toContain("1.5");
      expect(error).toMatchObject({ sourceMessage: 'column "cantidad" cannot be read as integer' });
    }
  });

  it("convierte los valores a la forma única de cada tipo", () => {
    expect(coerce("n", "integer", "42")).toBe(42);
    expect(coerce("n", "decimal", 1.5)).toBe("1.5");
    expect(coerce("n", "float", "2.5")).toBe(2.5);
    expect(coerce("n", "boolean", "true")).toBe(true);
    expect(coerce("n", "datetime", "2031-03-04T10:15:30+02:00")).toBe("2031-03-04T08:15:30Z");
    expect(coerce("n", "time", "10:15:30")).toBe("10:15:30");
    expect(coerce("n", "binary", "AQID")).toBe("AQID");
    expect(coerce("n", "text", { a: 1 })).toBe('{"a":1}');
    expect(coerce("n", "text", 7)).toBe("7");
    expect(coerce("n", "json", [1, "dos"])).toEqual([1, "dos"]);
    expect(coerce("n", "integer", null)).toBeNull();
    for (const [type, raw] of [
      ["integer", "abc"],
      ["boolean", 1],
      ["date", "ayer"],
      ["time", 5],
      ["binary", "no es base64!"],
      ["float", {}],
    ] as const) {
      expect(() => coerce("n", type, raw)).toThrow(/cannot be read/);
    }
  });
});
