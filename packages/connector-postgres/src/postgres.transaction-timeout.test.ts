/**
 * Lo que una consulta no puede quitarse con `transaction_timeout`. Ese ajuste existe desde el
 * Postgres 17, así que estas pruebas corren contra un Postgres 17 aparte (`TEST_PG17_URL`) y no
 * contra el de `TEST_DATABASE_URL`, que es el 16: en el 16 no habría nada que comprobar y las
 * pruebas se saltaban sin que nadie lo viera (ADR 0119). Si la corrida exige `pg17`
 * (`MIXTO_TEST_REQUIRE_SERVICES`) y falta la variable, la suite falla diciéndolo.
 *
 * Las ayudas son una copia mínima de las de `postgres.test.ts`, con otro servidor.
 */
import {
  type AnyConnector,
  type ConnectorContext,
  type ConnectorSession,
  type ExecutionLimits,
  type ResultCursor,
  type SourceErrorClass,
  sourceErrorClass,
} from "@mixto/connectors";
import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { PG17_TEST_VARIABLES } from "@mixto/connectors/testing/services-env";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { postgresHarness } from "./testing";

const LIMITS: ExecutionLimits = { maxRows: 100, maxBatchRows: 1, timeoutMs: 1500 };
/** Lo que se le da de más al plazo por la carga de la máquina. */
const PLAZO_MS = 1500;
const MARGEN_MS = 3500;

/**
 * Sube `transaction_timeout` al tope y lo baja a 1 ms. Al subirlo, el servidor arma el plazo de la
 * transacción en casi 25 días; al bajarlo, no lo vuelve a armar. Con el valor en 1, el servidor da
 * por hecho que ese plazo corta antes que los otros, y ya no arma el de la sentencia ni el de la
 * transacción ociosa.
 */
const juggleTransactionTimeout =
  "set_config('transaction_timeout', '2147483647', true), set_config('transaction_timeout', '1', true)";

