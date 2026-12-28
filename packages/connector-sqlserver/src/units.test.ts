/** Las partes del conector que no necesitan un servidor. */
import { isSourceError, shortestFloat32 } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import {
  CHECK_OBJECTS,
  DATABASE_PERMISSIONS_SQL,
  findWriting,
  inDatabase,
  isReadPermission,
  OTHER_DATABASES_SQL,
  OWNS,
  reachesOtherServers,
  SERVER_PERMISSIONS_SQL,
  SINGLE_DATABASE_ENGINE,
  WRITABLE_OBJECT,
  WRITABLE_OBJECTS_SQL,
} from "./access";
import { commonTypeOfColumn, sourceTypeOf } from "./catalog";
import { retryPassing, settingsOf } from "./connection";
import { answeredByServer, toSourceError } from "./errors";
import { reachesOutside } from "./guard";
import { readerAccountCommands, writerHelp } from "./refusal";
import { beginStatement } from "./session";
import { clockText, commonTypeOf, convertValue, paramText } from "./values";

const field = (name: string, dataLength?: number) => ({
  colName: "c",
  type: { name },
  dataLength,
});

describe("los valores", () => {
  it("entrega los números exactos como llegan y rechaza uno que ya perdió cifras", () => {
    expect(convertValue(field("NumericN"), "123456789012345678.90")).toBe("123456789012345678.90");
    expect(convertValue(field("MoneyN"), "-922337203685477.5808")).toBe("-922337203685477.5808");
    expect(() => convertValue(field("DecimalN"), 1.5)).toThrow(/floating point/);
  });

  it("entrega un real con las cifras que tiene", () => {
    expect(shortestFloat32(Math.fround(1.1))).toBe(1.1);
    expect(convertValue(field("Real"), Math.fround(1.1))).toBe(1.1);
    expect(convertValue(field("FloatN", 4), Math.fround(0.3))).toBe(0.3);
    expect(convertValue(field("FloatN", 8), 0.1 + 0.2)).toBe(0.1 + 0.2);
  });

  it("conserva las diezmillonésimas de segundo de una hora", () => {
    const value = new Date("2026-03-04T05:06:07.123Z");
    Object.defineProperty(value, "nanosecondsDelta", { value: 0.000_456_7 });
    expect(clockText(value)).toBe("2026-03-04T05:06:07.1234567");
    expect(convertValue(field("DateTime2"), value)).toBe("2026-03-04T05:06:07.1234567");
    expect(convertValue(field("DateTimeOffset"), value)).toBe("2026-03-04T05:06:07.1234567Z");
    expect(convertValue(field("Time"), value)).toBe("05:06:07.1234567");
    expect(convertValue(field("Date"), value)).toBe("2026-03-04");
  });

  it("da a cada tipo del resultado el mismo tipo común que al del catálogo", () => {
    const pairs: readonly (readonly [string, string])[] = [
      ["IntN", "bigint"],
      ["DecimalN", "decimal"],
      ["MoneyN", "money"],
      ["FloatN", "real"],
      ["BitN", "bit"],
      ["Date", "date"],
      ["Time", "time"],
      ["DateTimeOffset", "datetimeoffset"],
      ["DateTimeN", "smalldatetime"],
      ["NVarChar", "nvarchar"],
      ["UniqueIdentifier", "uniqueidentifier"],
      ["Xml", "xml"],
      ["VarBinary", "timestamp"],
      ["UDT", "geography"],
      ["Variant", "sql_variant"],
    ];
    for (const [result, column] of pairs) {
      expect(commonTypeOf(field(result)), column).toBe(commonTypeOfColumn(column));
    }
  });

  it("escribe el tipo de la fuente", () => {
    expect(sourceTypeOf("nvarchar", 100, 0, 0)).toBe("nvarchar(50)");
    expect(sourceTypeOf("varchar", -1, 0, 0)).toBe("varchar(max)");
    expect(sourceTypeOf("decimal", 9, 18, 2)).toBe("decimal(18,2)");
    expect(sourceTypeOf("datetime2", 8, 27, 7)).toBe("datetime2(7)");
    expect(sourceTypeOf("int", 4, 10, 0)).toBe("int");
  });

  it("manda un parámetro como texto y rechaza el que el servidor redondearía", () => {
    expect(paramText({ name: "p1", type: "decimal", value: "0.123456789012345678" })).toBe(
      "0.123456789012345678",
    );
    expect(paramText({ name: "p1", type: "boolean", value: true })).toBe("1");
    expect(
      paramText({
        name: "p1",
        type: "datetime",
        value: "2026-01-02T03:04:05Z",
      }),
    ).toBe("2026-01-02T03:04:05");
    expect(() =>
      paramText({
        name: "p1",
        type: "decimal",
        value: "0.1234567890123456789",
      }),
    ).toThrow();
    expect(() => paramText({ name: "p1", type: "decimal", value: `${"9".repeat(21)}` })).toThrow();
    expect(() => paramText({ name: "p1", type: "integer", value: `${"9".repeat(39)}` })).toThrow();
  });
});

