/**
 * The reference data read from an online spreadsheet (ADR 0219): the tables of the sales abroad, as
 * sheets of the fake spreadsheet, have to give the same answers the generator announces.
 */
import type { AnyConnector, Row } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { createTestContext } from "@mixto/connectors/testing";
import { type Run, runInMemory, SHORT_CONFIG, tallyOf } from "@mixto/reference-data/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { createOnlineSpreadsheetConnector } from "./connector";
import { sheetsConfig } from "./testing/harness";
import { type SimCell, type SimSheet, startSimulatedSheets } from "./testing/simulated-service";

const TABLES = ["sucursales_exterior", "tipos_cambio", "productos", "pedidos_exterior"] as const;
type Name = (typeof TABLES)[number];

const LIMITS = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 30_000 };

let run: Run;
beforeAll(async () => {
  run = await runInMemory(SHORT_CONFIG);
});

/**
 * As it is left on pasting the CSV into a spreadsheet: dates as dates, and amounts and exchange
 * rates as numbers.
 */
function sheetOf(table: Name): SimSheet {
  const header = Object.keys(run.records(table)[0] ?? {});
  const cellOf = (column: string, value: Row[number]): SimCell => {
    if (value === null) return null;
    if (column === "fecha" || column === "fecha_local") return { date: String(value) };
    if (column === "importe" || column === "por_unidad") return Number(value);
    return value as SimCell;
  };
  return {
    name: table,
    rows: [
      header,
      ...run.rows(table).map((row) => row.map((value, i) => cellOf(header[i] ?? "", value))),
    ],
  };
}

describe("datos de referencia por el conector de planilla en línea", () => {
  it("lee las hojas y da las respuestas anunciadas", async () => {
    const service = await startSimulatedSheets();
    try {
      const book = service.addSpreadsheet(TABLES.map(sheetOf), [service.accounts.reader], []);
      const connector: AnyConnector = createOnlineSpreadsheetConnector();
      const session = await connector.open(sheetsConfig(service, service.accounts.reader), {
        ...createTestContext(),
        network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
      });
      const records = {} as Record<Name, Record<string, Row[number]>[]>;
      try {
        for (const table of TABLES) {
          if (session.read === undefined) throw new Error('La sesión no trae "read"');
          const cursor = await session.read(
            { options: { spreadsheet: book.id, sheet: table, header: true }, limits: LIMITS },
            { signal: AbortSignal.timeout(LIMITS.timeoutMs) },
          );
          const read: Record<string, Row[number]>[] = [];
          try {
            for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
              for (const row of batch) {
                read.push(
                  Object.fromEntries(cursor.columns.map((c, i) => [c.name, row[i] ?? null])),
                );
              }
            }
          } finally {
            await cursor.close();
          }
          records[table] = read;
        }
      } finally {
        await session.close();
      }
      expect(tallyOf(records, 2)).toEqual(run.manifest.totals.international);
    } finally {
      await service.close();
    }
  });
});
