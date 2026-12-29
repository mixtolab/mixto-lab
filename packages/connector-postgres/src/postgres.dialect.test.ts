/**
 * What the Postgres dialect declares since the second round of the contract (ADR 0066), against a
 * real Postgres: the name of each parameter type and how texts are read. It needs
 * TEST_DATABASE_URL, like the other tests with a database. The data is made up.
 */
import {
  type AnyConnector,
  type ConnectorContext,
  type ConnectorSession,
  placeholder,
  type QueryParam,
  type ResultCursor,
  type Row,
  sourceErrorClass,
} from "@mixto/connectors";
import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresConnector } from "./connector";
import { POSTGRES_MANIFEST } from "./manifest";
import { CONFORMANCE_SCHEMA, postgresHarness } from "./testing";

const { dialect } = POSTGRES_MANIFEST;
const LIMITS = { maxRows: 1000, maxBatchRows: 100, timeoutMs: 30_000 };
const TYPES = `"${CONFORMANCE_SCHEMA}"."tipos"`;
const INDEXED = `"${CONFORMANCE_SCHEMA}"."con_indice"`;

/** The connector as the app sees it: with the connection data without its type. */
const connector: AnyConnector = createPostgresConnector();

let source: ConformanceSource;
let admin: Client;
let session: ConnectorSession;

const context = (): ConnectorContext => ({
  signal: new AbortController().signal,
  network: source.network,
  log: { debug() {}, info() {}, warn() {}, error() {} },
});

