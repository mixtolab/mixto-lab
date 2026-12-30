/**
 * A query on the store that changes `client_encoding` or `extra_float_digits`: against a real
 * Postgres, with each encoding the server accepts on the client side.
 *
 * The library always reads UTF-8 and the session promises full floating point decimals. The server
 * writes the rows of a `fetch` only once it finished, with the settings there are then: the session
 * fixes them before each batch and reads them after, in the same request (ADR 0080, which follows
 * the shape of ADR 0059). What it delivers is the right thing or is an error: never a badly decoded
 * text or a rounded number.
 *
 * How to read the tests:
 * - those that change a setting and leave it fail with the code before the fix (they deliver the
 *   badly read texts or the rounded numbers). With UTF8 nothing changes. With SQL_ASCII the
 *   server does not convert and the UTF-8 bytes arrived fine, and with 1 and 2 of `extra_float_digits`
 *   the server writes the same as with 3: there was no bad value there, and the session rejects the
 *   change anyway (rejecting is safe), which is why those tests ask for the error and also
 *   fail with the previous code;
 * - those that change it and give it back within the same batch do NOT fail with the previous code:
 *   they are the guard of the assumption the fix rests on (the server runs the whole `fetch`
 *   before writing the first row). If a server did it differently, those tests fail.
 *
 * The data is made up.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { type Row, SourceError, sourceErrorClass } from "@mixto/connectors";
import { createLogger } from "@mixto/core";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { Client, type QueryArrayResult, type QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresMaterializationStore, type PostgresMaterializationStore } from "./postgres";
import { batchOf, fetchPlan } from "./postgres-session";
import type { StoreOwner, StoreSession } from "./types";

/** What the library delivers for a statement, as `batchOf` expects it. */
type Fetched = QueryArrayResult<(string | null)[]>;

const silent = createLogger({ sink: () => {} });
const LIMITS = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };

/**
 * A store on the same database. The tests of this file run one at a time and each uses a single
 * session, so its read connection cap is 1: opening more would be taking connections away from the
 * other tests of the run, which share the Postgres (ADR 0045).
 */
function newStore(): PostgresMaterializationStore {
  const created = createPostgresMaterializationStore({
    pool: test.db.$client,
    databaseUrl: test.url,
    roleSecret,
    readerPoolMax: 1,
    logger: silent,
  });
  stores.push(created);
  return created;
}

/**
 * A session of a new store, for what is only valid with connections that are opened anew (an
 * account with another default value). On finishing it closes the session and the store, and with
 * them its connection: it does not leave it open until the end of the file.
 */
async function withFreshSession<T>(work: (session: StoreSession) => Promise<T>): Promise<T> {
  const fresh = newStore();
  const session = await fresh.openSession(ws);
  try {
    return await work(session);
  } finally {
    await session.close();
    await fresh.close();
    stores.splice(stores.indexOf(fresh), 1);
  }
}

let test: TestDatabase;
let store: PostgresMaterializationStore;
const roleSecret = new Uint8Array(randomBytes(32));
const stores: PostgresMaterializationStore[] = [];
let ws: StoreOwner;
let schema: string;
let role: string;
/**
 * The owner of the test database: it creates functions in the connection's schema and looks at the
 * activity. It goes through the test database pool (up to 4 connections, those the file already
 * has) and not through a connection of its own: the whole run shares the 97 connections of the test
 * Postgres (ADR 0045).
 */
const owner = {
  query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) =>
    test.db.$client.query<R>(text, values),
};

beforeAll(async () => {
  test = await createTestDatabase();
  store = newStore();
  ws = { workspaceId: randomUUID(), connectionId: randomUUID() };
  const place = await store.placeOf(ws);
  schema = place.schema;
  role = place.role;
  // A table of the connection with a text and a decimal: what is read from it, and not from the
  // query itself, is what gives away a badly written value.
  await store.replaceTable({
    ...ws,
    table: "muestra",
    columns: [
      { name: "texto", type: "text" },
      { name: "decimal", type: "float" },
    ],
    rows: [[["日本語ñ€", 123456.789]]],
  });
  await store.replaceTable({
    ...ws,
    table: "japones",
    columns: [{ name: "texto", type: "text" }],
    rows: [[["日本語"]]],
  });
}, 60_000);

afterAll(async () => {
  await store?.dropConnection(ws).catch(() => {});
  await Promise.all(stores.map((each) => each.close()));
  await test?.drop();
  const admin = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(`drop role if exists "${role}"`);
  } finally {
    await admin.end();
  }
});

const open = (): Promise<StoreSession> => store.openSession(ws);

/**
 * Reads a result to the end or until it fails; returns what arrived and the error, if there was
 * one.
 */
async function run(session: StoreSession, sql: string, limits: Partial<typeof LIMITS> = {}) {
  const rows: Row[] = [];
  let error: unknown;
  try {
    const cursor = await session.execute(
      { sql, params: [], limits: { ...LIMITS, ...limits } },
      { signal: new AbortController().signal },
    );
    try {
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        rows.push(...batch);
      }
    } catch (caught) {
      error = caught;
    } finally {
      await cursor.close();
    }
  } catch (caught) {
    // It failed on opening the result (the first batch): nothing arrived.
    error = caught;
  }
  return { rows, error };
}

