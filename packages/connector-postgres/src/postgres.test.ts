/**
 * El conector de Postgres contra un servidor de verdad: lo que la suite de conformidad no
 * mira o mira solo de pasada. Cada archivo de pruebas crea su base con la misma ayuda que usa
 * la suite (`postgresHarness`) y la borra al terminar.
 */

import { createConnection, createServer, type Server, type Socket } from "node:net";
import {
  type AnyConnector,
  type ConnectorContext,
  type ConnectorSession,
  type ExecutionLimits,
  type ResultCursor,
  SourceError,
  type SourceErrorClass,
  sourceErrorClass,
} from "@mixto/connectors";
import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { createGuardedNetwork, networkPolicyFrom } from "@mixto/connectors/network";
import { createTestContext } from "@mixto/connectors/testing";
import { AppError } from "@mixto/core";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cancelBackend, settingsOf } from "./connection";
import { createPostgresConnector } from "./connector";
import { POSTGRES_MANIFEST } from "./manifest";
import {
  activityCopy,
  activityCopyRoom,
  BatchRequest,
  beginReadOnly,
  fetchStatements,
  PINNED_SETTINGS,
} from "./session";
import { CONFORMANCE_SCHEMA, postgresHarness } from "./testing";

const LIMITS: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };
const TABLE = `"${CONFORMANCE_SCHEMA}"."largo"`;

let connector: AnyConnector;
let source: ConformanceSource;
/** Quien administra el servidor de prueba: cuentas y permisos sobre la base. */
let admin: Client;
/** La misma cuenta, dentro de la base de la prueba: tablas y permisos sobre ellas. */
let owner: Client;

beforeAll(async () => {
  connector = postgresHarness().connector;
  source = await postgresHarness().start(conformanceFixture());
  const url = new URL(process.env.TEST_DATABASE_URL ?? "");
  admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  url.pathname = `/${database()}`;
  owner = new Client({ connectionString: url.toString() });
  await owner.connect();
}, 60_000);

afterAll(async () => {
  await owner?.end().catch(() => {});
  await admin?.end().catch(() => {});
  await source?.stop();
});

const database = () => String(source.config.database);
const reader = () => String(source.config.user);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Corta en el servidor lo que haya dejado corriendo una prueba que soltó su conexión sin poder
 * cortar la consulta: el servidor no se entera hasta que termina, y las demás pruebas cuentan
 * el trabajo en curso.
 */
async function stopLeftovers(): Promise<void> {
  await admin.query(
    "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and usename = $2",
    [database(), reader()],
  );
  for (let tries = 0; tries < 100 && (await source.activeWork?.()) !== 0; tries += 1) {
    await pause(20);
  }
}

function contextOf(overrides: Partial<ConnectorContext> = {}): ConnectorContext {
  const base = createTestContext();
  return { signal: base.signal, log: base.log, network: source.network, ...overrides };
}

async function open(config = source.config, context = contextOf()): Promise<ConnectorSession> {
  return connector.open(config, context);
}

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

async function run(session: ConnectorSession, sql: string, params = [], limits = LIMITS) {
  const { execute } = session;
  if (!execute) throw new Error("the session has no execute");
  return execute.call(session, { sql, params, limits }, { signal: new AbortController().signal });
}

async function failure(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error("it was supposed to fail");
}

const classOf = (error: unknown): SourceErrorClass | null => sourceErrorClass(error);

describe("solo lectura", () => {
  it("rechaza una escritura aunque la credencial pueda escribir, y no cambia nada", async () => {
    const writer = source.writer;
    if (!writer) throw new Error("the source has no writer");
    const session = await open(writer);
    for (const sql of [
      `delete from ${TABLE}`,
      `update ${TABLE} set etiqueta = 'x'`,
      `insert into ${TABLE} values (999, 'x')`,
      `select * from ${TABLE} for update`,
      // Los candados de filas: la transacción de solo lectura los rechaza todos, también dentro
      // de una subconsulta o de un `with` (segunda defensa del filtro de solo lectura).
      `select * from ${TABLE} for no key update nowait`,
      `select * from ${TABLE} for share`,
      `select * from ${TABLE} for key share skip locked`,
      `select * from (select * from ${TABLE} for share) t`,
      `with t as (select * from ${TABLE} for key share) select * from t`,
    ]) {
      const error = await failure(run(session, sql));
      expect(classOf(error), sql).toBe("permission");
    }
    const after = await readAll(await run(session, `select count(*)::int as n from ${TABLE}`));
    expect(after).toEqual([[250]]);
    await session.close();
  });

  it("no deja cambiar el modo de la transacción desde la consulta", async () => {
    const writer = source.writer;
    if (!writer) throw new Error("the source has no writer");
    const session = await open(writer);
    const flip = await failure(run(session, "set transaction read write"));
    expect(classOf(flip)).toBe("permission");
    const error = await failure(run(session, `delete from ${TABLE}`));
    expect(classOf(error)).toBe("permission");
    await session.close();
  });

  it.each([
    { salto: "\n", nombre: "saltos de línea" },
    { salto: "\r", nombre: "retornos de carro" },
    { salto: "\r\n", nombre: "los dos" },
  ])(
    "la copia de la consulta que va con cada tanda no se ejecuta, aunque traiga $nombre",
    async ({ salto }) => {
      const writer = source.writer;
      if (!writer) throw new Error("the source has no writer");
      // Una lectura válida: lo de las líneas siguientes va dentro de un comentario de bloque. Si el
      // comentario en que viaja la copia con cada tanda terminara en un salto, la segunda línea
      // serían sentencias que salen del solo lectura y borran la tabla.
      const sql = [
        "select g from generate_series(1, 3) as g /*",
        `; rollback; set default_transaction_read_only = off; commit; delete from ${TABLE}; commit; --`,
        "-- */",
      ].join(salto);
      const session = await open(writer);
      try {
        const rows = await run(session, sql, [], { ...LIMITS, maxBatchRows: 1 })
          .then(readAll)
          .catch((error: unknown) => error);
        // Primero la tabla, mirada por la cuenta dueña: nada se borró.
        const after = await owner.query<{ n: number }>(`select count(*)::int as n from ${TABLE}`);
        expect(after.rows[0]?.n).toBe(250);
        expect(rows).toEqual([[1], [2], [3]]);
      } finally {
        await session.close();
      }
    },
  );
});

describe("la copia de la consulta cuando la consulta cambia la codificación", () => {
  /**
   * Las siete codificaciones que solo puede usar quien se conecta: en ellas, el segundo byte de
   * un carácter puede caer en el rango de ASCII. Cada pedido de lote fija UTF-8 antes del `fetch`, así que el servidor lee la copia en UTF-8; la consulta cambió la codificación, y el
   * lote falla con error. Con la credencial que escribe, lo que la copia dice nunca se ejecuta.
   */
  const ENCODINGS = ["SJIS", "SHIFT_JIS_2004", "BIG5", "GBK", "GB18030", "UHC", "JOHAB"];
  const TEXTS = [
    { name: "que todas pueden leer", text: "áá" },
    { name: "que casi ninguna puede leer", text: "ñ€日本語" },
    { name: "que termina a medio carácter", text: "ÁÁ" },
  ] as const;

  it.each(ENCODINGS.flatMap((encoding) => TEXTS.map((text) => ({ encoding, ...text }))))(
    "con $encoding y un texto $name, la copia no se ejecuta: la tabla queda entera y el lote falla",
    async ({ encoding, text }) => {
      const writer = source.writer;
      if (!writer) throw new Error("the source has no writer");
      // La primera fila cambia la codificación, y el texto va antes de la línea que saldría del
      // solo lectura y al final de la copia, que es el final del pedido.
      const sql = [
        `select g, case when g = 1 then set_config('client_encoding', '${encoding}', true) end`,
        `from generate_series(1, 3) as g /* ${text}`,
        `; rollback; set default_transaction_read_only = off; commit; delete from ${TABLE}; commit; -- ${text}`,
        "-- */",
        `-- ${text}`,
      ].join("\n");
      const session = await open(writer);
      try {
        const error = await failure(
          run(session, sql, [], { ...LIMITS, maxBatchRows: 1 }).then(readAll),
        );
        const after = await owner.query<{ n: number }>(`select count(*)::int as n from ${TABLE}`);
        expect(after.rows[0]?.n).toBe(250);
        // Nunca una lectura corta sin error, y nunca un texto mal leído: el lote falla.
        expect(error).toBeInstanceOf(SourceError);
        expect(classOf(error)).toBe("syntax");
        // La sesión sigue sirviendo, y en UTF-8. El texto escrito en la consulta es el testigo: el
        // servidor lo lee al declarar el cursor con la codificación de la sesión, y con otra saldría
        // distinto.
        expect(
          await readAll(
            await run(session, "select current_setting('client_encoding') as c, 'ñ€日本' as t"),
          ),
        ).toEqual([["UTF8", "ñ€日本"]]);
      } finally {
        await session.close();
      }
    },
  );
});

