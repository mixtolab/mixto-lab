/**
 * A query that changes `client_encoding`: against a real Postgres, with each encoding the server
 * accepts on the client side.
 *
 * The library always reads UTF-8. The server sends the rows of a `fetch` only when it has finished
 * it, with the encoding there is then: the session fixes it before each batch and reads it
 * afterwards, in the same request (ADR 0059, "Changes from the fix"). What it delivers, then, is the
 * good thing or an error: never a badly decoded text.
 *
 * How to read the tests:
 * - those that change the encoding and leave it fail with the code before the fix (they deliver
 *   the texts misread). With UTF8 nothing changes and they do not fail. With SQL_ASCII the server does not
 *   convert, so the UTF-8 bytes arrived fine: there was no bad text there, and the session
 *   rejects the change anyway (it does not know how to read another encoding), that is why those tests ask for
 *   the error and fail with the previous code;
 * - those that change it and put it back within one same batch do NOT fail with the previous code:
 *   they are the guard of the assumption the fix rests on (the server runs the whole `fetch`
 *   before sending the first row). If a server did it differently, those tests fail.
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

/** Reads a result to the end or until it fails; returns what arrived and the error, if any. */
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

/** Runs a query and returns what arrived before it failed, if it failed. */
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
    // It failed on opening the result (the first batch): nothing arrived.
    return { rows: [], error };
  }
}

/**
 * The client encodings Postgres 16 and 17 accept. The test further down compares this list with the
 * one the run's server accepts: if a version adds one, that test fails.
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
 * With UTF8 nothing changes, and with SQL_ASCII the server does not convert: the UTF-8 bytes arrive
 * as they are. In both, what arrives is good even if the session changes; even so, the session
 * fails if the encoding is not UTF8 (it does not know how to read another).
 */
/** The server names it, but does not leave it as `client_encoding` (checked on 16 and 17). */
const NOT_FOR_CLIENTS = ["MULE_INTERNAL"];

const KEEPS_BYTES = new Set(["UTF8", "SQL_ASCII"]);

/** Characters from which comes out, for each encoding, a text it knows how to write. */
const CANDIDATES = [..."éñüøжωαกאا日本한中řłğёєế€¥"];

const texts = new Map<string, string>();

/**
 * A non-ASCII text the encoding knows how to write and that in it is not the same bytes as in
 * UTF-8. The server is asked (`convert_to`): with a text the encoding does not have, the server
 * fails on converting also without the fix, and the test would show nothing.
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

/**
 * The text as the server builds it, without going through the encoding of what whoever queries writes.
 */
const textSql = (text: string) =>
  `convert_from(decode('${Buffer.from(text, "utf8").toString("hex")}', 'hex'), 'UTF8')`;

/** Changes the transaction's encoding (`null`: returns it to its default value). */
const setEncoding = (name: string | null) =>
  `set_config('client_encoding', ${name === null ? "null" : `'${name}'`}, true)`;

/**
 * A query of `rows` rows, each with its number and the text, which in the rows `changes` says
 * changes the encoding to what it says. Example: `{ 1: "SJIS", 3: "UTF8" }` changes it in the first
 * row and puts it back in the third.
 */
function changing(text: string, rows: number, changes: Record<number, string | null>): string {
  const cases = Object.entries(changes)
    .map(([row, name]) => `when g = ${row} then ${setEncoding(name)}`)
    .join(" ");
  return `select g, ${textSql(text)} as t, case ${cases} end as x
          from generate_series(1, ${rows}) as g`;
}

/**
 * What is left of the session: the encoding, a non-ASCII text built in the server and the same one
 * written in the query. The written one is what gives away a session that was left in another
 * encoding: the server reads it on declaring the cursor, before the batch request fixes UTF-8, and
 * with another encoding it would come out different (`譌･譛ｬ…` instead of `日本…`). The other two come
 * out fine even if the session was left wrong: the request of each batch fixes UTF-8 before the
 * `fetch`.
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

/** Each text that arrived is the good one: never a badly decoded one. */
const texts3 = (rows: readonly (readonly unknown[])[]) => rows.map((row) => row[1]);

describe("las codificaciones que prueba este archivo", () => {
  it("son las que el servidor acepta del lado del cliente", async () => {
    // With a separate connection: changing the encoding of the administrator's one would spoil the
    // others.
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

  /**
   * With what cannot be read, it fails; with what arrives, it is the good one. Never a misread text.
   */
  async function neverGarbled(
    sql: string,
    expected: readonly string[],
    limits: Partial<ExecutionLimits> = {},
  ) {
    const session = await open();
    try {
      const { rows, error } = await run(session, sql, limits);
      // What arrived is the good text, whole. This is what used to break.
      for (const text of texts3(rows)) expect(expected).toContain(text);
      await sessionAfter(session);
      return { rows, error };
    } finally {
      await session.close();
    }
  }

  it("y se queda en ella: error, o los textos buenos; nunca los textos mal leídos", async () => {
    const text = await textFor(encoding);
    // A single batch, and one batch per row.
    for (const maxBatchRows of [1000, 1]) {
      const { rows, error } = await neverGarbled(changing(text, 3, { 1: encoding }), [text], {
        maxBatchRows,
      });
      // Except in UTF8, the session does not know how to read what comes out: it fails, and
      // delivers no row of what came out with another encoding.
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
    // Of several plan shapes: the query can change the encoding in any row.
    const shapes = [
      changing(text, 5, { 2: encoding, 4: "UTF8" }),
      `select g, ${textSql(text)} as t, case when g = 2 then ${setEncoding(encoding)} when g = 4 then ${setEncoding(null)} end as x
         from (values (1), (2), (3), (4), (5)) as v(g)`,
      // With `order by g desc` the query goes through the rows backwards: it changes it in 4 and puts
      // it back in 2.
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
    // Batches of two rows: the first (rows 1 and 2) ends with the encoding changed.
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
    // Batches of two rows: the second (rows 3 and 4) changes it and no longer puts it back.
    const { rows, error } = await neverGarbled(changing(text, 6, { 3: encoding }), [text], {
      maxBatchRows: 2,
    });
    if (encoding === "UTF8") {
      expect(error).toBeUndefined();
      expect(rows).toHaveLength(6);
    } else {
      expect(isSyntaxError(error)).toBe(true);
      // The two rows of the first batch arrived before, and fine.
      expect(texts3(rows)).toEqual([text, text]);
    }
  });

  // For an encoding that keeps the bytes there is nothing to check: the test is not registered.
  if (!trivial) {
    it("sin que la consulta lo nombre: una función de la base la cambia", async () => {
      const text = await textFor(encoding);
      // A database function that changes the encoding on running a `set`: none of that is seen in
      // the query text, and there is no filter that stops it.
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
    // A function that says it is immutable runs at planning (in the `declare`), before any row
    // runs. Without fixing the encoding before the `fetch`, the batch comes out in SJIS, and the
    // server reads with it the `fetch` and the copy of the query, which carries the text below.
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
    // A schema with a `current_setting` that always says UTF8, and a query that puts it first in
    // the `search_path` before changing the encoding.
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
    // The server accepts it as UTF8 but `show` says `UNICODE`. Rejecting it is safe (it never
    // delivers something misread); accepting it would require comparing names instead of asking the
    // server, and the query has no reason to use that name.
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
        // The one written in the query is the witness: it is read in the `declare`, with the
        // session's encoding, before the batch fixes UTF-8.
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
