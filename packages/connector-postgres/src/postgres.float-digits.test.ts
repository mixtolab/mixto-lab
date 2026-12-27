/**
 * Una consulta que cambia `extra_float_digits`: contra un Postgres de verdad.
 *
 * La sesión pide los decimales de punto flotante completos (`extra_float_digits = 3`). Con un
 * valor de 0 para abajo el servidor los redondea al escribirlos: `123456.789` sale como `100000`,
 * sin error y como si fuera el dato. El servidor escribe las filas de un `fetch` recién cuando lo
 * terminó, con el valor que haya entonces, igual que con `client_encoding`: la sesión lo fija
 * antes de cada lote y lo lee después, en el mismo pedido (ADR 0059, "Cambios de la revisión del
 * arreglo"). Lo que entrega es el número completo o un error: nunca uno redondeado.
 *
 * Cómo leer las pruebas:
 * - las que lo cambian y lo dejan fallan sin el arreglo de la revisión (entregan los números
 *   redondeados), salvo las de 1 y 2: con ellos el servidor escribe lo mismo que con 3, y fallan
 *   solo porque la sesión ahora rechaza todo lo que no sea su valor;
 * - las que lo cambian y lo devuelven dentro de un mismo lote NO fallan sin el arreglo: son la
 *   guarda del supuesto (el servidor corre el `fetch` entero antes de escribir la primera fila).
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
 * Cuatro números que se redondean distinto según el valor, en `float8` y en `float4`, y uno dentro
 * de un arreglo, que llega como texto: también lo escribe el servidor al mandar la fila.
 */
const FLOATS = `(0.1::float8 + 0.2::float8) as suma, 123456.789::float8 as grande,
  1.1::float4 as corto, pi()::float8 as pi, array[0.1::float8 + 0.2::float8] as arreglo`;
/** Como salen completos. Con 0, la suma llega como 0.3; con -15, el grande como 100000. */
const COMPLETE = [0.1 + 0.2, 123456.789, 1.1, Math.PI, "{0.30000000000000004}"];

const setDigits = (value: string | null, local = true) =>
  `set_config('extra_float_digits', ${value === null ? "null" : `'${value}'`}, ${local})`;

/**
 * Una consulta de `rows` filas, cada una con su número y los flotantes, que en las filas que dice
 * `changes` cambia `extra_float_digits` a lo que dice.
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
 * Lo que queda de la sesión. El testigo es un número pasado a texto con valores fijos: el
 * servidor lo calcula al planificar, cuando se declara el cursor, con el valor que tenga la
 * sesión y antes de que el pedido del lote lo fije. Con una sesión que quedó en 0 sale `0.3`. Los
 * otros dos salen completos aunque la sesión haya quedado mal: el lote fija el valor antes.
 */
async function sessionAfter(session: ConnectorSession) {
  const sql = `select (0.1::float8 + 0.2::float8)::text as al_planificar,
    current_setting('extra_float_digits') as en_el_lote, ${FLOATS}`;
  const { rows, error } = await run(session, sql);
  expect(error).toBeUndefined();
  expect(rows).toEqual([["0.30000000000000004", "3", ...COMPLETE]]);
}

/** Con lo que no llega completo, falla; lo que llega, llega completo. Nunca un número redondeado. */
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

/** De 0 para abajo el servidor redondea. Con 1 y 2 escribe lo mismo que con 3. */
const ROUNDING = ["-15", "-8", "-1", "0"];
const SAME_OUTPUT = ["1", "2"];

describe("el testigo de estas pruebas", () => {
  it("el servidor redondea de verdad con cada valor que se prueba, y no con 1 ni con 2", async () => {
    // Con una conexión propia y sin pasar por la sesión: lo que el servidor escribe con cada valor.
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
      // Con los más bajos se pierde también la parte entera.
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
      // Un solo lote, y un lote por fila.
      for (const maxBatchRows of [1000, 1]) {
        const { rows, error } = await neverRounded(changing(3, { 1: value }), { maxBatchRows });
        expect(isSyntaxError(error), `${value}: ${String(error)}`).toBe(true);
        expect(rows).toEqual([]);
      }
    });

    it("y lo devuelve dentro del mismo lote: los números salen completos (guarda del supuesto)", async () => {
      const shapes = [
        changing(5, { 2: value, 4: "3" }),
        // Lo devuelve a su valor por defecto, que es el que pidió la sesión al conectar.
        changing(5, { 2: value, 4: null }),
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

    it("en un lote y lo devuelve en el siguiente: falla, y no entrega el lote redondeado", async () => {
      // Lotes de dos filas: el primero (filas 1 y 2) termina con el valor cambiado.
      const { rows, error } = await neverRounded(changing(6, { 1: value, 3: "3" }), {
        maxBatchRows: 2,
      });
      expect(isSyntaxError(error)).toBe(true);
      expect(rows).toEqual([]);
    });

    it("en un lote de más adelante: los anteriores llegan completos y el que lo cambió falla", async () => {
      // Lotes de dos filas: el segundo (filas 3 y 4) lo cambia y ya no lo devuelve.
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
    // Una función que dice ser inmutable se ejecuta al planificar (en el `declare`), antes de que
    // corra ninguna fila. Sin fijar el valor antes del `fetch`, el lote entero sale redondeado.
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
      // La conexión de esta sesión está entre las de su cuenta. La de un caso anterior puede
      // seguir a la vista un instante después de cerrarse: por eso no se cuenta cuántas hay, y se
      // pide que ninguna tenga una transacción abierta.
      const states = rows.map((row) => row.state);
      expect(states.length).toBeGreaterThanOrEqual(1);
      expect(states.filter((state) => state !== "idle")).toEqual([]);
    } finally {
      await session.close();
    }
  });
});
