/**
 * The Postgres connector against a real server: what the conformance suite does not look at or
 * looks at only in passing. Each test file creates its database with the same helper the suite uses
 * (`postgresHarness`) and deletes it on finishing.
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
/** Whoever administers the test server: accounts and permissions on the database. */
let admin: Client;
/** The same account, inside the test database: tables and permissions on them. */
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
 * Cuts in the server what a test left running when it released its connection without being able to
 * cut the query: the server does not find out until it finishes, and the other tests count the work
 * in progress.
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
      // Row locks: the read-only transaction rejects all of them, also inside a subquery or a
      // `with` (second defense of the read-only filter).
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
      // A valid read: what is in the following lines goes inside a block comment. If the comment in
      // which the copy travels with each batch ended at a line break, the second line would be
      // statements that leave read only and drop the table.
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
        // First the table, looked at by the owner account: nothing was deleted.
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
   * The seven encodings only whoever connects can use: in them, the second byte of a character can fall in
   * the ASCII range. Each batch request fixes UTF-8 before the `fetch`, so the server reads the copy in
   * UTF-8; the query changed the encoding, and the batch fails with an error. With the credential that
   * writes, what the copy says is never executed.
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
      // The first row changes the encoding, and the text goes before the line that would leave read
      // only and at the end of the copy, which is the end of the request.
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
        // Never a short read without error, and never a misread text: the batch fails.
        expect(error).toBeInstanceOf(SourceError);
        expect(classOf(error)).toBe("syntax");
        // The session keeps working, and in UTF-8. The text written in the query is the witness: the
        // server reads it on declaring the cursor with the session's encoding, and with another it
        // would come out different.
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
    // The server released the work and the session keeps working.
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
 * Each test of this block has a 40 s deadline (ADR 0042): without the fix, the query sleeps 30 s in
 * the source, and the failure has to show as a check that is not met, not as the test's deadline.
 * With the fix, each one takes what its 1.5 s deadline does.
 */
