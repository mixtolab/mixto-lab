/**
 * Una consulta que cambia `client_encoding`: contra un Postgres de verdad, con cada
 * codificación que el servidor acepta del lado del cliente.
 *
 * La librería lee siempre UTF-8. El servidor manda las filas de un `fetch` recién cuando lo
 * terminó, con la codificación que haya entonces: la sesión la fija antes de cada lote y la lee
 * después, en el mismo pedido (ADR 0059, "Cambios del arreglo"). Lo que entrega, entonces,
 * es lo bueno o es un error: nunca un texto mal decodificado.
 *
 * Cómo leer las pruebas:
 * - las que cambian la codificación y la dejan fallan con el código anterior al arreglo (entregan
 *   los textos mal leídos). Con UTF8 no cambia nada y no fallan. Con SQL_ASCII el servidor no
 *   convierte, así que los bytes de UTF-8 llegaban bien: ahí no había un texto malo, y la sesión
 *   rechaza el cambio de todos modos (no sabe leer otra codificación), por eso esas pruebas piden
 *   el error y fallan con el código anterior;
 * - las que la cambian y la devuelven dentro de un mismo lote NO fallan con el código anterior:
 *   son la guarda del supuesto en que se apoya el arreglo (el servidor corre el `fetch` entero
 *   antes de mandar la primera fila). Si un servidor lo hiciera distinto, esas pruebas fallan.
 */
import {
  type AnyConnector,
  type ConnectorContext,
  type ConnectorSession,
  type ExecutionLimits,
  type ResultCursor,
  SourceError,
  sourceErrorClass,
} from "@mixto/connectors";
import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONFORMANCE_SCHEMA, postgresHarness } from "./testing";

const TABLE = `"${CONFORMANCE_SCHEMA}"."largo"`;
const LIMITS: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };

let connector: AnyConnector;
let source: ConformanceSource;
let admin: Client;
let owner: Client;

beforeAll(async () => {
  connector = postgresHarness().connector;
  source = await postgresHarness().start(conformanceFixture());
  const url = new URL(process.env.TEST_DATABASE_URL ?? "");
  admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  url.pathname = `/${source.config.database}`;
  owner = new Client({ connectionString: url.toString() });
  await owner.connect();
}, 60_000);

afterAll(async () => {
  await owner?.end().catch(() => {});
  await admin?.end().catch(() => {});
  await source?.stop();
});

function contextOf(): ConnectorContext {
  const base = createTestContext();
  return { signal: base.signal, log: base.log, network: source.network };
}

const open = (config = source.config): Promise<ConnectorSession> =>
  connector.open(config, contextOf());

/** Lee un resultado hasta el final o hasta que falla; devuelve lo que llegó y el error, si hubo. */
async function drain(cursor: ResultCursor) {
  const rows: (readonly unknown[])[] = [];
  let error: unknown;
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch);
    }
  } catch (caught) {
    error = caught;
  } finally {
    await cursor.close();
  }
  return { rows, error };
}

/** Corre una consulta y devuelve lo que llegó antes de que fallara, si falló. */
async function run(session: ConnectorSession, sql: string, limits: Partial<ExecutionLimits> = {}) {
  const { execute } = session;
  if (!execute) throw new Error("the session has no execute");
  try {
    const cursor = await execute.call(
      session,
      { sql, params: [], limits: { ...LIMITS, ...limits } },
      { signal: new AbortController().signal },
    );
    return await drain(cursor);
  } catch (error) {
    // Falló al abrir el resultado (el primer lote): no llegó nada.
    return { rows: [], error };
  }
}

/**
 * Las codificaciones del cliente que Postgres 16 y 17 aceptan. La prueba de más abajo compara esta
 * lista con la que acepta el servidor de la corrida: si una versión suma una, esa prueba falla.
 */
const ENCODINGS = [
  "BIG5",
  "EUC_CN",
  "EUC_JIS_2004",
  "EUC_JP",
  "EUC_KR",
  "EUC_TW",
  "GB18030",
  "GBK",
  "ISO_8859_5",
  "ISO_8859_6",
  "ISO_8859_7",
  "ISO_8859_8",
  "JOHAB",
  "KOI8R",
  "KOI8U",
  "LATIN1",
  "LATIN2",
  "LATIN3",
  "LATIN4",
  "LATIN5",
  "LATIN6",
  "LATIN7",
  "LATIN8",
  "LATIN9",
  "LATIN10",
  "SHIFT_JIS_2004",
  "SJIS",
  "SQL_ASCII",
  "UHC",
  "UTF8",
  "WIN866",
  "WIN874",
  "WIN1250",
  "WIN1251",
  "WIN1252",
  "WIN1253",
  "WIN1254",
  "WIN1255",
  "WIN1256",
  "WIN1257",
  "WIN1258",
];

