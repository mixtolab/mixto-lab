/**
 * Una consulta sobre el almacén que cambia `client_encoding` o `extra_float_digits`: contra
 * un Postgres de verdad, con cada codificación que el servidor acepta del lado del cliente.
 *
 * La librería lee siempre UTF-8 y la sesión promete los decimales de punto flotante completos. El
 * servidor escribe las filas de un `fetch` recién cuando lo terminó, con los ajustes que haya
 * entonces: la sesión los fija antes de cada tanda y los lee después, en el mismo pedido (ADR
 * 0080, que sigue la forma del ADR 0059). Lo que entrega es lo bueno o es un error: nunca un texto
 * mal decodificado ni un número redondeado.
 *
 * Cómo leer las pruebas:
 * - las que cambian un ajuste y lo dejan fallan con el código anterior al arreglo (entregan los
 *   textos mal leídos o los números redondeados). Con UTF8 no cambia nada. Con SQL_ASCII el
 *   servidor no convierte y los bytes de UTF-8 llegaban bien, y con 1 y 2 de `extra_float_digits`
 *   el servidor escribe lo mismo que con 3: ahí no había un dato malo, y la sesión rechaza el
 *   cambio de todos modos (rechazar es seguro), por eso esas pruebas piden el error y también
 *   fallan con el código anterior;
 * - las que lo cambian y lo devuelven dentro de una misma tanda NO fallan con el código anterior:
 *   son la guarda del supuesto en que se apoya el arreglo (el servidor corre el `fetch` entero
 *   antes de escribir la primera fila). Si un servidor lo hiciera distinto, esas pruebas fallan.
 *
 * Los datos son inventados.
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

/** Lo que la librería entrega para una sentencia, como lo espera `batchOf`. */
type Fetched = QueryArrayResult<(string | null)[]>;

const silent = createLogger({ sink: () => {} });
const LIMITS = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };

/**
 * Un almacén sobre la misma base. Las pruebas de este archivo corren de a una y cada una usa una
 * sola sesión, así que su tope de conexiones de lectura es 1: abrir más sería quitarle conexiones
 * a las demás pruebas de la corrida, que comparten el Postgres (ADR 0045).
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
 * Una sesión de un almacén nuevo, para lo que solo vale con conexiones que se abren de nuevo (una
 * cuenta con otro valor por defecto). Al terminar cierra la sesión y el almacén, y con ellos su
 * conexión: no la deja abierta hasta el final del archivo.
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
 * El dueño de la base de prueba: crea funciones en el esquema de la conexión y mira la actividad.
 * Va por el pool de la base de prueba (hasta 4 conexiones, las que el archivo ya tiene) y no por
 * una conexión propia: la corrida entera comparte las 97 conexiones del Postgres de prueba (ADR
 * 0045).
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
  // Una tabla de la conexión con un texto y un decimal: lo que se lee de ella, y no de la propia
  // consulta, es lo que delata un valor mal escrito.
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

/** Lee un resultado hasta el final o hasta que falla; devuelve lo que llegó y el error, si hubo. */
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
    // Falló al abrir el resultado (la primera tanda): no llegó nada.
    error = caught;
  }
  return { rows, error };
}

const isSyntaxError = (error: unknown) =>
  error instanceof SourceError && sourceErrorClass(error) === "syntax";

/**
 * El error de que la consulta dejó cambiado ese ajuste: de la clase `syntax` y con el mensaje de
 * la fuente que nombra el ajuste. La clase sola no basta, también la da cualquier error de la
 * consulta (una función que no existe, un carácter sin conversión), y la prueba pasaría por otra
 * razón.
 */
const changed = (name: string) => (error: unknown) =>
  isSyntaxError(error) &&
  error instanceof SourceError &&
  (error.sourceMessage ?? "").startsWith(`The query changed ${name}, `);
const encodingChanged = changed("client_encoding");
const digitsChanged = changed("extra_float_digits");

/** Una función en el esquema de la conexión: la consulta la llama sin nombrar el ajuste. */
async function withFunction<T>(name: string, definition: string, work: () => Promise<T>) {
  await owner.query(`create function "${schema}".${name} ${definition}`);
  try {
    return await work();
  } finally {
    await owner.query(`drop function "${schema}".${name.replace(/\(.*$/s, "")}(${argsOf(name)})`);
  }
}

/** Los tipos de los argumentos de `nombre(arg tipo, …)`, para borrarla. */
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
/** El servidor la nombra, pero no la deja como `client_encoding` (comprobado en 16 y 17). */
const NOT_FOR_CLIENTS = ["MULE_INTERNAL"];
/** Con UTF8 no cambia nada, y con SQL_ASCII el servidor no convierte: los bytes llegan tal cual. */
const KEEPS_BYTES = new Set(["UTF8", "SQL_ASCII"]);
/** Caracteres de donde sale, para cada codificación, un texto que ella sabe escribir. */
const CANDIDATES = [..."éñüøжωαกאا日本한中řłğёєế€¥"];

