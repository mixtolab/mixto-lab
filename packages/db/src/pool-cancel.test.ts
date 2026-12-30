/**
 * The deadline cut reaches the server (ADR 0134), against a real Postgres.
 *
 * What is cut is always something that cannot respond (a statement waiting for a table another
 * session took, or a stuck network), so only the deadline ends it. The retirement deadlines (that
 * of delivering the cut request and that of closing) are hours long and the test controls them
 * (`controlDeadlines`, ADR 0115): the healthy never reaches them, and where the test wants them to
 * expire, it releases them. The issue's measurement uses its real 300 ms statement deadline: in
 * that pool nothing healthy runs against it, because the only statement asked is the one that waits
 * for the table.
 */
import { connect, createServer, type Socket } from "node:net";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, createDatabase, type Database } from "./client";
import { isStatementTimeout, STATEMENT_TIMEOUT_REASON } from "./pool";
import {
  controlDeadlines,
  createTestDatabase,
  type DeadlineClock,
  type StallingProxy,
  startStallingProxy,
  type TestDatabase,
} from "./test-database";

/** Deadlines of hours, different from each other and from any test clock: none runs by itself. */
const SHORT_MS = 3_100_001;
const OTHER_MS = 3_200_002;
const CANCEL_MS = 3_300_003;
const CLOSE_MS = 3_400_004;
const TEST_MS = 30_000;

/** The code of the cut request in the Postgres protocol. */
const CANCEL_REQUEST_CODE = 80_877_102;

let t: TestDatabase;
let clock: DeadlineClock;
const pools: Database[] = [];
const cleanups: (() => Promise<void>)[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  await t.db.execute(sql`create table plazo_tomada (n integer not null)`);
  await t.db.execute(sql`create table plazo_clave (k integer primary key)`);
});

beforeEach(() => {
  clock = controlDeadlines([SHORT_MS, OTHER_MS, CANCEL_MS, CLOSE_MS]);
});

afterEach(async () => {
  // If a test failed before releasing the retirement deadlines, closing the pool does not stay
  // waiting for them: they are released until all pools closed.
  let closed = false;
  const closing = Promise.all(pools.splice(0).map((db) => closeDatabase(db).catch(() => {})));
  void closing.then(() => {
    closed = true;
  });
  while (!closed) {
    clock.fire(CANCEL_MS);
    clock.fire(CLOSE_MS);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  clock.restore();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await t.db.execute(sql`truncate plazo_tomada, plazo_clave`);
});

afterAll(async () => {
  await t.drop();
});

/** The database address, entering with an application name of its own to count it. */
function withName(url: string, name: string): string {
  const named = new URL(url);
  named.searchParams.set("application_name", name);
  return named.toString();
}

function open(url: string, options: Parameters<typeof createDatabase>[1]): Database {
  // The pool warnings do not go to the test output; the one that looks at them passes its function.
  const db = createDatabase(url, { onPoolError: () => {}, onCancelFailed: () => {}, ...options });
  pools.push(db);
  return db;
}

function failure(work: PromiseLike<unknown>): Promise<unknown> {
  return Promise.resolve(work).then(
    () => {
      throw new Error("expected the work to fail");
    },
    (error: unknown) => error,
  );
}

/** How many processes the server has with that application name. */
async function onServer(name: string): Promise<number> {
  const result = await t.db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity
        where application_name = ${name} and backend_type = 'client backend'`,
  );
  return result.rows[0]?.n ?? -1;
}

/** How many of them wait for a lock. */
async function waitingForLock(name: string): Promise<number> {
  const result = await t.db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity
        where application_name = ${name} and wait_event_type = 'Lock'`,
  );
  return result.rows[0]?.n ?? -1;
}

async function numbers(table: "plazo_tomada" | "plazo_clave"): Promise<number[]> {
  const column = table === "plazo_tomada" ? sql`n` : sql`k`;
  const result = await t.db.execute<{ v: number }>(
    sql`select ${column} as v from ${sql.identifier(table)} order by 1`,
  );
  return result.rows.map((row) => row.v);
}

