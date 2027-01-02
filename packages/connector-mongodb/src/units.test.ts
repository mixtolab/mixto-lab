/** The pieces that do not need a server: what is accepted, and what each value becomes. */
import { NOT_ENCRYPTED_HELP, SourceError, UNVERIFIED_CERTIFICATE_HELP } from "@mixto/connectors";
import { BSON } from "mongodb";
import { describe, expect, it } from "vitest";
import {
  ColumnPlanner,
  coerce,
  decodeDocument,
  encodeDocument,
  jsonOf,
  MAX_COLUMNS,
  overridesOf,
  type PlainDocument,
  type TypeOverrides,
} from "./documents";
import { toSourceError } from "./errors";
import { canRead, privilegesOf, writeAccessOf } from "./privileges";
import { belongsTo, filterOf, type MongodbConfig, serverOf, settingsOf } from "./settings";

function failureOf(work: () => unknown): SourceError {
  try {
    work();
  } catch (error) {
    if (error instanceof SourceError) return error;
    throw error;
  }
  throw new Error("expected a source error");
}

const CONFIG: MongodbConfig = {
  servers: "base.ejemplo.test",
  database: "ventas",
  authType: "password",
  user: "lector",
  password: "clave-inventada-77",
  authDatabase: "admin",
  readFrom: "primary",
  sslMode: "verify-full",
};

describe("los servidores", () => {
  it.each([
    ["base.ejemplo.test", "base.ejemplo.test", 27_017],
    [" base.ejemplo.test:27018 ", "base.ejemplo.test", 27_018],
    ["10.0.0.5:27017", "10.0.0.5", 27_017],
    ["[2001:db8::1]:27019", "2001:db8::1", 27_019],
    ["[::1]", "::1", 27_017],
  ])("%s", (text, host, port) => {
    expect(serverOf(text)).toEqual({ host, port });
  });

  it.each([
    "",
    "a b",
    "base:0",
    "base:70000",
    "base:puerto",
    "2001:db8::1",
    "base/ventas",
    "base?x",
  ])("rechaza %j", (text) => expect(serverOf(text)).toBeUndefined());

  it("lee varios separados por comas", () => {
    expect(settingsOf({ ...CONFIG, servers: "uno:1, dos ,,tres:3" }).servers).toEqual([
      { host: "uno", port: 1 },
      { host: "dos", port: 27_017 },
      { host: "tres", port: 3 },
    ]);
  });

  it("una dirección completa se rechaza sin repetir la contraseña que trae", () => {
    for (const servers of [
      "mongodb://lector:clave-inventada-77@base.ejemplo.test/ventas",
      "lector:clave-inventada-77@base.ejemplo.test",
      "mongodb+srv://lector:clave-inventada-77@grupo.ejemplo.test",
      "mongodb+srv://lector:clave-inventada-77/x@grupo.ejemplo.test/?w=majority",
      "mongodb+srv://lector:%63lave-inventada-77@grupo.ejemplo.test",
      "mongodb+srv://grupo.ejemplo.test/?password=clave-inventada-77",
      "mongodb+srv://grupo.ejemplo.test/?clave-inventada-77",
    ]) {
      const error = failureOf(() => settingsOf({ ...CONFIG, servers }));
      expect(error.errorClass).toBe("configuration");
      expect(JSON.stringify(error)).not.toContain("clave-inventada-77");
      expect(error.message).not.toContain("clave-inventada-77");
    }
  });

  describe("a mongodb+srv:// address", () => {
    const settings = (servers: string, more: Partial<MongodbConfig> = {}) =>
      settingsOf({ ...CONFIG, servers, ...more });

    it.each([
      "mongodb+srv://grupo.a1b2c.ejemplo.test",
      "  mongodb+srv://grupo.a1b2c.ejemplo.test/  ",
      "MongoDB+SRV://GRUPO.a1b2c.ejemplo.test.",
    ])("understands %j", (servers) => {
      expect(settings(servers)).toMatchObject({
        clusterName: "grupo.a1b2c.ejemplo.test",
        servers: [],
        credential: { user: "lector" },
      });
    });

    it.each([
      "mongodb+srv://lector@grupo.ejemplo.test",
      "mongodb+srv://lector:<db_password>@grupo.ejemplo.test/?appName=Grupo",
      "mongodb+srv://<db_username>:<db_password>@grupo.ejemplo.test",
      "mongodb+srv://grupo.ejemplo.test/ventas",
      "mongodb+srv://grupo.ejemplo.test/?tls=false",
      "mongodb+srv://grupo.ejemplo.test#x",
      "mongodb+srv://grupo.ejemplo.test?x",
      "mongodb+srv://grupo.ejemplo.test\\x",
    ])("of %j it asks to leave only the name: the rest has its own fields", (servers) => {
      const error = failureOf(() => settings(servers));
      expect(error.errorClass).toBe("configuration");
      expect(error.help?.text.en).toContain("leave only mongodb+srv:// and the server name");
      expect(error.sourceMessage).toBeUndefined();
    });

    it.each([
      "mongodb+srv://",
      "mongodb+srv://grupo",
      "mongodb+srv://10.0.0.5",
      "mongodb+srv://grupo.ejemplo.test:27017",
      "mongodb+srv://uno.ejemplo.test,dos.ejemplo.test",
      "mongodb+srv://grupo..ejemplo.test",
      "mongodb+srv://%zz@grupo.ejemplo.test",
      "base.ejemplo.test, mongodb+srv://grupo.ejemplo.test",
    ])("rejects %j", (servers) => {
      expect(failureOf(() => settings(servers)).errorClass).toBe("configuration");
    });
  });

  it("a server is of the domain of the name only when it really hangs from it", () => {
    const name = "grupo.a1b2c.ejemplo.test";
    expect(belongsTo("nodo-0.a1b2c.ejemplo.test", name)).toBe(true);
    expect(belongsTo("nodo.sub.A1B2C.ejemplo.test", name)).toBe(true);
    for (const server of [
      "nodo-0.ejemplo.test",
      "nodo.otroa1b2c.ejemplo.test",
      "a1b2c.ejemplo.test",
      "a1b2c.ejemplo.test.otro.test",
      "169.254.169.254",
    ]) {
      expect(belongsTo(server, name), server).toBe(false);
    }
    // A name with two labels is itself the domain: sharing the ending is not enough.
    expect(belongsTo("nodo.ejemplo.test", "ejemplo.test")).toBe(true);
    expect(belongsTo("otro.test", "ejemplo.test")).toBe(false);
  });

  it.each(["", "ventas/otra", "ventas.otra", "$ventas", "a b", "x".repeat(64)])(
    "rechaza la base %j",
    (database) => {
      expect(failureOf(() => settingsOf({ ...CONFIG, database })).errorClass).toBe("configuration");
    },
  );
});

