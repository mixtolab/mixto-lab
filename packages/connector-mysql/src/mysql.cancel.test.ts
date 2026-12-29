/**
 * Cancelling does not wait for the server to answer the cut request (ADR 0233).
 *
 * The request goes through another connection and the response can take long: MariaDB takes up to 2
 * s to answer a `KILL` of a query in `SLEEP` when other sessions are sleeping too. Here a relay
 * holds back that other connection, so the order does not depend on how long anything takes.
 */
import { connect, createServer, type Server, type Socket } from "node:net";
import { type ConnectorSession, type ExecutionLimits, sourceErrorClass } from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createMariadbConnector, createMysqlConnector } from "./connector";
import { createTestDatabase, type TestDatabase, testContext } from "./testing/database";

const SERVERS = [
  ["mysql", "TEST_MYSQL_URL"],
  ["mariadb", "TEST_MARIADB_URL"],
] as const;

const LIMITS: ExecutionLimits = { maxRows: 1000, maxBatchRows: 100, timeoutMs: 30_000 };

/**
 * Passes the bytes to the server. While it holds back, new connections wait without reaching it.
 */
async function startRepeater(host: string, port: number) {
  const sockets = new Set<Socket>();
  const held: { readonly client: Socket; readonly pass: () => void }[] = [];
  let abandoned = 0;
  let holding = false;
  const forward = (client: Socket) => {
    const upstream = connect(port, host);
    sockets.add(upstream);
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    client.pipe(upstream).pipe(client);
  };
  const server: Server = createServer((client) => {
    sockets.add(client);
    client.on("error", () => {});
    if (!holding) return forward(client);
    const waiting = { client, pass: () => forward(client) };
    held.push(waiting);
    // It is closed while held back: whoever opened it stopped waiting.
    client.on("close", () => {
      if (held.includes(waiting)) abandoned += 1;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the repeater has no port");
  return {
    port: address.port,
    /** How many connections are held back. */
    held: () => held.length,
    /** How many their owner closed while they were held back. */
    abandoned: () => abandoned,
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      for (const { pass } of held.splice(0)) pass();
    },
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

for (const [service, variable] of SERVERS) {
  serviceSuite(service, [variable], `cancelar sobre ${service}`, () => {
    const connector = service === "mariadb" ? createMariadbConnector() : createMysqlConnector();
    let db: TestDatabase;
    let repeater: Awaited<ReturnType<typeof startRepeater>>;
    let on: ConnectorSession;

    beforeAll(async () => {
      db = await createTestDatabase(variable);
    });

    afterEach(async () => {
      repeater?.release();
      await on?.close();
      await repeater?.stop();
    });

    afterAll(async () => {
      await db?.drop();
    });

    /**
     * How many queries are running their `SLEEP`. Looking only at the text is not enough: it is
     * also seen while the statement is being prepared, before it starts to run.
     */
    const running = async () => {
      const row = await db.one(
        `SELECT COUNT(*) AS n FROM information_schema.processlist WHERE db = '${db.name}' AND state = 'User sleep'`,
      );
      return Number(row.n);
    };

    const query = async (
      sql: string,
      { signal = new AbortController().signal, timeoutMs = LIMITS.timeoutMs } = {},
    ) => {
      if (!on.execute) throw new Error("no execute");
      const limits = { ...LIMITS, timeoutMs };
      const cursor = await on.execute({ sql, params: [], limits }, { signal });
      const rows = await cursor.next();
      await cursor.close();
      return rows;
    };

    const openThroughRepeater = async () => {
      const { host, port } = db.owner;
      if (typeof host !== "string" || typeof port !== "number") throw new Error("no server");
      repeater = await startRepeater(host, port);
      on = await connector.open(
        { ...db.owner, host: "127.0.0.1", port: repeater.port },
        testContext(),
      );
    };

    const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

    /**
     * The call already finished and the cut is still pending: nobody stopped waiting for it. If the
     * call had waited for it, by the time it ends the connector would have already closed that
     * connection.
     */
    const expectCutStillPending = async () => {
      while (repeater.held() === 0) await pause();
      // A round trip to the server: a close already made has time to reach the relay.
      await db.one("SELECT 1");
      expect(repeater.held()).toBe(1);
      expect(repeater.abandoned()).toBe(0);
    };

    /** Leaves a slow query running and cancels it, with the cut request held back. */
    const cancelWithTheCutHeld = async () => {
      await openThroughRepeater();
      const controller = new AbortController();
      const slow = query("SELECT SLEEP(20) AS s", { signal: controller.signal });
      const cancelled = expect(slow).rejects.toThrow("basta");
      while ((await running()) !== 1);
      repeater.hold();
      controller.abort(new Error("basta"));
      // It ends without the cut request having reached the server.
      await cancelled;
      await expectCutStillPending();
      // It keeps running. One waits to see it: the server can hide a row for an instant.
      while ((await running()) !== 1);
    };

    it("el llamado termina sin esperar el corte, y el siguiente sí lo espera", async () => {
      await cancelWithTheCutHeld();
      const next = query("SELECT 1");
      await pause(200);
      // Only the cut's connection is there: the next call did not open its own.
      expect(repeater.held()).toBe(1);
      repeater.release();
      expect(await next).toEqual([[1]]);
      while ((await running()) !== 0);
    });

    it("cerrar la sesión espera el corte pendiente", async () => {
      await cancelWithTheCutHeld();
      let closed = false;
      const closing = on.close().then(() => {
        closed = true;
      });
      await pause(200);
      expect(closed).toBe(false);
      repeater.release();
      await closing;
      while ((await running()) !== 0);
    });

    it("una consulta que pasa su plazo tampoco espera el corte", async () => {
      await openThroughRepeater();
      repeater.hold();
      await expect(query("SELECT SLEEP(20) AS s", { timeoutMs: 1000 })).rejects.toSatisfy(
        (error) => sourceErrorClass(error) === "timeout",
      );
      await expectCutStillPending();
    });

    it("cancelar mientras se corta por el tope de filas tampoco espera", async () => {
      await db.admin.query("CREATE TABLE IF NOT EXISTS many (i INT PRIMARY KEY)");
      const values = Array.from({ length: 1000 }, (_, i) => `(${i})`).join(",");
      await db.admin.query(`INSERT IGNORE INTO many VALUES ${values}`);
      await openThroughRepeater();
      if (!on.execute) throw new Error("no execute");
      const controller = new AbortController();
      // A billion rows: on reaching the cap the source keeps sending.
      const request = {
        sql: "SELECT a.i FROM many a, many b, many c",
        params: [],
        limits: { ...LIMITS, maxRows: 1 },
      };
      const cursor = await on.execute(request, { signal: controller.signal });
      repeater.hold();
      const cancelled = expect(cursor.next()).rejects.toThrow("basta");
      while (repeater.held() === 0) await pause();
      controller.abort(new Error("basta"));
      await cancelled;
      // The cut of the query, which is still pending, and that of the connection being abandoned.
      while (repeater.held() < 2) await pause();
      await db.one("SELECT 1");
      expect(repeater.abandoned()).toBe(0);
      const next = query("SELECT 1");
      await pause(200);
      // The next call waits for both: it did not open its own.
      expect(repeater.held()).toBe(2);
      repeater.release();
      expect(await next).toEqual([[1]]);
    });
  });
}