const isSyntaxError = (error: unknown) =>
  error instanceof SourceError && sourceErrorClass(error) === "syntax";

/**
 * The error that the query left that setting changed: of the `syntax` class and with the source
 * message that names the setting. The class alone is not enough, any query error gives it too (a
 * function that does not exist, a character without conversion), and the test would pass for
 * another reason.
 */
const changed = (name: string) => (error: unknown) =>
  isSyntaxError(error) &&
  error instanceof SourceError &&
  (error.sourceMessage ?? "").startsWith(`The query changed ${name}, `);
const encodingChanged = changed("client_encoding");
const digitsChanged = changed("extra_float_digits");

/** A function in the connection's schema: the query calls it without naming the setting. */
async function withFunction<T>(name: string, definition: string, work: () => Promise<T>) {
  await owner.query(`create function "${schema}".${name} ${definition}`);
  try {
    return await work();
  } finally {
    await owner.query(`drop function "${schema}".${name.replace(/\(.*$/s, "")}(${argsOf(name)})`);
  }
}

/** The argument types of `nombre(arg tipo, …)`, to delete it. */
function argsOf(name: string): string {
  const inside = /\((.*)\)/s.exec(name)?.[1] ?? "";
  return inside
    .split(",")
    .map((each) => each.trim().split(/\s+/).slice(1).join(" "))
    .filter(Boolean)
    .join(", ");
}

// ---------------------------------------------------------------------------------------------
// client_encoding
// ---------------------------------------------------------------------------------------------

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
/** The server names it, but does not allow it as `client_encoding` (checked on 16 and 17). */
const NOT_FOR_CLIENTS = ["MULE_INTERNAL"];
/**
 * With UTF8 nothing changes, and with SQL_ASCII the server does not convert: the bytes arrive as
 * they are.
 */
const KEEPS_BYTES = new Set(["UTF8", "SQL_ASCII"]);
/** Characters from which comes, for each encoding, a text it knows how to write. */
const CANDIDATES = [..."éñüøжωαกאا日本한中řłğёєế€¥"];

const texts = new Map<string, string>();
let textsLoaded: Promise<void> | undefined;

/**
 * Asks the server, in a single trip, which characters each encoding knows how to write and with
 * which bytes (`convert_to`). Before, it was some 900 questions one after another (41 encodings by
 * 23 characters): with the machine loaded each round trip got longer and the test passed its 5 s. A
 * character the encoding does not have makes `convert_to` fail; the function catches it and says
 * "no" for that pair, which is what the `catch` of each question did before.
 */
function loadTexts(): Promise<void> {
  textsLoaded ??= (async () => {
    const fn = `"${schema}".bytes_in(c text, enc text)`;
    await owner.query(
      `create function ${fn} returns text language plpgsql as $$
       begin return encode(convert_to(c, enc), 'hex');
       exception when others then return null; end $$`,
    );
    try {
      const { rows } = await owner.query<{
        enc: string;
        ord: number;
        native: string | null;
        utf8: string;
      }>(
        `select e as enc, o::int as ord, "${schema}".bytes_in(c, e) as native,
                encode(convert_to(c, 'UTF8'), 'hex') as utf8
         from unnest($1::text[]) as e
         cross join unnest($2::text[]) with ordinality as k(c, o)
         order by e, o`,
        [ENCODINGS, CANDIDATES],
      );
      for (const encoding of ENCODINGS) {
        const chars: string[] = [];
        if (KEEPS_BYTES.has(encoding)) chars.push(..."ñ日€");
        for (const row of rows) {
          if (chars.length >= 3) break;
          if (row.enc !== encoding || row.native === null || row.native === row.utf8) continue;
          chars.push(CANDIDATES[row.ord - 1] ?? "");
        }
        texts.set(encoding, chars.join(""));
      }
    } finally {
      await owner.query(`drop function "${schema}".bytes_in(text, text)`);
    }
  })();
  return textsLoaded;
}

/**
 * A non-ASCII text the encoding knows how to write and that in it is not the same bytes as in
 * UTF-8. The server is asked: with a text the encoding does not have, the server fails on
 * converting also without the fix, and the test would show nothing.
 */
async function textFor(encoding: string): Promise<string> {
  await loadTexts();
  return texts.get(encoding) ?? "";
}

/**
 * The text as the server builds it, without going through the encoding of what whoever queries writes.
 */
const textSql = (text: string) =>
  `convert_from(decode('${Buffer.from(text, "utf8").toString("hex")}', 'hex'), 'UTF8')`;

/** Changes the transaction's encoding (`null`: returns it to its default value). */
const setEncoding = (name: string | null, local = true) =>
  `set_config('client_encoding', ${name === null ? "null" : `'${name}'`}, ${local})`;

/**
 * A query of `rows` rows, each with its number and the text, which on the rows `changes` says
 * changes the encoding to what it says. Example: `{ 1: "SJIS", 3: "UTF8" }` changes it on the first
 * row and gives it back on the third.
 */