/**
 * Con UTF8 no cambia nada, y con SQL_ASCII el servidor no convierte: los bytes de UTF-8 llegan
 * tal cual. En las dos, lo que llega es bueno aunque la sesión cambie; aun así, la sesión falla
 * si la codificación no es UTF8 (no sabe leer otra).
 */
/** El servidor la nombra, pero no la deja como `client_encoding` (comprobado en 16 y 17). */
const NOT_FOR_CLIENTS = ["MULE_INTERNAL"];

const KEEPS_BYTES = new Set(["UTF8", "SQL_ASCII"]);

/** Caracteres de donde sale, para cada codificación, un texto que ella sabe escribir. */
const CANDIDATES = [..."éñüøжωαกאا日本한中řłğёєế€¥"];

const texts = new Map<string, string>();

/**
 * Un texto fuera de ASCII que la codificación sabe escribir y que en ella no son los mismos bytes
 * que en UTF-8. Se lo pregunta al servidor (`convert_to`): con un texto que la codificación no
 * tiene, el servidor falla al convertir también sin el arreglo, y la prueba no mostraría nada.
 */
async function textFor(encoding: string): Promise<string> {
  const known = texts.get(encoding);
  if (known !== undefined) return known;
  const chars: string[] = [];
  if (KEEPS_BYTES.has(encoding)) chars.push(..."ñ日€");
  for (const char of CANDIDATES) {
    if (chars.length >= 3) break;
    const bytes = await admin
      .query<{ native: string; utf8: string }>(
        `select encode(convert_to($1::text, $2), 'hex') as native,
                encode(convert_to($1::text, 'UTF8'), 'hex') as utf8`,
        [char, encoding],
      )
      .catch(() => undefined);
    const row = bytes?.rows[0];
    if (row && row.native !== row.utf8) chars.push(char);
  }
  const text = chars.join("");
  texts.set(encoding, text);
  return text;
}

/** El texto como lo arma el servidor, sin pasar por la codificación de lo que escribe quien consulta. */
const textSql = (text: string) =>
  `convert_from(decode('${Buffer.from(text, "utf8").toString("hex")}', 'hex'), 'UTF8')`;

/** Cambia la codificación de la transacción (`null`: la vuelve a su valor por defecto). */
const setEncoding = (name: string | null) =>
  `set_config('client_encoding', ${name === null ? "null" : `'${name}'`}, true)`;

/**
 * Una consulta de `rows` filas, cada una con su número y el texto, que en las filas que dice
 * `changes` cambia la codificación a lo que dice. Ejemplo: `{ 1: "SJIS", 3: "UTF8" }` la cambia en
 * la primera fila y la devuelve en la tercera.
 */
function changing(text: string, rows: number, changes: Record<number, string | null>): string {
  const cases = Object.entries(changes)
    .map(([row, name]) => `when g = ${row} then ${setEncoding(name)}`)
    .join(" ");
  return `select g, ${textSql(text)} as t, case ${cases} end as x
          from generate_series(1, ${rows}) as g`;
}

/**
 * Lo que queda de la sesión: la codificación, un texto fuera de ASCII armado en el servidor y el
 * mismo escrito en la consulta. El escrito es el que delata una sesión que quedó en otra
 * codificación: el servidor lo lee al declarar el cursor, antes de que el pedido del lote fije
 * UTF-8, y con otra codificación saldría distinto (`譌･譛ｬ…` en vez de `日本…`). Los otros dos
 * salen bien aunque la sesión haya quedado mal: el pedido de cada lote fija UTF-8 antes del `fetch`.
 */
async function sessionAfter(session: ConnectorSession) {
  const sql = `select current_setting('client_encoding') as codificacion,
    ${textSql("ñ€日本")} as armado, 'ñ€日本' as escrito`;
  const { rows, error } = await run(session, sql);
  expect(error).toBeUndefined();
  expect(rows).toEqual([["UTF8", "ñ€日本", "ñ€日本"]]);
}

const isSyntaxError = (error: unknown) =>
  error instanceof SourceError && sourceErrorClass(error) === "syntax";

/** Cada texto que llegó es el bueno: nunca uno mal decodificado. */
const texts3 = (rows: readonly (readonly unknown[])[]) => rows.map((row) => row[1]);

