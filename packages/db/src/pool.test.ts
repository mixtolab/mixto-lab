/**
 * The database pool with deadlines (ADR 0088), against a real Postgres and with a middleman that
 * stops passing bytes without closing anything (`test-proxy.ts`).
 *
 * No healthy operation runs against a deadline a clock can reach (point 3, ADR 0115). The deadlines
 * of these tests are hours long and the clocks the pool sets with them do not run
 * (`controlDeadlines`): the healthy (opening a connection, `begin`, an `insert`, `select 1`) is
 * never cut, however busy the machine is. What the middleman got stuck does not respond, so only
 * the deadline can end it: the test looks that the pool set it with the deadline the rule dictates,
 * releases it, and looks at how it ends.
 */
import { once } from "node:events";
import { createServer, Socket } from "node:net";
import { sql } from "drizzle-orm";
import type { Submittable } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, createDatabase, type Database, databaseTimeoutsFromConfig } from "./client";
import { runMigrations } from "./migrate";
import {
  currentQueryDeadline,
  isStatementTimeout,
  STATEMENT_TIMEOUT_REASON,
  withQueryDeadline,
} from "./pool";
import {
  controlDeadlines,
  createTestDatabase,
  type DeadlineClock,
  migrationsFolderWith,
  type StallingProxy,
  startStallingProxy,
  type TestDatabase,
} from "./test-database";

/** Deadlines of hours, different from each other and from any test clock: none runs by itself. */
const SHORT_MS = 3_000_001;
const LONG_MS = 6_000_002;
/**
 * The deadline for closing an expired connection (ADR 0134), where the test releases it by hand.
 */
const CLOSE_MS = 9_000_003;
const TEST_MS = 30_000;

let t: TestDatabase;
let clock: DeadlineClock;
const pools: Database[] = [];
const proxies: StallingProxy[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  await t.db.execute(sql`create table plazo_prueba (n integer not null)`);
});

beforeEach(() => {
  clock = controlDeadlines([SHORT_MS, LONG_MS, CLOSE_MS]);
});

afterEach(async () => {
  // If a test failed before releasing it, the close of an expired connection does not stay waiting.
  clock.fire(CLOSE_MS);
  clock.restore();
  for (const db of pools.splice(0)) await closeDatabase(db).catch(() => {});
  for (const proxy of proxies.splice(0)) await proxy.close();
  await t.db.execute(sql`truncate plazo_prueba`);
});

afterAll(async () => {
  await t.drop();
});

/**
 * What does not respond, cut by its deadline: waits for the fact that the pool set the statement
 * deadline, checks that it is the one the rule dictates, and releases it. Returns how the statement
 * ended.
 */
async function cutBy(limitMs: number, statement: Promise<unknown>): Promise<unknown> {
  const outcome = failure(statement);
  const armed = await clock.armed();
  expect(armed.every((ms) => ms === limitMs)).toBe(true);
  // Opening a new connection sets two clocks with the same deadline (the pool's and the client's).
  expect(clock.fire(limitMs)).toBeGreaterThanOrEqual(armed.length);
  return outcome;
}

function open(url: string, options: Parameters<typeof createDatabase>[1]): Database {
  // The pool warnings do not go to the test output; the one that looks at them passes its function.
  const db = createDatabase(url, { onPoolError: () => {}, onCancelFailed: () => {}, ...options });
  pools.push(db);
  return db;
}

async function proxy(): Promise<StallingProxy> {
  const started = await startStallingProxy(t.url);
  proxies.push(started);
  return started;
}

function failure(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => {
      throw new Error("expected the work to fail");
    },
    (error: unknown) => error,
  );
}

/** The messages of an error and of its causes: drizzle wraps the driver's. */
function messagesOf(error: unknown): string[] {
  const out: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    out.push(current.message);
    current = current.cause;
  }
  return out;
}

async function rows(): Promise<number[]> {
  const result = await t.db.execute<{ n: number }>(sql`select n from plazo_prueba order by n`);
  return result.rows.map((row) => row.n);
}

