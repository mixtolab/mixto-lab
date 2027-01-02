/**
 * An answer that is asked for whole (`ExecuteRequest.whole`, ADR 0482): the server works it out to the end,
 * sharing the work among its processors, and delivers it in batches. What a cursor guarantees has to hold
 * here too: only reads, with the deadline, cut when cancelled, and nothing left behind. It needs
 * TEST_DATABASE_URL.
 */
import type {
  AnyConnector,
  ConnectorSession,
  ExecutionLimits,
  QueryParam,
  ResultCursor,
} from "@mixto/connectors";
import { sourceErrorClass } from "@mixto/connectors";
import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONFORMANCE_SCHEMA, postgresHarness } from "./testing";

const LIMITS: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };
const SCHEMA = `"${CONFORMANCE_SCHEMA}"`;
const SALES = `${SCHEMA}."many_sales"`;
const ROWS = 200_000;

let connector: AnyConnector;
let source: ConformanceSource;
/** Whoever administers the test server, inside the test database. */
let owner: Client;

beforeAll(async () => {
  connector = postgresHarness().connector;
  source = await postgresHarness().start(conformanceFixture());
  const url = new URL(process.env.TEST_DATABASE_URL ?? "");
  url.pathname = `/${String(source.config.database)}`;
  owner = new Client({ connectionString: url.toString() });
  await owner.connect();
  await owner.query(`
    create table ${SALES} as
      select g as id, 'store ' || g % 40 as store, (g % 1000)::numeric as amount from generate_series(1, ${ROWS}) g;
    analyze ${SALES};
    grant select on ${SALES} to public;
    -- The process that reads each row: whoever declares a function says that it can be shared out.
    create function ${SCHEMA}.own_process() returns int language plpgsql parallel safe
      as 'begin return pg_backend_pid(); end';
    -- A server without memory for several processes to share: it only answers the one that works alone.
    create function ${SCHEMA}.alone() returns int language plpgsql as $$
      begin
        if current_query() like 'execute %' then
          raise exception using errcode = 'disk_full', message = 'could not resize shared memory segment';
        end if;
        return 7;
      end $$;
    alter database "${String(source.config.database)}" set min_parallel_table_scan_size = 0;
    alter database "${String(source.config.database)}" set parallel_setup_cost = 0;
    alter database "${String(source.config.database)}" set parallel_tuple_cost = 0;
  `);
}, 60_000);

afterAll(async () => {
  await owner?.end().catch(() => {});
  await source?.stop();
});

async function open(config = source.config): Promise<ConnectorSession> {
  const { signal, log } = createTestContext();
  return connector.open(config, { signal, log, network: source.network });
}

async function start(
  session: ConnectorSession,
  sql: string,
  options: {
    readonly params?: readonly QueryParam[];
    readonly limits?: Partial<ExecutionLimits>;
    readonly whole?: boolean;
    readonly signal?: AbortSignal;
  } = {},
): Promise<ResultCursor> {
  const { execute } = session;
  if (execute === undefined) throw new Error("the session has no execute");
  return execute.call(
    session,
    {
      sql,
      params: options.params ?? [],
      limits: { ...LIMITS, ...options.limits },
      whole: options.whole ?? true,
    },
    { signal: options.signal ?? new AbortController().signal },
  );
}

async function batchesOf(cursor: ResultCursor): Promise<(readonly unknown[])[][]> {
  const batches: (readonly unknown[])[][] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      batches.push([...batch]);
    }
  } finally {
    await cursor.close();
  }
  return batches;
}

const rowsOf = async (cursor: ResultCursor) => (await batchesOf(cursor)).flat();

async function failure(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error("it was supposed to fail");
}

/** Nothing of a call is left in the session: neither what was prepared nor an open transaction. */
async function leftClean(session: ConnectorSession): Promise<void> {
  const [row] = await rowsOf(
    await start(session, "select count(*)::int from pg_prepared_statements", { whole: false }),
  );
  expect(row).toEqual([0]);
}

