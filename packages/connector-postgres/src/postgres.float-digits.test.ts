/**
 * A query that changes `extra_float_digits`: against a real Postgres.
 *
 * The session asks for the full floating point decimals (`extra_float_digits = 3`). With a value of
 * 0 and below the server rounds them on writing them: `123456.789` comes out as `100000`, without
 * error and as if it were the data. The server writes the rows of a `fetch` only when it has
 * finished it, with the value there is then, just as with `client_encoding`: the session fixes it
 * before each batch and reads it afterwards, in the same request (ADR 0059, "Cambios de la revisión
 * del arreglo"). What it delivers is the full number or an error: never a rounded one.
 *
 * How to read the tests:
 * - those that change it and leave it fail without the review's fix (they deliver the numbers
 *   rounded), except those of 1 and 2: with them the server writes the same as with 3, and they fail
 *   only because the session now rejects everything that is not its value;
 * - those that change it and put it back within one same batch do NOT fail without the fix: they
 *   are the
 *   guard of the assumption (the server runs the whole `fetch` before writing the first row).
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
import { postgresHarness } from "./testing";

const LIMITS: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };

let connector: AnyConnector;
let source: ConformanceSource;
let owner: Client;

beforeAll(async () => {
  connector = postgresHarness().connector;
  source = await postgresHarness().start(conformanceFixture());
  const url = new URL(process.env.TEST_DATABASE_URL ?? "");
  url.pathname = `/${source.config.database}`;
  owner = new Client({ connectionString: url.toString() });
  await owner.connect();
}, 60_000);

afterAll(async () => {
  await owner?.end().catch(() => {});
  await source?.stop();
});

function contextOf(): ConnectorContext {
  const base = createTestContext();
  return { signal: base.signal, log: base.log, network: source.network };
}

const open = (): Promise<ConnectorSession> => connector.open(source.config, contextOf());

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
 * Four numbers that round differently according to the value, in `float8` and `float4`, and one
 * inside an array, which arrives as text: the server also writes it on sending the row.
 */
const FLOATS = `(0.1::float8 + 0.2::float8) as suma, 123456.789::float8 as grande,
  1.1::float4 as corto, pi()::float8 as pi, array[0.1::float8 + 0.2::float8] as arreglo`;
/** As they come out whole. With 0, the sum arrives as 0.3; with -15, the big one as 100000. */
const COMPLETE = [0.1 + 0.2, 123456.789, 1.1, Math.PI, "{0.30000000000000004}"];

const setDigits = (value: string | null, local = true) =>
  `set_config('extra_float_digits', ${value === null ? "null" : `'${value}'`}, ${local})`;

/**
 * A query of `rows` rows, each with its number and the floats, which in the rows `changes` says
 * changes `extra_float_digits` to what it says.
 */
function changing(rows: number, changes: Record<number, string | null>): string {
  const cases = Object.entries(changes)
    .map(([row, value]) => `when g = ${row} then ${setDigits(value)}`)
    .join(" ");
  return `select g, ${FLOATS}, case ${cases} end as x from generate_series(1, ${rows}) as g`;
}

const floatsOf = (rows: readonly (readonly unknown[])[]) => rows.map((row) => row.slice(1, 6));

const isSyntaxError = (error: unknown) =>
  error instanceof SourceError && sourceErrorClass(error) === "syntax";

/**
 * What is left of the session. The witness is a number turned into text with fixed values: the
 * server calculates it at planning, when the cursor is declared, with the value the session has and
 * before the batch request fixes it. With a session left at 0 it comes out `0.3`. The other two
 * come out whole even if the session was left wrong: the batch fixes the value before.
 */
async function sessionAfter(session: ConnectorSession) {
  const sql = `select (0.1::float8 + 0.2::float8)::text as al_planificar,
    current_setting('extra_float_digits') as en_el_lote, ${FLOATS}`;
  const { rows, error } = await run(session, sql);
  expect(error).toBeUndefined();
  expect(rows).toEqual([["0.30000000000000004", "3", ...COMPLETE]]);
}

/**
 * With what does not arrive whole, it fails; what arrives, arrives whole. Never a rounded number.
 */