describe("la condición", () => {
  it("vacía, lee todo", () => {
    expect(filterOf(undefined)).toEqual({});
    expect(filterOf("  \n")).toEqual({});
  });

  it("lee los valores propios de MongoDB sin perder cifras", () => {
    const filter = filterOf(
      '{"a": {"$date": "2026-01-31T00:00:00Z"}, "b": {"$numberLong": "9007199254740993"}, "c": {"$numberDecimal": "0.10"}, "d": 9007199254740991, "e": 1.5}',
    );
    expect(filter.a).toEqual(new Date("2026-01-31T00:00:00Z"));
    expect(String(filter.b)).toBe("9007199254740993");
    expect(String(filter.c)).toBe("0.10");
    expect(String(filter.d)).toBe("9007199254740991");
    expect(filter.e.valueOf()).toBe(1.5);
  });

  it("deja los operadores tal cual, con todo lo que llevan al lado", () => {
    const text =
      '{"$or":[{"n":{"$gte":1}},{"t":{"$regex":"^a","$options":"i","$ne":"ab"}}],"$expr":{"$gt":["$a","$b"]}}';
    expect(JSON.stringify(filterOf(text))).toBe(text);
  });

  it.each([
    "no es json",
    "[]",
    "null",
    "3",
    '{"$oid": "0123456789abcdef01234567"}',
    '{"$date": "2026-01-31T00:00:00Z"}',
    '{"_id": {"$oid": "corto"}}',
    '{"cuando": {"$date": "ayer"}}',
    '{"cuando": {"$date": "2026-01-31T00:00:00Z", "$ne": 1}}',
    '{"folio": 9007199254740993}',
    '{"folio": {"$numberLong": "doce"}}',
    '{"$where": "sleep(1000)"}',
    '{"$expr": {"$function": {"body": "x", "args": [], "lang": "js"}}}',
    '{"$and": [{"a": 1}, {"$where": "1"}]}',
    `${'{"a":'.repeat(150)}1${"}".repeat(150)}`,
  ])("rechaza %s", (text) => {
    expect(failureOf(() => filterOf(text)).errorClass).toBe("configuration");
  });
});