describe("una sentencia que no responde (ADR 0088)", () => {
  it(
    "falla dentro de su plazo, su conexión se cierra y el pool vuelve a atender",
    async () => {
      const p = await proxy();
      const db = open(p.url, { poolMax: 1, queryTimeoutMs: SHORT_MS });
      await db.execute(sql`select 1`);

      p.stall();
      const error = await cutBy(SHORT_MS, db.execute(sql`select 1`));
      expect(isStatementTimeout(error)).toBe(true);
      // The stuck connection does not stay taken: the pool closed it, and the next query opens
      // another.
      await vi.waitFor(() => expect(p.counts().closedByClient).toBe(1), { timeout: TEST_MS });
      const again = await db.execute<{ n: number }>(sql`select 2 as n`);
      expect(again.rows[0]?.n).toBe(2);
      expect(db.$client.totalCount).toBe(1);
    },
    TEST_MS,
  );

  it(
    "lo que se pide después por esa conexión falla con el mismo error, sin llegar a la base",
    async () => {
      const p = await proxy();
      const db = open(p.url, { poolMax: 1, queryTimeoutMs: SHORT_MS, closeTimeoutMs: CLOSE_MS });
      const client = await db.$client.connect();
      p.stall();
      const first = await cutBy(SHORT_MS, client.query("select 1"));
      const second = await failure(client.query("rollback"));
      expect(second).toBe(first);
      expect(isStatementTimeout(first)).toBe(true);
      // Released without error, as drizzle releases it: it still does not return to the pool. Its
      // slot stays taken while it is retired (ADR 0134): the pool does not open another in its
      // place, and whoever asks waits.
      client.release();
      expect(db.$client.totalCount).toBe(1);
      // `Promise.resolve` asks for it right away: drizzle does not run a query until someone awaits
      // it.
      const next = Promise.resolve(db.execute<{ n: number }>(sql`select 3 as n`));
      await vi.waitFor(() => expect(db.$client.waitingCount).toBe(1), { timeout: TEST_MS });
      // The stuck network does not let the database release it: the slot comes back at the close
      // deadline.
      await clock.until((armed) => armed.includes(CLOSE_MS));
      clock.fire(CLOSE_MS);
      expect((await next).rows[0]?.n).toBe(3);
    },
    TEST_MS,
  );

  it(
    "una transacción cortada no deja nada escrito, aunque la red vuelva y otro confirme después",
    async () => {
      const p = await proxy();
      const db = open(p.url, { poolMax: 1, queryTimeoutMs: SHORT_MS });
      await db.execute(sql`select 1`);

      // The `begin` and the first `insert` are healthy and share connection, and deadline, with the
      // one that gets stuck.
      const error = await failure(
        db.transaction(async (tx) => {
          await tx.execute(sql`insert into plazo_prueba values (1)`);
          p.stall();
          // It stays on the way: the database would receive it if the network came back with the
          // connection open.
          const cut = await cutBy(SHORT_MS, tx.execute(sql`insert into plazo_prueba values (2)`));
          throw cut;
        }),
      );
      expect(isStatementTimeout(error)).toBe(true);

      // The network comes back: what was on the way through an open connection arrives late.
      p.deliver();
      // Another part of the app takes the pool's only connection and commits its own. If the cut
      // one had gone back to the pool with its transaction open, this `commit` would also commit
      // the write that was taken as failed (what `pg`'s `query_timeout` does).
      await db.transaction(async (tx) => {
        await tx.execute(sql`insert into plazo_prueba values (3)`);
      });
      expect(await rows()).toEqual([3]);
    },
    TEST_MS,
  );

  it(
    "una conexión prestada que se corta de golpe no tumba el proceso y suelta su lugar",
    async () => {
      const uncaught: unknown[] = [];
      const record = (error: unknown) => uncaught.push(error);
      process.on("uncaughtException", record);
      const p = await proxy();
      const db = open(p.url, { poolMax: 1, queryTimeoutMs: LONG_MS });
      const error = await failure(
        db.transaction(async (tx) => {
          await tx.execute(sql`insert into plazo_prueba values (1)`);
          p.cut();
          // The notice of the drop reaches a lent connection, which the pool does not listen to.
          await vi.waitFor(() => expect(p.counts().open).toBe(0), { timeout: TEST_MS });
          await new Promise((resolve) => setTimeout(resolve, 50));
          await tx.execute(sql`insert into plazo_prueba values (2)`);
        }),
      );
      expect(messagesOf(error).join(" | ")).toMatch(/connection|terminated|queryable/i);
      expect((await db.execute<{ n: number }>(sql`select 4 as n`)).rows[0]?.n).toBe(4);
      expect(await rows()).toEqual([]);
      process.off("uncaughtException", record);
      expect(uncaught).toEqual([]);
    },
    TEST_MS,
  );

  it("un cursor no pasa sin plazo: se rechaza", async () => {
    const db = open(t.url, { poolMax: 1, queryTimeoutMs: SHORT_MS });
    const client = await db.$client.connect();
    try {
      const cursor: Submittable = { submit: () => {} };
      expect(() => client.query(cursor)).toThrow(TypeError);
    } finally {
      client.release();
    }
  });
});

