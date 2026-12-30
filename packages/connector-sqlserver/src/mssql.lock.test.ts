/**
 * A query that waits for a lock has two clocks with the same deadline: the session's and the
 * server's (`LOCK_TIMEOUT`). Whichever gives the time first, it is an expired deadline. Here the
 * session's is stopped, so it is always the server that gives it. Against a real one
 * (`TEST_SQLSERVER_URL`).
 */
import { type ExecutionLimits, sourceErrorClass } from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createSqlServerConnector } from "./connector";
import { testContext } from "./testing/admin";
import { createTestDatabase, type TestDatabase } from "./testing/database";

const LIMITS: ExecutionLimits = { maxRows: 10, maxBatchRows: 10, timeoutMs: 1000 };

serviceSuite("sqlserver", ["TEST_SQLSERVER_URL"], "esperar un candado en SQL Server", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.sql("CREATE TABLE trabada (id int)");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await db?.drop();
  });

  it("si la hora la da el servidor, es plazo vencido y la sesión sigue usable", async () => {
    const config = await db.account((user) => [`ALTER ROLE db_datareader ADD MEMBER ${user}`]);
    const session = await createSqlServerConnector().open(config, testContext());
    const read = async () => {
      if (!session.execute) throw new Error("no execute");
      const request = { sql: "SELECT id FROM trabada", params: [], limits: LIMITS };
      const cursor = await session.execute(request, { signal: new AbortController().signal });
      const rows = await cursor.next();
      await cursor.close();
      return rows;
    };
    try {
      await db.sql("BEGIN TRANSACTION");
      try {
        await db.sql("INSERT INTO trabada VALUES (1)");
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        const failure = await read().then(() => "no error", sourceErrorClass);
        vi.useRealTimers();
        expect(failure).toBe("timeout");
      } finally {
        await db.sql("COMMIT TRANSACTION");
      }
      expect(await read()).toEqual([[1]]);
    } finally {
      await session.close();
    }
  });
});
