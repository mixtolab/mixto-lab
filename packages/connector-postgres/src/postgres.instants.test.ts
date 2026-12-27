/**
 * Un instante en el borde del calendario con otra zona de la sesión: contra un Postgres de
 * verdad.
 *
 * Con otra `timezone` el servidor escribe el mismo instante con la hora de ese lugar: el
 * `9999-12-31 23:00:00+00` sale como `10000-01-01 08:00:00+09`, y el `0001-01-01 00:00:00+00`
 * como un año a. C. Antes del arreglo el conversor miraba el año antes de llevarlo a UTC y
 * entregaba `null` sin aviso. Todas estas pruebas fallan con el código anterior.
 */
import type {
  AnyConnector,
  ConnectorContext,
  ConnectorSession,
  ExecutionLimits,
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

const ZONES = [
  "UTC",
  "Asia/Tokyo",
  "America/Santiago",
  "Asia/Kolkata",
  "Asia/Kathmandu",
  "America/St_Johns",
  "Europe/Amsterdam",
  "Pacific/Kiritimati",
  "Etc/GMT+12",
  "Etc/GMT-14",
] as const;

const INSTANTS = [
  ["0001-01-01 00:00:00+00", "0001-01-01T00:00:00Z"],
  ["0001-01-01 12:00:00.5+00", "0001-01-01T12:00:00.5Z"],
  ["0001-01-01 23:59:59+00", "0001-01-01T23:59:59Z"],
  ["9999-12-31 00:00:00+00", "9999-12-31T00:00:00Z"],
  ["9999-12-31 23:00:00+00", "9999-12-31T23:00:00Z"],
  ["9999-12-31 23:59:59.999999+00", "9999-12-31T23:59:59.999999Z"],
] as const;

describe("un instante en el borde del calendario, con otra zona de la sesión", () => {
  for (const zone of ZONES) {
    it(`llega con su valor con la zona ${zone}`, async () => {
      for (const [literal, expected] of INSTANTS) {
        const [value] = await firstRow(
          `select timestamptz '${literal}' as t, set_config('timezone', '${zone}', true)`,
        );
        expect(value, `${literal} en ${zone}`).toBe(expected);
      }
    });
  }

  it("lo que de verdad cae fuera del rango sigue llegando nulo", async () => {
    for (const literal of ["10000-01-01 00:00:00+00", "0001-12-31 23:59:59 BC"]) {
      for (const zone of ["UTC", "Asia/Tokyo", "America/Santiago"]) {
        const [value] = await firstRow(
          `select timestamptz '${literal}' as t, set_config('timezone', '${zone}', true)`,
        );
        expect(value, `${literal} en ${zone}`).toBeNull();
      }
    }
  });
});