const texts = new Map<string, string>();
let textsLoaded: Promise<void> | undefined;

/**
 * Pregunta al servidor, en un solo viaje, qué caracteres sabe escribir cada codificación y con
 * qué bytes (`convert_to`). Antes eran unas 900 preguntas una tras otra (41 codificaciones por 23
 * caracteres): con la máquina cargada cada ida y vuelta se alargaba y la prueba pasaba de sus 5 s.
 * Un carácter que la codificación no tiene hace fallar a `convert_to`; la función lo atrapa y
 * dice "no" para ese par, que es lo que antes hacía el `catch` de cada pregunta.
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
 * Un texto fuera de ASCII que la codificación sabe escribir y que en ella no son los mismos bytes
 * que en UTF-8. Se lo pregunta al servidor: con un texto que la codificación no tiene, el
 * servidor falla al convertir también sin el arreglo, y la prueba no mostraría nada.
 */
async function textFor(encoding: string): Promise<string> {
  await loadTexts();
  return texts.get(encoding) ?? "";
}

/** El texto como lo arma el servidor, sin pasar por la codificación de lo que escribe quien consulta. */
const textSql = (text: string) =>
  `convert_from(decode('${Buffer.from(text, "utf8").toString("hex")}', 'hex'), 'UTF8')`;

/** Cambia la codificación de la transacción (`null`: la vuelve a su valor por defecto). */
const setEncoding = (name: string | null, local = true) =>
  `set_config('client_encoding', ${name === null ? "null" : `'${name}'`}, ${local})`;

/**
 * Una consulta de `rows` filas, cada una con su número y el texto, que en las filas que dice
 * `changes` cambia la codificación a lo que dice. Ejemplo: `{ 1: "SJIS", 3: "UTF8" }` la cambia en
 * la primera fila y la devuelve en la tercera.
 */
function changingEncoding(text: string, rows: number, changes: Record<number, string | null>) {
  const cases = Object.entries(changes)
    .map(([row, name]) => `when g = ${row} then ${setEncoding(name)}`)
    .join(" ");
  return `select g, ${textSql(text)} as t, case ${cases} end as x
          from generate_series(1, ${rows}) as g`;
}