function changingEncoding(text: string, rows: number, changes: Record<number, string | null>) {
  const cases = Object.entries(changes)
    .map(([row, name]) => `when g = ${row} then ${setEncoding(name)}`)
    .join(" ");
  return `select g, ${textSql(text)} as t, case ${cases} end as x
          from generate_series(1, ${rows}) as g`;
}

/**
 * What is left of the session: the encoding, a non-ASCII text built on the server, the same written
 * in the query and the one the table keeps. The one written in the query is what gives away a
 * session left in another encoding: the server reads it on declaring the cursor, before the batch
 * request fixes it, and with another it would come out different (`譌･譛ｬ…` instead of `日本…`).
 */
async function sessionAfter(session: StoreSession) {
  const sql = `select current_setting('client_encoding') as codificacion,
    ${textSql("ñ€日本")} as armado, 'ñ€日本' as escrito, texto, current_setting('extra_float_digits') as digitos,
    (0.1::float8 + 0.2::float8)::text as suma
    from muestra`;
  const { rows, error } = await run(session, sql);
  expect(error).toBeUndefined();
  expect(rows).toEqual([["UTF8", "ñ€日本", "ñ€日本", "日本語ñ€", "3", "0.30000000000000004"]]);
}

describe("las codificaciones que prueba este archivo", () => {
  it("son las que el servidor acepta del lado del cliente", async () => {
    // With a separate connection, discarded on finishing: changing the encoding of one that returns
    // to the pool would spoil the others. It comes from the same pool, so it adds no connections.
    const probe = await test.db.$client.connect();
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
      probe.release(true);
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

describe.each(ENCODINGS)(
  "una consulta sobre el almacén que cambia client_encoding a %s",
  (encoding) => {
    const trivial = KEEPS_BYTES.has(encoding);

    /**
     * With what cannot be read, it fails; with what arrives, it is the right thing. Never a badly read
     * text.
     */
    async function neverGarbled(
      sql: string,
      expected: string,
      limits: Partial<typeof LIMITS> = {},
    ) {
      const session = await open();
      try {
        const { rows, error } = await run(session, sql, limits);
        // What arrived is the right text, whole. This is what broke.
        for (const row of rows) expect(row[1]).toBe(expected);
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
        const { rows, error } = await neverGarbled(
          changingEncoding(text, 3, { 1: encoding }),
          text,
          {
            maxBatchRows,
          },
        );
        if (encoding === "UTF8") {
          expect(error).toBeUndefined();
          expect(rows).toHaveLength(3);
        } else {
          expect(encodingChanged(error), `${encoding}: ${String(error)}`).toBe(true);
          expect(rows).toEqual([]);
        }
      }
    });

    it("y la devuelve a UTF8 dentro de la misma tanda: los textos salen bien (guarda del supuesto)", async () => {
      const text = await textFor(encoding);
      // In several plan shapes: the query may change the encoding on any row.
      const shapes = [
        changingEncoding(text, 5, { 2: encoding, 4: "UTF8" }),
        `select g, ${textSql(text)} as t, case when g = 2 then ${setEncoding(encoding)} when g = 4 then ${setEncoding(null)} end as x
         from (values (1), (2), (3), (4), (5)) as v(g)`,
        // With `order by g desc` the query walks the rows backwards: it changes it on the 4th and
        // sets it back on the 2nd.
        `select g, ${textSql(text)} as t, case when g = 4 then ${setEncoding(encoding)} when g = 2 then ${setEncoding("utf-8")} end as x
         from generate_series(1, 5) as g order by g desc`,
        // With a scan of the store table.
        `select g, ${textSql(text)} as t, case when g = 2 then ${setEncoding(encoding)} when g = 4 then ${setEncoding("utf8")} end as x
         from (select row_number() over () as g from muestra, generate_series(1, 5) limit 5) as s`,
      ];
      for (const sql of shapes) {
        const { rows, error } = await neverGarbled(sql, text);
        expect(error).toBeUndefined();
        expect(rows.map((row) => row[1])).toEqual(Array(5).fill(text));
      }
    });

    it("en una tanda y la devuelve en la siguiente: falla, y no entrega la tanda mal leída", async () => {
      const text = await textFor(encoding);
      // Batches of two rows: the first (rows 1 and 2) ends with the encoding changed.
      const { rows, error } = await neverGarbled(
        changingEncoding(text, 6, { 1: encoding, 3: "UTF8" }),
        text,
        { maxBatchRows: 2 },
      );
      if (encoding === "UTF8") {
        expect(error).toBeUndefined();
        expect(rows).toHaveLength(6);
      } else {
        expect(encodingChanged(error)).toBe(true);
        expect(rows).toEqual([]);
      }
    });

    it("en una tanda de más adelante: las anteriores llegan bien y la que la cambió falla", async () => {
      const text = await textFor(encoding);
      // Batches of two rows: the second (rows 3 and 4) changes it and no longer gives it back.
      const { rows, error } = await neverGarbled(changingEncoding(text, 6, { 3: encoding }), text, {
        maxBatchRows: 2,
      });
      if (encoding === "UTF8") {
        expect(error).toBeUndefined();
        expect(rows).toHaveLength(6);
      } else {
        expect(encodingChanged(error)).toBe(true);
        // The two rows of the first batch arrived before, and fine.
        expect(rows.map((row) => row[1])).toEqual([text, text]);
      }
    });

    // For an encoding that keeps the bytes there is nothing to check: the test is not registered.
    if (!trivial) {
      it("sin que la consulta lo nombre: una función de la base la cambia", async () => {
        const text = await textFor(encoding);
        // A function whose body runs a `set`: none of that is seen in the query text.
        await withFunction(
          "mixto_cambia_codificacion(nombre text)",
          `returns int language plpgsql as $$
       begin execute format('set local client_encoding = %L', nombre); return 1; end $$`,
          async () => {
            const sql = `select g, ${textSql(text)} as t,
          case when g = 2 then mixto_cambia_codificacion('${encoding}') end as x
          from generate_series(1, 3) as g`;
            const { rows, error } = await neverGarbled(sql, text);
            expect(encodingChanged(error)).toBe(true);
            expect(rows).toEqual([]);
          },
        );
      });
    }
  },
);

describe("lo que la sesión hace para que la codificación no se le escape", () => {
  it("fija la codificación antes del fetch: una que la consulta cambió al planificarse no llega a la tanda", async () => {
    // A function that claims to be immutable runs at planning time (in the `declare`), before any
    // row runs. Without fixing the encoding before the `fetch`, the batch comes out in SJIS.
    await withFunction(
      "mixto_cambia_al_planificar()",
      `returns int language plpgsql immutable as $$
       begin perform set_config('client_encoding', 'SJIS', true); return 1; end $$`,
      async () => {
        const session = await open();
        try {
          const sql = `select mixto_cambia_al_planificar() as n, ${textSql("日本")} as t`;
          const { rows, error } = await run(session, sql);
          expect(error).toBeUndefined();
          expect(rows).toEqual([[1, "日本"]]);
          await sessionAfter(session);
        } finally {
          await session.close();
        }
      },
    );
  });

  it("lee la codificación con `show`, no con una función que la consulta pueda redirigir", async () => {
    // A schema with a `current_setting` that always says UTF8, and a query that puts it first in
    // the `search_path` before changing the encoding.
    await owner.query("create schema mixto_falso_253");
    await owner.query(`
      create function mixto_falso_253.current_setting(text) returns text
      language sql as $$ select 'UTF8'::text $$`);
    await owner.query("grant usage on schema mixto_falso_253 to public");
    try {
      const session = await open();
      try {
        const sql = `select g, ${textSql("日本")} as t,
          case when g = 1 then set_config('search_path', 'mixto_falso_253, pg_catalog', true) end as p,
          case when g = 1 then ${setEncoding("SJIS")} end as x
          from generate_series(1, 2) as g`;
        const { rows, error } = await run(session, sql);
        expect(encodingChanged(error)).toBe(true);
        expect(rows).toEqual([]);
        await sessionAfter(session);
      } finally {
        await session.close();
      }
    } finally {
      await owner.query("drop schema mixto_falso_253 cascade");
    }
  });

  it("un texto que guarda una tabla del almacén no llega mal leído", async () => {
    const session = await open();
    try {
      // The `japones` table keeps a text SJIS knows how to write: with the query changed, the
      // server writes it in SJIS and the library would read it as UTF-8.
      const sql = `select texto, ${setEncoding("SJIS")} as x from japones`;
      const { rows, error } = await run(session, sql);
      expect(encodingChanged(error)).toBe(true);
      expect(rows).toEqual([]);
      // Without the change, the same text arrives whole.
      expect((await run(session, "select texto from japones")).rows).toEqual([["日本語"]]);
    } finally {
      await session.close();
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
    // The server accepts it as UTF8 but `show` says `UNICODE`. Rejecting it is safe; accepting it
    // would demand comparing names instead of asking the server.
    const session = await open();
    try {
      const { rows, error } = await run(
        session,
        `select ${textSql("日本")} as t, ${setEncoding("UNICODE")} as x`,
      );
      expect(encodingChanged(error)).toBe(true);
      expect(rows).toEqual([]);
      await sessionAfter(session);
    } finally {
      await session.close();
    }
  });

  it("un alias de otra codificación sigue siendo otra: falla", async () => {
    const session = await open();
    try {
      // Each with a text it knows how to write: with one it does not, the server fails on
      // converting for another reason, and the test would pass without looking at what the session
      // does.
      for (const [alias, text] of [
        ["shift_jis", "日本"],
        ["iso-8859-1", "ñé"],
        ["sql_ascii", "日本"],
      ] as const) {
        const { rows, error } = await run(
          session,
          `select ${textSql(text)} as t, ${setEncoding(alias)} as x`,
        );
        expect(encodingChanged(error), alias).toBe(true);
        expect(rows, alias).toEqual([]);
      }
    } finally {
      await session.close();
    }
  });

  it("un cambio con set_config(…, false) tampoco pasa al llamado siguiente", async () => {
    const session = await open();
    try {
      const { rows, error } = await run(
        session,
        `select ${textSql("日本")} as t, ${setEncoding("SJIS", false)} as x`,
      );
      expect(encodingChanged(error)).toBe(true);
      expect(rows).toEqual([]);
      await sessionAfter(session);
    } finally {
      await session.close();
    }
  });

  it("una cuenta con otra codificación por defecto igual lee en UTF-8", async () => {
    await owner.query(`alter role "${role}" set client_encoding = 'SJIS'`);
    try {
      // What is set with `alter role` is only valid for new connections: hence a new store, and not
      // that of the other tests, whose pool already has open connections. The witness that the
      // account really ended up with another encoding is what the database keeps.
      const stored = await owner.query<{ setconfig: string[] }>(
        "select setconfig from pg_db_role_setting where setrole = $1::regrole",
        [role],
      );
      expect(stored.rows[0]?.setconfig).toContain("client_encoding=SJIS");
      await withFreshSession(async (session) => {
        // The one written in the query is the witness: it is read in the `declare`, with the
        // session's encoding, before the first batch fixes it.
        const { rows, error } = await run(
          session,
          "select current_setting('client_encoding') as codificacion, '日本' as escrito, texto from muestra",
        );
        expect(error).toBeUndefined();
        expect(rows).toEqual([["UTF8", "日本", "日本語ñ€"]]);
      });
    } finally {
      await owner.query(`alter role "${role}" reset client_encoding`);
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

// ---------------------------------------------------------------------------------------------
// extra_float_digits
// ---------------------------------------------------------------------------------------------

/**
 * Numbers that round differently according to the value, in `float8` and `float4`, one the store
 * table keeps and one inside an array, which arrives as text: the server also writes it on sending
 * the row.
 */
const FLOATS = `(0.1::float8 + 0.2::float8) as suma, 123456.789::float8 as grande,
  1.1::float4 as corto, pi()::float8 as pi, array[0.1::float8 + 0.2::float8] as arreglo,
  (select decimal from muestra) as de_la_tabla`;
/** How they come out whole. With 0, the sum arrives as 0.3; with -15, the large one as 100000. */
const COMPLETE = [0.1 + 0.2, 123456.789, 1.1, Math.PI, "{0.30000000000000004}", 123456.789];

const setDigits = (value: string | null, local = true) =>
  `set_config('extra_float_digits', ${value === null ? "null" : `'${value}'`}, ${local})`;

/**
 * A query of `rows` rows, each with its number and the decimals, which on the rows `changes` says
 * changes `extra_float_digits` to what it says.
 */
function changingDigits(rows: number, changes: Record<number, string | null>): string {
  const cases = Object.entries(changes)
    .map(([row, value]) => `when g = ${row} then ${setDigits(value)}`)
    .join(" ");
  return `select g, ${FLOATS}, case ${cases} end as x from generate_series(1, ${rows}) as g`;
}

const floatsOf = (rows: readonly Row[]) => rows.map((row) => row.slice(1, 7));

/**
 * With what does not arrive complete, it fails; what arrives, arrives complete. Never a rounded
 * number.
 */
async function neverRounded(sql: string, limits: Partial<typeof LIMITS> = {}) {
  const session = await open();
  try {
    const { rows, error } = await run(session, sql, limits);
    for (const floats of floatsOf(rows)) expect(floats).toEqual(COMPLETE);
    await sessionAfter(session);
    return { rows, error };
  } finally {
    await session.close();
  }
}

/** From 0 down the server rounds. With 1 and 2 it writes the same as with 3. */
const ROUNDING = ["-15", "-8", "-1", "0"];
const SAME_OUTPUT = ["1", "2"];

describe("el testigo de las pruebas de extra_float_digits", () => {
  it("el servidor redondea de verdad con cada valor que se prueba, y no con 1 ni con 2", async () => {
    // With a connection of its own, discarded on finishing, and without going through the session:
    // what the server writes with each value.
    const probe = await test.db.$client.connect();
    try {
      const text = async (value: string) => {
        await probe.query(`set extra_float_digits = ${value}`);
        const { rows } = await probe.query<{ suma: string; grande: string }>(
          "select (0.1::float8 + 0.2::float8)::text as suma, 123456.789::float8::text as grande",
        );
        await probe.query("reset extra_float_digits");
        return rows[0];
      };
      for (const value of ROUNDING) {
        const written = await text(value);
        expect(written?.suma, value).toBe("0.3");
        // With the lowest ones the integer part is lost too.
        if (value === "-15") expect(written?.grande).toBe("1e+05");
      }
      for (const value of [...SAME_OUTPUT, "3"]) {
        expect(await text(value), value).toEqual({
          suma: "0.30000000000000004",
          grande: "123456.789",
        });
      }
    } finally {
      probe.release(true);
    }
  });
});

describe.each([...ROUNDING, ...SAME_OUTPUT])(
  "una consulta sobre el almacén que cambia extra_float_digits a %s",
  (value) => {
    it("y lo deja: falla, y no entrega ningún número", async () => {
      // A single batch, and one batch per row.
      for (const maxBatchRows of [1000, 1]) {
        const { rows, error } = await neverRounded(changingDigits(3, { 1: value }), {
          maxBatchRows,
        });
        expect(digitsChanged(error), `${value}: ${String(error)}`).toBe(true);
        expect(rows).toEqual([]);
      }
    });

    it("y lo devuelve dentro de la misma tanda: los números salen completos (guarda del supuesto)", async () => {
      const shapes = [
        changingDigits(5, { 2: value, 4: "3" }),
        // With `order by g desc` the query walks the rows backwards.
        `select g, ${FLOATS}, case when g = 4 then ${setDigits(value)} when g = 2 then ${setDigits("3")} end as x
           from generate_series(1, 5) as g order by g desc`,
      ];
      for (const sql of shapes) {
        const { rows, error } = await neverRounded(sql);
        expect(error).toBeUndefined();
        expect(floatsOf(rows)).toEqual(Array(5).fill(COMPLETE));
      }
    });

    it("en una tanda y lo devuelve en la siguiente: falla, y no entrega la tanda redondeada", async () => {
      // Batches of two rows: the first (rows 1 and 2) ends with the value changed.
      const { rows, error } = await neverRounded(changingDigits(6, { 1: value, 3: "3" }), {
        maxBatchRows: 2,
      });
      expect(digitsChanged(error)).toBe(true);
      expect(rows).toEqual([]);
    });

    it("en una tanda de más adelante: las anteriores llegan completas y la que lo cambió falla", async () => {
      // Batches of two rows: the second (rows 3 and 4) changes it and no longer gives it back.
      const { rows, error } = await neverRounded(changingDigits(6, { 3: value }), {
        maxBatchRows: 2,
      });
      expect(digitsChanged(error)).toBe(true);
      expect(floatsOf(rows)).toEqual([COMPLETE, COMPLETE]);
    });
  },
);

describe("lo que la sesión hace para que los decimales no se le escapen", () => {
  it("una función de la base lo cambia, sin que la consulta lo nombre: falla", async () => {
    await withFunction(
      "mixto_cambia_digitos()",
      `returns int language plpgsql as $$
       begin execute 'set local extra_float_digits = 0'; return 1; end $$`,
      async () => {
        const sql = `select g, ${FLOATS}, case when g = 2 then mixto_cambia_digitos() end as x
          from generate_series(1, 3) as g`;
        const { rows, error } = await neverRounded(sql);
        expect(digitsChanged(error)).toBe(true);
        expect(rows).toEqual([]);
      },
    );
  });

  it("lo fija antes del fetch: uno que la consulta cambió al planificarse no llega a la tanda", async () => {
    // A function that claims to be immutable runs at planning time (in the `declare`), before any
    // row runs. Without fixing the value before the `fetch`, the whole batch comes out rounded.
    await withFunction(
      "mixto_digitos_al_planificar()",
      `returns int language plpgsql immutable as $$
       begin perform set_config('extra_float_digits', '-15', true); return 1; end $$`,
      async () => {
        const session = await open();
        try {
          const sql = `select mixto_digitos_al_planificar() as n, ${FLOATS}`;
          const { rows, error } = await run(session, sql);
          expect(error).toBeUndefined();
          expect(rows).toEqual([[1, ...COMPLETE]]);
          await sessionAfter(session);
        } finally {
          await session.close();
        }
      },
    );
  });

  it("lo lee con `show`, no con una función que la consulta pueda redirigir", async () => {
    await owner.query("create schema mixto_falso_253b");
    await owner.query(`
      create function mixto_falso_253b.current_setting(text) returns text
      language sql as $$ select '3'::text $$`);
    await owner.query("grant usage on schema mixto_falso_253b to public");
    try {
      const session = await open();
      try {
        const sql = `select g, ${FLOATS},
          case when g = 1 then set_config('search_path', 'mixto_falso_253b, pg_catalog', true) end as p,
          case when g = 1 then ${setDigits("0")} end as x
          from generate_series(1, 2) as g`;
        const { rows, error } = await run(session, sql);
        expect(digitsChanged(error)).toBe(true);
        expect(rows).toEqual([]);
        await sessionAfter(session);
      } finally {
        await session.close();
      }
    } finally {
      await owner.query("drop schema mixto_falso_253b cascade");
    }
  });

  it("el error no trae nada de la consulta ni de sus valores", async () => {
    const session = await open();
    try {
      const mark = "marca_de_la_consulta_253";
      const sql = `select '${mark}' as marca, ${FLOATS}, ${setDigits("0")} as x`;
      const { rows, error } = await run(session, sql);
      expect(rows).toEqual([]);
      expect(digitsChanged(error)).toBe(true);
      const seen = JSON.stringify(error, Object.getOwnPropertyNames(Object(error)));
      expect(seen).not.toContain(mark);
      expect(seen).not.toContain("123456");
      expect(error).toMatchObject({
        message: "The store could not run the query",
        sourceMessage:
          "The query changed extra_float_digits, so its floating point numbers would lose digits: it has to stay in 3",
      });
    } finally {
      await session.close();
    }
  });

  it("el error de la codificación nombra el ajuste y no trae nada de la consulta", async () => {
    const session = await open();
    try {
      const mark = "marca_de_la_consulta_253";
      const { rows, error } = await run(
        session,
        `select '${mark}' as marca, ${setEncoding("SJIS")} as x`,
      );
      expect(rows).toEqual([]);
      expect(error).toMatchObject({
        message: "The store could not run the query",
        sourceMessage:
          "The query changed client_encoding, so its text would be read wrongly: it has to stay in UTF8",
      });
      expect(JSON.stringify(error, Object.getOwnPropertyNames(Object(error)))).not.toContain(mark);
    } finally {
      await session.close();
    }
  });

  it("un cambio con set_config(…, false) tampoco pasa al llamado siguiente", async () => {
    const session = await open();
    try {
      const { rows, error } = await run(session, `select ${FLOATS}, ${setDigits("0", false)} as x`);
      expect(digitsChanged(error)).toBe(true);
      expect(rows).toEqual([]);
      await sessionAfter(session);
    } finally {
      await session.close();
    }
  });

  it("volverlo a su valor por defecto no es volverlo a 3: el de la base es otro, y la sesión falla", async () => {
    // Unlike the encoding, which the library fixes on connecting, the digits of the store
    // connection are those of the database (`set_config(…, null)` leaves them on those): they are
    // not those the session fixes in each transaction. What arrived is not incorrect, but it is not
    // what was promised either, and rejecting is safe.
    const { rows, error } = await neverRounded(changingDigits(5, { 2: "0", 4: null }));
    expect(digitsChanged(error)).toBe(true);
    expect(rows).toEqual([]);
  });

  it("una cuenta con otros dígitos por defecto igual lee los números completos", async () => {
    await owner.query(`alter role "${role}" set extra_float_digits = 0`);
    try {
      // A new store, for the same reason as above, and with a witness: the value the connection
      // would go back to (`reset_val`) has to be the account's, not the database's.
      await withFreshSession(async (session) => {
        const { rows, error } = await run(
          session,
          `select ${FLOATS}, (select reset_val from pg_settings where name = 'extra_float_digits') as de_la_cuenta`,
        );
        expect(error).toBeUndefined();
        expect(rows).toEqual([[...COMPLETE, "0"]]);
      });
    } finally {
      await owner.query(`alter role "${role}" reset extra_float_digits`);
    }
  });

  it("después del error la conexión queda suelta: sin transacción abierta en la base", async () => {
    const session = await open();
    try {
      const { error } = await run(session, changingDigits(3, { 1: "0" }));
      expect(digitsChanged(error)).toBe(true);
      const { rows } = await owner.query<{ state: string }>(
        "select state from pg_stat_activity where usename = $1",
        [role],
      );
      // This session's connection is among those of its role. That of an earlier case may stay in
      // view an instant after closing: that is why how many there are is not counted, and it is
      // asked that none has an open transaction.
      const states = rows.map((row) => row.state);
      expect(states.length).toBeGreaterThanOrEqual(1);
      expect(states.filter((state) => state !== "idle")).toEqual([]);
    } finally {
      await session.close();
    }
  });
});

describe("los otros ajustes que la sesión fija al abrir la transacción", () => {
  // `beginRead` also fixes `DateStyle`, `IntervalStyle`, `bytea_output` and the zone. The query may
  // change them, and none delivers a different value silently (ADR 0080): either the converter
  // fails, or the value that arrives is the same. That is why they are not in `PINNED_SETTINGS`.
  const set = (name: string, value: string) => `set_config('${name}', '${value}', true)`;

  it("DateStyle distinto de ISO, YMD: error, nunca una fecha leída al revés", async () => {
    const session = await open();
    try {
      for (const style of ["German", "SQL", "Postgres", "SQL, DMY", "Postgres, DMY"]) {
        for (const value of ["current_date", "now()"]) {
          const { rows, error } = await run(
            session,
            `select ${value} as d, ${set("datestyle", style)} as x`,
          );
          expect(error, `${style} ${value}`).toBeInstanceOf(Error);
          expect(String((error as Error).message), `${style} ${value}`).toMatch(
            /not a valid (date|datetime)/,
          );
          expect(rows).toEqual([]);
        }
      }
      // With `ISO, DMY` the writing is the same: the same value arrives.
      const same = await run(
        session,
        `select date '2026-03-04' as d, ${set("datestyle", "ISO, DMY")} as x`,
      );
      expect(same.error).toBeUndefined();
      expect(same.rows[0]?.[0]).toBe("2026-03-04");
    } finally {
      await session.close();
    }
  });

  it("bytea_output = escape: error, nunca los bytes mal leídos", async () => {
    const session = await open();
    try {
      for (const value of [`'\\x41'::bytea`, `'\\\\'::bytea`, `''::bytea`]) {
        const { rows, error } = await run(
          session,
          `select ${value} as b, ${set("bytea_output", "escape")} as x`,
        );
        expect(error, value).toBeInstanceOf(Error);
        expect(rows, value).toEqual([]);
      }
    } finally {
      await session.close();
    }
  });

  it("TimeZone: llega el mismo instante", async () => {
    const session = await open();
    try {
      const sql = (zone: string) =>
        `select timestamptz '2026-01-01 03:04:05+00' as t, ${set("timezone", zone)} as x`;
      const base = await run(session, sql("UTC"));
      for (const zone of ["Asia/Tokyo", "America/Santiago", "Pacific/Chatham"]) {
        const { rows, error } = await run(session, sql(zone));
        expect(error, zone).toBeUndefined();
        expect(rows[0]?.[0], zone).toEqual(base.rows[0]?.[0]);
      }
    } finally {
      await session.close();
    }
  });

  it("IntervalStyle: llega el mismo intervalo, escrito de otra forma, como texto", async () => {
    const session = await open();
    try {
      const { rows, error } = await run(
        session,
        `select interval '1 day 2 hours' as i, ${set("intervalstyle", "iso_8601")} as x`,
      );
      expect(error).toBeUndefined();
      expect(rows[0]?.[0]).toBe("P1DT2H");
    } finally {
      await session.close();
    }
  });
});

describe("lo que no es una lectura sigue sin correr", () => {
  it("un `set` suelto no es una lectura, y no deja nada cambiado", async () => {
    const session = await open();
    try {
      for (const sql of ["set client_encoding to 'SJIS'", "set extra_float_digits to 0"]) {
        const { rows, error } = await run(session, sql);
        expect(error, sql).toBeInstanceOf(SourceError);
        expect(rows, sql).toEqual([]);
        await sessionAfter(session);
      }
    } finally {
      await session.close();
    }
  });
});

// --------------------------------------------------------------------------------------------- The
// batch request and its reading
// ---------------------------------------------------------------------------------------------

describe("el pedido de cada tanda", () => {
  it("fija los plazos y los dos ajustes antes del fetch, los lee después con `show` y deja el plazo ocioso último", () => {
    const plan = fetchPlan(100, 5000);
    expect(plan.text.split("; ")).toEqual([
      "set local statement_timeout = 5000",
      "set local idle_in_transaction_session_timeout = 5000",
      "set local client_encoding = 'UTF8'",
      "set local extra_float_digits = '3'",
      'fetch forward 100 from "mixto_read"',
      "show client_encoding",
      "show extra_float_digits",
      "set local idle_in_transaction_session_timeout = 5000",
    ]);
    expect(plan.statements).toBe(8);
    expect(plan.fetch).toBe(4);
    expect(plan.reads).toEqual([5, 6]);
    // The request belongs to the session: all ASCII, so it does not depend on whatever encoding
    // there is.
    expect(/^[\x20-\x7e]*$/.test(plan.text)).toBe(true);
  });

  /** A result as the library builds it for a statement. */
  const result = (command: string, rows: (string | null)[][] = []): Fetched => ({
    command,
    rows,
    rowCount: rows.length,
    oid: 0,
    fields: [],
  });
  const answer = (): Fetched[] => [
    result("SET"),
    result("SET"),
    result("SET"),
    result("SET"),
    result("FETCH", [["a"]]),
    result("SHOW", [["UTF8"]]),
    result("SHOW", [["3"]]),
    result("SET"),
  ];

  it("lee la tanda por posición cuando todo contestó lo pedido", () => {
    const batch = batchOf(answer(), fetchPlan(10, 1000));
    expect(batch?.settings).toEqual(["UTF8", "3"]);
    expect(batch?.result.rows).toEqual([["a"]]);
  });

  it("falla cerrado: lo que no contestó lo pedido no es una tanda, ni una vacía", () => {
    const wrong = (change: (all: Fetched[]) => void) => {
      const all = answer();
      change(all);
      return batchOf(all, fetchPlan(10, 1000));
    };
    // A single response, and not the list of statements.
    expect(batchOf(result("FETCH"), fetchPlan(10, 1000))).toBeUndefined();
    // A statement was missing, or one was extra.
    expect(wrong((all) => all.pop())).toBeUndefined();
    expect(wrong((all) => all.push(result("SET")))).toBeUndefined();
    // The `fetch` did not answer a `FETCH`.
    expect(wrong((all) => all.splice(4, 1, result("MOVE")))).toBeUndefined();
    // A read did not answer a `SHOW`, did not bring a row or brought more than one value or a null.
    expect(wrong((all) => all.splice(5, 1, result("SELECT", [["UTF8"]])))).toBeUndefined();
    expect(wrong((all) => all.splice(6, 1, result("SHOW")))).toBeUndefined();
    expect(wrong((all) => all.splice(6, 1, result("SHOW", [["3"], ["3"]])))).toBeUndefined();
    expect(wrong((all) => all.splice(6, 1, result("SHOW", [["3", "3"]])))).toBeUndefined();
    expect(wrong((all) => all.splice(5, 1, result("SHOW", [[null]])))).toBeUndefined();
  });
});
