/**
 * A date grouped by a level (ADR 0332), against real databases: each shape is calculated twice, with
 * all the rows in the shape engine and with the periods written into the source query. They have to
 * give the same, also when two periods are compared.
 *
 * The data is made up: nulls, instants around midnight and around a change of time, weeks that cross
 * the year and a leap day. It needs TEST_DATABASE_URL, TEST_MYSQL_URL, TEST_MARIADB_URL and
 * TEST_SQLSERVER_URL.
 */
import { randomBytes, randomUUID } from "node:crypto";
import {
  createMariadbConnector,
  createMysqlConnector,
  MARIADB_MANIFEST,
  MYSQL_MANIFEST,
} from "@mixto/connector-mysql";
import { createTestDatabase as createMysqlDatabase } from "@mixto/connector-mysql/testing";
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount } from "@mixto/connector-postgres/testing";
import { createSqlServerConnector, SQLSERVER_MANIFEST } from "@mixto/connector-sqlserver";
import { createTestDatabase as createSqlServerDatabase } from "@mixto/connector-sqlserver/testing";
import type {
  AnyConnector,
  ColumnInfo,
  CommonType,
  ConnectorSession,
  Row,
  SqlDialect,
} from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { serviceSuite } from "@mixto/connectors/testing/services";
import type { TestService } from "@mixto/connectors/testing/services-env";
import {
  type AccessDecision,
  groupField,
  type PageShape,
  PERIOD_LEVELS,
  type PeriodLevel,
} from "@mixto/core";
import { createTestDatabase } from "@mixto/db/testing";
import { createPostgresMaterializationStore, POSTGRES_STORE_DIALECT } from "@mixto/platform";
import {
  addDays,
  type CompareInput,
  type CompiledQuery,
  compareInSource,
  comparePeriod,
  compareShaped,
  compileShapeQuery,
  type DateRange,
  datetimeKinds,
  openAccessGate,
  type PeriodPlan,
  type PushdownQuery,
  pairedRequest,
  planCalendar,
  planShift,
  type ShapeContext,
  type ShapedResult,
  type ShapeRequest,
  shapeInSource,
  shapeResult,
} from "@mixto/query";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const pad = (n: number) => String(n).padStart(2, "0");

/** A day and a time of it, both in UTC for the instant and as written for the rest. */
const EDGES: readonly [string, string][] = [
  ["2024-02-29", "12:00:00"],
  ["2025-12-28", "23:59:59"],
  ["2025-12-29", "00:00:00"],
  ["2025-12-31", "23:59:59"],
  ["2026-01-01", "02:30:00"],
  ["2026-01-01", "03:00:00"],
  ["2026-01-04", "11:00:00"],
  ["2026-01-05", "00:00:00"],
  // Around the changes of time of Santiago and Auckland.
  ["2026-04-04", "13:59:59"],
  ["2026-04-05", "02:59:59"],
  ["2026-04-05", "03:00:00"],
  ["2026-09-06", "03:59:59"],
  ["2026-09-06", "04:00:00"],
  ["2026-09-26", "14:00:00"],
];

interface Event {
  readonly day: string | null;
  readonly time: string;
  readonly channel: string | null;
  readonly amount: number;
}

const EVENTS: readonly Event[] = [
  ...EDGES.map(([day, time], i) => ({ day, time, channel: "web", amount: i + 1 })),
  // Two years and a half of rows, every few days, at every hour.
  ...Array.from({ length: 420 }, (_, i) => ({
    day: i % 41 === 0 ? null : addDays("2024-07-01", Math.floor(i * 2.2)),
    time: `${pad((i * 7) % 24)}:${pad((i * 13) % 60)}:00`,
    channel: i % 17 === 0 ? null : (["web", "tienda", "fono"][i % 3] ?? null),
    amount: (i % 23) - 3,
  })),
];

const COLUMNS: readonly { readonly name: string; readonly type: CommonType }[] = [
  { name: "id", type: "integer" },
  { name: "dia", type: "date" },
  { name: "momento", type: "datetime" },
  { name: "instante", type: "datetime" },
  { name: "canal", type: "text" },
  { name: "monto", type: "integer" },
];