describe("lo que una consulta no puede quitarse", () => {
  /** The deadline of these tests, and what is given extra for the machine's load. */
  const PLAZO_MS = 1500;
  const MARGEN_MS = 3500;
  const LIMITES: ExecutionLimits = { maxRows: 10, maxBatchRows: 1, timeoutMs: PLAZO_MS };

  /** What the server says of a process: its state, or `gone` if it no longer exists. */
  async function stateOf(pid: unknown): Promise<string> {
    const { rows } = await admin.query<{ state: string | null }>(
      "select state from pg_stat_activity where pid = $1",
      [pid],
    );
    return rows.length === 0 ? "gone" : (rows[0]?.state ?? "unknown");
  }
  /**
   * Is the query sleeping in the server, in its `pg_sleep`? It is what is waited for before
   * cancelling or closing: that the batch is already running there, without counting on how long it
   * takes to arrive.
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
  /** Is the query still running, or its transaction open, in the server? */
  const holding = async (pid: unknown) => {
    const state = await stateOf(pid);
    return state === "active" || state.startsWith("idle in transaction");
  };

  /**
   * A query that changes something with `set_config(…, true)` in its first row and, from the
   * second, stays sleeping. Each row is a batch (`maxBatchRows: 1`).
   */
  const sleepsAfter = (changes: string) =>
    `select ${changes}, pg_backend_pid() as pid, case when g > 1 then pg_sleep(30) end as pausa
     from generate_series(1, 3) as g`;

  const pidOf = (batch: readonly unknown[] | null): unknown => {
    const row = batch?.[0];
    return Array.isArray(row) ? row.at(-2) : undefined;
  };

  /** A role the reader is a member of, to change role from the query. */
  const otherRole = () => `${reader()}_otro`;
  // The `transaction_timeout` tests (version 17 or later) are in
  // `postgres.transaction-timeout.test.ts`, against a Postgres 17.
  beforeAll(async () => {
    await admin.query(`create role "${otherRole()}" nologin`);
    await admin.query(`grant "${otherRole()}" to "${reader()}"`);
  });
  afterAll(async () => {
    await admin.query(`drop role if exists "${otherRole()}"`);
  });

  /**
   * The query changes something in its first batch and sleeps in the second: it is cut with the
   * deadline.
   */
  async function expectCutInNextBatch(changes: string): Promise<void> {
    const session = await open();
    try {
      const cursor = await run(session, sleepsAfter(changes), [], LIMITES);
      const pid = pidOf(await cursor.next());
      expect(typeof pid).toBe("number");
      const started = Date.now();
      expect(classOf(await failure(cursor.next()))).toBe("timeout");
      expect(Date.now() - started).toBeLessThan(PLAZO_MS + MARGEN_MS);
      // The server state, not only the clock: the query no longer runs there, and its transaction
      // was already rolled back, without waiting for whoever reads to close.
      expect(await stateOf(pid)).toBe("idle");
      await cursor.close();
      expect(await readAll(await run(session, "select 1 as uno"))).toEqual([[1]]);
    } finally {
      await session.close();
      await stopLeftovers();
    }
  }

  /**
   * The query changes something in each row and whoever reads keeps two batches and does not come
   * back: the server has to close the transaction with the deadline.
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
      // It no longer waits for the lock: the transaction was rolled back.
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
      // What cut was the source's lock deadline, not the session's (one minute).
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
      // `idle_session_timeout` only counts outside a transaction, and each call ends by rolling
      // back its own: the server discards the change, the whole-session one too.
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
    /** What the source is running now with that mark in the text. */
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
      // What is running is the second batch, and the query is seen from its beginning.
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
      // With a single connection allowed, the one that cuts does not get in: the session releases
      // its own.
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
    // With a single connection allowed, the one that cuts does not get in.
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
  /** A server without `transaction_timeout` (before version 17). */
  const SIN_PLAZO_DE_TRANSACCION = { exists: false, ms: 0 };

  it("un plazo más largo que el que el servidor acepta se recorta, y la consulta corre", async () => {
    expect(beginReadOnly(1e12, SIN_PLAZO_DE_TRANSACCION)).toContain(
      "statement_timeout = 2147483647;",
    );
    expect(beginReadOnly(Number.POSITIVE_INFINITY, SIN_PLAZO_DE_TRANSACCION)).toContain(
      "statement_timeout = 2147483647;",
    );
    expect(beginReadOnly(0.4, SIN_PLAZO_DE_TRANSACCION)).toContain("statement_timeout = 1;");
    // Without a time, or without a number, the deadline stays at the minimum: a call never runs
    // without it.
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
    // An infinite deadline is not a limit: the contract rejects it before it reaches the connector
    // (ADR 0106). The connector's own trim (`beginReadOnly`, above) stays just the same.
    await expect(
      run(session, "select 1 as uno", [], { ...LIMITS, timeoutMs: Number.POSITIVE_INFINITY }),
    ).rejects.toMatchObject({
      code: "internal",
      details: {
        reason: "invalid_limits",
        problems: [{ limit: "timeoutMs", problem: "infinite" }],
      },
    });
    // The session keeps working after the rejection.
    expect(await readAll(await run(session, "select 2 as dos"))).toEqual([[2]]);
    await session.close();
  });

  it("transaction_timeout se desarma solo donde el servidor lo tiene, y antes que los otros plazos", () => {
    expect(beginReadOnly(1500, SIN_PLAZO_DE_TRANSACCION)).not.toContain("transaction_timeout");
    const begin = beginReadOnly(1500, { exists: true, ms: 700 });
    expect(begin).toContain("set local transaction_timeout = 0;");
    // While it is worth more than 0, the server may not build the other two.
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
    // 96 bytes hold 48 two-byte letters, or one one-byte and 23 four-byte ones.
    expect(activityCopy("ñ".repeat(100), 96).line).toBe("ñ".repeat(48));
    expect(activityCopy(`a${"😀".repeat(30)}`, 96).line).toBe(`a${"😀".repeat(23)}`);
    expect(activityCopy("select 1", 0).line).toBe("");
  });

  it("la copia va al final del fetch, y el fetch con ella cabe en lo que muestra el servidor", () => {
    // From what the server shows is subtracted what the session writes before the copy and the end
    // of the text.
    const head = 'fetch forward 1000 from "mixto_read" -- ';
    expect(activityCopyRoom(100, 1000)).toBe(100 - 1 - head.length);
    expect(activityCopyRoom(10, 1000)).toBe(0);
    const copy = activityCopy("a".repeat(100), activityCopyRoom(100, 1000));
    const plan = fetchStatements(1000, 1500, { exists: true, ms: 0 }, copy);
    // The session writes nothing after the person's text, neither in that statement nor in another.
    expect(plan.statements).toEqual([
      "set local client_encoding = 'UTF8'",
      "set local extra_float_digits = '3'",
      `${head}${copy.line}`,
      "show client_encoding",
      "show extra_float_digits",
      "set local transaction_timeout = 0",
      "set local idle_in_transaction_session_timeout = 1500",
    ]);
    // The settings are fixed before the fetch and read right after, with nothing else in between:
    // neither between the fixings and the fetch, nor between the fetch and the reads.
    expect(PINNED_SETTINGS.map((setting) => setting.name)).toEqual([
      "client_encoding",
      "extra_float_digits",
    ]);
    expect(plan.fetch).toBe(2);
    expect(plan.reads).toEqual([plan.fetch + 1, plan.fetch + 2]);
    // 99 bytes and the end of the text: just what the server shows.
    expect(Buffer.byteLength(plan.statements[plan.fetch] ?? "")).toBe(99);
    // A batch smaller than the cap takes less: it fits too.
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
      // The server shows the whole request, without trimming anything: the copy was cut just right.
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

/** A message the client sent to the server: its letter and its content as text. */
interface FrontendMessage {
  readonly type: string;
  readonly text: string;
}

/**
 * A middleman between the session and the test Postgres that notes each message the client sends.
 * It changes nothing: it only looks at what travels on the wire.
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
    // The first message (the greeting) brings no letter: only its length.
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
      // What does not fit in a cursor runs only once, also as a prepared statement.
      expect(classOf(await failure(run(session, `show search_path -- ${marca}`)))).toBe("syntax");
      const { estimate } = session;
      if (!estimate) throw new Error("the session has no estimate");
      await estimate.call(
        session,
        { sql: `select '${marca}' as marca`, params: [] },
        { signal: new AbortController().signal },
      );

      const carrying = proxy.messages.filter((message) => message.text.includes(marca));
      // A simple request (`Q`) accepts several statements. The person's text only goes in the
      // message that prepares a statement (`P`), where the server does not accept more than one.
      expect(carrying.filter((message) => message.type === "Q")).toEqual([]);
      expect(new Set(carrying.map((message) => message.type))).toEqual(new Set(["P"]));
      // The copy does travel, and with each batch: whoever administers the source keeps seeing it.
      const fetches = carrying.filter((message) => message.text.includes("fetch forward"));
      expect(fetches.length).toBeGreaterThanOrEqual(3);
      // Each batch is a single request: fixing the settings, the `fetch` and reading them go
      // between one close (`S`) and the next. That way they do not add a trip to the database, and
      // between the `fetch` and the reads there is no close: what they read is what there was when
      // the server wrote the rows.
      const requests: string[][] = [[]];
      for (const message of proxy.messages) {
        if (message.type === "S") requests.push([]);
        // The message that prepares a statement brings its name (empty) and then its text.
        else if (message.type === "P") requests.at(-1)?.push(message.text.split("\0")[1] ?? "");
      }
      const batches = requests.filter((texts) => texts.some((text) => text.startsWith("fetch ")));
      expect(batches).toHaveLength(fetches.length);
      for (const texts of batches) {
        // Without the query copy or the number of each deadline.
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
      // And the simple requests that remain are only the session's.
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
      // A copy `activityCopy` would never build: with the line break that ends the comment. With
      // the credential that writes, in a transaction like the session's.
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
        // The server rejects the fetch statement as badly written, before running it: the only
        // thing that ran are those that fix the settings.
        expect(Reflect.get(Object(error), "code")).toBe("42601");
        const after = await owner.query<{ n: number }>(`select count(*)::int as n from ${TABLE}`);
        expect(after.rows[0]?.n).toBe(250);
        // The session's transaction is still there, aborted: nothing ended it or opened another.
        // This connection is looked at by its process number, not by its account: that of a
        // previous case can stay in view an instant after closing.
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
      // An empty statement where the `fetch` goes (only a comment): the server does not answer one.
      const empty = new BatchRequest(plan(["-- nada", ...shows, idle], 0, [1, 2]));
      expect(await client.query(empty).answer).toBeUndefined();
      // A statement that is not a `fetch` where the `fetch` goes.
      const other = new BatchRequest(plan(["select 1", ...shows, idle], 0, [1, 2]));
      expect(await client.query(other).answer).toBeUndefined();
      // The `fetch` without the read of its settings: nothing says with what the rows came out, so
      // it is not a batch. Nor is it if only one of the reads is missing (the first or the last),
      // or if a read does not answer a value, or if something that is not a `show` answers it.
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
      // The rows of a read are not taken for rows of the `fetch`, nor those of one for those of
      // another.
      await client.query('close "mixto_read"');
      await client.query('declare "mixto_read" no scroll cursor for select 1');
      const apart = await client.query(new BatchRequest(plan([fetch, ...shows, idle], 0, [1, 2])))
        .answer;
      expect(apart?.rows).toEqual([["1"]]);
      // This connection fixed nothing: it reads what the test server brings.
      const digits = await client.query<{ extra_float_digits: string }>("show extra_float_digits");
      expect(apart?.settings).toEqual(["UTF8", digits.rows[0]?.extra_float_digits]);
      // The well-built request does deliver, with the encoding it read, and leaves fixed the idle
      // deadline it ends with. Those above already read the cursor's row: another is opened.
      await client.query('close "mixto_read"');
      await client.query('declare "mixto_read" no scroll cursor for select 1');
      const good = new BatchRequest(
        fetchStatements(5, 1234, { exists: false, ms: 0 }, activityCopy("select 1", 100)),
      );
      const fetched = await client.query(good).answer;
      expect(fetched?.rows).toEqual([["1"]]);
      // What it read of each setting, in the order of `PINNED_SETTINGS`: the request fixed them
      // before.
      expect(fetched?.settings).toEqual(["UTF8", "3"]);
      expect(fetched?.fields.map((field) => field.name)).toEqual(["?column?"]);
      const idleNow = await client.query<{ plazo: string }>(
        "select current_setting('idle_in_transaction_session_timeout') as plazo",
      );
      expect(idleNow.rows[0]?.plazo).toBe("1234ms");
      // A statement that fails cuts the request: its error comes out and the following ones do not
      // run.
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
 * A server that greets like Postgres (accepts the connection without asking for a password) and
 * cuts as soon as the first query arrives: the one the session makes on opening to read the source
 * settings.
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
    // An error thrown outside every call takes down the whole process: here it is noted.
    const outside: unknown[] = [];
    const note = (error: unknown) => outside.push(error);
    process.on("uncaughtException", note);
    const fake = await serverThatDropsTheFirstQuery();
    try {
      const error = await failure(open({ ...source.config, host: "127.0.0.1", port: fake.port }));
      expect(classOf(error)).toBe("unavailable");
      // The notice of the dropped connection arrives later, on its own.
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
    // The copy is only cut by releasing the connection: this session no longer serves, and a new
    // one does.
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
    // `set` is not a read: it does not fit in a cursor and is rejected. It still leaves nothing.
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
      // A cursor with the name of the session's: it runs in its own transaction and is rolled back.
      'declare "mixto_read" cursor with hold for select 1',
      `select * into "${CONFORMANCE_SCHEMA}"."copia" from ${TABLE}`,
    ]) {
      const error = await failure(run(session, sql));
      // A `select … into` creates a table: the server rejects it as a write.
      expect(classOf(error), sql).toBe(sql.includes(" into ") ? "permission" : "syntax");
      expect(await readAll(await run(session, "select 7 as siete")), sql).toEqual([[7]]);
    }
    await session.close();
  });

  it("una sentencia preparada en un llamado no corre por lotes en el siguiente", async () => {
    const session = await open();
    const name = "mixto_prueba_89";
    // `prepare` is not a read, but it runs once so the server says so, and what it prepares stays
    // in the session (ADR 0026, "Lo que cuesta").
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
    // It runs only once, within the deadline the session fixed: the query does not manage to remove
    // it.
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
    // Whoever reads does other things before closing: by then the server has already finished.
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
    // Neither the system catalog nor the information schema.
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
    // It ends the session's transaction, turns off read only and deletes in a new transaction.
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
    // With a numeric address the certificate name cannot match; and if the server does not know how
    // to encrypt, neither. In both cases it is a configuration problem, not a hop.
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