/**
 * The documents as they arrive from the network: the conversion depends on how they are decoded.
 */
const wire = (document: PlainDocument) => decodeDocument(BSON.serialize(document));

function planOf(documents: readonly PlainDocument[], overrides: TypeOverrides = {}, depth = 3) {
  const planner = new ColumnPlanner(depth, overrides);
  for (const document of documents) planner.add(wire(document));
  return planner.finish();
}
const typesOf = (...args: Parameters<typeof planOf>) =>
  Object.fromEntries(planOf(...args).columns.map((column) => [column.name, column.type]));

describe("el tipo de una columna", () => {
  const long = (text: string) => BSON.Long.fromString(text);
  const cases: [string, unknown[], string][] = [
    ["enteros", [new BSON.Int32(1), long("5000000000")], "integer"],
    ["entero que no cabe en un número de la máquina", [long("9007199254740993")], "integer"],
    ["enteros y con coma flotante", [new BSON.Int32(1), 1.5], "float"],
    ["entero largo y con coma flotante", [long("9007199254740993"), 1.5], "decimal"],
    ["decimal con cualquier número", [BSON.Decimal128.fromString("1.10"), 1.5], "decimal"],
    ["número y texto", [1.5, "1.5"], "text"],
    ["número y fecha", [1.5, new Date(0)], "text"],
    ["texto con forma de fecha", ["2026-01-01"], "text"],
    ["fecha", [new Date(0), null], "datetime"],
    ["solo nulos", [null], "text"],
    ["lista", [[1]], "json"],
    ["lista vacía y texto", [[], "a"], "json"],
    ["identificador", [new BSON.ObjectId()], "text"],
    ["identificador único", [new BSON.UUID()], "text"],
    ["contenido binario", [new BSON.Binary(Buffer.from("a"))], "binary"],
    ["marca interna", [new BSON.Timestamp({ t: 1, i: 1 })], "json"],
    ["expresión regular", [/a/i], "json"],
  ];
  it.each(cases)("%s", (_name, values, type) => {
    expect(typesOf(values.map((v) => ({ v })))).toEqual({ v: type });
  });

  it("un documento que a veces viene nulo o vacío no suma otra columna", () => {
    expect(typesOf([{ c: { n: "a" } }, { c: null }, { c: {} }])).toEqual({ "c.n": "text" });
  });

  it("rechaza dos campos que quedan en la misma columna", () => {
    const error = failureOf(() => planOf([{ a: { b: 1 }, "a.b": 2 }]));
    expect(error.sourceMessage).toContain('"a.b"');
  });

  it("pasarse de columnas dice qué hacer", () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_COLUMNS + 1 }, (_, i) => [`cliente_${i}`, 1]),
    );
    expect(failureOf(() => planOf([{ porCliente: many }])).errorClass).toBe("limit_exceeded");
    expect(typesOf([{ porCliente: many }], {}, 0)).toEqual({ porCliente: "json" });
  });

  it("rechaza un tipo corregido que no existe", () => {
    expect(failureOf(() => overridesOf({ a: "moneda" })).errorClass).toBe("configuration");
  });
});