describe("las codificaciones que prueba este archivo", () => {
  it("son las que el servidor acepta del lado del cliente", async () => {
    // Con una conexión aparte: cambiar la codificación de la del administrador estropearía las demás.
    const probe = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await probe.connect();
    try {
      const { rows } = await probe.query<{ name: string }>(
        `select pg_encoding_to_char(i) as name from generate_series(0, 80) as i
         where pg_encoding_to_char(i) <> ''`,
      );
      const accepted: string[] = [];
      const rejected: string[] = [];
      for (const { name } of rows) {
        const answer = await probe
          .query("select set_config('client_encoding', $1, false)", [name])
          .then(() => true)
          .catch(() => false);
        (answer ? accepted : rejected).push(name);
        await probe.query("reset client_encoding");
      }
      expect(accepted.toSorted()).toEqual(ENCODINGS.toSorted());
      expect(rejected.toSorted()).toEqual(NOT_FOR_CLIENTS);
    } finally {
      await probe.end();
    }
  });

  it("una que el servidor no acepta como client_encoding es un error de la fuente", async () => {
    const session = await open();
    try {
      for (const name of NOT_FOR_CLIENTS) {
        const { rows, error } = await run(session, `select ${setEncoding(name)} as x`);
        expect(isSyntaxError(error), name).toBe(true);
        expect(rows).toEqual([]);
        await sessionAfter(session);
      }
    } finally {
      await session.close();
    }
  });

  it("tienen cada una un texto que saben escribir, distinto en sus bytes al de UTF-8", async () => {
    for (const encoding of ENCODINGS) {
      const text = await textFor(encoding);
      expect(text.length, encoding).toBeGreaterThanOrEqual(KEEPS_BYTES.has(encoding) ? 3 : 1);
    }
  });

  it("el servidor de la prueba guarda en UTF-8", async () => {
    const { rows } = await owner.query<{ server_encoding: string }>("show server_encoding");
    expect(rows[0]?.server_encoding).toBe("UTF8");
  });
});