async function neverRounded(sql: string, limits: Partial<ExecutionLimits> = {}) {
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

describe("el testigo de estas pruebas", () => {
  it("el servidor redondea de verdad con cada valor que se prueba, y no con 1 ni con 2", async () => {
    // With a connection of its own and without going through the session: what the server writes
    // with each value.
    const text = async (value: string) => {
      await owner.query(`set extra_float_digits = ${value}`);
      const { rows } = await owner.query<{ suma: string; grande: string }>(
        "select (0.1::float8 + 0.2::float8)::text as suma, 123456.789::float8::text as grande",
      );
      await owner.query("reset extra_float_digits");
      return rows[0];
    };
    for (const value of ROUNDING) {
      const written = await text(value);
      expect(written?.suma, value).toBe("0.3");
      // With the lowest the integer part is lost too.
      if (value === "-15") expect(written?.grande).toBe("1e+05");
    }
    for (const value of [...SAME_OUTPUT, "3"]) {
      expect(await text(value), value).toEqual({
        suma: "0.30000000000000004",
        grande: "123456.789",
      });
    }
  });
});

describe.each([...ROUNDING, ...SAME_OUTPUT])(
  "una consulta que cambia extra_float_digits a %s",
  (value) => {
    it("y lo deja: falla, y no entrega ningún número", async () => {
      // A single batch, and one batch per row.
      for (const maxBatchRows of [1000, 1]) {
        const { rows, error } = await neverRounded(changing(3, { 1: value }), { maxBatchRows });
        expect(isSyntaxError(error), `${value}: ${String(error)}`).toBe(true);
        expect(rows).toEqual([]);
      }
    });

    it("y lo devuelve dentro del mismo lote: los números salen completos (guarda del supuesto)", async () => {
      const shapes = [
        changing(5, { 2: value, 4: "3" }),
        // It returns it to its default value, which is what the session asked for on connecting.
        changing(5, { 2: value, 4: null }),
        // With `order by g desc` the query goes through the rows backwards.
        `select g, ${FLOATS}, case when g = 4 then ${setDigits(value)} when g = 2 then ${setDigits("3")} end as x
           from generate_series(1, 5) as g order by g desc`,
      ];
      for (const sql of shapes) {
        const { rows, error } = await neverRounded(sql);
        expect(error).toBeUndefined();
        expect(floatsOf(rows)).toEqual(Array(5).fill(COMPLETE));
      }
    });

    it("en un lote y lo devuelve en el siguiente: falla, y no entrega el lote redondeado", async () => {
      // Batches of two rows: the first (rows 1 and 2) ends with the value changed.
      const { rows, error } = await neverRounded(changing(6, { 1: value, 3: "3" }), {
        maxBatchRows: 2,
      });
      expect(isSyntaxError(error)).toBe(true);
      expect(rows).toEqual([]);
    });

    it("en un lote de más adelante: los anteriores llegan completos y el que lo cambió falla", async () => {
      // Batches of two rows: the second (rows 3 and 4) changes it and no longer puts it back.
      const { rows, error } = await neverRounded(changing(6, { 3: value }), { maxBatchRows: 2 });
      expect(isSyntaxError(error)).toBe(true);
      expect(floatsOf(rows)).toEqual([COMPLETE, COMPLETE]);
    });
  },
);

describe("lo que la sesión hace para que no se le escape", () => {
  it("una función de la base lo cambia, sin que la consulta lo nombre: falla", async () => {
    await owner.query(`
      create function public.mixto_cambia_digitos() returns int
      language plpgsql as $$
      begin execute 'set local extra_float_digits = 0'; return 1; end $$`);
    try {
      const sql = `select g, ${FLOATS}, case when g = 2 then public.mixto_cambia_digitos() end as x
        from generate_series(1, 3) as g`;
      const { rows, error } = await neverRounded(sql);
      expect(isSyntaxError(error)).toBe(true);
      expect(rows).toEqual([]);
    } finally {
      await owner.query("drop function public.mixto_cambia_digitos()");
    }
  });

  it("lo fija antes del fetch: uno que la consulta cambió al planificarse no llega al lote", async () => {
    // A function that says it is immutable runs at planning (in the `declare`), before any row
    // runs. Without fixing the value before the `fetch`, the whole batch comes out rounded.
    await owner.query(`
      create function public.mixto_digitos_al_planificar() returns int
      language plpgsql immutable as $$
      begin perform set_config('extra_float_digits', '-15', true); return 1; end $$`);
    try {
      const session = await open();
      try {
        const sql = `select public.mixto_digitos_al_planificar() as n, ${FLOATS}`;
        const { rows, error } = await run(session, sql);
        expect(error).toBeUndefined();
        expect(rows).toEqual([[1, ...COMPLETE]]);
        await sessionAfter(session);
      } finally {
        await session.close();
      }
    } finally {
      await owner.query("drop function public.mixto_digitos_al_planificar()");
    }
  });

  it("el error no trae nada de la consulta ni de sus valores", async () => {
    const session = await open();
    try {
      const mark = "marca_de_la_consulta_221";
      const sql = `select '${mark}' as marca, ${FLOATS}, ${setDigits("0")} as x`;
      const { rows, error } = await run(session, sql);
      expect(rows).toEqual([]);
      expect(isSyntaxError(error)).toBe(true);
      const seen = JSON.stringify(error, Object.getOwnPropertyNames(Object(error)));
      expect(seen).not.toContain(mark);
      expect(seen).not.toContain("123456");
      expect(error).toMatchObject({
        message: "The source could not run the query",
        sourceMessage:
          "The query changed extra_float_digits, so its floating point numbers would lose digits: it has to stay in 3",
      });
    } finally {
      await session.close();
    }
  });

  it("un `set extra_float_digits` suelto no es una lectura, y no deja el valor cambiado", async () => {
    const session = await open();
    try {
      const { rows, error } = await run(session, "set extra_float_digits to 0");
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
      const { rows, error } = await run(session, `select ${FLOATS}, ${setDigits("0", false)} as x`);
      expect(isSyntaxError(error)).toBe(true);
      expect(rows).toEqual([]);
      await sessionAfter(session);
    } finally {
      await session.close();
    }
  });

  it("después del error la conexión queda suelta: sin transacción abierta en la fuente", async () => {
    const session = await open();
    try {
      const { error } = await run(session, changing(3, { 1: "0" }));
      expect(isSyntaxError(error)).toBe(true);
      const { rows } = await owner.query<{ state: string }>(
        "select state from pg_stat_activity where datname = $1 and usename = $2",
        [source.config.database, source.config.user],
      );
      // The connection of this session is among those of its account. That of a previous case can
      // stay in view an instant after closing: that is why they are not counted, and it is asked
      // that none have an open transaction.
      const states = rows.map((row) => row.state);
      expect(states.length).toBeGreaterThanOrEqual(1);
      expect(states.filter((state) => state !== "idle")).toEqual([]);
    } finally {
      await session.close();
    }
  });
});