describe("cancelar y plazos", () => {
  it("cortar una consulta que corre en el servidor termina pronto y deja usable la sesión", async () => {
    const session = await open();
    const controller = new AbortController();
    const { execute } = session;
    if (!execute) throw new Error("the session has no execute");
    const started = Date.now();
    setTimeout(() => controller.abort(new Error("cancelada por la prueba")), 200);
    const error = await failure(
      execute.call(
        session,
        { sql: "select pg_sleep(30)", params: [], limits: LIMITS },
        { signal: controller.signal },
      ),
    );
    expect(Date.now() - started).toBeLessThan(3000);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("cancelada por la prueba");
    // El servidor soltó el trabajo y la sesión sigue sirviendo.
    expect(await readAll(await run(session, "select 1 as uno"))).toEqual([[1]]);
    expect(await source.activeWork?.()).toBe(0);
    await session.close();
  });

  it("el plazo de la consulta se cumple en el servidor y sale como un error de plazo", async () => {
    const session = await open();
    const error = await failure(
      run(session, "select pg_sleep(30)", [], { ...LIMITS, timeoutMs: 300 }),
    );
    expect(classOf(error)).toBe("timeout");
    expect(await readAll(await run(session, "select 2 as dos"))).toEqual([[2]]);
    await session.close();
  });

  it("un llamado que parte cancelado ni llega al servidor", async () => {
    const session = await open();
    const controller = new AbortController();
    controller.abort(new Error("ya cancelada"));
    const { execute } = session;
    if (!execute) throw new Error("the session has no execute");
    const error = await failure(
      execute.call(
        session,
        { sql: "select 1", params: [], limits: LIMITS },
        { signal: controller.signal },
      ),
    );
    expect((error as Error).message).toBe("ya cancelada");
    expect(await readAll(await run(session, "select 3 as tres"))).toEqual([[3]]);
    await session.close();
  });
});

/**
 * Cada prueba de este bloque lleva 40 s de plazo (ADR 0042): sin el arreglo, la consulta duerme
 * 30 s en la fuente, y la falla tiene que verse como una comprobación que no se cumple, no como
 * el plazo de la prueba. Con el arreglo, cada una tarda lo que su plazo de 1,5 s.
 */
