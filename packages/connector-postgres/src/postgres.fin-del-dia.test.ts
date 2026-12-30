/**
 * The end of the day and the leap second, against a real Postgres (ADR 0089).
 *
 * `time '24:00:00'` is a legitimate Postgres value and arrived null; `timestamp '… 24:00:00'` and
 * `timestamptz '… 24:00:00'` are delivered by the database as the start of the next day, and the
 * converter discarded them on reading the source text. These tests fail with the previous code.
 */
import {
  type AnyConnector,
  type ConnectorContext,
  type ConnectorSession,
  type ExecutionLimits,
  toCommonValue,
} from "@mixto/connectors";
import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postgresHarness } from "./testing";

const LIMITS: ExecutionLimits = { maxRows: 100, maxBatchRows: 100, timeoutMs: 60_000 };

let connector: AnyConnector;
let source: ConformanceSource;
let session: ConnectorSession;

beforeAll(async () => {
  connector = postgresHarness().connector;
  source = await postgresHarness().start(conformanceFixture());
  const base = createTestContext();
  const context: ConnectorContext = { signal: base.signal, log: base.log, network: source.network };
  session = await connector.open(source.config, context);
}, 60_000);

afterAll(async () => {
  await session?.close();
  await source?.stop();
});

async function firstRow(sql: string): Promise<readonly unknown[]> {
  const { execute } = session;
  if (!execute) throw new Error("the session has no execute");
  const cursor = await execute.call(
    session,
    { sql, params: [], limits: LIMITS },
    { signal: new AbortController().signal },
  );
  try {
    const batch = await cursor.next();
    const row = batch?.[0];
    if (!row) throw new Error("no row");
    return row;
  } finally {
    await cursor.close();
  }
}