describe("pedir una conexión (ADR 0088)", () => {
  it(
    "con el pool lleno falla con un error visible dentro de su plazo, por las dos entradas",
    async () => {
      const db = open(t.url, { poolMax: 1, connectTimeoutMs: SHORT_MS });
      const held = await db.$client.connect();
      try {
        // The healthy (opening the connection that fills the pool) has no deadline that reaches it;
        // what waits for a connection nobody releases does have it, and is cut when the test
        // releases it.
        const viaQuery = await cutBy(SHORT_MS, db.execute(sql`select 1`));
        expect(messagesOf(viaQuery).join(" | ")).toMatch(/timeout exceeded when trying to connect/);
        const viaTransaction = await cutBy(
          SHORT_MS,
          db.transaction(async () => {}),
        );
        expect(messagesOf(viaTransaction).join(" | ")).toMatch(
          /timeout exceeded when trying to connect/,
        );
        expect(db.$client.waitingCount).toBe(0);
      } finally {
        held.release();
      }
      expect((await db.execute<{ n: number }>(sql`select 5 as n`)).rows[0]?.n).toBe(5);
    },
    TEST_MS,
  );

  it(
    "abrir una conexión nueva contra una base que no contesta también tiene plazo",
    async () => {
      const accepted = new Set<Socket>();
      const mute = createServer((socket) => {
        accepted.add(socket);
        socket.on("error", () => {});
      });
      mute.listen(0, "127.0.0.1");
      await once(mute, "listening");
      const address = mute.address();
      if (address === null || typeof address === "string") throw new Error("no port");
      try {
        const db = open(`postgres://nadie:nada@127.0.0.1:${address.port}/ninguna`, {
          connectTimeoutMs: SHORT_MS,
        });
        const error = await cutBy(SHORT_MS, db.execute(sql`select 1`));
        expect(messagesOf(error).join(" | ")).toMatch(/timeout/i);
      } finally {
        for (const socket of accepted) socket.destroy();
        await new Promise<void>((resolve) => mute.close(() => resolve()));
      }
    },
    TEST_MS,
  );
});