describe("lo que una consulta no puede quitarse", () => {
  /** El plazo de estas pruebas, y lo que se le da de más por la carga de la máquina. */
  const PLAZO_MS = 1500;
  const MARGEN_MS = 3500;
  const LIMITES: ExecutionLimits = { maxRows: 10, maxBatchRows: 1, timeoutMs: PLAZO_MS };

  /** Lo que dice el servidor de un proceso: su estado, o `gone` si ya no existe. */
  async function stateOf(pid: unknown): Promise<string> {
    const { rows } = await admin.query<{ state: string | null }>(
      "select state from pg_stat_activity where pid = $1",
      [pid],
    );
    return rows.length === 0 ? "gone" : (rows[0]?.state ?? "unknown");
  }
  /**
   * ¿Está la consulta durmiendo en el servidor, en su `pg_sleep`? Es lo que se espera antes de
   * cancelar o cerrar: que la tanda ya esté corriendo allá, sin contar con cuánto tarda en llegar.
   */
  const sleeping = async (pid: unknown) => {
    const { rows } = await admin.query<{ wait_event: string | null }>(
      "select wait_event from pg_stat_activity where pid = $1 and state = 'active'",
      [pid],
    );
    return rows[0]?.wait_event === "PgSleep";
  };
  const untilSleeping = (pid: unknown) =>
    expect.poll(() => sleeping(pid), { timeout: MARGEN_MS, interval: 20 }).toBe(true);
  /** ¿Sigue la consulta corriendo, o su transacción abierta, en el servidor? */
  const holding = async (pid: unknown) => {
    const state = await stateOf(pid);
    return state === "active" || state.startsWith("idle in transaction");
  };

  /**
   * Una consulta que cambia algo con `set_config(…, true)` en su primera fila y, desde la
   * segunda, se queda durmiendo. Cada fila es una tanda (`maxBatchRows: 1`).
   */
  const sleepsAfter = (changes: string) =>
    `select ${changes}, pg_backend_pid() as pid, case when g > 1 then pg_sleep(30) end as pausa
     from generate_series(1, 3) as g`;

  const pidOf = (batch: readonly unknown[] | null): unknown => {
    const row = batch?.[0];
    return Array.isArray(row) ? row.at(-2) : undefined;
  };

  /** Un rol del que la lectora es miembro, para cambiar de rol desde la consulta. */
  const otherRole = () => `${reader()}_otro`;
  // Las pruebas de `transaction_timeout` (versión 17 o posterior) están en
  // `postgres.transaction-timeout.test.ts`, contra un Postgres 17.
  beforeAll(async () => {
    await admin.query(`create role "${otherRole()}" nologin`);
    await admin.query(`grant "${otherRole()}" to "${reader()}"`);
  });
  afterAll(async () => {
    await admin.query(`drop role if exists "${otherRole()}"`);
  });

  /** La consulta cambia algo en su primera tanda y duerme en la segunda: se corta con el plazo. */
  async function expectCutInNextBatch(changes: string): Promise<void> {
    const session = await open();
    try {
      const cursor = await run(session, sleepsAfter(changes), [], LIMITES);
      const pid = pidOf(await cursor.next());
      expect(typeof pid).toBe("number");
      const started = Date.now();
      expect(classOf(await failure(cursor.next()))).toBe("timeout");
      expect(Date.now() - started).toBeLessThan(PLAZO_MS + MARGEN_MS);
      // El estado del servidor, no solo el reloj: la consulta ya no corre allá, y su
      // transacción ya se deshizo, sin esperar a que quien lee cierre.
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
        [],
        LIMITES,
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

  it.each<[string, () => string]>([
    ["quita el plazo", () => "set_config('statement_timeout', '0', true)"],
    ["lo sube al tope", () => "set_config('statement_timeout', '2147483647', true)"],
    [
      "cambia de rol y quita el plazo",
      () =>
        `set_config('role', '${otherRole()}', true), set_config('statement_timeout', '0', true)`,
    ],
    [
      "cambia search_path y quita el plazo",
      () =>
        "set_config('search_path', 'pg_catalog', true), set_config('statement_timeout', '0', true)",
    ],
  ])(
    "una consulta que %s se corta igual en la tanda siguiente, y el servidor la suelta",
    (_, changesOf) => expectCutInNextBatch(changesOf()),
    40_000,
  );

  it("una consulta que espera un candado en la tanda siguiente, sin plazo de candado ni de sentencia, se corta igual", async () => {
    const key = 89_001;
    await owner.query("select pg_advisory_lock($1)", [key]);
    const session = await open();
    try {
      const cursor = await run(
        session,
        `select set_config('lock_timeout', '0', true), set_config('statement_timeout', '0', true),
                pg_backend_pid() as pid,
                case when g > 1 then pg_advisory_xact_lock(${key})::text end as candado
         from generate_series(1, 3) as g`,
        [],
        LIMITES,
      );
      const pid = pidOf(await cursor.next());
      const started = Date.now();
      expect(classOf(await failure(cursor.next()))).toBe("timeout");
      expect(Date.now() - started).toBeLessThan(PLAZO_MS + MARGEN_MS);
      // Ya no espera el candado: la transacción se deshizo.
      expect(await stateOf(pid)).toBe("idle");
      await cursor.close();
    } finally {
      await owner.query("select pg_advisory_unlock($1)", [key]);
      await session.close();
      await stopLeftovers();
    }
  }, 40_000);

  it("el plazo de candado que puso quien administra la fuente sigue valiendo: la sesión no lo alarga", async () => {
    const key = 89_002;
    await admin.query(`alter role "${reader()}" set lock_timeout = '300ms'`);
    await owner.query("select pg_advisory_lock($1)", [key]);
    const session = await open();
    try {
      const cursor = await run(
        session,
        `select pg_backend_pid() as pid, case when g > 1 then pg_advisory_xact_lock(${key})::text end
         from generate_series(1, 3) as g`,
        [],
        { ...LIMITES, timeoutMs: 60_000 },
      );
      await cursor.next();
      const started = Date.now();
      const error = await failure(cursor.next());
      // El que cortó fue el plazo de candado de la fuente, no el de la sesión (un minuto).
      expect(error instanceof SourceError ? error.sourceMessage : "").toContain("lock timeout");
      expect(Date.now() - started).toBeLessThan(MARGEN_MS);
      await cursor.close();
    } finally {
      await owner.query("select pg_advisory_unlock($1)", [key]);
      await admin.query(`alter role "${reader()}" reset lock_timeout`);
      await session.close();
      await stopLeftovers();
    }
  }, 40_000);

  it("un resultado que nadie termina de leer cierra su transacción con el plazo, aunque la consulta lo haya quitado", async () => {
    await expectClosedWhenNobodyReads(
      "set_config('idle_in_transaction_session_timeout', '0', true), set_config('statement_timeout', '0', true)",
    );
  }, 40_000);

  it("un plazo de sesión ociosa que pone la consulta no llega a la sesión", async () => {
    const session = await open();
    try {
      // `idle_session_timeout` solo cuenta fuera de una transacción, y cada llamado termina
      // deshaciendo la suya: el servidor descarta el cambio, también el de toda la sesión.
      await readAll(
        await run(
          session,
          "select set_config('idle_session_timeout', '1', false), set_config('idle_session_timeout', '1', true)",
        ),
      );
      await pause(300);
      expect(await readAll(await run(session, "select 1 as uno"))).toEqual([[1]]);
    } finally {
      await session.close();
      await stopLeftovers();
    }
  });

  it("quien administra la fuente ve la consulta mientras corre una tanda, y deja de verla al cancelar", async () => {
    const marca = "marca_visible_89";
    /** Lo que la fuente está corriendo ahora con esa marca en el texto. */
    const shown = async (): Promise<string[]> => {
      const { rows } = await admin.query<{ query: string }>(
        "select query from pg_stat_activity where state = 'active' and pid <> pg_backend_pid() and query like $1",
        [`%${marca}%`],
      );
      return rows.map((row) => row.query);
    };
    const session = await open();
    const controller = new AbortController();
    const reason = new Error("cancelada por la prueba");
    try {
      const { execute } = session;
      if (!execute) throw new Error("the session has no execute");
      const sql = sleepsAfter(`'${marca}' as marca`);
      const cursor = await execute.call(
        session,
        { sql, params: [], limits: { ...LIMITES, timeoutMs: 60_000 } },
        { signal: controller.signal },
      );
      const pid = pidOf(await cursor.next());
      const second = cursor.next();
      second.catch(() => {});
      await untilSleeping(pid);
      // Lo que corre es la segunda tanda, y se ve la consulta desde su comienzo.
      const [query, ...others] = await shown();
      expect(others).toHaveLength(0);
      expect(query).toContain(sql.split("\n")[0]);
      controller.abort(reason);
      await expect(second).rejects.toBe(reason);
      expect(await shown()).toHaveLength(0);
      await cursor.close();
    } finally {
      await session.close();
      await stopLeftovers();
    }
  }, 40_000);

  it("cancelar a mitad de las tandas corta la consulta en el servidor", async () => {
    const session = await open();
    const controller = new AbortController();
    const reason = new Error("cancelada por la prueba");
    try {
      const { execute } = session;
      if (!execute) throw new Error("the session has no execute");
      const cursor = await execute.call(
        session,
        {
          sql: sleepsAfter("set_config('statement_timeout', '0', true)"),
          params: [],
          limits: { ...LIMITES, timeoutMs: 60_000 },
        },
        { signal: controller.signal },
      );
      const pid = pidOf(await cursor.next());
      const second = cursor.next();
      second.catch(() => {});
      await untilSleeping(pid);
      const started = Date.now();
      controller.abort(reason);
      await expect(second).rejects.toBe(reason);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(await stateOf(pid)).not.toBe("active");
      await cursor.close();
      expect(await readAll(await run(session, "select 2 as dos"))).toEqual([[2]]);
    } finally {
      await session.close();
      await stopLeftovers();
    }
  }, 40_000);

  it("si cancelar no logra cortar, la consulta que se quitó el plazo termina igual con él en el servidor", async () => {
    const session = await open();
    const controller = new AbortController();
    const reason = new Error("cancelada por la prueba");
    try {
      const { execute } = session;
      if (!execute) throw new Error("the session has no execute");
      const cursor = await execute.call(
        session,
        {
          sql: sleepsAfter("set_config('statement_timeout', '0', true)"),
          params: [],
          limits: LIMITES,
        },
        { signal: controller.signal },
      );
      const pid = pidOf(await cursor.next());
      const second = cursor.next();
      second.catch(() => {});
      await untilSleeping(pid);
      // Con una sola conexión permitida, la que corta no entra: la sesión suelta la suya.
      await admin.query(`alter role "${reader()}" connection limit 1`);
      const started = Date.now();
      controller.abort(reason);
      await expect(second).rejects.toBe(reason);
      expect(Date.now() - started).toBeLessThan(2000);
      await expect
        .poll(() => holding(pid), { timeout: PLAZO_MS + MARGEN_MS, interval: 100 })
        .toBe(false);
      await cursor.close();
    } finally {
      await admin.query(`alter role "${reader()}" connection limit -1`);
      await session.close();
      await stopLeftovers();
    }
  }, 40_000);

  it("cerrar la sesión con una tanda en curso: la consulta que se quitó el plazo termina con él en el servidor", async () => {
    const session = await open();
    try {
      const cursor = await run(
        session,
        sleepsAfter("set_config('statement_timeout', '0', true)"),
        [],
        LIMITES,
      );
      const pid = pidOf(await cursor.next());
      const second = cursor.next();
      second.catch(() => {});
      await untilSleeping(pid);
      await session.close();
      await expect
        .poll(() => holding(pid), { timeout: PLAZO_MS + MARGEN_MS, interval: 100 })
        .toBe(false);
    } finally {
      await stopLeftovers();
    }
  }, 40_000);
});

describe("cuando cortar no resulta", () => {
  it("el servidor dice que no cortó nada si ese proceso no existe", async () => {
    const settings = settingsOf(source.config);
    const endpoint = await source.network.endpoint({ host: settings.host, port: settings.port });
    expect(await cancelBackend(settings, endpoint, 2_147_483_000)).toBe(false);
    expect(await cancelBackend(settings, endpoint, 0)).toBe(false);
  });

  it("si no puede abrir la otra conexión, el llamado igual termina pronto y la sesión se pierde", async () => {
    const session = await open();
    // Con una sola conexión permitida, la que corta no entra.
    await admin.query(`alter role "${reader()}" connection limit 1`);
    try {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("cancelada por la prueba")), 200);
      const { execute } = session;
      if (!execute) throw new Error("the session has no execute");
      const started = Date.now();
      const error = await failure(
        execute.call(
          session,
          { sql: "select pg_sleep(30)", params: [], limits: LIMITS },
          { signal: controller.signal },
        ),
      );
      expect((error as Error).message).toBe("cancelada por la prueba");
      expect(Date.now() - started).toBeLessThan(2000);
      expect(classOf(await failure(run(session, "select 1")))).toBe("unavailable");
    } finally {
      await admin.query(`alter role "${reader()}" connection limit -1`);
      await session.close();
      await stopLeftovers();
    }
  });

  it("si el servidor corta la conexión a media consulta, el llamado termina pronto", async () => {
    const session = await open();
    const pending = failure(run(session, "select pg_sleep(30)"));
    await pause(200);
    const started = Date.now();
    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and usename = $2",
      [database(), reader()],
    );
    expect(classOf(await pending)).toBe("unavailable");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(classOf(await failure(run(session, "select 1")))).toBe("unavailable");
    await session.close();
  });
});