/** The rows as they are inserted, with the instant written as each database reads it. */
const inserted = (instant: (day: string, time: string) => string): string => {
  const quoted = (value: string | null) => (value === null ? "null" : `'${value}'`);
  const rows = EVENTS.map(({ day, time, channel, amount }, i) => {
    const wall = day === null ? null : `${day} ${time}`;
    const zoned = day === null ? null : instant(day, time);
    return `(${i + 1},${quoted(day)},${quoted(wall)},${quoted(zoned)},${quoted(channel)},${amount})`;
  });
  return `insert into eventos values ${rows.join(",")}`;
};

interface Source {
  readonly connector: AnyConnector;
  readonly dialect: SqlDialect;
  readonly config: unknown;
  /** The dataset query, and the name of the table in it. */
  readonly table: string;
  readonly stop: () => Promise<void>;
}

const postgresConfig = (at: string, user: string, password: string) => {
  const url = new URL(at);
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user,
    password,
    sslMode: "disable",
  };
};

async function startPostgres(): Promise<Source> {
  const t = await createTestDatabase();
  const reader = await createReaderAccount(t.url);
  await t.db.$client.query(
    `create table eventos (id integer, dia date, momento timestamp, instante timestamptz,
       canal text, monto integer)`,
  );
  await t.db.$client.query(inserted((day, time) => `${day}T${time}Z`));
  return {
    connector: createPostgresConnector(),
    dialect: POSTGRES_MANIFEST.dialect,
    config: postgresConfig(t.url, reader.user, reader.password),
    table: "eventos",
    stop: async () => {
      await t.drop();
      await reader.drop();
    },
  };
}

/** The copy the app saves (ADR 0226), where files and APIs are read through. */
async function startCopy(): Promise<Source> {
  const t = await createTestDatabase();
  const store = createPostgresMaterializationStore({
    pool: t.db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
  });
  const owner = { workspaceId: randomUUID(), connectionId: randomUUID() };
  const rows = EVENTS.map(({ day, time, channel, amount }, i) => [
    i + 1,
    day,
    day === null ? null : `${day}T${time}`,
    day === null ? null : `${day}T${time}Z`,
    channel,
    amount,
  ]);
  await store.replaceTable({ ...owner, table: "eventos", columns: COLUMNS, rows: [rows] });
  const { schema } = await store.placeOf(owner);
  const reader = await createReaderAccount(t.url);
  await t.db.$client.query(`grant usage on schema "${schema}" to "${reader.user}"`);
  await t.db.$client.query(`grant select on "${schema}"."eventos" to "${reader.user}"`);
  return {
    connector: createPostgresConnector(),
    dialect: POSTGRES_STORE_DIALECT,
    config: postgresConfig(t.url, reader.user, reader.password),
    table: `"${schema}"."eventos"`,
    stop: async () => {
      await store.close();
      await t.drop();
      await reader.drop();
    },
  };
}

const startMysql = (service: "mysql" | "mariadb") => async (): Promise<Source> => {
  const mariadb = service === "mariadb";
  const source = await createMysqlDatabase(mariadb ? "TEST_MARIADB_URL" : "TEST_MYSQL_URL");
  await source.admin.query("set time_zone = '+00:00'");
  await source.admin.query(
    `create table eventos (id int primary key, dia date, momento datetime, instante timestamp null,
       canal varchar(20), monto int)`,
  );
  await source.admin.query(inserted((day, time) => `${day} ${time}`));
  return {
    connector: mariadb ? createMariadbConnector() : createMysqlConnector(),
    dialect: (mariadb ? MARIADB_MANIFEST : MYSQL_MANIFEST).dialect,
    config: source.reader,
    table: "eventos",
    stop: () => source.drop(),
  };
};

async function startSqlServer(): Promise<Source> {
  const source = await createSqlServerDatabase();
  await source.sql(
    `create table eventos (id int primary key, dia date, momento datetime2(0),
       instante datetimeoffset(0), canal varchar(20), monto int)`,
  );
  // SQL Server takes at most a thousand rows in one `VALUES`.
  await source.sql(inserted((day, time) => `${day}T${time}+00:00`));
  return {
    connector: createSqlServerConnector(),
    dialect: SQLSERVER_MANIFEST.dialect,
    config: await source.account((user) => [`GRANT SELECT TO ${user}`]),
    table: "eventos",
    stop: () => source.drop(),
  };
}