/** Another session takes the table until released: whoever asks for it waits without responding. */
async function takeTable(): Promise<{ free: () => Promise<void> }> {
  const locker = await t.db.$client.connect();
  await locker.query("begin");
  await locker.query("lock table plazo_tomada in access exclusive mode");
  let freed = false;
  const free = async () => {
    if (freed) return;
    freed = true;
    await locker.query("rollback");
    locker.release();
  };
  cleanups.push(free);
  return { free };
}

/** Waits until the pool has set `count` deadlines of `ms`, and releases them. */
async function fireWhenArmed(ms: number, count = 1): Promise<void> {
  await clock.until((armed) => armed.filter((each) => each === ms).length >= count);
  expect(clock.fire(ms)).toBe(count);
}

type CancelMode = "pass" | "hold" | "swallow" | "drop";

interface CancelRelay {
  readonly url: string;
  /** Passes the cut requests it held back (those of clients still connected) and stops holding. */
  releaseHeld(): void;
  passed(): number;
  refused(): number;
  dropped(): number;
  held(): number;
  close(): Promise<void>;
}

/**
 * A middleman in front of the database that treats the cut request as a connection pooler does: it
 * recognizes it by the key the client received on entering, and passes it only if that client is
 * still connected; that of a client that already closed it drops without warning (like
 * `asConnectionPooler` of the store tests, ADR 0069). With `"hold"`, it holds the requests until
 * `releaseHeld()`. With `"swallow"`, it receives them and never answers: they cannot be delivered.
 * With `"drop"`, it closes the request's socket without passing it: from outside it looks the same
 * as a delivered one.
 */