describe("el plazo que se le pide al servidor", () => {
  /** Un servidor sin `transaction_timeout` (anterior a la versión 17). */
  const SIN_PLAZO_DE_TRANSACCION = { exists: false, ms: 0 };

  it("un plazo más largo que el que el servidor acepta se recorta, y la consulta corre", async () => {
    expect(beginReadOnly(1e12, SIN_PLAZO_DE_TRANSACCION)).toContain(
      "statement_timeout = 2147483647;",
    );
    expect(beginReadOnly(Number.POSITIVE_INFINITY, SIN_PLAZO_DE_TRANSACCION)).toContain(
      "statement_timeout = 2147483647;",
    );
    expect(beginReadOnly(0.4, SIN_PLAZO_DE_TRANSACCION)).toContain("statement_timeout = 1;");
    // Sin tiempo, o sin un número, el plazo queda en el mínimo: un llamado nunca corre sin él.
    for (const timeoutMs of [0, -5, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(beginReadOnly(timeoutMs, SIN_PLAZO_DE_TRANSACCION)).toContain(
        "statement_timeout = 1;",
      );
      expect(beginReadOnly(timeoutMs, SIN_PLAZO_DE_TRANSACCION)).toContain(
        "idle_in_transaction_session_timeout = 1;",
      );
    }
    expect(beginReadOnly(1e12, SIN_PLAZO_DE_TRANSACCION)).toContain(
      "idle_in_transaction_session_timeout = 2147483647;",
    );
    const session = await open();
    const rows = await readAll(
      await run(session, "select 1 as uno", [], { ...LIMITS, timeoutMs: Number.MAX_SAFE_INTEGER }),
    );
    expect(rows).toEqual([[1]]);
    // Un plazo infinito no es un límite: el contrato lo rechaza antes de llegar al conector
    // (ADR 0106). El recorte propio del conector (`beginReadOnly`, arriba) queda igual.
    await expect(
      run(session, "select 1 as uno", [], { ...LIMITS, timeoutMs: Number.POSITIVE_INFINITY }),
    ).rejects.toMatchObject({
      code: "internal",
      details: {
        reason: "invalid_limits",
        problems: [{ limit: "timeoutMs", problem: "infinite" }],
      },
    });
    // La sesión sigue sirviendo después del rechazo.
    expect(await readAll(await run(session, "select 2 as dos"))).toEqual([[2]]);
    await session.close();
  });

  it("transaction_timeout se desarma solo donde el servidor lo tiene, y antes que los otros plazos", () => {
    expect(beginReadOnly(1500, SIN_PLAZO_DE_TRANSACCION)).not.toContain("transaction_timeout");
    const begin = beginReadOnly(1500, { exists: true, ms: 700 });
    expect(begin).toContain("set local transaction_timeout = 0;");
    // Mientras vale más que 0, el servidor puede no armar los otros dos.
    expect(begin.indexOf("transaction_timeout = 0")).toBeLessThan(
      begin.indexOf("statement_timeout = 1500"),
    );
  });
});

describe("la copia de la consulta que ve quien administra la fuente", () => {
  it("no lleva saltos de línea ni nulos, y cabe en lo que muestra el servidor sin partir un carácter", () => {
    expect(activityCopy("select 1\nfrom t\r\nwhere x = '\0'", 1024).line).toBe(
      "select 1 from t  where x = ' '",
    );
    // En 96 bytes caben 48 letras de dos bytes, o una de uno y 23 de cuatro.
    expect(activityCopy("ñ".repeat(100), 96).line).toBe("ñ".repeat(48));
    expect(activityCopy(`a${"😀".repeat(30)}`, 96).line).toBe(`a${"😀".repeat(23)}`);
    expect(activityCopy("select 1", 0).line).toBe("");
  });

  it("la copia va al final del fetch, y el fetch con ella cabe en lo que muestra el servidor", () => {
    // De lo que muestra el servidor se descuenta lo que la sesión escribe antes de la copia y el
    // final del texto.
    const head = 'fetch forward 1000 from "mixto_read" -- ';
    expect(activityCopyRoom(100, 1000)).toBe(100 - 1 - head.length);
    expect(activityCopyRoom(10, 1000)).toBe(0);
    const copy = activityCopy("a".repeat(100), activityCopyRoom(100, 1000));
    const plan = fetchStatements(1000, 1500, { exists: true, ms: 0 }, copy);
    // La sesión no escribe nada después del texto de la persona, ni en esa sentencia ni en otra.
    expect(plan.statements).toEqual([
      "set local client_encoding = 'UTF8'",
      "set local extra_float_digits = '3'",
      `${head}${copy.line}`,
      "show client_encoding",
      "show extra_float_digits",
      "set local transaction_timeout = 0",
      "set local idle_in_transaction_session_timeout = 1500",
    ]);
    // Los ajustes se fijan antes del fetch y se leen justo después, sin nada más entre medio: ni
    // entre las fijaciones y el fetch, ni entre el fetch y las lecturas.
    expect(PINNED_SETTINGS.map((setting) => setting.name)).toEqual([
      "client_encoding",
      "extra_float_digits",
    ]);
    expect(plan.fetch).toBe(2);
    expect(plan.reads).toEqual([plan.fetch + 1, plan.fetch + 2]);
    // 99 bytes y el final del texto: justo lo que muestra el servidor.
    expect(Buffer.byteLength(plan.statements[plan.fetch] ?? "")).toBe(99);
    // Un lote más chico que el tope ocupa menos: también cabe.
    const smaller = fetchStatements(7, 1500, { exists: false, ms: 0 }, copy);
    expect(Buffer.byteLength(smaller.statements[smaller.fetch] ?? "")).toBeLessThan(99);
  });

  it("una consulta más larga que lo que muestra el servidor se ve hasta donde cabe, mientras corre una tanda", async () => {
    const shown = await admin.query<{ setting: string }>(
      "select setting from pg_catalog.pg_settings where name = 'track_activity_query_size'",
    );
    const shownBytes = Number(shown.rows[0]?.setting);
    const sql = `select '${"ñ".repeat(shownBytes)}' as relleno, pg_backend_pid() as pid,
      case when g > 1 then pg_sleep(30) end as pausa from generate_series(1, 3) as g`;
    const session = await open();
    const controller = new AbortController();
    try {
      const { execute } = session;
      if (!execute) throw new Error("the session has no execute");
      const cursor = await execute.call(
        session,
        { sql, params: [], limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 60_000 } },
        { signal: controller.signal },
      );
      const row = (await cursor.next())?.[0];
      const pid: unknown = Array.isArray(row) ? row[1] : undefined;
      const second = cursor.next();
      second.catch(() => {});
      const running = async () => {
        const { rows } = await admin.query<{ query: string }>(
          "select query from pg_stat_activity where pid = $1 and state = 'active' and wait_event = 'PgSleep'",
          [pid],
        );
        return rows[0]?.query;
      };
      await expect.poll(running, { timeout: 5000, interval: 20 }).toBeDefined();
      // El servidor muestra el pedido entero, sin recortarle nada: la copia se cortó justo.
      const plan = fetchStatements(
        1,
        1,
        { exists: false, ms: 0 },
        activityCopy(sql, activityCopyRoom(shownBytes, 1)),
      );
      const expected = plan.statements[plan.fetch];
      expect(await running()).toBe(expected);
      expect(Buffer.byteLength(expected ?? "")).toBeGreaterThan(shownBytes - 3);
      controller.abort(new Error("cancelada por la prueba"));
      await second.catch(() => {});
      await cursor.close();
    } finally {
      await session.close();
      await stopLeftovers();
    }
  }, 40_000);
});

