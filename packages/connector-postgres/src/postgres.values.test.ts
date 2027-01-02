/**
 * What is looked at in each value before grouping (`POSTGRES_GROUPING`, ADR 0479), against a real server: the
 * expressions that are cheaper to run give the same as the ones that were used before, over every kind of value. It
 * needs TEST_DATABASE_URL.
 */
import { columnValueSql, type SqlDialect } from "@mixto/connectors";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POSTGRES_MANIFEST } from "./manifest";
import { CONFORMANCE_SCHEMA, postgresHarness } from "./testing";

const DIALECT = POSTGRES_MANIFEST.dialect as SqlDialect;
let client: Client;

beforeAll(async () => {
  client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  // Everything goes in temporary objects: they end with the connection.
  await client.query(`
    create domain pg_temp.padded as char(6);
    create domain pg_temp.named as text;
    create type pg_temp.mood as enum ('happy', 'sad');
    create type pg_temp.pair as (a int, b text);
  `);
});
afterAll(async () => {
  await client?.end();
});

/** Whether both expressions of `x` give the same, byte by byte, in each of those values. */
async function compared(ours: string, before: string, values: readonly string[]) {
  const { rows } = await client.query<{ same: boolean; ours: string | null }>(
    `select (${ours}) is not distinct from (${before}) as same, (${ours})::text as ours
     from (values ${values.map((one) => `(${one})`).join(", ")}) as t(x)`,
  );
  return rows;
}

describe("the text of a value", () => {
  const ours = columnValueSql(DIALECT, "text", "x");
  const before = `CASE WHEN num_nulls(x) = 0 THEN format('%s', x) COLLATE "C" END`;

  it.each([
    ["text", ["'a '::text", "''", "'ñandú 😀'", "null"]],
    ["varchar", ["'a '::varchar(9)", "''", "null"]],
    ["char(n), with its spaces", ["'ab'::char(6)", "''", "null"]],
    ["a domain over char(n), with its spaces", ["'ab'::pg_temp.padded", "null"]],
    ["a domain over text", ["'ab '::pg_temp.named", "null"]],
    ["an enumerated type", ["'sad'::pg_temp.mood", "null"]],
    ["a uuid", ["'0B0E0000-0000-4000-8000-00000000000A'::uuid", "null"]],
    [
      "a composite with some of its fields empty",
      ["row(1, null)::pg_temp.pair", "row(null, null)::pg_temp.pair", "null"],
    ],
    ["a list", ["array['a b', null]", "null"]],
    ["json", ["'{\"a\": null}'::jsonb", "'null'", "null"]],
    ["an address", ["'10.0.0.1/8'::inet", "null"]],
  ])("of %s is the one that was written before", async (_, values) => {
    const rows = await compared(ours, before, values);
    expect(rows.map(({ same }) => same)).toEqual(values.map(() => true));
  });

  it("keeps the spaces of a char(n), which turning it into text loses", async () => {
    const [row] = await compared(ours, before, ["'ab'::char(4)"]);
    expect(row?.ours).toBe("ab  ");
  });
});

describe("an exact number", () => {
  const ours = columnValueSql(DIALECT, "decimal", "x");
  const before = "CASE WHEN x - x = 0 THEN x END";

  it("is null if it is not finite, and otherwise is the same", async () => {
    const values = [
      "1.50",
      "0",
      "-0.000001",
      "1e130",
      "'NaN'",
      "'Infinity'",
      "'-Infinity'",
      "null",
    ];
    const typed = values.map((one) => `${one}::numeric`);
    const rows = await compared(ours, before, typed);
    expect(rows.every(({ same }) => same)).toBe(true);
    expect(rows.map((row) => row.ours === null)).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it.each(["smallint", "integer", "bigint", "numeric(10,2)", "double precision"])(
    "of type %s",
    async (type) => {
      const rows = await compared(ours, before, [`7::${type}`, `null::${type}`]);
      expect(rows.every(({ same }) => same)).toBe(true);
    },
  );
});

describe("any of the values of a group (ADR 0482)", () => {
  it.each([
    ["text", "text", ["'a '::text", "''", "null"]],
    ["text", "a list", ["array['a b', null]", "array[]::text[]", "null"]],
    ["text", "a composite", ["row(null, null)::pg_temp.pair", "null"]],
    ["text", "an enumerated type", ["'sad'::pg_temp.mood", "null"]],
    ["integer", "bigint", ["9007199254740993", "null"]],
    ["decimal", "numeric", ["1.50", "'NaN'::numeric", "null"]],
    ["float", "double precision", ["0.1::float8 + 0.2::float8", "'-0'::float8", "null"]],
    ["boolean", "boolean", ["false", "null"]],
    ["date", "date", ["'2026-12-31'::date", "null"]],
    ["datetime", "timestamptz", ["'2026-12-31T23:59:59.123456Z'::timestamptz", "null"]],
    ["time", "time", ["'23:59:59.5'::time", "null"]],
    ["json", "json", ["'{\"a\":  null}'::json", "null"]],
    ["json", "jsonb", ["'[1, 2]'::jsonb", "'null'::jsonb", "null"]],
    ["binary", "bytea", ["'\\x00ff'::bytea", "''::bytea", "null"]],
  ] as const)("read as %s, of %s, is the one of its only row", async (type, _, values) => {
    const template = DIALECT.grouping?.anyInGroup ?? "";
    expect(template).toContain("{x}");
    const any = template.replaceAll("{x}", "v");
    const rows = `select g, ${columnValueSql(DIALECT, type, "x")} as v
      from (values ${values.map((one, g) => `(${g}, ${one})`).join(", ")}) as t(g, x)`;
    const { rows: found } = await client.query<{ one: string | null; any: string | null }>(
      `select r.v::text as one, a.v::text as any from (${rows}) r
       join (select g, ${any} as v from (${rows}) y group by g) a using (g)`,
    );
    expect(found).toHaveLength(values.length);
    for (const { one, any: taken } of found) expect(taken).toBe(one);
  });
});

describe("the session", () => {
  it("does not compile the queries to machine code", async () => {
    const harness = postgresHarness();
    const { conformanceFixture } = await import("@mixto/connectors/conformance");
    const { createTestContext } = await import("@mixto/connectors/testing");
    const source = await harness.start(conformanceFixture());
    try {
      const { signal, log } = createTestContext();
      const session = await harness.connector.open(source.config, {
        signal,
        log,
        network: source.network,
      });
      const cursor = await session.execute?.call(
        session,
        {
          sql: `select current_setting('jit') as jit, count(*)::int from "${CONFORMANCE_SCHEMA}"."largo"`,
          params: [],
          limits: { maxRows: 5, maxBatchRows: 5, timeoutMs: 10_000 },
        },
        { signal },
      );
      expect(await cursor?.next()).toEqual([["off", 250]]);
      await cursor?.close();
      await session.close();
    } finally {
      await source.stop();
    }
  });
});