const SERVICES: readonly [string, TestService, string, () => Promise<Source>][] = [
  ["postgres", "postgres", "TEST_DATABASE_URL", startPostgres],
  ["la copia de la app", "postgres", "TEST_DATABASE_URL", startCopy],
  ["mysql", "mysql", "TEST_MYSQL_URL", startMysql("mysql")],
  ["mariadb", "mariadb", "TEST_MARIADB_URL", startMysql("mariadb")],
  ["sqlserver", "sqlserver", "TEST_SQLSERVER_URL", startSqlServer],
];

const ZONES = ["UTC", "America/Santiago", "Pacific/Auckland"] as const;
const DATE_COLUMNS = ["dia", "momento", "instante"] as const;

const MEASURES = [
  { name: "total", agg: "sum", field: "monto" },
  { name: "filas", agg: "count_rows" },
] as const;

const grouped = (field: string, level: PeriodLevel, more: Partial<PageShape> = {}): PageShape => ({
  groupBy: [{ field, level }],
  measures: [...MEASURES],
  sort: [{ field, direction: "asc" }],
  ...more,
});

const requestOf = (shape: PageShape): ShapeRequest => ({
  shape,
  slots: {
    x: (shape.groupBy ?? []).map(groupField),
    y: (shape.measures ?? []).map((m) => m.name),
  },
});