describe("los permisos de la cuenta", () => {
  it("cuenta como escritura todo lo que no es claramente lectura", () => {
    for (const read of ["CONNECT", "SELECT", "VIEW ANY DATABASE", "VIEW DEFINITION", "SHOWPLAN"]) {
      expect(isReadPermission(read), read).toBe(true);
    }
    for (const write of [
      "INSERT",
      "EXECUTE",
      "CONTROL",
      "CREATE TABLE",
      "ALTER ANY SCHEMA",
      "ADMINISTER BULK OPERATIONS",
      "BACKUP DATABASE",
      WRITABLE_OBJECT,
    ]) {
      expect(isReadPermission(write), write).toBe(false);
    }
  });

  /** Un servidor de mentira: qué contesta a cada consulta. */
  const server = (answers: Record<string, readonly string[]>) => {
    const asked: string[] = [];
    const ask = async (sql: string) => {
      asked.push(sql);
      return (answers[sql] ?? []).map((value) => [value]);
    };
    return { ask, asked };
  };
  const reader = {
    [SERVER_PERMISSIONS_SQL]: ["CONNECT SQL", "VIEW ANY DATABASE"],
    [DATABASE_PERMISSIONS_SQL]: ["CONNECT", "SELECT"],
  };

  it("una cuenta que solo lee no escribe", async () => {
    await expect(findWriting(server(reader).ask, 3, "datos")).resolves.toBeNull();
  });

  it.each([
    ["en el servidor", { ...reader, [SERVER_PERMISSIONS_SQL]: ["CONTROL SERVER"] }],
    ["en la base", { ...reader, [DATABASE_PERMISSIONS_SQL]: ["CONNECT", "INSERT"] }],
    ["en un objeto", { ...reader, [DATABASE_PERMISSIONS_SQL]: ["CONNECT", WRITABLE_OBJECT] }],
    [
      "en otra base",
      {
        ...reader,
        [OTHER_DATABASES_SQL]: ["ventas]x"],
        [inDatabase("ventas]x", DATABASE_PERMISSIONS_SQL)]: ["CONNECT", "DELETE"],
      },
    ],
  ])("ve el permiso de escribir %s", async (_, answers) => {
    await expect(findWriting(server(answers).ask, 3, "datos")).resolves.not.toBeNull();
  });

  it("no pide permisos de servidor al servicio de una sola base", async () => {
    const fake = server(reader);
    await findWriting(fake.ask, SINGLE_DATABASE_ENGINE, "datos");
    expect(fake.asked).not.toContain(SERVER_PERMISSIONS_SQL);
  });

  it("cita el nombre de otra base y el texto que corre en ella", () => {
    expect(inDatabase("a]b", "SELECT 'x'")).toBe("EXEC [a]]b].sys.sp_executesql N'SELECT ''x'''");
    expect(readerAccountCommands("a]b")).toContain("use [a]]b];");
  });
});

describe("lo que sale del servidor", () => {
  it.each([
    "select * from openquery(otro, 'delete from t')",
    "select * from OPENROWSET(BULK 'C:\\datos.txt', SINGLE_CLOB) as f",
    "select * from opendatasource('MSOLEDBSQL', 'x').base.dbo.t",
    "select * from sys.fn_get_audit_file('*', null, null)",
    "select * from fn_dblog(null, null)",
  ])("se rechaza: %s", (sql) => {
    expect(reachesOutside(sql)).toBe(true);
  });

  it("deja pasar una consulta común", () => {
    expect(reachesOutside("select open_date, rowset_id from pedidos")).toBe(false);
  });
});

describe("la conexión y los errores", () => {
  it("cifra y verifica si no se dice otra cosa", () => {
    expect(settingsOf({ host: "h", database: "d", user: "u", password: "p" })).toMatchObject({
      port: 1433,
      sslMode: "verify-full",
    });
  });

  it("abre cada consulta en una transacción con el plazo de sus candados", () => {
    expect(beginStatement(1500.7)).toBe(
      "SET XACT_ABORT ON; SET LOCK_TIMEOUT 1500; BEGIN TRANSACTION",
    );
    expect(beginStatement(Number.NaN)).toContain("LOCK_TIMEOUT 1;");
  });

  const failure = (code: string, message = "x", number?: number) =>
    Object.assign(new Error(message), {
      code,
      ...(number === undefined ? {} : { number }),
    });

  it.each([
    [failure("ELOGIN"), [18456], "authentication", true],
    [failure("ELOGIN"), [18456, 4060], "configuration", true],
    [failure("EREQUEST", "x", 229), [], "permission", true],
    [failure("EREQUEST", "x", 102), [], "syntax", true],
    [failure("EREQUEST", "x", 1222), [], "unavailable", true],
    [failure("ESOCKET"), [], "unavailable", false],
    [failure("ESOCKET", "self-signed certificate"), [], "configuration", false],
    [failure("EENCRYPT"), [], "configuration", false],
    [failure("ETIMEOUT"), [], "timeout", false],
  ] as const)("clasifica %s %j", (error, numbers, errorClass, answered) => {
    const converted = toSourceError(error, numbers);
    expect(isSourceError(converted)).toBe(true);
    expect(converted.errorClass).toBe(errorClass);
    expect(answeredByServer(converted)).toBe(answered);
  });
});