/** All the rows of a query, up to `maxRows`. */
async function allRows(sql: string, maxRows: number): Promise<(readonly unknown[])[]> {
  const { execute } = session;
  if (!execute) throw new Error("the session has no execute");
  const cursor = await execute.call(
    session,
    { sql, params: [], limits: { ...LIMITS, maxRows, maxBatchRows: 500 } },
    { signal: new AbortController().signal },
  );
  const rows: (readonly unknown[])[] = [];
  try {
    for (;;) {
      const batch = await cursor.next();
      if (batch === null) break;
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return rows;
}

const ZONES = ["UTC", "Asia/Tokyo", "America/Santiago", "Pacific/Kiritimati"] as const;

describe("el fin del día y el segundo intercalar llegan, nunca nulos", () => {
  it("`time` entrega el fin del día y el segundo 60 pasa al minuto siguiente", async () => {
    const [a, b, c, d, e] = await firstRow(
      `select time '24:00:00', time '24:00', time '23:59:60', time '12:00:60',
              time '23:59:59.9999995'`,
    );
    expect(a).toBe("24:00:00");
    expect(b).toBe("24:00:00");
    expect(c).toBe("24:00:00");
    expect(d).toBe("12:01:00");
    // The database rounds it to a microsecond: the edge of the day is the end of the day.
    expect(e).toBe("24:00:00");
  });

  it("`timetz` llega como texto, tal como lo escribe la base", async () => {
    const [value] = await firstRow("select timetz '24:00:00+02'");
    expect(value).toBe("24:00:00+02");
  });

  it("`timestamp` con 24:00:00 es el comienzo del día siguiente", async () => {
    const row = await firstRow(
      `select timestamp '2024-01-01 24:00:00', timestamp '2024-12-31 24:00:00',
              timestamp '2016-12-31 23:59:60', timestamp '2024-01-01 12:00:60'`,
    );
    expect(row).toEqual([
      "2024-01-02T00:00:00",
      "2025-01-01T00:00:00",
      "2017-01-01T00:00:00",
      "2024-01-01T12:01:00",
    ]);
  });

  for (const zone of ZONES) {
    it(`\`timestamptz\` con 24:00:00 es el mismo instante, con la zona ${zone}`, async () => {
      const row = await firstRow(
        `select timestamptz '2024-01-01 24:00:00+00', timestamptz '2024-01-01 24:00:00+02',
                timestamptz '2016-12-31T23:59:60Z', timestamptz '2016-12-31 23:59:60+02:30',
                set_config('timezone', '${zone}', true)`,
      );
      expect(row.slice(0, 4), zone).toEqual([
        "2024-01-02T00:00:00Z",
        "2024-01-01T22:00:00Z",
        "2017-01-01T00:00:00Z",
        "2016-12-31T21:30:00Z",
      ]);
    });
  }

  it("un segundo intercalar con fracción llega como lo lee la base, y no nulo", async () => {
    // That of 31-Dec-2016, written with the time of a place: in UTC it was at 23:59:60.
    const written = [
      ["time", "time", "12:00:60.5"],
      ["timestamp", "datetime", "2016-06-30 12:00:60.5"],
      ["timestamptz", "datetime", "2017-01-01T08:59:60.5+09:00"],
    ] as const;
    const row = await firstRow(
      `select ${written.map(([type, , text]) => `${type} '${text}'`).join(", ")}`,
    );
    expect(row).toEqual(["12:01:00.5", "2016-06-30T12:01:00.5", "2017-01-01T00:00:00.5Z"]);
    // The same text, as an API or a file delivers it, gives the same value.
    expect(written.map(([, type, text]) => toCommonValue(type, text))).toEqual(row);
  });

  it("lo escrito con hora 24 o segundo 60: llega lo que la base acepta, y lo que rechaza es un error", async () => {
    const clocks: string[] = [];
    for (const hour of ["00", "12", "23", "24", "25"]) {
      for (const minute of ["00", "58", "59", "60"]) {
        for (const second of ["00", "59", "60", "61"]) {
          // Up to six digits: the database rounds those that follow and the converter keeps them.
          for (const fraction of ["", ".000", ".5", ".000001", ".999999"]) {
            clocks.push(`${hour}:${minute}:${second}${fraction}`);
          }
        }
      }
    }
    const cases = [
      { source: "time", type: "time", write: (clock: string) => clock },
      { source: "timestamp", type: "datetime", write: (clock: string) => `2016-12-31 ${clock}` },
      {
        source: "timestamptz",
        type: "datetime",
        write: (clock: string) => `2017-01-01T${clock}+09:00`,
      },
      // The last day of the calendar: what passes to the next day does not fit, and the rest does.
      { source: "timestamp", type: "datetime", write: (clock: string) => `9999-12-31 ${clock}` },
      { source: "timestamptz", type: "datetime", write: (clock: string) => `9999-12-31T${clock}Z` },
    ] as const;
    for (const { source, type, write } of cases) {
      const texts = clocks.map(write);
      const rows = await allRows(
        `select x, case when pg_input_is_valid(x, '${source}') then (x::${source})::text end
           from unnest(array[${texts.map((text) => `'${text}'`).join(", ")}])
             with ordinality as u(x, n)
          order by n`,
        texts.length,
      );
      expect(rows.length).toBe(texts.length);
      let accepted = 0;
      let rejected = 0;
      for (const [written, read] of rows) {
        const label = `${source} '${String(written)}'`;
        if (typeof read !== "string") {
          // What the database rejects is an error, as in it: never a null (the team, 21-Nov-2026).
          rejected += 1;
          expect(() => toCommonValue(type, written), label).toThrow();
          continue;
        }
        // What the database accepts arrives as it reads it. If it falls in year 10000, it arrives
        // null.
        const expected = toCommonValue(type, read);
        if (expected !== null) accepted += 1;
        expect(toCommonValue(type, written), label).toBe(expected);
      }
      // The comparison is not empty: the database accepts and rejects many of these texts.
      expect(accepted, source).toBeGreaterThan(40);
      expect(rejected, source).toBeGreaterThan(200);
    }
  });

  it("el comienzo del día siguiente en el borde del calendario llega nulo, porque no cabe", async () => {
    const [local] = await firstRow("select timestamp '9999-12-31 24:00:00'");
    expect(local).toBeNull();
  });
});