describe.each(SERVICES)("%s", (_where, service, variable, start) => {
  serviceSuite(service, [variable], "a date grouped by a level, at the source", () => {
    let source: Source;
    let session: ConnectorSession;
    let columns: readonly ColumnInfo[];
    let everything: readonly Row[];

    beforeAll(async () => {
      source = await start();
      session = await source.connector.open(source.config as never, {
        signal: new AbortController().signal,
        network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
        log: { debug() {}, info() {}, warn() {}, error() {} },
      });
      const all = await execute({ sql: `select * from ${source.table} order by id`, params: [] });
      columns = all.columns;
      everything = all.rows;
      expect(everything).toHaveLength(EVENTS.length);
    }, 60_000);
    afterAll(async () => {
      await session?.close();
      await source?.stop();
    });

    async function execute({ sql, params }: CompiledQuery) {
      if (!session.execute) throw new Error("la sesión no trae execute");
      const limits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 30_000 };
      const call = { signal: new AbortController().signal };
      const cursor = await session.execute({ sql, params, limits }, call);
      const rows: Row[] = [];
      try {
        for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
          rows.push(...batch);
        }
      } finally {
        await cursor.close();
      }
      return { columns: cursor.columns, rows, truncated: false };
    }

    const contextFor = (timezone: string, weekStart = 1): ShapeContext => ({
      timezone,
      locale: "es",
      weekStart,
      variables: {},
    });

    /** The query of the dataset, narrowed to the days of a range as the date is written. */
    const queryOf = (range: DateRange | null, field = "dia"): CompiledQuery => ({
      sql:
        range === null
          ? `select * from ${source.table}`
          : `select * from ${source.table} where ${field} >= '${range.from}' and ${field} < '${addDays(range.to, 1)}'`,
      params: [],
    });

    const ran =
      (origin: CompiledQuery, access: AccessDecision | null = null) =>
      async (query: PushdownQuery) => {
        // The cache key comes from the written question: nothing in it is lost on writing it.
        const written = JSON.parse(JSON.stringify(query)) as PushdownQuery;
        const answer = await execute(
          compileShapeQuery(written, origin, source.dialect, access, columns),
        );
        return { ...answer, exactDecimals: source.dialect.exactNumbers?.decimals };
      };

    async function inSource(request: ShapeRequest, context: ShapeContext, origin: CompiledQuery) {
      const rows = (await execute(origin)).rows;
      const prepared = await shapeInSource({
        columns,
        datetimeKinds: datetimeKinds(columns, rows),
        request,
        context,
        run: ran(origin),
        shape: async (input, asked) => shapeResult(input, asked, context),
      });
      return shapeResult(prepared.input, prepared.request, context);
    }

    async function inEngine(request: ShapeRequest, context: ShapeContext) {
      return shapeResult({ columns, rows: everything, truncated: false }, request, context);
    }

    /** Both, and that they are the same. Gives the one of the engine. */
    async function same(shape: PageShape, context: ShapeContext): Promise<ShapedResult> {
      const request = requestOf(shape);
      const engine = await inEngine(request, context);
      const found = await inSource(request, context, queryOf(null));
      expect(found.rows, JSON.stringify([shape, context.timezone])).toEqual(engine.rows);
      expect(found.columns).toEqual(engine.columns);
      return engine;
    }

    it("reads an instant as one: with its zone", () => {
      expect(datetimeKinds(columns, everything)).toMatchObject({
        momento: "wall",
        instante: "instant",
      });
    });

    it.each(PERIOD_LEVELS)(
      "gives the same by %s as with every row",
      async (level) => {
        for (const field of DATE_COLUMNS) {
          // A date and a time as written do not move with the zone.
          for (const zone of field === "instante" ? ZONES : [ZONES[1]]) {
            const found = await same(grouped(field, level), contextFor(zone));
            expect(found.rows.length).toBeGreaterThan(2);
          }
        }
      },
      60_000,
    );

    it("starts the week on any day of it", async () => {
      for (let weekStart = 1; weekStart <= 7; weekStart += 1) {
        await same(grouped("dia", "week"), contextFor("America/Santiago", weekStart));
        await same(grouped("instante", "week"), contextFor("Pacific/Auckland", weekStart));
      }
    }, 60_000);

    it("groups a date by its level next to another column, filtered, cut and with the rest", async () => {
      const context = contextFor("America/Santiago");
      const two = await same(
        {
          groupBy: [{ field: "dia", level: "quarter" }, "canal"],
          measures: [...MEASURES],
          sort: [
            { field: "dia", direction: "asc" },
            { field: "canal", direction: "asc" },
          ],
        },
        context,
      );
      expect(two.rows.length).toBeGreaterThan(10);
      await same(
        grouped("dia", "month", {
          filters: [{ field: "dia", op: "gte", value: { kind: "value", value: "2025-03-15" } }],
        }),
        context,
      );
      const rest = await same(
        grouped("instante", "month", {
          sort: [{ field: "total", direction: "desc" }],
          limit: { count: 3, rest: true },
        }),
        context,
      );
      expect(rest.restRow).toBe(3);
    }, 60_000);

    it("gives no rows for a source without any", async () => {
      const request = requestOf(grouped("dia", "month"));
      const found = await inSource(request, contextFor("UTC"), queryOf(YEARS_AHEAD));
      expect(found.rows).toEqual([]);
    });

    it("respects a row policy and a column that arrives empty", async () => {
      const access: AccessDecision = {
        rows: {
          kind: "filtered",
          filters: [{ column: "canal", type: "text", values: ["web"] }],
        },
        hidden: [],
        masked: ["momento"],
        required: ["canal", "momento"],
        compared: [{ column: "canal", type: "text" }],
      };
      const context = contextFor("America/Santiago");
      const gate = openAccessGate(access, columns);
      const rows = everything.map((row) => gate.admit(row)).filter((row) => row !== null);
      for (const field of DATE_COLUMNS) {
        const request = requestOf(grouped(field, "month"));
        const engine = shapeResult(
          { columns: gate.columns, rows, truncated: false },
          request,
          context,
        );
        const prepared = await shapeInSource({
          columns: gate.columns,
          datetimeKinds: datetimeKinds(gate.columns, rows),
          request,
          context,
          run: ran(queryOf(null), access),
          shape: async (input, asked) => shapeResult(input, asked, context),
        });
        const found = shapeResult(prepared.input, prepared.request, context);
        expect(found.rows, field).toEqual(engine.rows);
        // The empty column is a single group without a date.
        if (field === "momento") expect(found.rows.map((row) => row[0])).toEqual([null]);
        else expect(found.rows.length).toBeGreaterThan(2);
      }
    }, 60_000);

    /** The comparison with every row, and that of the two summaries of the source. */
    async function compared(
      field: "dia" | "momento",
      level: PeriodLevel,
      plan: PeriodPlan,
      more: Partial<PageShape> = {},
      /** Days before each range that the dataset brings: the first of a stretch begun there. */
      early = 0,
    ) {
      const context = contextFor("America/Santiago");
      const request = requestOf(grouped(field, level, more));
      const input: CompareInput = {
        request,
        context,
        datasetMeasures: new Set(["monto"]),
        path: "/widgets/0/data/compare",
        rangeColumn: field,
      };
      const from = (range: DateRange) => ({ from: addDays(range.from, -early), to: range.to });
      const current = queryOf(from(plan.current), field);
      const fetch = plan.fetch === null ? null : queryOf(from(plan.fetch), field);
      const engine = comparePeriod(
        input,
        await execute(current),
        fetch === null ? null : await execute(fetch),
        plan,
      );
      const paired = pairedRequest(request);
      const shaped = await inSource(paired, context, current);
      const otherRows = fetch === null ? [] : (await execute(fetch)).rows;
      const summarized = await compareInSource({
        compare: input,
        columns,
        datetimeKinds: datetimeKinds(columns, otherRows),
        plan,
        current: shaped,
        run: ran(fetch ?? current),
        shape: async (rows, asked) => shapeResult(rows, asked, context),
        align: async (other) => {
          const { compared, paired: seen } = compareShaped(input, shaped, {
            kind: "period",
            plan,
            other,
          });
          return {
            measures: compared.measures,
            values: compared.rows.map((row) => row.values.map((v) => v.comparison)),
            paired: seen,
          };
        },
      });
      const figures = (result: typeof engine) => ({
        rows: result.current.rows,
        values: result.rows.map((row) => row.values.map((v) => v.comparison)),
      });
      expect(summarized.values, `${field} ${level}`).toEqual(figures(engine).values);
      expect(shaped.rows).toEqual(engine.current.rows);
      return engine;
    }

    const HALF: DateRange = { from: "2026-01-01", to: "2026-06-30" };
    const WEEKS: DateRange = { from: "2025-12-29", to: "2026-02-08" };

    it.each(["dia", "momento"] as const)(
      "compares %s by period against the source the same as with every row",
      async (field) => {
        for (const level of PERIOD_LEVELS) {
          const year = planShift({ kind: "shift", amount: 1, unit: "year" }, HALF);
          const found = await compared(field, level, year);
          expect(found.rows.some((row) => row.values[0]?.comparison !== null)).toBe(true);
          await compared(field, level, planShift({ kind: "previous_period" }, WEEKS));
        }
      },
      60_000,
    );

    // The rows are read as the first days of stretches (ADR 0330): what counts here is that both
    // ways place them the same, the one begun before the range too.
    it("compares points that are stretches the same as with every row", async () => {
      const previous = planShift({ kind: "previous_period" }, WEEKS, WEEKS.to, "week");
      for (const level of ["day", "week", "month", "quarter", "year"] as const) {
        const found = await compared("dia", level, previous, {}, 1);
        expect(found.rows.some((row) => row.values[0]?.comparison !== null)).toBe(true);
      }
      const range = { from: "2026-01-31", to: "2026-05-31" };
      const year = { kind: "shift", amount: 1, unit: "year" } as const;
      for (const level of ["month", "quarter"] as const) {
        const months = planShift(year, range, range.to, "month");
        const found = await compared("dia", level, months, {}, 1);
        // January only has the month begun before the range, and it is compared.
        expect(found.current.rows[0]?.[0]).toBe("2026-01-01");
        expect(found.rows[0]?.values[0]?.comparison).not.toBeNull();
      }
    }, 60_000);

    it("compares only the dates a calendar pairs, when they are scattered", async () => {
      // Each day with the one 364 before, but for every ninth, which has none.
      const pairs = new Map<string, string>();
      for (let day = WEEKS.from, i = 0; day <= WEEKS.to; day = addDays(day, 1), i += 1) {
        if (i % 9 !== 0) pairs.set(day, addDays(day, -364));
      }
      const plan = planCalendar(
        {
          range: { from: addDays(WEEKS.from, -364), to: addDays(WEEKS.to, -364) },
          pairs,
          contiguous: false,
        },
        WEEKS,
      );
      await compared("dia", "week", plan);
      await compared("dia", "month", plan);
      // The rest of the other period adds only the days that are paired.
      const cut: Partial<PageShape> = {
        sort: [{ field: "total", direction: "desc" }],
        limit: { count: 1, rest: true },
      };
      expect((await compared("dia", "month", plan, cut)).current.restRow).toBe(1);
      await compared("dia", "week", plan, cut);
    }, 60_000);

    it("compares a cut list of periods with its rest", async () => {
      const year = planShift({ kind: "shift", amount: 1, unit: "year" }, HALF);
      const found = await compared("dia", "month", year, {
        sort: [{ field: "total", direction: "desc" }],
        limit: { count: 3, rest: true },
      });
      expect(found.current.restRow).toBe(3);
    }, 60_000);
  });
});

/** A range after the last row. */
const YEARS_AHEAD: DateRange = { from: "2040-01-01", to: "2040-12-31" };