async function readAll(cursor: ResultCursor): Promise<Row[]> {
  const rows: Row[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return rows;
}

async function run(sql: string, params: readonly QueryParam[] = [], on = session): Promise<Row[]> {
  if (!on.execute) throw new Error("la sesión no trae execute");
  const call = { signal: new AbortController().signal };
  return readAll(await on.execute({ sql, params, limits: LIMITS }, call));
}

/** The class of error with which the source rejects the query, or "did not fail". */
async function classOf(sql: string, params: readonly QueryParam[] = []): Promise<string> {
  try {
    await run(sql, params);
    return "no falló";
  } catch (error) {
    return sourceErrorClass(error) ?? "no es de la fuente";
  }
}

const integer = (name: string, value: number | null): QueryParam => ({
  name,
  type: "integer",
  value,
});
const decimal = (name: string, value: string): QueryParam => ({ name, type: "decimal", value });

/**
 * Each placeholder as the engine writes it: with the name of its type, if the dialect declares it.
 */
const marks = (params: readonly QueryParam[]) =>
  params.map((param, index) => placeholder(dialect, index + 1, param));

beforeAll(async () => {
  source = await postgresHarness().start(conformanceFixture());
  const url = new URL(process.env.TEST_DATABASE_URL ?? "");
  url.pathname = `/${String(source.config.database)}`;
  admin = new Client({ connectionString: url.href });
  await admin.connect();
  await admin.query(
    `create table ${INDEXED} (id integer primary key, codigo text, grande bigint, cliente uuid);
     insert into ${INDEXED}
       select g, g::text, g::bigint * 10000000000, gen_random_uuid() from generate_series(1, 5000) g;
     create index on ${INDEXED} (grande);
     analyze ${INDEXED};
     grant select on ${INDEXED} to public`,
  );
  session = await connector.open(source.config, context());
}, 60_000);

afterAll(async () => {
  await session?.close();
  await admin?.end();
  await source?.stop();
}, 60_000);

describe("la marca con su tipo", () => {
  it("el dialecto declara el nombre de cada tipo", () => {
    expect(dialect.parameterTypes).toEqual({
      integer: "bigint",
      decimal: "numeric",
      float: "double precision",
      boolean: "boolean",
      date: "date",
      datetime: "timestamp",
      instant: "timestamptz",
      time: "time",
    });
  });

  it("dos parámetros sin columna al lado se comparan como números", async () => {
    const low = [integer("p1", 9), integer("p2", 10)];
    const [a, b] = marks(low);
    expect(`${a} < ${b}`).toBe("CAST($1 AS bigint) < CAST($2 AS bigint)");
    expect(await run(`select * from ${TYPES} where ${a} < ${b}`, low)).toHaveLength(3);
    const high = [integer("p1", 10), integer("p2", 9)];
    expect(await run(`select * from ${TYPES} where ${a} < ${b}`, high)).toHaveLength(0);
    // What happened with the bare placeholder: the server takes them as texts, and "9" is not less
    // than "10".
    expect(await run(`select * from ${TYPES} where $1 < $2`, low)).toHaveLength(0);
  });

  it("un decimal y un flotante también", async () => {
    const decimals = [decimal("p1", "9.5"), decimal("p2", "10.25")];
    const [a, b] = marks(decimals);
    expect(await run(`select * from ${TYPES} where ${a} < ${b}`, decimals)).toHaveLength(3);
    const floats: QueryParam[] = [
      { name: "p1", type: "float", value: 9.5 },
      { name: "p2", type: "float", value: 10.25 },
    ];
    const [c, d] = marks(floats);
    expect(await run(`select * from ${TYPES} where ${c} < ${d}`, floats)).toHaveLength(3);
  });

  it("un parámetro solo, sin nada que le dé tipo, se puede pedir y preguntar si es nulo", async () => {
    const one = [integer("p1", 7)];
    const [mark] = marks(one);
    expect(await run(`select ${mark} as n`, one)).toEqual([[7]]);
    expect(await run(`select ${mark} is null as vacio`, [integer("p1", null)])).toEqual([[true]]);
    // With the bare placeholder the server does not know what type it is: the number comes back as
    // text, and asking if it is null does not even run.
    expect(await run("select $1 as n", one)).toEqual([["7"]]);
    expect(await classOf("select $1 is null as vacio", [integer("p1", null)])).toBe("syntax");
  });

  it("un instante y una hora de reloj llevan cada uno su tipo", async () => {
    const instant: QueryParam = { name: "p1", type: "datetime", value: "2031-03-04T08:15:30.25Z" };
    const clock: QueryParam = { name: "p1", type: "datetime", value: "2031-03-04T10:15:30" };
    expect(placeholder(dialect, 1, instant)).toBe("CAST($1 AS timestamptz)");
    expect(placeholder(dialect, 1, clock)).toBe("CAST($1 AS timestamp)");
    const found = async (column: string, param: QueryParam) =>
      run(`select id from ${TYPES} where "${column}" = ${placeholder(dialect, 1, param)}`, [param]);
    expect(await found("instante", instant)).toEqual([[1]]);
    expect(await found("reloj", clock)).toEqual([[1]]);
  });

  it("un entero grande se compara sin salirse de rango", async () => {
    const big: QueryParam = { name: "p1", type: "integer", value: "9007199254740993" };
    const [mark] = marks([big]);
    expect(await run(`select id from ${TYPES} where "entero" = ${mark}`, [big])).toEqual([[2]]);
  });

  it("el texto va con la marca sola, y se sigue comparando con una columna de otro tipo", async () => {
    const { rows } = await admin.query<{ cliente: string }>(
      `select cliente::text from ${INDEXED} where id = 7`,
    );
    const id: QueryParam = { name: "p1", type: "text", value: rows[0]?.cliente ?? "" };
    expect(placeholder(dialect, 1, id)).toBe("$1");
    expect(await run(`select id from ${INDEXED} where cliente = $1`, [id])).toEqual([[7]]);
  });

  describe("lo que cuesta, medido", () => {
    /** The server's plan for a query with its parameters. */
    const plan = async (sql: string, values: readonly unknown[]): Promise<string> => {
      const { rows } = await admin.query<{ "QUERY PLAN": string }>(`explain ${sql}`, [...values]);
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    };

    it("un entero contra una columna entera usa el índice, sea la columna chica o grande", async () => {
      const [mark] = marks([integer("p1", 7)]);
      expect(await plan(`select * from ${INDEXED} where id = ${mark}`, ["7"])).toContain(
        "Index Scan",
      );
      expect(await plan(`select * from ${INDEXED} where grande = ${mark}`, ["7"])).toContain(
        "Index Scan",
      );
    });

    it("un número que no se declaró entero, contra una columna entera, no lo usa", async () => {
      const [mark] = marks([decimal("p1", "7")]);
      const read = await plan(`select * from ${INDEXED} where id = ${mark}`, ["7"]);
      expect(read).toContain("Seq Scan");
      expect(read).not.toContain("Index Scan");
      // In exchange, a value with decimals no longer makes the query fail: it finds nothing.
      const half = [decimal("p1", "7.5")];
      expect(await run(`select * from ${INDEXED} where id = ${mark}`, half)).toEqual([]);
      expect(await classOf(`select * from ${INDEXED} where id = $1`, half)).toBe("syntax");
    });

    it("un número contra una columna de texto es un error que dice qué pasa", async () => {
      const seven = [integer("p1", 7)];
      const [mark] = marks(seven);
      // With the bare placeholder the server took the value for text.
      expect(await run(`select id from ${INDEXED} where codigo = $1`, seven)).toEqual([[7]]);
      expect(await classOf(`select id from ${INDEXED} where codigo = ${mark}`, seven)).toBe(
        "syntax",
      );
    });

    it("una fecha o un sí o no contra una columna de texto, también", async () => {
      const day: QueryParam = { name: "p1", type: "date", value: "2031-03-04" };
      const yes: QueryParam = { name: "p1", type: "boolean", value: true };
      for (const param of [day, yes]) {
        const mark = placeholder(dialect, 1, param);
        // With the bare placeholder it ran: the server compared the value as one more text.
        expect(await run(`select id from ${INDEXED} where codigo = $1`, [param])).toEqual([]);
        expect(await classOf(`select id from ${INDEXED} where codigo = ${mark}`, [param])).toBe(
          "syntax",
        );
      }
    });

    it("donde el servidor pide un entero chico hay que seguir escribiendo la conversión", async () => {
      const three = [integer("p1", 3)];
      const [mark] = marks(three);
      const left = (value: string) =>
        `select left(codigo, ${value}) from ${INDEXED} where id = 1234`;
      expect(await classOf(left(mark ?? ""), three)).toBe("syntax");
      expect(await run(left(`${mark}::int`), three)).toEqual([["123"]]);
      // The same with `round`, which asks how many decimals as a small integer.
      const one = [integer("p1", 1)];
      const round = (value: string) => `select round(1.567, ${value}) as redondeado`;
      expect(await classOf(round(mark ?? ""), one)).toBe("syntax");
      expect(await run(round(`${mark}::int`), one)).toEqual([["1.6"]]);
      // With the bare placeholder, both ran without writing anything.
      expect(await run(left("$1"), three)).toEqual([["123"]]);
      expect(await run(round("$1"), one)).toEqual([["1.6"]]);
    });

    it("una columna que repite un parámetro cambia de tipo: de texto al que se declaró", async () => {
      const seven = [integer("p1", 7)];
      const [mark] = marks(seven);
      const typeOf = async (sql: string) => {
        if (!session.execute) throw new Error("la sesión no trae execute");
        const call = { signal: new AbortController().signal };
        const cursor = await session.execute({ sql, params: seven, limits: LIMITS }, call);
        await cursor.close();
        return cursor.columns.map((column) => column.type);
      };
      // A published dataset keeps the type of each column of its result: this change is what its
      // schema change warning is going to see.
      expect(await typeOf("select $1 as n")).toEqual(["text"]);
      expect(await typeOf(`select ${mark} as n`)).toEqual(["integer"]);
    });
  });
});

describe("los textos entre comillas simples", () => {
  it("la barra invertida es un carácter más, como declara el dialecto", async () => {
    expect(dialect.stringEscape).toBe("doubled");
    expect(await run("select 'a\\' as ruta, 'O''Brien' as cliente")).toEqual([["a\\", "O'Brien"]]);
  });

  it("no depende de cómo esté configurada la cuenta en el servidor", async () => {
    const role = String(source.config.user);
    await admin.query(`alter role "${role}" set standard_conforming_strings = off`);
    try {
      // Without what the session asks on opening, this account reads the backslash as escape: the
      // text does not end where the dialect says.
      const plain = new Client({
        host: String(source.config.host),
        port: Number(source.config.port),
        database: String(source.config.database),
        user: role,
        password: String(source.config.password),
      });
      await plain.connect();
      try {
        const { rows } = await plain.query("show standard_conforming_strings");
        expect(rows).toEqual([{ standard_conforming_strings: "off" }]);
        await expect(plain.query("select 'a\\' as ruta")).rejects.toThrow();
      } finally {
        await plain.end();
      }
      // With the connector it is read the same as always.
      const fresh = await connector.open(source.config, context());
      try {
        expect(await run("select 'a\\' as ruta", [], fresh)).toEqual([["a\\"]]);
        const setting = "select current_setting('standard_conforming_strings') as valor";
        expect(await run(setting, [], fresh)).toEqual([["on"]]);
      } finally {
        await fresh.close();
      }
    } finally {
      await admin.query(`alter role "${role}" reset standard_conforming_strings`);
    }
  });
});

describe("la consulta no deja cambiado cómo se leen los textos", () => {
  it("lo que una lectura cambia con `set_config` no llega a la lectura siguiente", async () => {
    const fresh = await connector.open(source.config, context());
    try {
      // A read can call `set_config`, also "for the whole session".
      const changed = await run(
        "select set_config('standard_conforming_strings', 'off', false) as valor",
        [],
        fresh,
      );
      expect(changed).toEqual([["off"]]);
      // Each read runs in its transaction, which is rolled back on finishing: the change goes with
      // it, and the next read in the same session reads texts as the dialect declares.
      const setting = "select current_setting('standard_conforming_strings') as valor";
      expect(await run(setting, [], fresh)).toEqual([["on"]]);
      expect(await run("select 'a\\' as ruta", [], fresh)).toEqual([["a\\"]]);
    } finally {
      await fresh.close();
    }
  });
});

describe("dos sentencias seguidas", () => {
  it("sin punto y coma son un error de sintaxis, como declara el dialecto", async () => {
    expect(dialect.statementSeparator).toBe("semicolon");
    const one = `select * from ${TYPES}`;
    expect(await classOf(`${one} ${one}`)).toBe("syntax");
    expect(await classOf(`${one}\n${one}`)).toBe("syntax");
  });
});