describe("an answer asked for whole", () => {
  it("if the server has no memory to share the work out, it is answered all the same", async () => {
    const session = await open();
    try {
      const sql = `select id, ${SCHEMA}.alone() as n from ${SALES} where id <= $1 order by id`;
      const params: QueryParam[] = [{ name: "p1", type: "integer", value: 2500 }];
      const rows = await rowsOf(await start(session, sql, { params }));
      expect(rows).toHaveLength(2500);
      expect(rows.at(-1)).toEqual([2500, 7]);
      // Nothing was left prepared, and the session serves for the next one.
      await leftClean(session);
      const counted = `select count(*)::int from ${SALES}`;
      expect(await rowsOf(await start(session, counted))).toEqual([[ROWS]]);
    } finally {
      await session.close();
    }
  });

  it("is worked out by several processors, and with a cursor by only one", async () => {
    const session = await open();
    const sql = `select ${SCHEMA}.own_process() as process, count(*)::int from ${SALES} group by 1`;
    const processes = async (whole: boolean) =>
      (await rowsOf(await start(session, sql, { whole }))).length;
    expect(await processes(false)).toBe(1);
    // The server shares out what it has free: with every process of it taken by other tests it works alone.
    await expect.poll(() => processes(true), { timeout: 20_000, interval: 200 }).toBeGreaterThan(1);
    await session.close();
  }, 40_000);

  it("brings the same rows as a cursor, in the same batches, and in the order of the query", async () => {
    const session = await open();
    const sql = `select id % 2500 as k, sum(amount) as total from ${SALES} group by 1 order by 1`;
    const whole = await batchesOf(await start(session, sql));
    expect(whole.map((batch) => batch.length)).toEqual([1000, 1000, 500]);
    expect(whole).toEqual(await batchesOf(await start(session, sql, { whole: false })));
    await leftClean(session);
    await session.close();
  });

  it("with as many rows as fit in its batches, asks once more and ends", async () => {
    const session = await open();
    const sql = `select id % 2000 as k, count(*)::int from ${SALES} group by 1`;
    expect((await batchesOf(await start(session, sql))).map((batch) => batch.length)).toEqual([
      1000, 1000,
    ]);
    const none = await start(session, `select store from ${SALES} where id < 0 group by 1`);
    expect(none.columns.map(({ name }) => name)).toEqual(["store"]);
    expect(await batchesOf(none)).toEqual([]);
    await session.close();
  });

  it("stops at the cap of rows, and what is closed halfway leaves the session ready", async () => {
    const session = await open();
    const sql = `select id, count(*)::int from ${SALES} group by 1`;
    const capped = await rowsOf(await start(session, sql, { limits: { maxRows: 1500 } }));
    expect(capped).toHaveLength(1500);
    const halfway = await start(session, sql);
    await halfway.next();
    await halfway.close();
    await leftClean(session);
    await session.close();
  });

  it("its values arrive as they are, whatever they carry", async () => {
    const session = await open();
    const texts = [
      "it's",
      "a\\b",
      "\\'; drop table x; --",
      'say "x"',
      "$1",
      "ñ 😀",
      "line\nline",
      "",
    ];
    for (const value of texts) {
      const params: QueryParam[] = [{ name: "value", type: "text", value }];
      const sql = "select $1::text as said, count(*)::int from generate_series(1, 2) group by 1";
      expect(await rowsOf(await start(session, sql, { params })), value).toEqual([[value, 2]]);
    }
    const params: QueryParam[] = [
      { name: "value", type: "text", value: null },
      { name: "value", type: "date", value: "2026-02-28" },
      { name: "value", type: "integer", value: 3 },
    ];
    const sql = `select $1::text, $2::date, sum($3::int)::int from generate_series(1, 2) group by 1, 2`;
    expect(await rowsOf(await start(session, sql, { params }))).toEqual([[null, "2026-02-28", 6]]);
    await session.close();
  });

  it("a value with a null character is rejected by the server, and is not written in the query", async () => {
    const session = await open();
    const params: QueryParam[] = [{ name: "value", type: "text", value: "a\0'); select 1" }];
    const sql = "select $1::text, count(*) from generate_series(1, 2) group by 1";
    const whole = await failure(start(session, sql, { params }));
    const cursor = await failure(start(session, sql, { params, whole: false }));
    expect(sourceErrorClass(whole)).toBe(sourceErrorClass(cursor));
    await leftClean(session);
    await session.close();
  });

  it("does not write, even with an account that can", async () => {
    const writer = source.writer;
    if (!writer) throw new Error("the source has no writer");
    const session = await open(writer);
    const table = `${SCHEMA}."largo"`;
    for (const [sql, kind] of [
      [`delete from ${table}`, "permission"],
      [`delete from ${table} returning *`, "permission"],
      [`update ${table} set etiqueta = 'x'`, "permission"],
      [`insert into ${table} values (999, 'x')`, "permission"],
      [`with gone as (delete from ${table} returning *) select count(*) from gone`, "permission"],
      [`select * from ${table} for update`, "permission"],
      [`select count(*) into other from ${table}`, "permission"],
      [`select 1; delete from ${table}`, "syntax"],
      ["rollback", "syntax"],
      ["set default_transaction_read_only = off", "syntax"],
      ["execute another", "syntax"],
      [`prepare another as delete from ${table}`, "syntax"],
    ] as const) {
      expect(sourceErrorClass(await failure(start(session, sql))), sql).toBe(kind);
      await leftCleanOf(session);
    }
    expect(await rowsOf(await start(session, `select count(*)::int from ${table}`))).toEqual([
      [250],
    ]);
    await session.close();
  });

  it("meets its deadline although the query removes it", async () => {
    const session = await open();
    const sql = `select set_config('statement_timeout', '0', true), pg_sleep(g) is null, count(*)
      from generate_series(1, 30) as g group by g`;
    const began = Date.now();
    const error = await failure(start(session, sql, { limits: { timeoutMs: 1000 } }));
    expect(sourceErrorClass(error)).toBe("timeout");
    expect(Date.now() - began).toBeLessThan(6000);
    await leftClean(session);
    await session.close();
  }, 20_000);

  it("is cut in the server when it is cancelled, with everything that was helping", async () => {
    const session = await open();
    const controller = new AbortController();
    const reason = new Error("cancelled by the test");
    const mark = "cancelled_whole_478";
    const sql = `select pg_sleep(0.01) is null as ${mark}, count(*) from ${SALES} group by 1`;
    const running = start(session, sql, { signal: controller.signal });
    running.catch(() => {});
    const busy = async () =>
      (
        await owner.query(
          "select 1 from pg_stat_activity where state = 'active' and query like $1 and pid <> pg_backend_pid()",
          [`%${mark}%`],
        )
      ).rowCount;
    await expect.poll(busy, { timeout: 10_000, interval: 20 }).toBeGreaterThan(0);
    const began = Date.now();
    controller.abort(reason);
    await expect(running).rejects.toBe(reason);
    expect(Date.now() - began).toBeLessThan(4000);
    await expect.poll(busy, { timeout: 4000, interval: 20 }).toBe(0);
    await leftClean(session);
    await session.close();
  }, 30_000);

  it("is not delivered if the query left changed how its rows are written", async () => {
    const session = await open();
    for (const [setting, value] of [
      ["client_encoding", "LATIN1"],
      ["extra_float_digits", "-5"],
    ] as const) {
      const sql = `select set_config('${setting}', '${value}', true), count(*) from generate_series(1, 2)`;
      const error = await failure(start(session, sql));
      expect(sourceErrorClass(error), setting).toBe("syntax");
    }
    await leftClean(session);
    await session.close();
  });
});

/** What a query prepared on its own stays in the session, as with a cursor: only what is ours is looked at. */
async function leftCleanOf(session: ConnectorSession): Promise<void> {
  const sql = "select count(*)::int from pg_prepared_statements where name = 'mixto_read'";
  expect(await rowsOf(await start(session, sql, { whole: false }))).toEqual([[0]]);
}