describe("cada conexión manda señales de vida (ADR 0088)", () => {
  it("con el primer aviso que se pide, o con el del sistema", async () => {
    const spy = vi.spyOn(Socket.prototype, "setKeepAlive");
    try {
      const withDelay = open(t.url, { poolMax: 1, keepAliveInitialDelayMs: 7000 });
      await withDelay.execute(sql`select 1`);
      expect(spy).toHaveBeenCalledWith(true, 7000);
      spy.mockClear();
      const systemDelay = open(t.url, { poolMax: 1 });
      await systemDelay.execute(sql`select 1`);
      expect(spy).toHaveBeenCalledWith(true, 0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("lo corto y lo largo (ADR 0088)", () => {
  it("el alcance: corto por defecto, el de adentro manda, y se termina con su trabajo", async () => {
    expect(currentQueryDeadline()).toBe("short");
    await withQueryDeadline("long", async () => {
      expect(currentQueryDeadline()).toBe("long");
      await withQueryDeadline("none", async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        expect(currentQueryDeadline()).toBe("none");
      });
      expect(currentQueryDeadline()).toBe("long");
    });
    expect(currentQueryDeadline()).toBe("short");
  });

  it(
    "en el mismo pool, lo largo y sano pasa y lo corto que no responde se corta",
    async () => {
      const p = await proxy();
      const db = open(p.url, { poolMax: 2, queryTimeoutMs: SHORT_MS, longQueryTimeoutMs: LONG_MS });
      // The long carries the deadline of the long, not that of the short; what runs without a deadline
      // sets none.
      await withQueryDeadline("long", () => db.execute(sql`select 1`));
      expect(clock.history()).toEqual([LONG_MS]);
      clock.forget();
      await withQueryDeadline("none", () => db.execute(sql`select 1`));
      expect(clock.history()).toEqual([]);
      p.stall();
      const error = await cutBy(SHORT_MS, db.execute(sql`select 1`));
      expect(isStatementTimeout(error)).toBe(true);
    },
    TEST_MS,
  );

  it(
    "el plazo es el de quien pide la conexión, no el de quien la suelta: lo largo espera a lo corto",
    async () => {
      const db = open(t.url, { poolMax: 1, queryTimeoutMs: SHORT_MS, longQueryTimeoutMs: LONG_MS });
      const held = await db.$client.connect();
      const long = withQueryDeadline("long", () => db.execute(sql`select 1`));
      await vi.waitFor(() => expect(db.$client.waitingCount).toBe(1), { timeout: TEST_MS });
      // Released from the short: the one waiting is long and its statement carries the long
      // deadline.
      held.release();
      await long;
      expect(clock.history()).toEqual([LONG_MS]);
    },
    TEST_MS,
  );

  it(
    "el plazo es el de quien pide la conexión, no el de quien la suelta: lo corto espera a lo largo",
    async () => {
      const p = await proxy();
      const db = open(p.url, { poolMax: 1, queryTimeoutMs: SHORT_MS, longQueryTimeoutMs: LONG_MS });
      const held = await withQueryDeadline("long", () => db.$client.connect());
      // It is cut with the short deadline (`cutBy` checks it on seeing it set).
      const short = cutBy(SHORT_MS, db.execute(sql`select 1`));
      await vi.waitFor(() => expect(db.$client.waitingCount).toBe(1), { timeout: TEST_MS });
      p.stall();
      // Released from the long: the one waiting is short, and its stuck statement is cut.
      await withQueryDeadline("long", async () => held.release());
      expect(isStatementTimeout(await short)).toBe(true);
    },
    TEST_MS,
  );

  it(
    "las migraciones esperan su turno sin plazo, en un pool que corta lo corto y lo largo",
    async () => {
      const p = await proxy();
      const db = open(p.url, {
        poolMax: 2,
        queryTimeoutMs: SHORT_MS,
        longQueryTimeoutMs: LONG_MS,
      });
      const folder = migrationsFolderWith([
        { tag: "9000_plazo", sql: "CREATE TABLE plazo_migracion (n integer);" },
      ]);
      const turn = await t.db.$client.connect();
      try {
        await turn.query("begin");
        await turn.query('lock table "drizzle"."__drizzle_migrations" in exclusive mode');
        const migrating = runMigrations(db, folder.folder);
        // It really waits for the turn: the migration is waiting for the lock of the other
        // connection.
        await vi.waitFor(
          async () => {
            const waiting = await t.db.execute<{ n: number }>(
              sql`select count(*)::int as n from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
            );
            expect(waiting.rows[0]?.n).toBe(1);
          },
          { timeout: TEST_MS },
        );
        await turn.query("commit");
        await migrating;
      } finally {
        turn.release();
        folder.remove();
      }
      const made = await t.db.execute<{ present: boolean }>(
        sql`select to_regclass('plazo_migracion') is not null as present`,
      );
      expect(made.rows[0]?.present).toBe(true);
      // No statement of the migration, not even the one that waited for the turn, set a deadline: it
      // runs without them.
      expect(clock.history()).toEqual([]);
      p.stall();
      expect(isStatementTimeout(await cutBy(SHORT_MS, db.execute(sql`select 1`)))).toBe(true);
    },
    TEST_MS,
  );
});

describe("un proceso ocupado no corta lo sano (punto 3)", () => {
  /** Keeps the Node thread busy `ms`: it serves no clocks or network until they pass. */
  const busy = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

  it(
    "una sentencia, una transacción y una conexión sanas pasan con el proceso ocupado mientras están en curso",
    async () => {
      const db = open(t.url, { poolMax: 1, queryTimeoutMs: SHORT_MS, connectTimeoutMs: SHORT_MS });
      // The connection opens with the process busy: its deadline for requesting it is already set.
      const opening = Promise.resolve(db.execute<{ n: number }>(sql`select 1 as n`));
      await clock.armed();
      busy(500);
      expect((await opening).rows[0]?.n).toBe(1);

      // A statement in progress, with its deadline set, while the process stays busy longer than a
      // real short deadline withstands: on coming back, Node serves the clock before the network.
      const running = Promise.resolve(db.execute<{ n: number }>(sql`select 2 as n`));
      await clock.until((armed) => armed.includes(SHORT_MS));
      busy(500);
      expect((await running).rows[0]?.n).toBe(2);

      // And those of a whole transaction, which share their connection's deadline.
      await db.transaction(async (tx) => {
        const inserting = Promise.resolve(tx.execute(sql`insert into plazo_prueba values (7)`));
        await clock.until((armed) => armed.includes(SHORT_MS));
        busy(500);
        await inserting;
      });
      expect(await rows()).toEqual([7]);
      // The healthy answered and each clock was canceled: none was left pending or ran.
      expect(clock.pending()).toEqual([]);
    },
    TEST_MS,
  );
});

describe("las opciones del pool", () => {
  it("los plazos salen de la configuración, en segundos", () => {
    expect(
      databaseTimeoutsFromConfig({
        DATABASE_CONNECT_TIMEOUT_SECONDS: 10,
        DATABASE_QUERY_TIMEOUT_SECONDS: 30,
        DATABASE_LONG_QUERY_TIMEOUT_SECONDS: 900,
        DATABASE_KEEPALIVE_SECONDS: 45,
      }),
    ).toEqual({
      connectTimeoutMs: 10_000,
      queryTimeoutMs: 30_000,
      longQueryTimeoutMs: 900_000,
      keepAliveInitialDelayMs: 45_000,
    });
  });

  it("un plazo que no es un número entero de milisegundos no se acepta", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 31]) {
      expect(() => createDatabase(t.url, { queryTimeoutMs: bad })).toThrow(TypeError);
      expect(() => createDatabase(t.url, { connectTimeoutMs: bad })).toThrow(TypeError);
    }
  });

  it("el error de una sentencia vencida dice el motivo y el plazo", async () => {
    const p = await proxy();
    const db = open(p.url, { poolMax: 1, queryTimeoutMs: SHORT_MS });
    await db.execute(sql`select 1`);
    p.stall();
    const error = await cutBy(SHORT_MS, db.$client.query("select 1"));
    expect(error).toMatchObject({
      code: "internal",
      details: { reason: STATEMENT_TIMEOUT_REASON, limitMs: SHORT_MS },
    });
  });
});