/**
 * Lo que queda de la sesión: la codificación, un texto fuera de ASCII armado en el servidor, el
 * mismo escrito en la consulta y el que guarda la tabla. El escrito en la consulta es el que
 * delata una sesión que quedó en otra codificación: el servidor lo lee al declarar el cursor,
 * antes de que el pedido de la tanda la fije, y con otra saldría distinto (`譌･譛ｬ…` en vez de
 * `日本…`).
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
    // Con una conexión aparte, que se descarta al terminar: cambiar la codificación de una que
    // vuelve al pool estropearía las demás. Sale del mismo pool, así que no suma conexiones.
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

    /** Con lo que no se puede leer, falla; con lo que llega, es lo bueno. Nunca un texto mal leído. */
    async function neverGarbled(
      sql: string,
      expected: string,
      limits: Partial<typeof LIMITS> = {},
    ) {
      const session = await open();
      try {
        const { rows, error } = await run(session, sql, limits);
        // Lo que llegó es el texto bueno, entero. Esto es lo que se rompía.
        for (const row of rows) expect(row[1]).toBe(expected);
        await sessionAfter(session);
        return { rows, error };
      } finally {
        await session.close();
      }
    }

    it("y se queda en ella: error, o los textos buenos; nunca los textos mal leídos", async () => {
      const text = await textFor(encoding);
      // Una sola tanda, y una tanda por fila.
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
      // De varias formas de plan: la consulta puede cambiar la codificación en cualquier fila.
      const shapes = [
        changingEncoding(text, 5, { 2: encoding, 4: "UTF8" }),
        `select g, ${textSql(text)} as t, case when g = 2 then ${setEncoding(encoding)} when g = 4 then ${setEncoding(null)} end as x
         from (values (1), (2), (3), (4), (5)) as v(g)`,
        // Con `order by g desc` la consulta recorre las filas al revés: la cambia en la 4 y la vuelve
        // a poner en la 2.
        `select g, ${textSql(text)} as t, case when g = 4 then ${setEncoding(encoding)} when g = 2 then ${setEncoding("utf-8")} end as x
         from generate_series(1, 5) as g order by g desc`,
        // Con un recorrido de la tabla del almacén.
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
      // Tandas de dos filas: la primera (filas 1 y 2) termina con la codificación cambiada.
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
      // Tandas de dos filas: la segunda (filas 3 y 4) la cambia y ya no la devuelve.
      const { rows, error } = await neverGarbled(changingEncoding(text, 6, { 3: encoding }), text, {
        maxBatchRows: 2,
      });
      if (encoding === "UTF8") {
        expect(error).toBeUndefined();
        expect(rows).toHaveLength(6);
      } else {
        expect(encodingChanged(error)).toBe(true);
        // Las dos filas de la primera tanda llegaron antes, y bien.
        expect(rows.map((row) => row[1])).toEqual([text, text]);
      }
    });

    // Para una codificación que conserva los bytes no hay nada que comprobar: la prueba no se registra.
    if (!trivial) {
      it("sin que la consulta lo nombre: una función de la base la cambia", async () => {
        const text = await textFor(encoding);
        // Una función cuyo cuerpo ejecuta un `set`: nada de eso se ve en el texto de la consulta.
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
    // Una función que dice ser inmutable se ejecuta al planificar (en el `declare`), antes de que
    // corra ninguna fila. Sin fijar la codificación antes del `fetch`, la tanda sale en SJIS.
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
    // Un esquema con una `current_setting` que siempre dice UTF8, y una consulta que lo pone
    // primero en el `search_path` antes de cambiar la codificación.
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
      // La tabla `japones` guarda un texto que SJIS sabe escribir: con la consulta cambiada, el
      // servidor lo escribe en SJIS y la librería lo leería como UTF-8.
      const sql = `select texto, ${setEncoding("SJIS")} as x from japones`;
      const { rows, error } = await run(session, sql);
      expect(encodingChanged(error)).toBe(true);
      expect(rows).toEqual([]);
      // Sin el cambio, el mismo texto llega entero.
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
    // El servidor lo acepta como UTF8 pero `show` dice `UNICODE`. Rechazarlo es seguro; aceptarlo
    // exigiría comparar nombres en vez de preguntarle al servidor.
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
      // Cada una con un texto que sabe escribir: con uno que no, el servidor falla al convertir
      // por otra razón, y la prueba pasaría sin mirar lo que hace la sesión.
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
      // Lo que se fija con `alter role` solo vale para conexiones nuevas: por eso un almacén nuevo,
      // y no el de las demás pruebas, cuyo pool ya tiene conexiones abiertas. El testigo de que la
      // cuenta de verdad quedó con otra codificación es lo que guarda la base.
      const stored = await owner.query<{ setconfig: string[] }>(
        "select setconfig from pg_db_role_setting where setrole = $1::regrole",
        [role],
      );
      expect(stored.rows[0]?.setconfig).toContain("client_encoding=SJIS");
      await withFreshSession(async (session) => {
        // El escrito en la consulta es el testigo: se lee en el `declare`, con la codificación de
        // la sesión, antes de que la primera tanda la fije.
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
 * Números que se redondean distinto según el valor, en `float8` y en `float4`, uno que guarda la
 * tabla del almacén y uno dentro de un arreglo, que llega como texto: también lo escribe el
 * servidor al mandar la fila.
 */
const FLOATS = `(0.1::float8 + 0.2::float8) as suma, 123456.789::float8 as grande,
  1.1::float4 as corto, pi()::float8 as pi, array[0.1::float8 + 0.2::float8] as arreglo,
  (select decimal from muestra) as de_la_tabla`;
/** Como salen completos. Con 0, la suma llega como 0.3; con -15, el grande como 100000. */
const COMPLETE = [0.1 + 0.2, 123456.789, 1.1, Math.PI, "{0.30000000000000004}", 123456.789];

const setDigits = (value: string | null, local = true) =>
  `set_config('extra_float_digits', ${value === null ? "null" : `'${value}'`}, ${local})`;

/**
 * Una consulta de `rows` filas, cada una con su número y los decimales, que en las filas que dice
 * `changes` cambia `extra_float_digits` a lo que dice.
 */
function changingDigits(rows: number, changes: Record<number, string | null>): string {
  const cases = Object.entries(changes)
    .map(([row, value]) => `when g = ${row} then ${setDigits(value)}`)
    .join(" ");
  return `select g, ${FLOATS}, case ${cases} end as x from generate_series(1, ${rows}) as g`;
}

const floatsOf = (rows: readonly Row[]) => rows.map((row) => row.slice(1, 7));

/** Con lo que no llega completo, falla; lo que llega, llega completo. Nunca un número redondeado. */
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

/** De 0 para abajo el servidor redondea. Con 1 y 2 escribe lo mismo que con 3. */
const ROUNDING = ["-15", "-8", "-1", "0"];
const SAME_OUTPUT = ["1", "2"];

describe("el testigo de las pruebas de extra_float_digits", () => {
  it("el servidor redondea de verdad con cada valor que se prueba, y no con 1 ni con 2", async () => {
    // Con una conexión propia, descartada al terminar, y sin pasar por la sesión: lo que el
    // servidor escribe con cada valor.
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
        // Con los más bajos se pierde también la parte entera.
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
      // Una sola tanda, y una tanda por fila.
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
        // Con `order by g desc` la consulta recorre las filas al revés.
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
      // Tandas de dos filas: la primera (filas 1 y 2) termina con el valor cambiado.
      const { rows, error } = await neverRounded(changingDigits(6, { 1: value, 3: "3" }), {
        maxBatchRows: 2,
      });
      expect(digitsChanged(error)).toBe(true);
      expect(rows).toEqual([]);
    });

    it("en una tanda de más adelante: las anteriores llegan completas y la que lo cambió falla", async () => {
      // Tandas de dos filas: la segunda (filas 3 y 4) lo cambia y ya no lo devuelve.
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
    // Una función que dice ser inmutable se ejecuta al planificar (en el `declare`), antes de que
    // corra ninguna fila. Sin fijar el valor antes del `fetch`, la tanda entera sale redondeada.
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
    // A diferencia de la codificación, que la librería fija al conectar, los dígitos de la
    // conexión del almacén son los de la base (`set_config(…, null)` los deja en ellos): no son
    // los que la sesión fija en cada transacción. Lo que llegó no es incorrecto, pero tampoco es
    // lo prometido, y rechazar es seguro.
    const { rows, error } = await neverRounded(changingDigits(5, { 2: "0", 4: null }));
    expect(digitsChanged(error)).toBe(true);
    expect(rows).toEqual([]);
  });

  it("una cuenta con otros dígitos por defecto igual lee los números completos", async () => {
    await owner.query(`alter role "${role}" set extra_float_digits = 0`);
    try {
      // Un almacén nuevo, por lo mismo que arriba, y con un testigo: el valor al que volvería la
      // conexión (`reset_val`) tiene que ser el de la cuenta, no el de la base.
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
      // La conexión de esta sesión está entre las de su rol. La de un caso anterior puede seguir a
      // la vista un instante después de cerrarse: por eso no se cuenta cuántas hay, y se pide que
      // ninguna tenga una transacción abierta.
      const states = rows.map((row) => row.state);
      expect(states.length).toBeGreaterThanOrEqual(1);
      expect(states.filter((state) => state !== "idle")).toEqual([]);
    } finally {
      await session.close();
    }
  });
});

describe("los otros ajustes que la sesión fija al abrir la transacción", () => {
  // `beginRead` fija también `DateStyle`, `IntervalStyle`, `bytea_output` y la zona. La consulta
  // puede cambiarlos, y ninguno entrega un valor distinto en silencio (ADR 0080): o el conversor
  // falla, o el valor que llega es el mismo. Por eso no están en `PINNED_SETTINGS`.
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
      // Con `ISO, DMY` la escritura es la misma: llega el mismo valor.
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

// ---------------------------------------------------------------------------------------------
// El pedido de la tanda y su lectura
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
    // El pedido es de la sesión: todo ASCII, así que no depende de la codificación que haya.
    expect(/^[\x20-\x7e]*$/.test(plan.text)).toBe(true);
  });

  /** Un resultado como lo arma la librería para una sentencia. */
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
    // Una sola respuesta, y no la lista de las sentencias.
    expect(batchOf(result("FETCH"), fetchPlan(10, 1000))).toBeUndefined();
    // Faltó una sentencia, o sobró una.
    expect(wrong((all) => all.pop())).toBeUndefined();
    expect(wrong((all) => all.push(result("SET")))).toBeUndefined();
    // El `fetch` no contestó un `FETCH`.
    expect(wrong((all) => all.splice(4, 1, result("MOVE")))).toBeUndefined();
    // Una lectura no contestó un `SHOW`, no trajo una fila o trajo más de un valor o un nulo.
    expect(wrong((all) => all.splice(5, 1, result("SELECT", [["UTF8"]])))).toBeUndefined();
    expect(wrong((all) => all.splice(6, 1, result("SHOW")))).toBeUndefined();
    expect(wrong((all) => all.splice(6, 1, result("SHOW", [["3"], ["3"]])))).toBeUndefined();
    expect(wrong((all) => all.splice(6, 1, result("SHOW", [["3", "3"]])))).toBeUndefined();
    expect(wrong((all) => all.splice(5, 1, result("SHOW", [[null]])))).toBeUndefined();
  });
});