describe("el aviso de que la cuenta puede escribir", () => {
  const owned = (kind: string, name: string, schema: string | null = null) => ({
    owned: kind,
    schema,
    name,
    newOwner: null,
  });

  it("dice qué encontró y con qué órdenes se arregla", () => {
    const help = writerHelp("datos", {
      database: "ven]tas",
      reasons: [owned("schemas", "viejo"), owned("types", "monto", "dbo")],
    });
    expect(help.text.es).toContain(
      "En la base «ven]tas»: tiene a su nombre el esquema «viejo»; tiene a su nombre el tipo «dbo.monto».",
    );
    expect(help.text.en).toContain("it owns the schema “viejo”");
    expect(help.text.es).toContain("sp_adduser");
    expect(help.code).toBe(
      [
        "use [ven]]tas];",
        "alter authorization on schema::[viejo] to [dbo];",
        "alter authorization on type::[dbo].[monto] to schema owner;",
      ].join("\n"),
    );
  });

  it("propone una cuenta nueva si además hay un permiso o algo que no cambia de dueña", () => {
    for (const reason of [{ permission: "INSERT" }, owned("event_notifications", "aviso")]) {
      const help = writerHelp("datos", {
        database: "datos",
        reasons: [owned("schemas", "viejo"), reason],
      });
      expect(help.code).toBe(readerAccountCommands("datos"));
    }
  });

  it("nombra pocas cosas, y una sola vez cada una", () => {
    const permissions = Array.from({ length: 30 }, (_, n) => ({ permission: `ALTER ${n % 15}` }));
    const help = writerHelp("datos", { database: null, reasons: permissions });
    expect(help.text.es).toContain("En el servidor: tiene el permiso ALTER 0;");
    expect(help.text.es).toContain("tiene el permiso ALTER 9; y más.");
    expect(help.text.es).not.toContain("ALTER 10");
  });
});

describe("el examen de la cuenta", () => {
  /** Contesta cada consulta propia y anota cuáles se hicieron. */
  const answering = (database: readonly string[]) => {
    const asked: string[] = [];
    const ask = async (sql: string) => {
      asked.push(sql);
      return sql === DATABASE_PERMISSIONS_SQL ? database.map((value) => [value]) : [];
    };
    return { ask, asked };
  };

  it("a una cuenta que solo lee no le recorre los objetos de la base", async () => {
    const { ask, asked } = answering(["CONNECT", "SELECT"]);
    expect(await findWriting(ask, 3, "datos")).toBeNull();
    expect(asked).not.toContain(WRITABLE_OBJECTS_SQL);
  });

  it("la que es dueña de algo se rechaza sin recorrer los objetos", async () => {
    const { ask, asked } = answering(["CONNECT", "SELECT", OWNS]);
    expect(await findWriting(ask, 3, "datos")).not.toBeNull();
    expect(asked).not.toContain(WRITABLE_OBJECTS_SQL);
  });

  it("los recorre si la cuenta está en un rol que escribe", async () => {
    const { ask, asked } = answering(["CONNECT", CHECK_OBJECTS]);
    expect(await findWriting(ask, 3, "datos")).toBeNull();
    expect(asked).toContain(WRITABLE_OBJECTS_SQL);
  });

  it.each([
    [[[0]], false],
    [[[2]], true],
    [[], true],
  ])("los enlaces: con %j contesta %s", async (rows, expected) => {
    expect(await reachesOtherServers(async () => rows, 3)).toBe(expected);
  });

  it("el servicio de una sola base no tiene enlaces que mirar", async () => {
    const ask = () => Promise.reject(new Error("no se pregunta"));
    expect(await reachesOtherServers(ask, SINGLE_DATABASE_ENGINE)).toBe(false);
  });
});

describe("las consultas propias que caen por un error pasajero", () => {
  const failing = (numbers: readonly number[]) => {
    let tried = 0;
    const attempt = async () => {
      const number = numbers[tried];
      tried += 1;
      if (number !== undefined) throw Object.assign(new Error(`error ${number}`), { number });
      return tried;
    };
    return attempt;
  };
  const signal = new AbortController().signal;

  it("se repiten hasta que contestan", async () => {
    expect(await retryPassing(signal, failing([1205, 596, 911]))).toBe(4);
  });

  it("no se repiten si el error es otro", async () => {
    await expect(retryPassing(signal, failing([229]))).rejects.toThrow("error 229");
  });

  it("al cumplirse la señal sale el último error", async () => {
    const controller = new AbortController();
    const attempt = async () => {
      controller.abort();
      throw Object.assign(new Error("error 1205"), { number: 1205 });
    };
    await expect(retryPassing(controller.signal, attempt)).rejects.toThrow("error 1205");
  });
});