/** Un mensaje que el cliente le mandó al servidor: su letra y su contenido como texto. */
interface FrontendMessage {
  readonly type: string;
  readonly text: string;
}

/**
 * Un intermediario entre la sesión y el Postgres de prueba que anota cada mensaje que el cliente
 * manda. No cambia nada: solo mira lo que viaja por el cable.
 */
async function listeningProxy(target: { host: string; port: number }) {
  const messages: FrontendMessage[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((client) => {
    const upstream = createConnection(target);
    sockets.add(client).add(upstream);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    upstream.pipe(client);
    let pending = Buffer.alloc(0);
    // El primer mensaje (el saludo) no trae letra: solo su largo.
    let greeted = false;
    client.on("data", (chunk: Buffer) => {
      upstream.write(chunk);
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const header = greeted ? 5 : 4;
        if (pending.length < header) return;
        const length = pending.readUInt32BE(header - 4);
        const total = header - 4 + length;
        if (pending.length < total) return;
        if (greeted) {
          messages.push({
            type: String.fromCharCode(pending[0] ?? 0),
            text: pending.subarray(5, total).toString("utf8"),
          });
        }
        greeted = true;
        pending = pending.subarray(total);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    port: typeof address === "object" && address ? address.port : 0,
    messages,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe("el texto de quien escribe la consulta viaja solo en sentencias preparadas (revisión)", () => {
  it("ningún pedido simple lleva texto de la consulta: ni al leer por tandas, ni al rechazar lo que no es una lectura, ni al estimar", async () => {
    const proxy = await listeningProxy({
      host: String(source.config.host),
      port: Number(source.config.port),
    });
    const session = await open({ ...source.config, host: "127.0.0.1", port: proxy.port });
    try {
      const marca = "marca_por_el_cable_89";
      const read = `select g, '${marca}' as marca from generate_series(1, 3) as g`;
      const rows = await readAll(await run(session, read, [], { ...LIMITS, maxBatchRows: 1 }));
      expect(rows).toEqual([1, 2, 3].map((g) => [g, marca]));
      // Lo que no cabe en un cursor corre una sola vez, también como sentencia preparada.
      expect(classOf(await failure(run(session, `show search_path -- ${marca}`)))).toBe("syntax");
      const { estimate } = session;
      if (!estimate) throw new Error("the session has no estimate");
      await estimate.call(
        session,
        { sql: `select '${marca}' as marca`, params: [] },
        { signal: new AbortController().signal },
      );

      const carrying = proxy.messages.filter((message) => message.text.includes(marca));
      // Un pedido simple (`Q`) acepta varias sentencias. El texto de la persona solo va en el
      // mensaje que prepara una sentencia (`P`), donde el servidor no acepta más de una.
      expect(carrying.filter((message) => message.type === "Q")).toEqual([]);
      expect(new Set(carrying.map((message) => message.type))).toEqual(new Set(["P"]));
      // La copia sí viaja, y con cada tanda: quien administra la fuente la sigue viendo.
      const fetches = carrying.filter((message) => message.text.includes("fetch forward"));
      expect(fetches.length).toBeGreaterThanOrEqual(3);
      // Cada tanda es un solo pedido: fijar los ajustes, el `fetch` y leerlos van entre un cierre
      // (`S`) y el siguiente. Así no suman un viaje a la base, y entre el `fetch` y las lecturas
      // no hay un cierre: lo que leen es lo que había cuando el servidor escribió las filas.
      const requests: string[][] = [[]];
      for (const message of proxy.messages) {
        if (message.type === "S") requests.push([]);
        // El mensaje que prepara una sentencia trae su nombre (vacío) y después su texto.
        else if (message.type === "P") requests.at(-1)?.push(message.text.split("\0")[1] ?? "");
      }
      const batches = requests.filter((texts) => texts.some((text) => text.startsWith("fetch ")));
      expect(batches).toHaveLength(fetches.length);
      for (const texts of batches) {
        // Sin la copia de la consulta ni el número de cada plazo.
        const shape = texts.map((text) => text.replace(/ -- .*$/, "").replace(/= \d+$/, "= N"));
        expect(shape.filter((text) => text !== "set local transaction_timeout = N")).toEqual([
          "set local client_encoding = 'UTF8'",
          "set local extra_float_digits = '3'",
          'fetch forward 1 from "mixto_read"',
          "show client_encoding",
          "show extra_float_digits",
          "set local idle_in_transaction_session_timeout = N",
        ]);
      }
      // Y los pedidos simples que quedan son solo de la sesión.
      const simple = proxy.messages.filter((message) => message.type === "Q");
      expect(simple.length).toBeGreaterThan(0);
      for (const message of simple) {
        expect(message.text).toMatch(/^(begin read only; |set local |rollback\0$)/);
      }
    } finally {
      await session.close();
      await proxy.close();
    }
  });

  it.each([
    {
      nombre: "un salto de línea y varias sentencias",
      resto:
        "\n; rollback; set default_transaction_read_only = off; commit; delete from $T; commit; --",
    },
    {
      nombre: "un retorno de carro y varias sentencias",
      resto:
        "\r; rollback; set default_transaction_read_only = off; commit; delete from $T; commit; --",
    },
    { nombre: "un salto de línea y una sola sentencia", resto: "\ndelete from $T" },
    { nombre: "un salto de línea y un fin de transacción", resto: "\nrollback" },
  ])(
    "aunque la limpieza de la copia fallara y dejara pasar $nombre, nada de ella se ejecuta",
    async ({ resto }) => {
      const writer = source.writer;
      if (!writer) throw new Error("the source has no writer");
      // Una copia que `activityCopy` nunca armaría: con el salto que termina el comentario. Con
      // la credencial que escribe, en una transacción como la de la sesión.
      const dirty = { line: `x${resto.replace("$T", TABLE)}` };
      const client = new Client({
        host: String(writer.host),
        port: Number(writer.port),
        database: String(writer.database),
        user: String(writer.user),
        password: String(writer.password),
      });
      await client.connect();
      try {
        await client.query(beginReadOnly(60_000, { exists: false, ms: 0 }));
        await client.query(
          'declare "mixto_read" no scroll cursor for select g from generate_series(1, 3) as g',
        );
        const request = new BatchRequest(
          fetchStatements(1, 60_000, { exists: false, ms: 0 }, dirty),
        );
        const error = await failure(client.query(request).answer);
        // El servidor rechaza la sentencia del fetch como mal escrita, antes de correrla: lo único
        // que corrió son las que fijan los ajustes.
        expect(Reflect.get(Object(error), "code")).toBe("42601");
        const after = await owner.query<{ n: number }>(`select count(*)::int as n from ${TABLE}`);
        expect(after.rows[0]?.n).toBe(250);
        // La transacción de la sesión sigue ahí, abortada: nada la terminó ni abrió otra. Se
        // mira esta conexión por su número de proceso, no por su cuenta: la de un caso anterior
        // puede seguir a la vista un instante después de cerrarse.
        const state = await owner.query<{ state: string }>(
          "select state from pg_stat_activity where pid = $1",
          [Reflect.get(client, "processID")],
        );
        expect(state.rows.map((row) => row.state)).toEqual(["idle in transaction (aborted)"]);
      } finally {
        await client.end().catch(() => {});
      }
    },
  );

  it("un pedido de tanda que no llega hasta su última sentencia no se toma por una tanda", async () => {
    const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query("begin read only");
      await client.query('declare "mixto_read" no scroll cursor for select 1');
      const plan = (statements: string[], fetch: number, reads: number[]) => ({
        statements,
        fetch,
        reads,
      });
      const idle = "set local idle_in_transaction_session_timeout = 1000";
      const fetch = "fetch forward 1 from mixto_read";
      const shows = ["show client_encoding", "show extra_float_digits"];
      // Una sentencia vacía donde va el `fetch` (solo un comentario): el servidor no contesta uno.
      const empty = new BatchRequest(plan(["-- nada", ...shows, idle], 0, [1, 2]));
      expect(await client.query(empty).answer).toBeUndefined();
      // Una sentencia que no es un `fetch` donde va el `fetch`.
      const other = new BatchRequest(plan(["select 1", ...shows, idle], 0, [1, 2]));
      expect(await client.query(other).answer).toBeUndefined();
      // El `fetch` sin la lectura de sus ajustes: nada dice con qué salieron las filas, así que no
      // es un lote. Tampoco lo es si falta una sola de las lecturas (la primera o la última), ni
      // si una lectura no contesta un valor, ni si lo contesta algo que no es un `show`.
      const unread = new BatchRequest(plan([fetch, idle, idle, idle], 0, [1, 2]));
      expect(await client.query(unread).answer).toBeUndefined();
      const firstUnread = new BatchRequest(plan([fetch, idle, shows[1] ?? "", idle], 0, [1, 2]));
      expect(await client.query(firstUnread).answer).toBeUndefined();
      const lastUnread = new BatchRequest(plan([fetch, shows[0] ?? "", idle, idle], 0, [1, 2]));
      expect(await client.query(lastUnread).answer).toBeUndefined();
      const unasked = new BatchRequest(
        plan([fetch, shows[0] ?? "", "select '3' where false", idle], 0, [1, 2]),
      );
      expect(await client.query(unasked).answer).toBeUndefined();
      const notShown = new BatchRequest(
        plan([fetch, shows[0] ?? "", "select '3'", idle], 0, [1, 2]),
      );
      expect(await client.query(notShown).answer).toBeUndefined();
      // Las filas de una lectura no se toman por filas del `fetch`, ni las de una por las de otra.
      await client.query('close "mixto_read"');
      await client.query('declare "mixto_read" no scroll cursor for select 1');
      const apart = await client.query(new BatchRequest(plan([fetch, ...shows, idle], 0, [1, 2])))
        .answer;
      expect(apart?.rows).toEqual([["1"]]);
      // Esta conexión no fijó nada: lee lo que trae el servidor de la prueba.
      const digits = await client.query<{ extra_float_digits: string }>("show extra_float_digits");
      expect(apart?.settings).toEqual(["UTF8", digits.rows[0]?.extra_float_digits]);
      // El pedido bien armado sí entrega, con la codificación que leyó, y deja fijado el plazo
      // ocioso con que termina. Los de arriba ya leyeron la fila del cursor: se abre otro.
      await client.query('close "mixto_read"');
      await client.query('declare "mixto_read" no scroll cursor for select 1');
      const good = new BatchRequest(
        fetchStatements(5, 1234, { exists: false, ms: 0 }, activityCopy("select 1", 100)),
      );
      const fetched = await client.query(good).answer;
      expect(fetched?.rows).toEqual([["1"]]);
      // Lo que leyó de cada ajuste, en el orden de `PINNED_SETTINGS`: el pedido los fijó antes.
      expect(fetched?.settings).toEqual(["UTF8", "3"]);
      expect(fetched?.fields.map((field) => field.name)).toEqual(["?column?"]);
      const idleNow = await client.query<{ plazo: string }>(
        "select current_setting('idle_in_transaction_session_timeout') as plazo",
      );
      expect(idleNow.rows[0]?.plazo).toBe("1234ms");
      // Una sentencia que falla corta el pedido: sale su error y las que siguen no corren.
      const failing = new BatchRequest(
        plan(['fetch forward 1 from "no_existe"', ...shows], 0, [1, 2]),
      );
      expect(Reflect.get(Object(await failure(client.query(failing).answer)), "code")).toBe(
        "34000",
      );
      await client.query("rollback");
      expect((await client.query("select 2 as dos")).rows).toEqual([{ dos: 2 }]);
    } finally {
      await client.end().catch(() => {});
    }
  });
});

/**
 * Un servidor que saluda como Postgres (acepta la conexión sin pedir clave) y corta apenas le
 * llega la primera consulta: la que la sesión hace al abrir para leer los ajustes de la fuente.
 */
async function serverThatDropsTheFirstQuery() {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    let greeted = false;
    socket.on("data", () => {
      if (greeted) {
        socket.destroy();
        return;
      }
      greeted = true;
      const accepted = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);
      const backendKey = Buffer.from([0x4b, 0, 0, 0, 12, 0, 0, 0, 1, 0, 0, 0, 2]);
      const ready = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]);
      socket.write(Buffer.concat([accepted, backendKey, ready]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    port: typeof address === "object" && address ? address.port : 0,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe("cuando la fuente corta mientras se abre la sesión (revisión)", () => {
  it("abrir falla como fuente no disponible, y nada salta fuera del llamado", async () => {
    // Un error que salta fuera de todo llamado tumba el proceso entero: aquí se anota.
    const outside: unknown[] = [];
    const note = (error: unknown) => outside.push(error);
    process.on("uncaughtException", note);
    const fake = await serverThatDropsTheFirstQuery();
    try {
      const error = await failure(open({ ...source.config, host: "127.0.0.1", port: fake.port }));
      expect(classOf(error)).toBe("unavailable");
      // El aviso de la conexión caída llega después, por su cuenta.
      await pause(100);
      expect(outside).toEqual([]);
    } finally {
      process.off("uncaughtException", note);
      await fake.close();
    }
  });
});

describe("lo que no es una lectura de filas", () => {
  it("una copia hacia afuera se rechaza como consulta, sin tumbar el proceso", async () => {
    const session = await open();
    const error = await failure(run(session, `copy (select * from ${TABLE}) to stdout`));
    expect(classOf(error)).toBe("syntax");
    // La copia solo se corta soltando la conexión: esta sesión ya no sirve, y otra nueva sí.
    expect(classOf(await failure(run(session, "select 1")))).toBe("unavailable");
    await session.close();
    const again = await open();
    expect(await readAll(await run(again, "select 8 as ocho"))).toEqual([[8]]);
    await again.close();
  });

  it("una copia hacia adentro es una escritura: la sesión de solo lectura la rechaza", async () => {
    const writer = source.writer;
    if (!writer) throw new Error("the source has no writer");
    const session = await open(writer);
    const error = await failure(run(session, `copy ${TABLE} from stdin`));
    expect(classOf(error)).toBe("permission");
    expect(await readAll(await run(session, `select count(*)::int as n from ${TABLE}`))).toEqual([
      [250],
    ]);
    await session.close();
  });

  it("un cambio de ajustes de la sesión no llega al llamado siguiente", async () => {
    const session = await open();
    const show = "select current_setting('search_path') as search_path";
    const before = await readAll(await run(session, show));
    // `set` no es una lectura: no cabe en un cursor y se rechaza. Igual no deja nada.
    expect(classOf(await failure(run(session, `set search_path = "${CONFORMANCE_SCHEMA}"`)))).toBe(
      "syntax",
    );
    await readAll(await run(session, "select set_config('search_path', 'pg_catalog', false)"));
    expect(await readAll(await run(session, show))).toEqual(before);
    await session.close();
  });

  it("lo que no es una lectura corre una sola vez, no entrega filas y no deja nada", async () => {
    const session = await open();
    for (const sql of [
      "show search_path",
      "explain select 1",
      "set statement_timeout = 0",
      "do $$ begin perform 1; end $$",
      "listen canal",
      "commit",
      // Un cursor con el nombre del de la sesión: corre en su propia transacción y se deshace.
      'declare "mixto_read" cursor with hold for select 1',
      `select * into "${CONFORMANCE_SCHEMA}"."copia" from ${TABLE}`,
    ]) {
      const error = await failure(run(session, sql));
      // Un `select … into` crea una tabla: el servidor lo rechaza como escritura.
      expect(classOf(error), sql).toBe(sql.includes(" into ") ? "permission" : "syntax");
      expect(await readAll(await run(session, "select 7 as siete")), sql).toEqual([[7]]);
    }
    await session.close();
  });

  it("una sentencia preparada en un llamado no corre por lotes en el siguiente", async () => {
    const session = await open();
    const name = "mixto_prueba_89";
    // `prepare` no es una lectura, pero corre una vez para que el servidor lo diga, y lo que
    // prepara queda en la sesión (ADR 0026, "Lo que cuesta").
    const prepared = await failure(
      run(
        session,
        `prepare ${name} as select set_config('statement_timeout', '0', true), pg_backend_pid(),
           case when g > 1 then pg_sleep(30) end from generate_series(1, 3) as g`,
      ),
    );
    expect(classOf(prepared)).toBe("syntax");
    const started = Date.now();
    const error = await failure(
      run(session, `execute ${name}`, [], { maxRows: 10, maxBatchRows: 1, timeoutMs: 1500 }),
    );
    // Corre una sola vez, dentro del plazo que fijó la sesión: la consulta no logra quitárselo.
    expect(classOf(error)).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(5000);
    expect(await source.activeWork?.()).toBe(0);
    await session.close();
  }, 40_000);
});

describe("la sesión", () => {
  it("un resultado que falla a medio camino se puede cerrar más tarde, y la sesión sigue", async () => {
    const session = await open();
    const cursor = await run(
      session,
      "select 1 / (10 - i) as x from generate_series(1, 100) as i",
      [],
      { ...LIMITS, maxBatchRows: 5 },
    );
    expect(await cursor.next()).toHaveLength(5);
    expect(classOf(await failure(cursor.next()))).toBe("syntax");
    // Quien lee hace otras cosas antes de cerrar: para entonces el servidor ya terminó.
    await pause(150);
    const started = Date.now();
    await cursor.close();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await readAll(await run(session, "select 9 as nueve"))).toEqual([[9]]);
    await session.close();
  });

  it("cerrar la sesión con un llamado en curso lo termina pronto", async () => {
    const session = await open();
    const pending = failure(run(session, "select pg_sleep(30)"));
    await pause(200);
    const started = Date.now();
    await session.close();
    expect(classOf(await pending)).toBe("unavailable");
    expect(Date.now() - started).toBeLessThan(1000);
    await stopLeftovers();
  });

  it("atiende un llamado a la vez: con un resultado abierto, otro llamado se rechaza", async () => {
    const session = await open();
    const first = await run(session, `select * from ${TABLE}`);
    const error = await failure(run(session, "select 1"));
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).message).toContain("busy");
    await first.close();
    expect(await readAll(await run(session, "select 4 as cuatro"))).toEqual([[4]]);
    await session.close();
  });

  it("cerrar la sesión con un resultado abierto lo suelta y no deja nada en el servidor", async () => {
    const session = await open();
    const cursor = await run(session, `select * from ${TABLE}`, [], { ...LIMITS, maxBatchRows: 5 });
    await cursor.next();
    await session.close();
    await session.close();
    expect(await source.activeWork?.()).toBe(0);
    expect(await failure(run(session, "select 1"))).toBeInstanceOf(AppError);
  });

  it("entrega a lo más maxRows filas y suelta el cursor del servidor", async () => {
    const session = await open();
    const cursor = await run(session, `select * from ${TABLE} order by id`, [], {
      ...LIMITS,
      maxRows: 12,
      maxBatchRows: 5,
    });
    const batches: number[] = [];
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      batches.push(batch.length);
    }
    await cursor.close();
    expect(batches).toEqual([5, 5, 2]);
    expect(await readAll(await run(session, "select 5 as cinco"))).toEqual([[5]]);
    await session.close();
  });

  it("un resultado sin filas igual dice sus columnas", async () => {
    const session = await open();
    const cursor = await run(session, `select id, etiqueta from ${TABLE} where id < 0`);
    expect(cursor.columns.map((c) => [c.name, c.type])).toEqual([
      ["id", "integer"],
      ["etiqueta", "text"],
    ]);
    expect(await cursor.next()).toBeNull();
    await cursor.close();
    await session.close();
  });

  it("el cierre de una sesión de otro llamado no afecta a una sesión abierta aparte", async () => {
    const [one, two] = await Promise.all([open(), open()]);
    await one.close();
    expect(await readAll(await run(two, "select 6 as seis"))).toEqual([[6]]);
    await two.close();
  });
});

describe("tipos que el contrato no tiene", () => {
  it("entrega como texto lo que no tiene tipo común, y como nulo lo que no se puede representar", async () => {
    const session = await open();
    const cursor = await run(
      session,
      `select '5b0a5d8c-0000-4000-8000-000000000000'::uuid as identificador,
              array[1, 2]::int[] as lista,
              interval '1 day 2 hours' as duracion,
              'infinity'::timestamp as sin_fin,
              'NaN'::float8 as no_numero,
              '\\x00ff'::bytea as bytes,
              10::int2 as chico,
              12.50::numeric(10, 2) as dinero`,
    );
    expect(cursor.columns.map((c) => c.type)).toEqual([
      "text",
      "text",
      "text",
      "datetime",
      "float",
      "binary",
      "integer",
      "decimal",
    ]);
    const [row] = await readAll(cursor);
    expect(row).toEqual([
      "5b0a5d8c-0000-4000-8000-000000000000",
      "{1,2}",
      "1 day 02:00:00",
      null,
      null,
      "AP8=",
      10,
      "12.50",
    ]);
    await session.close();
  });
});

describe("catálogo", () => {
  it("lista tablas y vistas con sus columnas, el tipo de la fuente y si admiten nulos", async () => {
    const session = await open();
    const { introspect } = session;
    if (!introspect) throw new Error("the session has no introspect");
    const catalog = await introspect.call(
      session,
      { maxResources: 100 },
      { signal: new AbortController().signal },
    );
    const largo = catalog.resources.find((r) => r.path.join(".") === `${CONFORMANCE_SCHEMA}.largo`);
    expect(largo?.kind).toBe("table");
    expect(largo?.columns).toEqual([
      { name: "id", type: "integer", sourceType: "bigint", nullable: true },
      { name: "etiqueta", type: "text", sourceType: "text", nullable: true },
    ]);
    expect(catalog.truncated).toBe(false);
    // Ni el catálogo del sistema ni el esquema de información.
    expect(catalog.resources.some((r) => r.path[0] === "pg_catalog")).toBe(false);
    expect(catalog.resources.some((r) => r.path[0] === "information_schema")).toBe(false);
    await session.close();
  });

  it("una credencial sin permiso no ve lo que no puede leer", async () => {
    const config = source.noReadPermission;
    if (!config) throw new Error("the source has no account without permission");
    const session = await open(config);
    const { introspect } = session;
    if (!introspect) throw new Error("the session has no introspect");
    const catalog = await introspect.call(
      session,
      { maxResources: 100 },
      { signal: new AbortController().signal },
    );
    expect(catalog.resources).toEqual([]);
    await session.close();
  });
});

describe("permiso dado columna por columna", () => {
  const account = () => `${reader()}_col`;

  beforeAll(async () => {
    const schema = `"${CONFORMANCE_SCHEMA}"`;
    await owner.query(
      `create table ${schema}."reservada" (id bigint, publico text, sueldo numeric)`,
    );
    await owner.query(`insert into ${schema}."reservada" values (1, 'uno', 10.5)`);
    await admin.query(
      `create role "${account()}" login password '${String(source.config.password)}'`,
    );
    await owner.query(`grant usage on schema ${schema} to "${account()}"`);
    await owner.query(`grant select (id, publico) on ${schema}."reservada" to "${account()}"`);
  });

  afterAll(async () => {
    await owner.query(`drop owned by "${account()}"`);
    await admin.query(`drop role "${account()}"`);
  });

  it("la prueba de conexión dice que puede leer", async () => {
    const report = await connector.test({ ...source.config, user: account() }, contextOf());
    expect(report.ok).toBe(true);
    expect(report.steps.find((step) => step.step === "read")?.status).toBe("passed");
    expect(report.writeAccess).toBe("not_detected");
  });

  it.each(["insert", "update"])(
    "with %s on a single column, it says it can write",
    async (verb) => {
      const table = `"${CONFORMANCE_SCHEMA}"."reservada"`;
      await owner.query(`grant ${verb} (publico) on ${table} to "${account()}"`);
      try {
        const report = await connector.test({ ...source.config, user: account() }, contextOf());
        expect(report.writeAccess).toBe("detected");
      } finally {
        await owner.query(`revoke ${verb} (publico) on ${table} from "${account()}"`);
      }
    },
  );

  it("el catálogo lista la tabla con las columnas que puede leer, y esas se leen", async () => {
    const session = await open({ ...source.config, user: account() });
    const { introspect } = session;
    if (!introspect) throw new Error("the session has no introspect");
    const catalog = await introspect.call(
      session,
      { maxResources: 100 },
      { signal: new AbortController().signal },
    );
    expect(catalog.resources.map((r) => r.path.join("."))).toEqual([
      `${CONFORMANCE_SCHEMA}.reservada`,
    ]);
    expect(catalog.resources[0]?.columns?.map((column) => column.name)).toEqual(["id", "publico"]);
    const table = `"${CONFORMANCE_SCHEMA}"."reservada"`;
    expect(await readAll(await run(session, `select id, publico from ${table}`))).toEqual([
      [1, "uno"],
    ]);
    expect(classOf(await failure(run(session, `select sueldo from ${table}`)))).toBe("permission");
    await session.close();
  });
});

describe("estimar", () => {
  it("no corre más de una sentencia: no puede salir de la transacción de solo lectura", async () => {
    const writer = source.writer;
    if (!writer) throw new Error("the source has no writer");
    const session = await open(writer);
    const { estimate } = session;
    if (!estimate) throw new Error("the session has no estimate");
    // Termina la transacción de la sesión, apaga el solo lectura y borra en una transacción nueva.
    const sql = `select 1; rollback; set default_transaction_read_only = off; commit; delete from ${TABLE}; commit`;
    const error = await failure(
      estimate.call(session, { sql, params: [] }, { signal: new AbortController().signal }),
    );
    expect(classOf(error)).toBe("syntax");
    await session.close();
    const check = await open();
    expect(await readAll(await run(check, `select count(*)::int as n from ${TABLE}`))).toEqual([
      [250],
    ]);
    await check.close();
  });

  it("dice cuántas filas y cuántos bytes calcula el plan, sin ejecutar", async () => {
    const session = await open();
    const { estimate } = session;
    if (!estimate) throw new Error("the session has no estimate");
    const result = await estimate.call(
      session,
      {
        sql: `select * from ${TABLE} where id > $1`,
        params: [{ name: "p1", type: "integer", value: 10 }],
      },
      { signal: new AbortController().signal },
    );
    expect(result.rows).toBeGreaterThan(0);
    expect(result.bytesRead).toBeGreaterThan(0);
    await session.close();
  });
});

describe("la prueba de conexión", () => {
  const stepsOf = (report: Awaited<ReturnType<AnyConnector["test"]>>) =>
    report.steps.map((step) => `${step.step}:${step.status}`);

  it("recorre los pasos, dice la versión y si la credencial puede escribir", async () => {
    const report = await connector.test(source.config, contextOf());
    expect(stepsOf(report)).toEqual([
      "resolve:passed",
      "connect:passed",
      "authenticate:passed",
      "read:passed",
      "write_check:passed",
    ]);
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("not_detected");
    expect(report.sourceVersion).toMatch(/^PostgreSQL \d+/);
  });

  it("una base que no existe falla en la autenticación, como un problema de configuración", async () => {
    const report = await connector.test(
      { ...source.config, database: "no_existe_ninguna" },
      contextOf(),
    );
    expect(report.ok).toBe(false);
    const failed = report.steps.find((step) => step.status === "failed");
    expect(failed?.step).toBe("authenticate");
    expect(failed?.error?.errorClass).toBe("configuration");
  });

  it("si el servidor contesta y no deja entrar, se llegó hasta presentar la credencial", async () => {
    await admin.query(`revoke connect on database "${database()}" from public`);
    try {
      const report = await connector.test(source.config, contextOf());
      expect(stepsOf(report)).toEqual(["resolve:passed", "connect:passed", "authenticate:failed"]);
      const failed = report.steps.find((step) => step.status === "failed");
      expect(failed?.error?.errorClass).toBe("permission");
    } finally {
      await admin.query(`grant connect on database "${database()}" to public`);
    }
  });

  it("cifrar y verificar contra un nombre que el certificado no tiene falla en la conexión", async () => {
    // Con dirección numérica el nombre del certificado no puede calzar; y si el servidor no
    // sabe cifrar, tampoco. En los dos casos es un problema de configuración, no un salto.
    const report = await connector.test(
      { ...source.config, host: "127.0.0.1", sslMode: "verify-full" },
      contextOf(),
    );
    const failed = report.steps.find((step) => step.status === "failed");
    expect(failed?.step).toBe("connect");
    expect(failed?.error?.errorClass).toBe("configuration");
  });

  it("sin cifrar entra aunque el servidor sepa cifrar", async () => {
    const report = await connector.test({ ...source.config, sslMode: "disable" }, contextOf());
    expect(report.ok).toBe(true);
  });

  it("el cifrado verificado es el valor por defecto del formulario", () => {
    const field = POSTGRES_MANIFEST.config.fields.find((f) => f.key === "sslMode");
    expect(field && "default" in field ? field.default : undefined).toBe("verify-full");
  });

  it("sale a la red solo por la puerta del contexto: un destino que la puerta no permite no se prueba", async () => {
    const strict = networkPolicyFrom({ privateNetworks: "deny", blocked: [] });
    if (!strict.ok) throw new Error("the policy did not build");
    const network = createGuardedNetwork({ policy: strict.policy });
    const report = await connector.test(source.config, contextOf({ network }));
    const failed = report.steps.find((step) => step.status === "failed");
    expect(failed?.step).toBe("resolve");
    expect(failed?.error?.errorClass).toBe("configuration");
    const error = await failure(open(source.config, contextOf({ network })));
    expect(classOf(error)).toBe("configuration");
  });

  it("una contraseña equivocada no aparece en ningún lugar del diagnóstico", async () => {
    const { wrongCredential } = source;
    if (wrongCredential === undefined)
      throw new Error("the Postgres harness has a wrong credential");
    const report = await connector.test(wrongCredential, contextOf());
    const password = String(wrongCredential.password);
    expect(JSON.stringify(report)).not.toContain(password);
    const failed = report.steps.find((step) => step.status === "failed");
    expect(failed?.step).toBe("authenticate");
    expect(failed?.error?.errorClass).toBe("authentication");
  });
});

describe("un conector nuevo cada vez", () => {
  it("createPostgresConnector devuelve un conector con el manifiesto declarado", () => {
    const fresh = createPostgresConnector();
    expect(fresh.manifest).toEqual(POSTGRES_MANIFEST);
    expect(fresh.manifest.capabilities).toEqual([
      "catalog",
      "estimate",
      "cancel",
      "streaming",
      "read_only_session",
    ]);
  });
});