describe.each(ENCODINGS)("una consulta que cambia client_encoding a %s", (encoding) => {
  const trivial = KEEPS_BYTES.has(encoding);

  /** Con lo que no se puede leer, falla; con lo que llega, es lo bueno. Nunca un texto mal leído. */
  async function neverGarbled(
    sql: string,
    expected: readonly string[],
    limits: Partial<ExecutionLimits> = {},
  ) {
    const session = await open();
    try {
      const { rows, error } = await run(session, sql, limits);
      // Lo que llegó es el texto bueno, entero. Esto es lo que se rompía.
      for (const text of texts3(rows)) expect(expected).toContain(text);
      await sessionAfter(session);
      return { rows, error };
    } finally {
      await session.close();
    }
  }

  it("y se queda en ella: error, o los textos buenos; nunca los textos mal leídos", async () => {
    const text = await textFor(encoding);
    // Un solo lote, y un lote por fila.
    for (const maxBatchRows of [1000, 1]) {
      const { rows, error } = await neverGarbled(changing(text, 3, { 1: encoding }), [text], {
        maxBatchRows,
      });
      // Salvo en UTF8, la sesión no sabe leer lo que sale: falla, y no entrega ninguna fila de lo
      // que salió con otra codificación.
      if (encoding === "UTF8") {
        expect(error).toBeUndefined();
        expect(rows).toHaveLength(3);
      } else {
        expect(isSyntaxError(error), `${encoding}: ${String(error)}`).toBe(true);
        expect(rows).toEqual([]);
      }
    }
  });

  it("y la devuelve a UTF8 dentro del mismo lote: los textos salen bien (guarda del supuesto)", async () => {
    const text = await textFor(encoding);
    // De varias formas de plan: la consulta puede cambiar la codificación en cualquier fila.
    const shapes = [
      changing(text, 5, { 2: encoding, 4: "UTF8" }),
      `select g, ${textSql(text)} as t, case when g = 2 then ${setEncoding(encoding)} when g = 4 then ${setEncoding(null)} end as x
         from (values (1), (2), (3), (4), (5)) as v(g)`,
      // Con `order by g desc` la consulta recorre las filas al revés: la cambia en la 4 y la vuelve a
      // poner en la 2.
      `select g, ${textSql(text)} as t, case when g = 4 then ${setEncoding(encoding)} when g = 2 then ${setEncoding("utf-8")} end as x
         from generate_series(1, 5) as g order by g desc`,
      `select g, ${textSql(text)} as t, case when g = 2 then ${setEncoding(encoding)} when g = 4 then ${setEncoding("utf8")} end as x
         from (select row_number() over () as g from ${TABLE} limit 5) as s`,
    ];
    for (const sql of shapes) {
      const { rows, error } = await neverGarbled(sql, [text], { maxBatchRows: 1000 });
      expect(error).toBeUndefined();
      expect(texts3(rows)).toEqual(Array(5).fill(text));
    }
  });

  it("en un lote y la devuelve en el siguiente: falla, y no entrega el lote mal leído", async () => {
    const text = await textFor(encoding);
    // Lotes de dos filas: el primero (filas 1 y 2) termina con la codificación cambiada.
    const { rows, error } = await neverGarbled(
      changing(text, 6, { 1: encoding, 3: "UTF8" }),
      [text],
      { maxBatchRows: 2 },
    );
    if (encoding === "UTF8") {
      expect(error).toBeUndefined();
      expect(rows).toHaveLength(6);
    } else {
      expect(isSyntaxError(error)).toBe(true);
      expect(rows).toEqual([]);
    }
  });

  it("en un lote de más adelante: los anteriores llegan bien y el que la cambió falla", async () => {
    const text = await textFor(encoding);
    // Lotes de dos filas: el segundo (filas 3 y 4) la cambia y ya no la devuelve.
    const { rows, error } = await neverGarbled(changing(text, 6, { 3: encoding }), [text], {
      maxBatchRows: 2,
    });
    if (encoding === "UTF8") {
      expect(error).toBeUndefined();
      expect(rows).toHaveLength(6);
    } else {
      expect(isSyntaxError(error)).toBe(true);
      // Las dos filas del primer lote llegaron antes, y bien.
      expect(texts3(rows)).toEqual([text, text]);
    }
  });

  // Para una codificación que conserva los bytes no hay nada que comprobar: la prueba no se registra.
  if (!trivial) {
    it("sin que la consulta lo nombre: una función de la base la cambia", async () => {
      const text = await textFor(encoding);
      // Una función de la base que cambia la codificación al ejecutar un `set`: nada de eso se ve
      // en el texto de la consulta, y no hay filtro que lo detenga.
      await owner.query(`
      create function public.mixto_cambia_codificacion(nombre text) returns int
      language plpgsql as $$
      begin execute format('set local client_encoding = %L', nombre); return 1; end $$`);
      try {
        const sql = `select g, ${textSql(text)} as t,
        case when g = 2 then public.mixto_cambia_codificacion('${encoding}') end as x
        from generate_series(1, 3) as g`;
        const { rows, error } = await neverGarbled(sql, [text]);
        expect(isSyntaxError(error)).toBe(true);
        expect(rows).toEqual([]);
      } finally {
        await owner.query("drop function public.mixto_cambia_codificacion(text)");
      }
    });
  }
});