async function startCancelRelay(databaseUrl: string, initial: CancelMode): Promise<CancelRelay> {
  const target = new URL(databaseUrl);
  const sockets = new Set<Socket>();
  /** The process and key of each client still connected. */
  const connected = new Set<string>();
  const holding: (() => void)[] = [];
  let mode = initial;
  let passed = 0;
  let refused = 0;
  let dropped = 0;
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const toBase = () => {
    const outgoing = connect(Number(target.port || "5432"), target.hostname);
    track(outgoing);
    return outgoing;
  };
  const forwardCancel = (incoming: Socket, head: Buffer) => {
    if (!connected.has(`${head.readInt32BE(8)}:${head.readInt32BE(12)}`)) {
      refused += 1;
      incoming.destroy();
      return;
    }
    passed += 1;
    const outgoing = toBase();
    // Closes on this side once the database has served it.
    outgoing.on("close", () => incoming.destroy());
    incoming.on("close", () => outgoing.destroy());
    outgoing.write(head);
  };
  const server = createServer((incoming) => {
    track(incoming);
    let head = Buffer.alloc(0);
    const first = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      // The first packet says its length and code in the first 8 bytes; the cut one also brings the
      // process and the key.
      if (head.length < 8) return;
      const cancel = head.readInt32BE(4) === CANCEL_REQUEST_CODE;
      if (cancel && head.length < 16) return;
      incoming.off("data", first);
      if (cancel) {
        if (mode === "swallow") return;
        if (mode === "drop") {
          dropped += 1;
          incoming.end();
          return;
        }
        if (mode === "hold") {
          holding.push(() => forwardCancel(incoming, head));
          return;
        }
        forwardCancel(incoming, head);
        return;
      }
      const outgoing = toBase();
      let key: string | undefined;
      let answer = Buffer.alloc(0);
      const forget = () => {
        if (key !== undefined) connected.delete(key);
      };
      outgoing.on("data", (data: Buffer) => {
        incoming.write(data);
        if (key !== undefined) return;
        // Among what the database answers on entering comes the cut key (the `K` message): each
        // message brings one byte with its class and four with its length.
        answer = Buffer.concat([answer, data]);
        while (answer.length >= 5) {
          const size = 1 + answer.readInt32BE(1);
          if (answer.length < size) return;
          if (answer[0] === 0x4b) {
            key = `${answer.readInt32BE(5)}:${answer.readInt32BE(9)}`;
            connected.add(key);
            return;
          }
          answer = answer.subarray(size);
        }
      });
      outgoing.on("close", () => incoming.destroy());
      // A client that closed, or announced it is closing, belongs to nobody: its cut request is no
      // longer recognized.
      incoming.on("end", forget);
      incoming.on("close", () => {
        forget();
        outgoing.destroy();
      });
      outgoing.write(head);
      incoming.on("data", (data: Buffer) => outgoing.write(data));
    };
    incoming.on("data", first);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The relay has no port");
  const url = new URL(databaseUrl);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);
  const relay: CancelRelay = {
    url: url.toString(),
    releaseHeld() {
      mode = "pass";
      for (const go of holding.splice(0)) go();
    },
    passed: () => passed,
    refused: () => refused,
    dropped: () => dropped,
    held: () => holding.length,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  cleanups.push(() => relay.close());
  return relay;
}

describe("el corte por plazo llega al servidor (ADR 0134)", () => {
  it(
    "la medición del issue: doce `insert` sueltos contra una tabla tomada no pasan del tope del pool en el servidor, y ninguno queda escrito",
    async () => {
      const name = "plazo_doce";
      // Pool of 2 with a 300 ms deadline, like the measurement. The only thing asked is what waits.
      const db = open(withName(t.url, name), {
        poolMax: 2,
        queryTimeoutMs: 300,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();
      for (let n = 1; n <= 12; n += 1) {
        const error = await failure(db.execute(sql`insert into plazo_tomada values (${n})`));
        expect(isStatementTimeout(error)).toBe(true);
        // Each cut statement is also cut in the server, and its slot comes back only when its
        // process has gone: the server never has more than the cap.
        expect(await onServer(name)).toBeLessThanOrEqual(2);
      }
      // Closing the pool waits for the retirements. On finishing, the server no longer has any: the
      // server closes the connection only when its process has gone (which is what this measures).
      await closeDatabase(db);
      expect(await onServer(name)).toBe(0);
      await table.free();
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "detrás de un intermediario de conexiones, el pedido de corte se entrega antes de cerrar",
    async () => {
      const name = "plazo_intermediario";
      const relay = await startCancelRelay(withName(t.url, name), "pass");
      const db = open(relay.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();
      const insert = failure(db.execute(sql`insert into plazo_tomada values (1)`));
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await insert)).toBe(true);
      // The middleman recognized the request (the client was still connected) and passed it; the
      // database cut the statement and the pool closed the connection when it was no longer in the
      // server. No retirement deadline expired: the test released none.
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(relay.passed()).toBe(1);
      expect(relay.refused()).toBe(0);
      expect(await onServer(name)).toBe(0);
      await table.free();
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "el lugar de una conexión cortada vuelve cuando el servidor la soltó, no antes",
    async () => {
      const name = "plazo_lugar";
      const relay = await startCancelRelay(withName(t.url, name), "hold");
      const db = open(relay.url, {
        poolMax: 2,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();
      const first = failure(db.execute(sql`insert into plazo_tomada values (1)`));
      const second = failure(db.execute(sql`insert into plazo_tomada values (2)`));
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(2), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(SHORT_MS, 2);
      expect(isStatementTimeout(await first)).toBe(true);
      expect(isStatementTimeout(await second)).toBe(true);
      // Both cut requests are held on the way: both statements are still in the server. Whoever
      // asks now waits for their slot, and the pool does not open a third one.
      await vi.waitFor(() => expect(relay.held()).toBe(2), { timeout: TEST_MS });
      const third = failure(db.execute(sql`insert into plazo_tomada values (3)`));
      await vi.waitFor(() => expect(db.$client.waitingCount).toBe(1), { timeout: TEST_MS });
      expect(db.$client.totalCount).toBe(2);
      expect(await onServer(name)).toBe(2);

      // The requests arrive: the statements are cut, the connections go away, and only then the
      // third enters. It is also cut at its deadline.
      relay.releaseHeld();
      await vi.waitFor(
        async () => {
          expect(db.$client.waitingCount).toBe(0);
          expect(db.$client.totalCount).toBe(1);
          expect(await onServer(name)).toBe(1);
          expect(await waitingForLock(name)).toBe(1);
        },
        { timeout: TEST_MS },
      );
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await third)).toBe(true);
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(await onServer(name)).toBe(0);
      expect(relay.passed()).toBe(3);
      expect(relay.refused()).toBe(0);
      await table.free();
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "dos sentencias sueltas a la vez por una conexión prestada: al vencer, ninguna llega a la base después del corte",
    async () => {
      const name = "plazo_dos";
      const db = open(withName(t.url, name), {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();
      const client = await db.$client.connect();
      const first = failure(client.query("insert into plazo_tomada values (1)"));
      const second = failure(client.query("insert into plazo_tomada values (2)"));
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(SHORT_MS, 2);
      const firstError = await first;
      expect(isStatementTimeout(firstError)).toBe(true);
      expect(await second).toBe(firstError);
      client.release();
      // The retirement ends when the database released the connection: the second did not go out
      // behind the cut.
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(await onServer(name)).toBe(0);
      await table.free();
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "si el pedido de corte no se puede entregar, nada falla ni se cuelga, y quien llamó recibe el error de siempre",
    async () => {
      const uncaught: unknown[] = [];
      const record = (error: unknown) => uncaught.push(error);
      process.on("uncaughtException", record);
      process.on("unhandledRejection", record);
      try {
        const name = "plazo_sin_corte";
        const relay = await startCancelRelay(withName(t.url, name), "swallow");
        const failed: string[] = [];
        const db = open(relay.url, {
          poolMax: 1,
          queryTimeoutMs: SHORT_MS,
          cancelTimeoutMs: CANCEL_MS,
          closeTimeoutMs: CLOSE_MS,
          onCancelFailed: (sourceMessage) => failed.push(sourceMessage),
        });
        const table = await takeTable();
        const read = failure(db.$client.query("select count(*) from plazo_tomada"));
        await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
          timeout: TEST_MS,
        });
        await fireWhenArmed(SHORT_MS);
        // On expiring, without waiting for the cut request: the usual error, with its reason and
        // its deadline.
        expect(await read).toMatchObject({
          code: "internal",
          details: { reason: STATEMENT_TIMEOUT_REASON, limitMs: SHORT_MS },
        });

        // While the request does not arrive, the connection keeps its slot: whoever asks waits.
        // `Promise.resolve` asks for it right away: drizzle does not run a query until someone
        // awaits it.
        const next = Promise.resolve(db.execute<{ n: number }>(sql`select 5 as n`));
        await vi.waitFor(() => expect(db.$client.waitingCount).toBe(1), { timeout: TEST_MS });
        expect(failed).toEqual([]);
        // The deadline for delivering it expires: the warning stays, and the retirement goes on
        // with the close, which does not respond either (the statement is still waiting for the
        // table). At its deadline, it is cut.
        await fireWhenArmed(CANCEL_MS);
        expect(failed).toEqual(["the cancel request was not delivered in time"]);
        await fireWhenArmed(CLOSE_MS);
        expect((await next).rows[0]?.n).toBe(5);
        expect(relay.passed()).toBe(0);
        // The close, at its deadline, also leaves its warning: the server did not release the
        // connection.
        expect(failed).toEqual([
          "the cancel request was not delivered in time",
          "the server did not release the connection in time",
        ]);

        // What was running stays in the server until it finishes, and then it goes away.
        await table.free();
        await vi.waitFor(async () => expect(await onServer(name)).toBe(1), { timeout: TEST_MS });
      } finally {
        process.off("uncaughtException", record);
        process.off("unhandledRejection", record);
      }
      expect(uncaught).toEqual([]);
    },
    TEST_MS,
  );
});

interface ReadyRelay {
  readonly url: string;
  /** How many connections have held back the ready notice that follows a database error. */
  held(): number;
  /** Delivers what was held and stops holding. */
  release(): void;
  /** Abruptly cuts the open connections. */
  cut(): void;
  /** How many cut requests the database finished serving. */
  cancelsDone(): number;
}

/**
 * A middleman in front of the database that holds back the ready notice (`ReadyForQuery`) that
 * follows a database error, and everything that comes behind, until `release()`: like a network
 * that gets stuck right between the two messages. The database sends them separately (the error
 * goes out as soon as it happens). Cut requests always pass.
 */
async function startReadyRelay(databaseUrl: string): Promise<ReadyRelay> {
  const target = new URL(databaseUrl);
  const sockets = new Set<Socket>();
  const releases: (() => void)[] = [];
  let retain = true;
  let held = 0;
  let cancelsDone = 0;
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const toBase = () => {
    const outgoing = connect(Number(target.port || "5432"), target.hostname);
    track(outgoing);
    return outgoing;
  };
  const server = createServer((incoming) => {
    track(incoming);
    let head = Buffer.alloc(0);
    const first = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      if (head.length < 8) return;
      const cancel = head.readInt32BE(4) === CANCEL_REQUEST_CODE;
      if (cancel && head.length < 16) return;
      incoming.off("data", first);
      const outgoing = toBase();
      incoming.on("close", () => outgoing.destroy());
      if (cancel) {
        outgoing.on("close", () => {
          cancelsDone += 1;
          incoming.destroy();
        });
        outgoing.write(head);
        return;
      }
      let answer = Buffer.alloc(0);
      let afterError = false;
      let holding = false;
      const kept: Buffer[] = [];
      outgoing.on("data", (data: Buffer) => {
        if (holding) {
          kept.push(data);
          return;
        }
        // Message by message: each brings one byte with its class and four with its length.
        answer = Buffer.concat([answer, data]);
        while (answer.length >= 5) {
          const size = 1 + answer.readInt32BE(1);
          if (answer.length < size) return;
          const kind = answer[0];
          if (kind === 0x5a && afterError && retain) {
            holding = true;
            held += 1;
            kept.push(answer);
            answer = Buffer.alloc(0);
            releases.push(() => {
              holding = false;
              held -= 1;
              for (const bytes of kept.splice(0)) incoming.write(bytes);
            });
            return;
          }
          afterError = kind === 0x45;
          incoming.write(answer.subarray(0, size));
          answer = answer.subarray(size);
        }
      });
      outgoing.on("close", () => incoming.destroy());
      outgoing.write(head);
      incoming.on("data", (data: Buffer) => outgoing.write(data));
    };
    incoming.on("data", first);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The relay has no port");
  const url = new URL(databaseUrl);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);
  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  cleanups.push(async () => {
    cut();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    url: url.toString(),
    held: () => held,
    release() {
      retain = false;
      for (const go of releases.splice(0)) go();
    },
    cut,
    cancelsDone: () => cancelsDone,
  };
}

describe("un pedido de corte que se pierde sin que se note (ADR 0134, de la revisión)", () => {
  it(
    "si el intermediario cierra el socket del pedido sin pasarlo, el retiro termina a su plazo y queda el aviso",
    async () => {
      const name = "plazo_tirado";
      const relay = await startCancelRelay(withName(t.url, name), "drop");
      const failed: string[] = [];
      const db = open(relay.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
        onCancelFailed: (sourceMessage) => failed.push(sourceMessage),
      });
      const table = await takeTable();
      const insert = failure(db.execute(sql`insert into plazo_tomada values (1)`));
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await insert)).toBe(true);
      // The request is seen as delivered (the other side closed its socket), so the deadline for
      // delivering it does not expire. The statement is still waiting for the table: the close has
      // no answer.
      await fireWhenArmed(CLOSE_MS);
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(relay.dropped()).toBe(1);
      expect(relay.passed()).toBe(0);
      // What was running stays in the server, and it is said.
      expect(failed).toEqual(["the server did not release the connection in time"]);
      expect(await onServer(name)).toBe(1);
      await table.free();
      await vi.waitFor(async () => expect(await onServer(name)).toBe(0), { timeout: TEST_MS });
    },
    TEST_MS,
  );
});

describe("la fila de una conexión con plazo, cuando la base contesta con un error (ADR 0134, de la revisión)", () => {
  it(
    "la que espera detrás de una que falló no sale detrás del corte, aunque el aviso de lista llegue después",
    async () => {
      const name = "plazo_aviso";
      const relay = await startReadyRelay(withName(t.url, name));
      const db = open(relay.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const client = await db.$client.connect();
      const first = failure(client.query("select 1/0"));
      const second = failure(client.query("insert into plazo_tomada values (2)"));
      // The error of the first arrived, and the notice that the database is ready is still on the
      // way.
      expect(await first).toMatchObject({ code: "22012" });
      await vi.waitFor(() => expect(relay.held()).toBe(1), { timeout: TEST_MS });
      // The deadline of the second expires: it fails with the deadline error, and the pool requests
      // the cut.
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await second)).toBe(true);
      client.release();
      await vi.waitFor(() => expect(relay.cancelsDone()).toBe(1), { timeout: TEST_MS });
      // The notice arrives now, after the cut: the second already answered with an error and does
      // not go out.
      relay.release();
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(await onServer(name)).toBe(0);
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "si la conexión se cae antes del aviso de lista, la que espera falla al tiro, sin esperar su plazo",
    async () => {
      const name = "plazo_aviso_caida";
      const relay = await startReadyRelay(withName(t.url, name));
      const db = open(relay.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const client = await db.$client.connect();
      const first = failure(client.query("select 1/0"));
      const second = failure(client.query("insert into plazo_tomada values (2)"));
      expect(await first).toMatchObject({ code: "22012" });
      await vi.waitFor(() => expect(relay.held()).toBe(1), { timeout: TEST_MS });
      relay.cut();
      // No deadline was released: it fails because the connection ended, not because of its
      // deadline.
      const error = await second;
      expect(error).toBeInstanceOf(Error);
      expect(isStatementTimeout(error)).toBe(false);
      client.release();
      expect(db.$client.totalCount).toBe(0);
      await vi.waitFor(async () => expect(await onServer(name)).toBe(0), { timeout: TEST_MS });
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "varias a la vez dentro de una transacción, y una falla con un error de la base: las demás salen sin esperar su plazo, y nada queda escrito",
    async () => {
      const name = "plazo_tx_error";
      const db = open(withName(t.url, name), {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      // No deadline is released in this test: if any stayed waiting for its turn, it would hang.
      const error = await failure(
        db.transaction(async (tx) => {
          await tx.execute(sql`insert into plazo_clave values (1)`);
          await Promise.all([
            tx.execute(sql`select 1/0`),
            tx.execute(sql`insert into plazo_clave values (2)`),
            tx.execute(sql`insert into plazo_clave values (3)`),
          ]);
        }),
      );
      expect(isStatementTimeout(error)).toBe(false);
      // The connection is still healthy: it returns to the pool and serves what follows, also
      // several at once.
      await db.transaction(async (tx) => {
        await Promise.all([
          tx.execute(sql`insert into plazo_clave values (4)`),
          tx.execute(sql`insert into plazo_clave values (5)`),
        ]);
      });
      expect(db.$client.totalCount).toBe(1);
      expect(await numbers("plazo_clave")).toEqual([4, 5]);
    },
    TEST_MS,
  );
});

describe("la red muerta: el servidor suelta solo al cliente que se fue (ADR 0134)", () => {
  async function keepingProxy(url: string): Promise<StallingProxy> {
    const proxy = await startStallingProxy(url, { keepServerOpen: true });
    cleanups.push(() => proxy.close());
    return proxy;
  }

  it("el intermediario de la red muerta no le pasa el cierre a la base", async () => {
    const name = "plazo_sin_cierre";
    const proxy = await keepingProxy(withName(t.url, name));
    const client = new Client({ connectionString: proxy.url });
    client.on("error", () => {});
    await client.connect();
    await client.query("select 1");
    client.connection.stream.destroy();
    await vi.waitFor(() => expect(proxy.counts().closedByClient).toBe(1), { timeout: TEST_MS });
    // The database did not find out: the session is still there. On closing the middleman, it goes
    // away.
    expect(await onServer(name)).toBe(1);
    await proxy.close();
    await vi.waitFor(async () => expect(await onServer(name)).toBe(0), { timeout: TEST_MS });
  });

  it(
    "una transacción cortada cuya red murió no deja su sesión con los candados tomados: la base la corta sola y nada queda escrito",
    async () => {
      const name = "plazo_red_muerta";
      const other = "plazo_red_otra";
      const proxy = await keepingProxy(withName(t.url, name));
      const db = open(proxy.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
        // In this pool no healthy transaction stays idle: the one that is cut goes whole in a
        // single trip to the database, and waits for the taken table (active, not idle) until it is
        // cut.
        idleInTransactionTimeoutMs: 1_000,
      });
      const direct = open(withName(t.url, other), {
        poolMax: 1,
        queryTimeoutMs: OTHER_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();

      // A transaction writes key 1 and waits for the taken table, with the key taken.
      const held = await db.$client.connect();
      const cut = failure(
        held.query(
          "begin; insert into plazo_clave values (1); insert into plazo_tomada values (1)",
        ),
      );
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
        timeout: TEST_MS,
      });
      // Another part of the app writes the same key, on its own: it waits for the first, and is cut
      // at its deadline. Its cut request arrives (it goes direct), and it is not left written.
      const loose = failure(direct.execute(sql`insert into plazo_clave values (1)`));
      await vi.waitFor(async () => expect(await waitingForLock(other)).toBe(1), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(OTHER_MS);
      expect(isStatementTimeout(await loose)).toBe(true);
      await vi.waitFor(() => expect(direct.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(await onServer(other)).toBe(0);

      // The network of the first dies: nothing passes through its connection, and its close does
      // not reach the database.
      proxy.stall();
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await cut)).toBe(true);
      held.release();
      // The close has no answer: at its deadline, the pool cuts its side and releases the slot. (If
      // the database already cut the session for its idle deadline, its close arrived and there is
      // no deadline to release.)
      await clock.until((armed) => armed.includes(CLOSE_MS) || db.$client.totalCount === 0);
      clock.fire(CLOSE_MS);
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });

      // The session stayed in the database, idle in its transaction and with the key taken. The
      // database cuts it by itself through the session's idle deadline, and undoes its transaction.
      await vi.waitFor(async () => expect(await onServer(name)).toBe(0), { timeout: TEST_MS });
      await table.free();
      expect(await numbers("plazo_clave")).toEqual([]);
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );
});

describe("la sesión de cada conexión (ADR 0134)", () => {
  async function settingsOf(db: Database): Promise<Record<string, string>> {
    const result = await db.execute<{ name: string; setting: string }>(
      sql`select name, setting from pg_settings
          where name in ('idle_in_transaction_session_timeout', 'tcp_keepalives_idle',
                         'tcp_keepalives_interval', 'tcp_keepalives_count')`,
    );
    return Object.fromEntries(result.rows.map((row) => [row.name, row.setting]));
  }

  it("le dice al servidor cuándo soltar a un cliente que se fue: por omisión y con otro plazo ocioso", async () => {
    // The test database is reached over the network (TCP): over a local connection file, the server
    // ignores the keepalives and shows them as 0.
    expect(await settingsOf(open(t.url, { poolMax: 1 }))).toEqual({
      idle_in_transaction_session_timeout: "60000",
      tcp_keepalives_idle: "30",
      tcp_keepalives_interval: "10",
      tcp_keepalives_count: "3",
    });
    const other = await settingsOf(open(t.url, { poolMax: 1, idleInTransactionTimeoutMs: 1234 }));
    expect(other.idle_in_transaction_session_timeout).toBe("1234");
  });
});