serviceSuite("pg17", PG17_TEST_VARIABLES, "transaction_timeout (Postgres 17)", () => {
  let connector: AnyConnector;
  let source: ConformanceSource;
  /** Quien administra el servidor de prueba: cuentas y permisos sobre la base. */
  let admin: Client;

  beforeAll(async () => {
    const harness = postgresHarness("TEST_PG17_URL");
    connector = harness.connector;
    source = await harness.start(conformanceFixture());
    admin = new Client({ connectionString: process.env.TEST_PG17_URL ?? "" });
    await admin.connect();
    // Esta suite solo vale en un servidor que tenga el ajuste: si no lo tiene, es que `pg17` apunta
    // a una versión anterior, y eso se dice en vez de pasar sin probar nada.
    const { rows } = await admin.query(
      "select 1 from pg_catalog.pg_settings where name = 'transaction_timeout'",
    );
    expect(rows, "TEST_PG17_URL tiene que ser un Postgres 17 o posterior").toHaveLength(1);
  }, 60_000);

  afterAll(async () => {
    await admin?.end().catch(() => {});
    await source?.stop();
  });

  const database = () => String(source.config.database);
  const reader = () => String(source.config.user);
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const classOf = (error: unknown): SourceErrorClass | null => sourceErrorClass(error);

  /** Corta en el servidor lo que haya dejado corriendo una prueba que soltó su conexión. */
  async function stopLeftovers(): Promise<void> {
    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and usename = $2",
      [database(), reader()],
    );
    for (let tries = 0; tries < 100 && (await source.activeWork?.()) !== 0; tries += 1) {
      await pause(20);
    }
  }

  function contextOf(): ConnectorContext {
    const base = createTestContext();
    return { signal: base.signal, log: base.log, network: source.network };
  }

  const open = (): Promise<ConnectorSession> => connector.open(source.config, contextOf());

  async function readAll(cursor: ResultCursor) {
    const rows: unknown[] = [];
    try {
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        rows.push(...batch);
      }
    } finally {
      await cursor.close();
    }
    return rows;
  }

  async function run(session: ConnectorSession, sql: string, limits = LIMITS) {
    const { execute } = session;
    if (!execute) throw new Error("the session has no execute");
    return execute.call(
      session,
      { sql, params: [], limits },
      { signal: new AbortController().signal },
    );
  }

  async function failure(work: Promise<unknown>) {
    try {
      await work;
    } catch (error) {
      return error;
    }
    throw new Error("it was supposed to fail");
  }

  /** Lo que dice el servidor de un proceso: su estado, o `gone` si ya no existe. */
  async function stateOf(pid: unknown): Promise<string> {
    const { rows } = await admin.query<{ state: string | null }>(
      "select state from pg_stat_activity where pid = $1",
      [pid],
    );
    return rows.length === 0 ? "gone" : (rows[0]?.state ?? "unknown");
  }

  /** ¿Sigue la consulta corriendo, o su transacción abierta, en el servidor? */
  const holding = async (pid: unknown) => {
    const state = await stateOf(pid);
    return state === "active" || state.startsWith("idle in transaction");
  };

  /** Una consulta que cambia algo en su primera fila y, desde la segunda, se queda durmiendo. */
  const sleepsAfter = (changes: string) =>
    `select ${changes}, pg_backend_pid() as pid, case when g > 1 then pg_sleep(30) end as pausa
     from generate_series(1, 3) as g`;

  const pidOf = (batch: readonly unknown[] | null): unknown => {
    const row = batch?.[0];
    return Array.isArray(row) ? row.at(-2) : undefined;
  };

  /** La consulta cambia algo en su primera tanda y duerme en la segunda: se corta con el plazo. */
  async function expectCutInNextBatch(changes: string): Promise<void> {
    const session = await open();
    try {
      const cursor = await run(session, sleepsAfter(changes));
      const pid = pidOf(await cursor.next());
      expect(typeof pid).toBe("number");
      const started = Date.now();
      expect(classOf(await failure(cursor.next()))).toBe("timeout");
      expect(Date.now() - started).toBeLessThan(PLAZO_MS + MARGEN_MS);
      // El estado del servidor, no solo el reloj: la consulta ya no corre allá, y su transacción
      // ya se deshizo, sin esperar a que quien lee cierre.
      expect(await stateOf(pid)).toBe("idle");
      await cursor.close();
      expect(await readAll(await run(session, "select 1 as uno"))).toEqual([[1]]);
    } finally {
      await session.close();
      await stopLeftovers();
    }
  }

  /**
   * La consulta cambia algo en cada fila y quien lee se queda con dos tandas y no vuelve: el
   * servidor tiene que cerrar la transacción con el plazo.
   */
  async function expectClosedWhenNobodyReads(changes: string): Promise<void> {
    const session = await open();
    try {
      const cursor = await run(
        session,
        `select ${changes}, pg_backend_pid() as pid, g from generate_series(1, 5) as g`,
      );
      const pid = pidOf(await cursor.next());
      expect(await cursor.next()).toHaveLength(1);
      expect(await holding(pid)).toBe(true);
      await expect
        .poll(() => holding(pid), { timeout: PLAZO_MS + MARGEN_MS, interval: 100 })
        .toBe(false);
      await cursor.close();
    } finally {
      await session.close();
      await stopLeftovers();
    }
  }

  it("una consulta que juega con transaction_timeout se corta igual en la tanda siguiente", async () => {
    await expectCutInNextBatch(juggleTransactionTimeout);
  }, 40_000);

  it("un resultado que nadie termina de leer se cierra aunque la consulta juegue con transaction_timeout", async () => {
    await expectClosedWhenNobodyReads(juggleTransactionTimeout);
  }, 40_000);

  it("el plazo de transacción que puso quien administra la fuente sigue valiendo: la sesión no lo alarga", async () => {
    await admin.query(`alter role "${reader()}" set transaction_timeout = '700ms'`);
    const session = await open();
    try {
      // Antes de que corra la consulta, la sesión ya desarmó ese plazo en el servidor: así no
      // compite con el suyo, que vence casi a la vez y no corta la conexión.
      const inside = await run(session, "select pg_catalog.current_setting('transaction_timeout')");
      expect(await readAll(inside)).toEqual([["0"]]);
      const started = Date.now();
      const error = await failure(
        run(session, sleepsAfter("1"), { ...LIMITS, timeoutMs: 10_000 }).then(readAll),
      );
      expect(classOf(error)).toBe("timeout");
      // Lo cortó el plazo de la fuente, no los diez segundos de la sesión.
      expect(Date.now() - started).toBeLessThan(MARGEN_MS);
      // Fue un plazo y no la conexión: la sesión sigue sirviendo.
      expect(await readAll(await run(session, "select 1 as uno"))).toEqual([[1]]);
    } finally {
      await admin.query(`alter role "${reader()}" reset transaction_timeout`);
      await session.close();
      await stopLeftovers();
    }
  }, 40_000);
});