describe("lo que la sesión hace para que no se le escape", () => {
  it("fija la codificación antes del fetch: una que la consulta cambió al planificarse no llega al lote", async () => {
    // Una función que dice ser inmutable se ejecuta al planificar (en el `declare`), antes de
    // que corra ninguna fila. Sin fijar la codificación antes del `fetch`, el lote sale en SJIS,
    // y el servidor lee con ella el `fetch` y la copia de la consulta, que lleva el texto de abajo.
    await owner.query(`
      create function public.mixto_cambia_al_planificar() returns int
      language plpgsql immutable as $$
      begin perform set_config('client_encoding', 'SJIS', true); return 1; end $$`);
    try {
      const session = await open();
      try {
        const sql = `select public.mixto_cambia_al_planificar() as n, ${textSql("日本")} as t /* ñ€日本語 */`;
        const { rows, error } = await run(session, sql);
        expect(error).toBeUndefined();
        expect(rows).toEqual([[1, "日本"]]);
        await sessionAfter(session);
      } finally {
        await session.close();
      }
    } finally {
      await owner.query("drop function public.mixto_cambia_al_planificar()");
    }
  });

  it("lee la codificación con `show`, no con una función que la consulta pueda redirigir", async () => {
    // Un esquema con una `current_setting` que siempre dice UTF8, y una consulta que lo pone
    // primero en el `search_path` antes de cambiar la codificación.
    await owner.query("create schema mixto_falso");
    await owner.query(`
      create function mixto_falso.current_setting(text) returns text
      language sql as $$ select 'UTF8'::text $$`);
    await owner.query("grant usage on schema mixto_falso to public");
    try {
      const session = await open();
      try {
        const sql = `select g, ${textSql("日本")} as t,
          case when g = 1 then set_config('search_path', 'mixto_falso, pg_catalog', true) end as p,
          case when g = 1 then ${setEncoding("SJIS")} end as x
          from generate_series(1, 2) as g`;
        const { rows, error } = await run(session, sql);
        expect(isSyntaxError(error)).toBe(true);
        expect(rows).toEqual([]);
        await sessionAfter(session);
      } finally {
        await session.close();
      }
    } finally {
      await owner.query("drop schema mixto_falso cascade");
    }
  });

  it("un alias de UTF8 que el servidor escribe como UTF8 es UTF8: los textos salen bien", async () => {
    const session = await open();
    try {
      for (const alias of ["utf-8", "utf8", "UTF-8"]) {
        const sql = `select ${textSql("日本")} as t, ${setEncoding(alias)} as x`;
        const { rows, error } = await run(session, sql);
        expect(error, alias).toBeUndefined();
        expect(rows[0]?.[0], alias).toBe("日本");
      }
    } finally {
      await session.close();
    }
  });

  it("`UNICODE` lo deja el servidor tal cual, sin llamarlo UTF8: la sesión no lo toma por UTF8 y falla", async () => {
    // El servidor lo acepta como UTF8 pero `show` dice `UNICODE`. Rechazarlo es seguro (nunca
    // entrega algo mal leído); aceptarlo exigiría comparar nombres en vez de preguntarle al
    // servidor, y la consulta no tiene por qué usar ese nombre.
    const session = await open();
    try {
      const sql = `select ${textSql("日本")} as t, ${setEncoding("UNICODE")} as x`;
      const { rows, error } = await run(session, sql);
      expect(isSyntaxError(error)).toBe(true);
      expect(rows).toEqual([]);
      await sessionAfter(session);
    } finally {
      await session.close();
    }
  });

  it("un alias de otra codificación sigue siendo otra: falla", async () => {
    const session = await open();
    try {
      for (const alias of ["shift_jis", "iso-8859-1", "sql_ascii"]) {
        const sql = `select ${textSql("日本")} as t, ${setEncoding(alias)} as x`;
        const { rows, error } = await run(session, sql);
        expect(isSyntaxError(error), alias).toBe(true);
        expect(rows, alias).toEqual([]);
      }
    } finally {
      await session.close();
    }
  });

  it("una cuenta con otra codificación por defecto igual lee en UTF-8", async () => {
    const reader = String(source.config.user);
    await admin.query(`alter role "${reader}" set client_encoding = 'SJIS'`);
    try {
      const session = await open();
      try {
        // El escrito en la consulta es el testigo: se lee en el `declare`, con la codificación de
        // la sesión, antes de que el lote fije UTF-8.
        const { rows, error } = await run(
          session,
          `select current_setting('client_encoding') as codificacion, '日本' as escrito`,
        );
        expect(error).toBeUndefined();
        expect(rows).toEqual([["UTF8", "日本"]]);
      } finally {
        await session.close();
      }
    } finally {
      await admin.query(`alter role "${reader}" reset client_encoding`);
    }
  });

  it("un `set client_encoding` suelto no es una lectura, y no deja la codificación cambiada", async () => {
    const session = await open();
    try {
      const { rows, error } = await run(session, "set client_encoding to 'SJIS'");
      expect(error).toBeInstanceOf(SourceError);
      expect(rows).toEqual([]);
      await sessionAfter(session);
    } finally {
      await session.close();
    }
  });

  it("un cambio con set_config(…, false) tampoco pasa al llamado siguiente", async () => {
    const session = await open();
    try {
      const sql = `select ${textSql("日本")} as t, set_config('client_encoding', 'SJIS', false) as x`;
      const { rows, error } = await run(session, sql);
      expect(isSyntaxError(error)).toBe(true);
      expect(rows).toEqual([]);
      await sessionAfter(session);
    } finally {
      await session.close();
    }
  });

  it("un resultado que falla después del cambio deja la sesión en UTF-8", async () => {
    const session = await open();
    try {
      const sql = `select ${setEncoding("SJIS")} as x, 1 / (g - 1) from generate_series(1, 2) as g`;
      const { rows, error } = await run(session, sql);
      expect(error).toBeInstanceOf(SourceError);
      expect(rows).toEqual([]);
      await sessionAfter(session);
    } finally {
      await session.close();
    }
  });
});