describe("los valores", () => {
  it("cada uno queda en la forma única de su tipo", () => {
    const uuid = "6f9619ff-8b86-4d11-b42d-00c04fc964ff";
    const document = {
      largo: BSON.Long.fromString("9007199254740993"),
      decimal: BSON.Decimal128.fromString("1E+3"),
      fecha: new Date("2026-05-04T03:02:01.5Z"),
      uuid: new BSON.UUID(uuid),
      bytes: new BSON.Binary(Buffer.from([1, 2, 3])),
      mixto: new BSON.Int32(4),
    };
    const plan = planOf([document, { mixto: "cuatro" }]);
    const row = encodeDocument(wire(document), plan, "stop");
    expect(Object.fromEntries(plan.columns.map((c, i) => [c.name, row[i]]))).toEqual({
      largo: "9007199254740993",
      decimal: "1000",
      fecha: "2026-05-04T03:02:01.5Z",
      uuid,
      bytes: "AQID",
      mixto: "4",
    });
  });

  it("lo que JSON no tiene va como texto, con todas sus cifras", () => {
    const id = new BSON.ObjectId();
    const value = {
      id,
      largo: BSON.Long.fromString("9007199254740993"),
      corto: BSON.Long.fromNumber(7),
      decimal: BSON.Decimal128.fromString("0.10"),
      infinito: Number.POSITIVE_INFINITY,
      dentro: [{ fecha: new Date(0) }],
    };
    expect(jsonOf(wire(value))).toEqual({
      id: id.toHexString(),
      largo: "9007199254740993",
      corto: 7,
      decimal: "0.10",
      infinito: null,
      dentro: [{ fecha: "1970-01-01T00:00:00Z" }],
    });
  });

  it.each([
    ["un entero largo", BSON.Long.fromString("9007199254740993")],
    ["un decimal", BSON.Decimal128.fromString("1234567890123456789.123456789012345")],
    ["un decimal enorme", BSON.Decimal128.fromString("1E+400")],
    ["un decimal minúsculo", BSON.Decimal128.fromString("1E-400")],
    ["un texto con un número", "9007199254740993"],
  ])("%s que perdería cifras no entra en una columna flotante", (_name, value) => {
    const [raw] = Object.values(wire({ v: value }));
    const error = failureOf(() => coerce("total", "float", raw));
    expect(error.errorClass).toBe("configuration");
    expect(error.sourceMessage).toMatch(/^column "total" cannot be read as float: .*decimal$/);
  });

  // With an optional point between two runs of digits, and `0+$` to drop the last zeros, the time
  // grew with the square of the length (ADR 0334).
  it.each([
    ["digits and a letter", `${"1".repeat(100_000)}x`],
    ["a long run of zeros inside a number", `1${"0".repeat(100_000)}1`],
  ])("a float column refuses %s at once", (_name, text) => {
    const start = performance.now();
    expect(failureOf(() => coerce("total", "float", text)).errorClass).toBe("configuration");
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it.each([
    [BSON.Long.fromString("9007199254740991"), 9007199254740991],
    [BSON.Decimal128.fromString("100.50"), 100.5],
    [BSON.Decimal128.fromString("-0.000"), 0],
    [BSON.Decimal128.fromString("1E+3"), 1000],
    [BSON.Decimal128.fromString("1.5E-9"), 1.5e-9],
    [new BSON.Double(0.1), 0.1],
    [new BSON.Double(1e300), 1e300],
    ["-1.50", -1.5],
    [BSON.Decimal128.fromString("NaN"), null],
    [BSON.Decimal128.fromString("Infinity"), null],
  ])("%s entra en una columna flotante como %s", (value, expected) => {
    const [raw] = Object.values(wire({ v: value }));
    expect(coerce("total", "float", raw)).toBe(expected);
  });

  it("lo propio de MongoDB llega con su contenido, suelto, dentro de una lista y como campo nuevo", () => {
    const values = {
      expresion: new BSON.BSONRegExp("^a", "i"),
      marca: new BSON.Timestamp({ t: 5, i: 1 }),
      codigo: new BSON.Code("return 1"),
      minimo: new BSON.MinKey(),
      maximo: new BSON.MaxKey(),
      referencia: new BSON.DBRef("clientes", new BSON.ObjectId("0123456789abcdef01234567")),
    };
    const expected = {
      expresion: { $regularExpression: { pattern: "^a", options: "i" } },
      marca: { $timestamp: { t: 5, i: 1 } },
      codigo: { $code: "return 1" },
      minimo: { $minKey: 1 },
      maximo: { $maxKey: 1 },
      referencia: { $ref: "clientes", $id: { $oid: "0123456789abcdef01234567" } },
    };
    expect(jsonOf(wire(values))).toEqual(expected);
    expect(jsonOf(wire({ lista: Object.values(values) }))).toEqual({
      lista: Object.values(expected),
    });
    for (const [name, value] of Object.entries(values)) {
      const plan = planOf([{ otro: 1 }]);
      const document = wire({ otro: 1, [name]: value });
      expect(failureOf(() => encodeDocument(document, plan, "stop")).sourceMessage).toContain(name);
    }
  });

  it("un campo que se llama como algo propio del lenguaje no rompe nada", () => {
    const bytes = BSON.serialize({ marca: 1 });
    const source = JSON.parse('{"__proto__": {"admin": true}, "constructor": "x"}');
    const planner = new ColumnPlanner(3, {});
    planner.add(decodeDocument(BSON.serialize(source)));
    planner.add(decodeDocument(bytes));
    const names = planner.finish().columns.map((column) => column.name);
    expect(names).toContain("constructor");
    expect(({} as Record<string, unknown>).admin).toBeUndefined();
  });

  it("lo que no cabe es un error que no repite el valor", () => {
    const error = failureOf(() => coerce("total", "integer", "doce"));
    expect(error.sourceMessage).toBe('column "total" cannot be read as integer');
  });
});

describe("los permisos", () => {
  const inDatabase = (collection: string, ...actions: string[]) => ({
    resource: { db: "ventas", collection },
    actions,
  });

  it("puede leer si alguna colección de la base se lo permite", () => {
    expect(canRead([inDatabase("", "find")], "ventas")).toBe(true);
    expect(canRead([inDatabase("pedidos", "find")], "ventas")).toBe(true);
    expect(canRead([{ resource: { anyResource: true }, actions: ["anyAction"] }], "x")).toBe(true);
    expect(canRead([{ resource: { db: "", collection: "" }, actions: ["find"] }], "x")).toBe(true);
    expect(canRead([inDatabase("system.js", "find")], "ventas")).toBe(false);
    expect(canRead([inDatabase("", "listCollections")], "ventas")).toBe(false);
    expect(canRead([inDatabase("", "find")], "otra")).toBe(false);
  });

  it("dice si puede escribir, y una acción que no conoce lo deja en duda", () => {
    expect(writeAccessOf([inDatabase("", "find", "listCollections")])).toBe("not_detected");
    expect(writeAccessOf([inDatabase("", "find"), inDatabase("a", "insert")])).toBe("detected");
    expect(writeAccessOf([inDatabase("", "find", "accionNueva")])).toBe("unknown");
  });

  it("una respuesta con otra forma no dice nada", () => {
    expect(privilegesOf({ ok: 1 })).toBeNull();
    expect(privilegesOf({ authInfo: { authenticatedUserPrivileges: ["x"] } })).toBeNull();
    expect(privilegesOf({ authInfo: { authenticatedUserPrivileges: [] } })).toEqual([]);
  });
});

describe("los errores", () => {
  it("uno desconocido es una fuente que no está disponible, sin arrastrar el original", () => {
    const error = toSourceError(new Error("algo raro"));
    expect(error.errorClass).toBe("unavailable");
    expect(error.sourceMessage).toBe("algo raro");
    expect(error.cause).toBeUndefined();
  });

  it.each([
    ["ECONNREFUSED", "unavailable"],
    ["ETIMEDOUT", "timeout"],
    ["DEPTH_ZERO_SELF_SIGNED_CERT", "configuration"],
    ["CERT_HAS_EXPIRED", "configuration"],
    ["ERR_SSL_WRONG_VERSION_NUMBER", "configuration"],
  ])("%s, aunque venga envuelto, es %s", (code, errorClass) => {
    const cause = Object.assign(new Error("abajo"), { code });
    expect(toSourceError(new Error("arriba", { cause })).errorClass).toBe(errorClass);
  });

  it("says what to change when the encryption of both does not match", () => {
    const help = (code: string) => toSourceError(Object.assign(new Error("x"), { code })).help;
    expect(help("ERR_SSL_WRONG_VERSION_NUMBER")).toBe(NOT_ENCRYPTED_HELP);
    expect(help("CERT_HAS_EXPIRED")).toBe(UNVERIFIED_CERTIFICATE_HELP);
    expect(help("ECONNREFUSED")).toBeUndefined();
  });
});
